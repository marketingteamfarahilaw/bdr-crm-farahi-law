/**
 * The firm's Asana Marketing board, read-only, for the Digital Marketing
 * Report's "Asana" tab. Moved here from jfbot's Marketing page.
 *
 * The token is a personal access token. A super admin can set it in Settings
 * (stored encrypted in app_settings, never sent back to a browser); unlike the
 * other integrations, what's saved in Settings wins over ASANA_TOKEN in .env,
 * so the token can be changed without touching the server. The board is
 * ASANA_MARKETING_PROJECT_ID / the Settings value, defaulting to Marketing.
 *
 * The board is synced into memory every 10 minutes on the live server
 * (syncAsanaIfDue, from the background tick in _core/index.ts), and whenever
 * someone presses Sync. Nothing is stored and nothing is written to Asana.
 */
import { getSetting, setSetting } from "./db";
import { decryptKey, encryptKey } from "./_core/claude";
import { ASANA_TASK_FIELDS, shapeTask, sortTasks, type AsanaApiTask, type AsanaTask } from "@shared/asana";

const API = "https://app.asana.com/api/1.0";
const DEFAULT_PROJECT = "1204272828485240"; // "MARKETING PROJECT BOARD"
export const ASANA_SYNC_MINUTES = 10;
const SYNC_MS = ASANA_SYNC_MINUTES * 60 * 1000;
// Completed tasks older than this aren't fetched: the tab is about current work.
const DONE_WITHIN_DAYS = 30;
const TOKEN_SETTING = "asana_token_enc";
const PROJECT_SETTING = "asana_project_id";

async function readToken(): Promise<{ token: string; source: "settings" | "server" } | null> {
  const stored = await getSetting(TOKEN_SETTING).catch(() => null);
  const fromSettings = stored ? decryptKey(stored)?.trim() : null;
  if (fromSettings) return { token: fromSettings, source: "settings" };
  const fromEnv = process.env.ASANA_TOKEN?.trim();
  return fromEnv ? { token: fromEnv, source: "server" } : null;
}
async function readProject(): Promise<string> {
  return (await getSetting(PROJECT_SETTING).catch(() => null))?.trim() || process.env.ASANA_MARKETING_PROJECT_ID?.trim() || DEFAULT_PROJECT;
}

async function get<T>(token: string, path: string, params: Record<string, string>): Promise<T> {
  const url = `${API}${path}?${new URLSearchParams(params)}`;
  const r = await fetch(url, { headers: { Authorization: `Bearer ${token}`, Accept: "application/json" }, signal: AbortSignal.timeout(20_000) });
  if (r.status === 401) throw new Error("Asana rejected the token (401) — it may be wrong, expired or revoked. Set a new one in Settings.");
  if (r.status === 403 || r.status === 404) throw new Error(`The Asana token can't see the board (${r.status}) — check the project id, and that the token's owner is on the board.`);
  if (r.status === 429) throw new Error("Asana is rate-limiting us; try again in a minute.");
  if (!r.ok) throw new Error(`Asana answered ${r.status}.`);
  return (await r.json()) as T;
}

type Project = { gid: string; name: string; url: string };
async function fetchProject(token: string, gid: string): Promise<Project> {
  const p = await get<{ data: { name?: string; permalink_url?: string } }>(token, `/projects/${gid}`, { opt_fields: "name,permalink_url" });
  return { gid, name: p.data.name || "Marketing", url: p.data.permalink_url || `https://app.asana.com/0/${gid}` };
}

type Board = { at: number; project: Project; tasks: AsanaTask[] };
type LastSync = { at: string; ok: boolean; trigger: "auto" | "manual"; tasks: number; error: string | null; ms: number };
let board: Board | null = null;
let last: LastSync | null = null;
let running: Promise<void> | null = null;

async function load(): Promise<Board> {
  const auth = await readToken();
  if (!auth) throw new Error("No Asana token is set.");
  const gid = await readProject();
  const project = await fetchProject(auth.token, gid);
  const since = new Date(Date.now() - DONE_WITHIN_DAYS * 86_400_000).toISOString();
  const raw: AsanaApiTask[] = [];
  let offset: string | undefined;
  // 100 a page; 50 pages is far more than the board holds, and stops a runaway loop.
  for (let i = 0; i < 50; i++) {
    const j = await get<{ data?: AsanaApiTask[]; next_page?: { offset?: string } | null }>(auth.token, `/projects/${gid}/tasks`, {
      opt_fields: ASANA_TASK_FIELDS, limit: "100", completed_since: since, ...(offset ? { offset } : {}),
    });
    raw.push(...(j.data ?? []));
    offset = j.next_page?.offset;
    if (!offset) break;
  }
  return { at: Date.now(), project, tasks: sortTasks(raw.map((t) => shapeTask(t, gid))) };
}

