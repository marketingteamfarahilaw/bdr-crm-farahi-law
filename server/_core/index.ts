import "dotenv/config";
import express from "express";
import { createServer } from "http";
import net from "net";
import { createExpressMiddleware } from "@trpc/server/adapters/express";
import { registerOAuthRoutes } from "./oauth";
import { registerLocalLoginRoutes } from "./localLogin";
import { registerStorageProxy } from "./storageProxy";
import { registerMapsProxy } from "./mapsProxy";
import { registerUberWebhook } from "./uberWebhook";
import { registerGoogleAuth } from "./googleAuth";
import { registerTimeeroWebhook } from "../timeero";
import { registerRecordingProxy } from "./recordingProxy";
import { registerVoiceAgentWebhook } from "./voiceAgentWebhook";
import { appRouter } from "../routers";
import { createContext } from "./context";
import { serveStatic, setupVite } from "./vite";
import { getValidRCToken, getValidRCTokenForUser } from "../crmRouter";
import { retryQueuedRecaps, seedMissedRecaps, syncRecentCalls } from "../rcSync";
import { syncRcMeetings } from "../rcMeetingSync";
import { syncIntakeCalls } from "../intakeSync";
import { listConnectedRcUsers, setUserRcLastSync } from "../crmDb";
import { getSetting, setSetting } from "../db";
import { isIntakeOnly } from "@shared/permissions";
import { runDueJobs } from "../dataSync";
import { syncRepPhotosIfDue } from "../repPhotos";
import { syncFacilityLogosIfDue } from "../facilityLogos";
import { syncAsanaIfDue } from "../asana";
import { backfillFrRepsOnce, ensureFrRepColumn } from "../facilityReps";
// Note: RingCentral auto-connect via JWT has been removed.
// Agents now log in to RingCentral directly through the embedded widget UI.
// The server still stores tokens when agents connect via OAuth through the widget.

function isPortAvailable(port: number): Promise<boolean> {
  return new Promise(resolve => {
    const server = net.createServer();
    server.listen(port, () => {
      server.close(() => resolve(true));
    });
    server.on("error", () => resolve(false));
  });
}

async function findAvailablePort(startPort: number = 3000): Promise<number> {
  for (let port = startPort; port < startPort + 20; port++) {
    if (await isPortAvailable(port)) {
      return port;
    }
  }
  throw new Error(`No available port found starting from ${startPort}`);
}

async function startServer() {
  // Session cookies are HS256-signed with JWT_SECRET. A missing/weak secret lets
  // anyone forge a session — refuse to start rather than fail open.
  const jwtSecret = process.env.JWT_SECRET ?? "";
  if (jwtSecret.length < 16 || jwtSecret === "change-me-to-a-long-random-string") {
    throw new Error(
      "[Security] JWT_SECRET is missing, too short, or still the default placeholder. " +
      "Set a long random JWT_SECRET (32+ chars) before starting — it signs all session cookies."
    );
  }

  const app = express();
  const server = createServer(app);
  // Configure body parser with larger size limit for file uploads
  app.use(express.json({ limit: "50mb", verify: (req, _res, buf) => { (req as any).rawBody = buf; } }));
  app.use(express.urlencoded({ limit: "50mb", extended: true }));
  registerStorageProxy(app);
  registerMapsProxy(app);
  registerOAuthRoutes(app);
  registerLocalLoginRoutes(app);
  registerUberWebhook(app);
  registerGoogleAuth(app);
  registerRecordingProxy(app);
  registerVoiceAgentWebhook(app);
  registerTimeeroWebhook(app);
  // tRPC API
  app.use(
    "/api/trpc",
    createExpressMiddleware({
      router: appRouter,
      createContext,
    })
  );
  // development mode uses Vite, production mode uses static files
  if (process.env.NODE_ENV === "development") {
    await setupVite(app, server);
  } else {
    serveStatic(app);
  }

  const preferredPort = parseInt(process.env.PORT || "3000");
  const port = await findAvailablePort(preferredPort);

  if (port !== preferredPort) {
    console.log(`Port ${preferredPort} is busy, using port ${port} instead`);
  }

  // facilities.frRepName must exist before any request selects facilities
  // (drizzle names every column). No database, no column — carry on regardless.
  await ensureFrRepColumn().catch((e) => console.warn("[facilityReps] column check failed:", e?.message ?? e));
  void backfillFrRepsOnce();

  server.listen(port, () => {
    console.log(`Server running on http://localhost:${port}/`);
    startRingCentralAutoSync();
    startDataSyncSchedule();
  });
}