/** Fetches the board now. One at a time: a second caller waits for the run in progress. A failure keeps the last good copy. */
export async function syncAsana(trigger: "auto" | "manual"): Promise<LastSync> {
  running ??= (async () => {
    const t0 = Date.now();
    try {
      board = await load();
      last = { at: new Date().toISOString(), ok: true, trigger, tasks: board.tasks.length, error: null, ms: Date.now() - t0 };
    } catch (e: any) {
      last = { at: new Date().toISOString(), ok: false, trigger, tasks: board?.tasks.length ?? 0, error: String(e?.message ?? e).slice(0, 300), ms: Date.now() - t0 };
      console.warn("[asana] sync failed:", last.error);
    }
  })().finally(() => { running = null; });
  await running;
  return last!;
}

/** For the background tick: syncs when the last attempt is 10+ minutes old and a token is set. Never throws. */
export async function syncAsanaIfDue() {
  try {
    if (last && Date.now() - Date.parse(last.at) < SYNC_MS - 30_000) return;
    if (!(await readToken())) return;
    await syncAsana("auto");
  } catch (e: any) {
    console.warn("[asana] scheduled sync failed:", e?.message ?? e);
  }
}

function syncInfo() {
  return {
    lastSync: last,
    intervalMinutes: ASANA_SYNC_MINUTES,
    // The schedule runs on the live server only (see _core/index.ts).
    nextSyncAt: process.env.NODE_ENV === "production" && last ? new Date(Date.parse(last.at) + SYNC_MS).toISOString() : null,
  };
}

export async function getAsanaBoard(opts: { fresh: boolean }) {
  const configured = !!(await readToken());
  if (!configured) {
    return { configured: false as const, project: null, fetchedAt: null, doneWithinDays: DONE_WITHIN_DAYS, tasks: [] as AsanaTask[], ...syncInfo() };
  }
  // No copy yet (just restarted, or local dev without the schedule), or one older than two
  // sync intervals (the schedule stalled): fetch now rather than show nothing or stale work.
  if (opts.fresh || !board || Date.now() - board.at > 2 * SYNC_MS) await syncAsana(opts.fresh ? "manual" : "auto");
  if (!board) throw new Error(last?.error ?? "Couldn't load the Asana board.");
  return { configured: true as const, project: board.project, fetchedAt: new Date(board.at).toISOString(), doneWithinDays: DONE_WITHIN_DAYS, tasks: board.tasks, ...syncInfo() };
}

// ── Settings (super admin) ──

export async function asanaStatus() {
  const [auth, projectId, storedProject] = await Promise.all([readToken(), readProject(), getSetting(PROJECT_SETTING).catch(() => null)]);
  return {
    connected: !!auth,
    tokenTail: auth ? auth.token.slice(-4) : null,
    /** Where the token in use comes from: Settings, or ASANA_TOKEN on the server. */
    source: auth?.source ?? null,
    hasServerToken: !!process.env.ASANA_TOKEN?.trim(),
    projectId,
    projectFromSettings: !!storedProject?.trim(),
    projectName: board?.project.gid === projectId ? board.project.name : null,
    ...syncInfo(),
  };
}

/**
 * Tests what was filled in against Asana first, and saves only if it works:
 * a mistyped token never replaces a working one. A blank field keeps what's
 * there; projectId null goes back to the default board.
 */
export async function saveAsana(input: { token?: string | null; projectId?: string | null }) {
  const token = input.token?.trim() || (await readToken())?.token;
  if (!token) return { ok: false as const, error: "Paste an Asana personal access token." };
  const gid = input.projectId === null ? (process.env.ASANA_MARKETING_PROJECT_ID?.trim() || DEFAULT_PROJECT)
    : input.projectId?.trim() || (await readProject());
  if (!/^\d{6,30}$/.test(gid)) return { ok: false as const, error: "The project id is the long number in the board's Asana link." };
  let project: Project;
  try { project = await fetchProject(token, gid); } catch (e: any) { return { ok: false as const, error: String(e?.message ?? e) }; }
  if (input.token?.trim()) await setSetting(TOKEN_SETTING, encryptKey(input.token.trim()));
  if (input.projectId !== undefined) await setSetting(PROJECT_SETTING, input.projectId === null || !input.projectId.trim() ? null : gid);
  board = null; // the next view or sync reads the board with the new settings
  const sync = await syncAsana("manual");
  return { ok: true as const, project: project.name, tasks: sync.tasks, syncError: sync.ok ? null : sync.error };
}

export async function testAsana() {
  const auth = await readToken();
  if (!auth) return { ok: false as const, error: "No Asana token is set." };
  try {
    const p = await fetchProject(auth.token, await readProject());
    return { ok: true as const, project: p.name };
  } catch (e: any) { return { ok: false as const, error: String(e?.message ?? e) }; }
}

/** Removes the token saved in Settings; ASANA_TOKEN on the server, if any, takes over. */
export async function clearAsanaToken() {
  await setSetting(TOKEN_SETTING, null);
  board = null;
  last = null;
  return { ok: true as const };
}