// ─── Background: Lead Docket every 10 minutes, Google Sheets every 8 hours ───
// Rather than fixed timers — which a deploy or restart would reset, or fire on
// every boot — check often whether each job's last success is older than its
// interval (Lead Docket and Google Sheets every 5 min; see dataSync).
// Skipped in local dev: a laptop running `pnpm dev` must not quietly rewrite
// production data or spend the Lead Docket rate-limit budget.
function startDataSyncSchedule() {
  if (process.env.NODE_ENV !== "production") {
    console.log("[dataSync] scheduled syncs disabled outside production.");
    return;
  }
  // Every minute, so a 5-minute sync starts at most a minute late (a 2-minute
  // check made it up to 7). A check is a few settings reads.
  const CHECK_MS = 60 * 1000;
  const tick = () => {
    runDueJobs().catch((e) => console.warn("[dataSync] schedule check failed:", e?.message ?? e));
    // Reps' RingCentral pictures, once a day (it never throws).
    void syncRepPhotosIfDue();
    // The top partners' logos, once a day for newcomers (it never throws).
    void syncFacilityLogosIfDue();
    // The Asana Marketing board, every 10 minutes (it never throws).
    void syncAsanaIfDue();
  };
  setTimeout(tick, 2 * 60 * 1000);      // shortly after boot, once the server has settled
  setInterval(tick, CHECK_MS);
  console.log("[dataSync] Lead Docket and Google Sheets sync every 5 min, Asana every 10 (checked every minute).");
}

// ─── Background: auto-sync RingCentral calls every few minutes ───────────────
// The team calls from the RingCentral desktop app / desk phone; this pulls new
// calls, matches them to facilities, and transcribes + summarizes the recorded
// ones. Deduped by call id, so re-runs are cheap and safe.
let rcSyncRunning = false;
function startRingCentralAutoSync() {
  // Only the live server pulls calls. A developer's machine runs against the
  // same production database, and a second sync there would write the same
  // calls and pay for the same transcripts and summaries; ENABLE_RC_SYNC=1
  // turns it on deliberately (as the Lead Docket schedule's NODE_ENV check).
  if (process.env.NODE_ENV !== "production" && process.env.ENABLE_RC_SYNC !== "1") {
    console.log("[rcSync] auto-sync off outside production (set ENABLE_RC_SYNC=1 to run it here).");
    return;
  }
  // Per-agent sync only needs the app credentials; the JWT is optional (used
  // only for the company/admin fallback pass).
  const configured = process.env.RINGCENTRAL_CLIENT_ID && process.env.RINGCENTRAL_CLIENT_SECRET;
  if (!configured) {
    console.log("[rcSync] RingCentral not configured — auto-sync disabled.");
    return;
  }
  const INTERVAL_MS = 2 * 60 * 1000;
  const tick = async () => {
    if (rcSyncRunning) return; // never overlap runs
    rcSyncRunning = true;
    try {
      // 1) Per-agent: pull each connected agent's OWN extension calls with their
      //    own token. HARD SPLIT by role: intake team members' calls flow into
      //    the Intake Case Desk (intake_calls / intake_leads) and NEVER into the
      //    facility CRM; BD/FR calls flow into contact_logs as before.
      let connected: Awaited<ReturnType<typeof listConnectedRcUsers>> = [];
      try { connected = await listConnectedRcUsers(); } catch (e: any) { console.warn("[rcSync] listConnectedRcUsers failed:", e?.message ?? e); }
      // Management kill switch: while paused, intake calls are NOT pulled or
      // transcribed (zero Whisper/LLM spend). BDR/FR sync is unaffected.
      let intakePaused = false;
      try { intakePaused = (await getSetting("intake_automation")) === "paused"; } catch { /* default active */ }
      // Every connected user's token, for reading RingSense transcripts: any one
      // of them with the permission can read every licensed rep's calls.
      const tokens: { userId: number; token: string }[] = [];
      for (const u of connected) {
        const display = String(u.userName ?? u.ownerName ?? u.userEmail ?? "Unknown");
        try {
          if (isIntakeOnly(u.userRole) && intakePaused) continue;
          const token = await getValidRCTokenForUser(u.userId);
          if (!token) continue; // not connected / refresh expired — they'll reconnect
          tokens.push({ userId: u.userId, token });
          if (isIntakeOnly(u.userRole)) {
            const res = await syncIntakeCalls(token, { agent: { id: u.userId, name: display }, lookbackMinutes: 90 });
            await setUserRcLastSync(u.userId, new Date());
            if (res.logged > 0 || res.transcribed > 0) {
              console.log(`[intakeSync] #${u.userId} (${display}): ${res.logged} calls, ${res.transcribed} transcribed, +${res.leadsCreated} leads, ${res.leadsUpdated} updated.`);
            }
          } else {
            const res = await syncRecentCalls(token, {
              lookbackMinutes: 90,
              attribution: { repId: u.userId, repName: display },
            });
            await setUserRcLastSync(u.userId, new Date());
            if (res.logged > 0 || res.transcribed > 0) {
              console.log(`[rcSync] agent #${u.userId} (${u.userName ?? u.ownerName ?? "?"}): ${res.logged} new, ${res.transcribed} queued for a recap.`);
            }
            // RingCentral Video meetings for this agent (lightweight — recent page)
            try {
              const mres = await syncRcMeetings(token, { pages: 1 });
              if (mres.logged > 0) console.log(`[rcMeetings] agent #${u.userId} (${display}): ${mres.logged} new meetings.`);
            } catch (e: any) { console.warn(`[rcMeetings] sync failed for user ${u.userId}:`, e?.response?.status ?? e?.message ?? e); }
          }
        } catch (e: any) {
          console.warn(`[rcSync] per-agent sync failed for user ${u.userId}:`, e?.response?.status ?? e?.message ?? e);
        }
      }

      // 1b) Recaps: each recorded call waits in a queue until RingSense has its
      //     transcript — a few written each round. And, once, every call in a
      //     stretch when nothing retried them: app_settings recap_backfill_since
      //     (an ISO date) queues them, then clears itself.
      if (connected.length) {
        const tokenFor = (userId: number) => getValidRCTokenForUser(userId);
        try {
          const since = await getSetting("recap_backfill_since");
          if (since) {
            const reps = connected.filter((u) => !isIntakeOnly(u.userRole)).map((u) => ({ userId: u.userId }));
            const queued = await seedMissedRecaps(reps, tokenFor, new Date(since));
            await setSetting("recap_backfill_since", null);
            console.log(`[rcSync] queued ${queued} call(s) since ${since} that had no recap.`);
          }
          const r = await retryQueuedRecaps(tokens, 3);
          if (r.done || r.failed) console.log(`[rcSync] recap retries: ${r.done} written, ${r.failed} failed.`);
        } catch (e: any) {
          console.warn("[rcSync] recap retries failed:", e?.response?.status ?? e?.message ?? e);
        }
      }

      // 2) Company/admin (JWT) BOOTSTRAP pass — only while NO agent has connected
      //    their own RingCentral yet. Once agents connect, the per-agent loop is
      //    authoritative; we stop the account pass so the JWT owner's calls are
      //    never mis-attributed to facility.assignedRep (the bug we're fixing).
      if (connected.length === 0 && process.env.RINGCENTRAL_JWT) {
        try {
          const token = await getValidRCToken();
          const res = await syncRecentCalls(token, { lookbackMinutes: 90 });
          if (res.logged > 0 || res.transcribed > 0) {
            console.log(`[rcSync] account bootstrap sync: ${res.logged} new, ${res.transcribed} transcribed (matched ${res.matched}/${res.scanned}).`);
          }
        } catch (e: any) {
          console.warn("[rcSync] account auto-sync error:", e?.response?.status ?? e?.message ?? e);
        }
      }
    } finally {
      rcSyncRunning = false;
    }
  };
  setTimeout(tick, 30 * 1000); // first pass shortly after boot
  setInterval(tick, INTERVAL_MS);
  console.log(`[rcSync] auto-sync enabled — every ${INTERVAL_MS / 60000} min (per-agent + account).`);
}

startServer().catch(console.error);
