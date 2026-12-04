import { useEffect, useRef, useState } from "react";
import { useLocation } from "wouter";
import { trpc } from "@/lib/trpc";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/_core/hooks/useAuth";
import { canAssignRoles, canManage } from "@shared/permissions";
import { Palette, Upload, Trash2, Save, Loader2, Image as ImageIcon, Moon, Sun, Lock, Sparkles, CheckCircle2, MapPin, Copy, Download, RotateCw, Scale, FileSpreadsheet, XCircle, ListChecks, RefreshCw } from "lucide-react";
import { formatDistanceToNow } from "date-fns";
import { DEFAULT_LOGO } from "@/hooks/useBranding";
import { DataSyncPanel } from "@/components/DataSyncPanel";
import { SystemHealthCard } from "@/components/SystemHealth";
import { PageTabs } from "@/components/PageTabs";
import RingCentralSettings from "./crm/RingCentralSettings";
import TeamRolesPage from "./crm/TeamRoles";
import AgentsPage from "./Agents";

const RC_PATH = "/crm/ringcentral";

/**
 * Settings: branding and the data sync (managers), the team's roles and
 * representative zones (managers — their own menu items until Sept 30 2026,
 * the team's list moved them here), and each rep's RingCentral connection.
 * The old addresses open their tab: /team, /agents, /crm/ringcentral (the
 * RingCentral sign-in returns there). BDRs see only RingCentral.
 */
const TAB_PATHS = { brand: "/settings", team: "/team", zones: "/agents", rc: RC_PATH } as const;
type SettingsTab = keyof typeof TAB_PATHS;

export default function SettingsPage() {
  const { user } = useAuth();
  const [location, navigate] = useLocation();
  const isManager = canManage(user?.role);
  const tab: SettingsTab = !isManager || location.startsWith(RC_PATH) ? "rc"
    : location.startsWith("/team") ? "team" : location.startsWith("/agents") ? "zones" : "brand";
  return (
    <div className="relative">
      {isManager && (
        <PageTabs
          tabs={[["brand", "Branding & data"], ["team", "Team & Roles"], ["zones", "Representative Zones"], ["rc", "RingCentral"]] as const}
          active={tab}
          onChange={(k) => navigate(TAB_PATHS[k])}
        />
      )}
      {tab === "rc" ? <RingCentralSettings /> : tab === "team" ? <TeamRolesPage /> : tab === "zones" ? <AgentsPage /> : <BrandingSettings />}
    </div>
  );
}

const MAX_DIM = 512; // a wide logo renders up to 190px across in the sidebar; 512 keeps it crisp on retina and still small

/** Read an image file, downscale to MAX_DIM on the longest edge, return a PNG data URL. */
async function fileToResizedDataUrl(file: File): Promise<string> {
  const readDataUrl = (f: File) =>
    new Promise<string>((res, rej) => {
      const fr = new FileReader();
      fr.onload = () => res(fr.result as string);
      fr.onerror = () => rej(new Error("Could not read file"));
      fr.readAsDataURL(f);
    });
  const loadImg = (src: string) =>
    new Promise<HTMLImageElement>((res, rej) => {
      const img = new Image();
      img.onload = () => res(img);
      img.onerror = () => rej(new Error("That file isn't a valid image"));
      img.src = src;
    });
  const src = await readDataUrl(file);
  const img = await loadImg(src);
  let { width, height } = img;
  if (width > MAX_DIM || height > MAX_DIM) {
    const scale = Math.min(MAX_DIM / width, MAX_DIM / height);
    width = Math.round(width * scale);
    height = Math.round(height * scale);
  }
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return src;
  ctx.drawImage(img, 0, 0, width, height);
  return canvas.toDataURL("image/png");
}

function LogoField({
  title,
  subtitle,
  icon: Icon,
  swatch,
  value,
  disabled,
  onPick,
  onClear,
}: {
  title: string;
  subtitle: string;
  icon: any;
  swatch: string;
  value: string | null;
  disabled: boolean;
  onPick: (file: File) => void;
  onClear: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const preview = value || DEFAULT_LOGO;
  return (
    <div className="rounded-2xl border border-border bg-card p-5 shadow-sm">
      <div className="flex items-center gap-2 mb-4">
        <span className="w-7 h-7 rounded-lg bg-primary/10 text-primary flex items-center justify-center">
          <Icon className="w-4 h-4" />
        </span>
        <div>
          <div className="text-sm font-semibold text-foreground">{title}</div>
          <div className="text-xs text-muted-foreground">{subtitle}</div>
        </div>
      </div>

      {/* Preview on its intended background */}
      <div
        className="rounded-xl border border-border flex items-center justify-center h-32 mb-4"
        style={{ background: swatch }}
      >
        <img src={preview} alt={`${title} preview`} className="max-h-20 max-w-[70%] object-contain rounded-lg" />
      </div>

      <div className="flex items-center gap-2">
        <input
          ref={inputRef}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/svg+xml"
          className="hidden"
          disabled={disabled}
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) onPick(file);
          }}
        />
        <Button size="sm" className="gap-1.5" disabled={disabled} onClick={() => inputRef.current?.click()}>
          <Upload className="w-3.5 h-3.5" /> Upload image
        </Button>
        {value && (
          <Button size="sm" variant="outline" className="gap-1.5 border-border" disabled={disabled} onClick={onClear}>
            <Trash2 className="w-3.5 h-3.5" /> Remove
          </Button>
        )}
      </div>
      <p className="text-[11px] text-muted-foreground mt-2">PNG with transparency works best. Auto-resized to 256px.</p>
    </div>
  );
}

/**
 * Claude (Anthropic) writes the AI performance review once a key is connected
 * (server/_core/claude.ts). A super admin pastes the key here: the server checks
 * it with Anthropic, stores it encrypted and only ever shows its last four characters.
 */
function ClaudeCard() {
  const utils = trpc.useUtils();
  const status = trpc.settings.claudeStatus.useQuery();
  const [key, setKey] = useState("");
  const save = trpc.settings.saveClaudeKey.useMutation({
    onSuccess: (r, v) => {
      if (!r.ok) return void toast.error(r.error);
      toast.success(v.key ? "Claude is connected — the CRM's AI features now run." : "Key removed — the CRM's AI features are off until a key is connected.");
      setKey("");
      utils.settings.claudeStatus.invalidate();
    },
    onError: (e) => toast.error(e.message),
  });
  const test = trpc.settings.testClaude.useMutation({
    onSuccess: (r) => (r.ok ? toast.success("Claude answered — the key works.") : toast.error(r.error)),
    onError: (e) => toast.error(e.message),
  });
  const s = status.data;
  const busy = save.isPending || test.isPending;

  return (
    <div className="rounded-2xl border border-border bg-card p-5 shadow-sm mb-6">
      <div className="flex items-center gap-2 mb-1">
        <span className="w-7 h-7 rounded-lg bg-primary/10 text-primary flex items-center justify-center">
          <Sparkles className="w-4 h-4" />
        </span>
        <div className="text-sm font-semibold text-foreground">AI — Claude by Anthropic</div>
        {s?.connected && (
          <span className="ml-auto inline-flex items-center gap-1 text-xs font-medium text-emerald-600 dark:text-emerald-400">
            <CheckCircle2 className="w-3.5 h-3.5" /> Connected{s.tail ? ` · key ending ${s.tail}` : ""}
          </span>
        )}
      </div>
      <p className="text-xs text-muted-foreground mb-4">
        {s?.model ?? "Claude"} writes the CRM's AI: call recaps (from the calls' transcripts), the AI Performance Review, the
        Intake Desk analysis and the Daily Log. Without a key none of them run. Create a key at console.anthropic.com → API keys
        and paste it here — it's checked with Anthropic, stored encrypted, and never shown again.
      </p>
      {s?.unreadable && (
        <p className="text-xs text-amber-600 dark:text-amber-400 mb-3">The saved key can't be read any more (the server's secret changed). Paste it again.</p>
      )}
      {s?.source === "server" ? (
        <p className="text-sm text-muted-foreground">Using the key set on the server.</p>
      ) : (
        <form className="flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); if (key.trim()) save.mutate({ key: key.trim() }); }}>
          <Input
            type="password"
            autoComplete="new-password"
            spellCheck={false}
            value={key}
            onChange={(e) => setKey(e.target.value)}
            placeholder={s?.connected ? "Paste a new key to replace it" : "sk-ant-…"}
            aria-label="Anthropic API key"
            className="bg-card border-border max-w-sm"
          />
          <Button type="submit" size="sm" className="gap-1.5" disabled={!key.trim() || busy}>
            {save.isPending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
            {s?.connected ? "Replace key" : "Connect"}
          </Button>
        </form>
      )}
      {s?.connected && (
        <div className="flex items-center gap-2 mt-3">
          <Button size="sm" variant="outline" className="border-border" disabled={busy} onClick={() => test.mutate()}>
            {test.isPending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : null} Test
          </Button>
          {s.source === "settings" && (
            <Button size="sm" variant="outline" className="gap-1.5 border-border" disabled={busy} onClick={() => save.mutate({ key: null })}>
              <Trash2 className="w-3.5 h-3.5" /> Remove
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Timeero, the Field Reps' GPS time tracking (server/timeero.ts). A super admin
 * connects the API key here, then pastes the webhook address and secret shown
 * below into Timeero → Integrations → Public API → Configuration.
 */
function TimeeroCard() {
  const utils = trpc.useUtils();
  const status = trpc.settings.timeeroStatus.useQuery();
  const [key, setKey] = useState("");
  const refresh = () => utils.settings.timeeroStatus.invalidate();
  const save = trpc.settings.saveTimeeroKey.useMutation({
    onSuccess: (r, v) => {
      if (!r.ok) return void toast.error(r.error);
      if (!v.key) toast.success("Timeero disconnected.");
      else if ("warning" in r && r.warning) toast.warning(`Key saved, but the test call failed: ${r.warning}`);
      else toast.success("Timeero is connected — the key works.");
      setKey("");
      refresh();
    },
    onError: (e) => toast.error(e.message),
  });
  const test = trpc.settings.testTimeero.useMutation({
    onSuccess: (r) => (r.ok ? toast.success(`Timeero answered — ${r.users} user${r.users === 1 ? "" : "s"} on the first page.`) : toast.error(r.error)),
    onError: (e) => toast.error(e.message),
  });
  const imp = trpc.settings.importTimeero.useMutation({
    onSuccess: (r) => {
      const n = Object.entries(r.imported).filter(([, v]) => v).map(([k, v]) => `${v} ${k}`).join(", ");
      toast.success(n ? `Imported ${n}.` : "Nothing to import yet.");
      if (r.errors.length) toast.error(r.errors.join(" · "));
      refresh();
    },
    onError: (e) => toast.error(e.message),
  });
  const [sampleKind, setSampleKind] = useState<"timesheets" | "users" | "jobs" | "tasks">("timesheets");
  const sample = trpc.settings.timeeroSample.useMutation({ onError: (e) => toast.error(e.message) });
  const secret = trpc.settings.newTimeeroSecret.useMutation({ onSuccess: () => { toast.success("New secret made — paste it into Timeero."); refresh(); } });
  const s = status.data;
  const busy = save.isPending || test.isPending || imp.isPending;
  const url = `${window.location.origin}${s?.webhookPath ?? "/api/webhooks/timeero"}`;
  const copy = (text: string, what: string) => navigator.clipboard.writeText(text).then(() => toast.success(`${what} copied.`), () => toast.error("Couldn't copy — select it and copy instead."));
  const counts = Object.entries(s?.counts ?? {}).filter(([, n]) => n);

  return (
    <div className="rounded-2xl border border-border bg-card p-5 shadow-sm mb-6">
      <div className="flex items-center gap-2 mb-1">
        <span className="w-7 h-7 rounded-lg bg-primary/10 text-primary flex items-center justify-center"><MapPin className="w-4 h-4" /></span>
        <div className="text-sm font-semibold text-foreground">Timeero — FR time &amp; GPS tracking</div>
        {s?.connected && (
          <span className="ml-auto inline-flex items-center gap-1 text-xs font-medium text-emerald-600 dark:text-emerald-400">
            <CheckCircle2 className="w-3.5 h-3.5" /> Connected{s.keyTail ? ` · key ending ${s.keyTail}` : ""}
          </span>
        )}
      </div>
      <p className="text-xs text-muted-foreground mb-4">
        Brings the Field Reps' Timeero clock-ins, timesheets, jobs and schedules into the CRM. Paste the API key from Timeero →
        Integrations → Public API (Generate API key). It's stored encrypted and never shown again.
      </p>
      {!s?.fromServer && (
        <form className="flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); if (key.trim()) save.mutate({ key: key.trim() }); }}>
          <Input type="password" autoComplete="new-password" spellCheck={false} value={key} onChange={(e) => setKey(e.target.value)}
            placeholder={s?.connected ? "Paste a new key to replace it" : "Timeero API key"} aria-label="Timeero API key" className="bg-card border-border max-w-sm" />
          <Button type="submit" size="sm" className="gap-1.5" disabled={!key.trim() || busy}>
            {save.isPending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
            {s?.connected ? "Replace key" : "Connect"}
          </Button>
        </form>
      )}
      {s?.connected && (
        <>
          <div className="flex flex-wrap items-center gap-2 mt-3">
            <Button size="sm" variant="outline" className="border-border" disabled={busy} onClick={() => test.mutate()}>
              {test.isPending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : null} Test
            </Button>
            <Button size="sm" variant="outline" className="gap-1.5 border-border" disabled={busy} onClick={() => imp.mutate()}>
              {imp.isPending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />} Import history
            </Button>
            {!s.fromServer && (
              <Button size="sm" variant="outline" className="gap-1.5 border-border" disabled={busy} onClick={() => save.mutate({ key: null })}>
                <Trash2 className="w-3.5 h-3.5" /> Disconnect
              </Button>
            )}
          </div>

          <div className="mt-5 rounded-xl border border-border bg-secondary/30 p-4 text-xs space-y-3">
            <div className="font-semibold text-foreground text-sm">Webhook — paste these into Timeero → Configuration</div>
            <div>
              <div className="text-muted-foreground mb-1">URL</div>
              <div className="flex items-center gap-2">
                <code className="px-2 py-1 rounded bg-card border border-border break-all">{url}</code>
                <Button size="sm" variant="outline" className="h-7 px-2 border-border" onClick={() => copy(url, "URL")}><Copy className="w-3.5 h-3.5" /></Button>
              </div>
            </div>
            <div>
              <div className="text-muted-foreground mb-1">Secret key</div>
              {s.secret ? (
                <div className="flex items-center gap-2">
                  <code className="px-2 py-1 rounded bg-card border border-border break-all">{s.secret}</code>
                  <Button size="sm" variant="outline" className="h-7 px-2 border-border" onClick={() => copy(s.secret!, "Secret")}><Copy className="w-3.5 h-3.5" /></Button>
                  <Button size="sm" variant="outline" className="h-7 px-2 gap-1 border-border" disabled={secret.isPending} onClick={() => secret.mutate()} title="Make a new secret (then paste it into Timeero again)"><RotateCw className="w-3.5 h-3.5" /> New</Button>
                </div>
              ) : <span className="text-muted-foreground">Made when the key is connected.</span>}
            </div>
            <div className="text-muted-foreground">Events: tick <b className="text-foreground">All</b>, then press Subscribe.</div>
            <div className="text-muted-foreground">
              {s.webhook
                ? <>Received {s.webhook.received}{s.webhook.rejected ? `, rejected ${s.webhook.rejected}` : ""} · last {s.webhook.lastAt ? new Date(s.webhook.lastAt).toLocaleString() : "—"}{s.webhook.lastEvent ? ` (${s.webhook.lastEvent})` : ""}{s.webhook.lastError ? <span className="text-amber-600 dark:text-amber-400"> · {s.webhook.lastError}</span> : null}</>
                : "Nothing received from Timeero yet."}
            </div>
            {counts.length > 0 && <div className="text-muted-foreground">In the CRM: {counts.map(([k, n]) => `${n} ${k}`).join(" · ")}</div>}
          </div>

          {counts.length > 0 && (
            <div className="mt-3 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-muted-foreground">What Timeero sends:</span>
                {(["timesheets", "users", "jobs", "tasks"] as const).map((k) => (
                  <Button key={k} size="sm" variant={sampleKind === k && sample.data !== undefined ? "default" : "outline"} className="h-7 px-2 border-border"
                    disabled={sample.isPending} onClick={() => { setSampleKind(k); sample.mutate({ kind: k }); }}>
                    Show a sample {k.replace(/s$/, "")}
                  </Button>
                ))}
              </div>
              {sample.data !== undefined && (
                <pre className="mt-2 max-h-80 overflow-auto rounded-lg border border-border bg-secondary/30 p-3 text-[11px] leading-snug whitespace-pre-wrap">
                  {sample.data ?? `No ${sampleKind} yet.`}
                </pre>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}

function BrandingSettings() {
  const { user } = useAuth();
  const isManager = canManage(user?.role);
  const utils = trpc.useUtils();
  const { data: branding } = trpc.settings.getBranding.useQuery();

  const [dark, setDark] = useState<string | null>(null);
  const [light, setLight] = useState<string | null>(null);
  const [slogan, setSlogan] = useState("");
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    if (branding) {
      setDark(branding.logoDark ?? null);
      setLight(branding.logoLight ?? null);
      setSlogan(branding.slogan ?? "");
    }
  }, [branding]);

  const save = trpc.settings.updateBranding.useMutation({
    onSuccess: () => {
      toast.success("Branding saved — refresh to see it everywhere.");
      utils.settings.getBranding.invalidate();
      setDirty(false);
    },
    onError: (e) => toast.error(e.message || "Could not save branding"),
  });

  const pick = (which: "dark" | "light") => async (file: File) => {
    if (!file.type.startsWith("image/")) {
      toast.error("Please choose an image file.");
      return;
    }
    if (file.size > 8 * 1024 * 1024) {
      toast.error("Image is too large (max 8 MB before resize).");
      return;
    }
    try {
      const url = await fileToResizedDataUrl(file);
      which === "dark" ? setDark(url) : setLight(url);
      setDirty(true);
    } catch (err: any) {
      toast.error(err?.message || "Could not process that image.");
    }
  };

  return (
    <div className="p-6 md:p-8 max-w-4xl">
      {/* Header */}
      <div className="flex items-center gap-3 mb-1">
        <div className="w-9 h-9 rounded-[10px] bg-primary flex items-center justify-center shrink-0">
          <Palette className="w-[18px] h-[18px] text-primary-foreground" />
        </div>
        <h1 className="text-2xl font-bold text-foreground" style={{ fontFamily: "'Playfair Display', serif" }}>
          Settings
        </h1>
      </div>
      <p className="text-sm text-muted-foreground ml-12 mb-8">
        Brand your CRM. Upload a logo for dark and light mode — it appears on the sign-in screen and the sidebar, on a white badge.
      </p>

      {isManager && <DataSyncPanel />}
      {isManager && <FlfSourceMapCard />}
      {canAssignRoles(user?.role) && <SystemHealthCard />}
      {canAssignRoles(user?.role) && <ClaudeCard />}
      {canAssignRoles(user?.role) && <TimeeroCard />}
      {canAssignRoles(user?.role) && <FilevineCard />}
      {canAssignRoles(user?.role) && <AsanaCard />}
      {canAssignRoles(user?.role) && <GoogleSheetsCard />}

      {!isManager && (
        <div className="flex items-start gap-2.5 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm mb-6">
          <Lock className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
          <span className="text-muted-foreground">Branding is view-only for your role. Ask a manager to change the logos.</span>
        </div>
      )}

      {/* No slogan field: the logo stands alone (Youssef, 2026-09-25). A saved
          slogan is kept as is so saving the logos doesn't wipe it. */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <LogoField
          title="Logo — Dark mode"
          subtitle="Shown on dark backgrounds"
          icon={Moon}
          swatch="linear-gradient(160deg, #0b1220, #0f1a30)"
          value={dark}
          disabled={!isManager || save.isPending}
          onPick={pick("dark")}
          onClear={() => { setDark(null); setDirty(true); }}
        />
        <LogoField
          title="Logo — Light mode"
          subtitle="Shown on light backgrounds"
          icon={Sun}
          swatch="linear-gradient(160deg, #ffffff, #f1f5f9)"
          value={light}
          disabled={!isManager || save.isPending}
          onPick={pick("light")}
          onClear={() => { setLight(null); setDirty(true); }}
        />
      </div>

      {isManager && (
        <div className="flex items-center gap-3 mt-6">
          <Button
            className="gap-2"
            disabled={!dirty || save.isPending}
            onClick={() => save.mutate({ logoDark: dark, logoLight: light, slogan })}
          >
            {save.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
            Save changes
          </Button>
          {dirty && <span className="text-xs text-muted-foreground flex items-center gap-1.5"><ImageIcon className="w-3.5 h-3.5" /> Unsaved changes</span>}
        </div>
      )}
    </div>
  );
}

/**
 * Which Marketing Report channel each Source (column A) of the FLF Sign Up
 * sheet counts its sign-ups under (server/flfSignups.ts). A line saved here
 * overrides the built-in default for that value; a value with neither counts
 * under its own name. Saving re-places every stored sign-up at once.
 */
function FlfSourceMapCard() {
  const utils = trpc.useUtils();
  const q = trpc.settings.flfSourceMap.useQuery();
  const d = q.data;
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [all, setAll] = useState(false);
  const [search, setSearch] = useState("");
  // Start from the saved lines whenever they (re)load.
  useEffect(() => { if (d) setEdits(Object.fromEntries(d.saved.map((e) => [e.sheet.toLowerCase(), e.channel]))); }, [d]);
  const save = trpc.settings.saveFlfSourceMap.useMutation({
    onSuccess: (r) => {
      toast.success(`Saved ${r.lines} line${r.lines === 1 ? "" : "s"}; ${r.replaced} sign-up${r.replaced === 1 ? "" : "s"} moved to another channel.`);
      void utils.settings.flfSourceMap.invalidate();
      void utils.marketing.invalidate();
    },
    onError: (e) => toast.error(e.message),
  });
  if (q.isError) return null;   // managers only; anyone else simply doesn't get the card

  const savedMap = new Map((d?.saved ?? []).map((e) => [e.sheet.toLowerCase(), e.channel]));
  const dirty = !!d && (Object.keys(edits).length !== savedMap.size || Object.entries(edits).some(([k, v]) => savedMap.get(k) !== v));
  // Two years by default: the sheet's 2018–2023 tabs hold a thousand one-off answers to "How did you hear about us?".
  const cutoff = new Date(Date.now() - 730 * 86_400_000).toISOString().slice(0, 7);
  const k = search.trim().toLowerCase();
  const rows = (d?.rows ?? []).filter((r) => r.sheet && (all || r.lastMonth >= cutoff) && (!k || r.sheet.toLowerCase().includes(k)));
  const ownName = (d?.rows ?? []).filter((r) => r.sheet && r.lastMonth >= cutoff && r.how === "ownName" && !edits[r.sheet.toLowerCase()]).length;
  const setLine = (sheet: string, channel: string) => setEdits((e) => {
    const next = { ...e };
    if (channel.trim()) next[sheet.toLowerCase()] = channel; else delete next[sheet.toLowerCase()];
    return next;
  });
  const sheetOf = new Map((d?.rows ?? []).map((r) => [r.sheet.toLowerCase(), r.sheet]));

  return (
    <div className="rounded-2xl border border-border bg-card p-5 shadow-sm mb-6">
      <div className="flex items-center gap-2 mb-1">
        <span className="w-7 h-7 rounded-lg bg-primary/10 text-primary flex items-center justify-center"><FileSpreadsheet className="w-4 h-4" /></span>
        <div className="text-sm font-semibold text-foreground">FLF Sign Up sheet — where each Source counts</div>
        {ownName > 0 && <span className="ml-auto text-xs font-medium text-amber-600 dark:text-amber-400">{ownName} not mapped</span>}
      </div>
      <p className="text-xs text-muted-foreground mb-3">
        The Marketing Report counts sign-ups from the FLF Sign Up sheet under the channel its <b>Source</b> column maps to. Most values have a default
        (Walker → Walker Advertising, BDR/FR → BD/FR team, GMB → Google Business Profile). Type or pick a channel to override one;
        "{"(Lead Docket's source)"}" counts it under its Lead Docket lead's own Marketing Source. A value left unmapped counts under its own name.
      </p>
      <div className="flex flex-wrap items-center gap-2 mb-2">
        <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search sources…" className="h-8 w-56" aria-label="Search sources" />
        <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> Include sources not used in two years
        </label>
        <Button size="sm" className="gap-1.5 ml-auto" disabled={!dirty || save.isPending}
          onClick={() => save.mutate({ lines: Object.entries(edits).map(([key, channel]) => ({ sheet: sheetOf.get(key) ?? key, channel })) })}>
          {save.isPending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />} Save
        </Button>
      </div>
      {!d ? <div className="h-24 rounded-lg bg-muted animate-pulse" /> : (
        <div className="max-h-[420px] overflow-auto rounded-lg border border-border">
          <table className="w-full text-xs">
            <thead className="sticky top-0 bg-card">
              <tr className="text-left text-muted-foreground">
                <th className="px-2 py-1.5 font-medium">Source on the sheet</th>
                <th className="px-2 py-1.5 font-medium text-right">Sign-ups</th>
                <th className="px-2 py-1.5 font-medium">Last used</th>
                <th className="px-2 py-1.5 font-medium">Counts under</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const key = r.sheet.toLowerCase();
                const edited = edits[key];
                return (
                  <tr key={r.sheet} className="border-t border-border">
                    <td className="px-2 py-1 text-foreground">{r.sheet}</td>
                    <td className="px-2 py-1 text-right tabular-nums">{r.signups.toLocaleString("en-US")}</td>
                    <td className="px-2 py-1 whitespace-nowrap text-muted-foreground">{r.lastMonth}</td>
                    <td className="px-2 py-1">
                      <div className="flex items-center gap-1.5">
                        <Input list="flf-channels" value={edited ?? ""} onChange={(e) => setLine(r.sheet, e.target.value)}
                          placeholder={r.channel ? `${r.channel}${r.how === "ownName" ? " (its own name)" : " (default)"}` : ""}
                          className="h-7 text-xs min-w-[220px]" aria-label={`Channel for ${r.sheet}`} />
                        {r.how === "ownName" && !edited && <span className="text-[10px] font-medium text-amber-600 dark:text-amber-400 whitespace-nowrap">not mapped</span>}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <datalist id="flf-channels">{d.channels.map((c) => <option key={c} value={c} />)}</datalist>
        </div>
      )}
      <p className="text-[11px] text-muted-foreground mt-2">A blank Source counts under its Lead Docket lead's source, or "No source recorded".</p>
    </div>
  );
}

/**
 * Google service account (server/googleSheets.ts): lets the CRM read sheets kept
 * private to farahilaw.com — each sheet is shared with the account's email as
 * Viewer instead of "Anyone with the link". The key is checked with Google,
 * then stored encrypted and never shown again.
 */
function GoogleSheetsCard() {
  const utils = trpc.useUtils();
  const status = trpc.settings.googleSheetsAccount.useQuery();
  const s = status.data;
  const [json, setJson] = useState("");
  const [sheets, setSheets] = useState<{ label: string; ok: boolean; detail: string }[] | null>(null);
  const save = trpc.settings.saveGoogleSheetsAccount.useMutation({
    onSuccess: (r) => {
      setJson(""); setSheets(r.sheets); utils.settings.googleSheetsAccount.invalidate(); utils.dataSync.status.invalidate();
      toast.success(`Google accepted the key for ${r.email}.`);
    },
    onError: (e) => toast.error(e.message, { duration: 12000 }),
  });
  const clear = trpc.settings.clearGoogleSheetsAccount.useMutation({
    onSuccess: () => { setSheets(null); utils.settings.googleSheetsAccount.invalidate(); toast.success("Service account removed; sheets are read by link again."); },
  });
  const busy = save.isPending || clear.isPending;
  const copy = async () => {
    if (!s?.email) return;
    try { await navigator.clipboard.writeText(s.email); toast.success("Copied — share the sheet with this address as Viewer."); }
    catch { toast.error("Couldn't copy — select the address instead."); }
  };

  return (
    <div className="rounded-2xl border border-border bg-card p-5 shadow-sm mb-6">
      <div className="flex items-center gap-2 mb-1">
        <span className="w-7 h-7 rounded-lg bg-primary/10 text-primary flex items-center justify-center"><FileSpreadsheet className="w-4 h-4" /></span>
        <div className="text-sm font-semibold text-foreground">Google Sheets — service account</div>
        {s?.email && (
          <span className="ml-auto inline-flex items-center gap-1 text-xs font-medium text-emerald-600 dark:text-emerald-400">
            <CheckCircle2 className="w-3.5 h-3.5" /> Key saved
          </span>
        )}
      </div>
      <p className="text-xs text-muted-foreground mb-3">
        For sheets kept private to farahilaw.com. Paste the service account's JSON key from Google Cloud (with the Google Drive API turned on),
        then share each sheet with the account's address as <b>Viewer</b>. Sheets shared "Anyone with the link" keep working without it.
      </p>
      {s?.email && (
        <div className="flex flex-wrap items-center gap-2 mb-3 text-sm">
          <span className="text-muted-foreground">Share sheets with</span>
          <code className="rounded-md bg-muted px-2 py-0.5 text-foreground break-all">{s.email}</code>
          <Button type="button" size="sm" variant="outline" className="gap-1.5 border-border h-7" onClick={copy}><Copy className="w-3.5 h-3.5" /> Copy</Button>
        </div>
      )}
      {!s?.fromServer && (
        <form className="grid gap-2 max-w-2xl" onSubmit={(e) => { e.preventDefault(); save.mutate({ json }); }}>
          <textarea value={json} onChange={(e) => setJson(e.target.value)} spellCheck={false} autoComplete="off" rows={4}
            aria-label="Service account JSON key"
            placeholder={s?.email ? "Key saved — paste a new key file's contents to replace it" : '{ "type": "service_account", "client_email": "…", "private_key": "…" }'}
            className="w-full rounded-md border border-border bg-card px-3 py-2 font-mono text-xs text-foreground" />
          <div className="flex flex-wrap gap-2">
            <Button type="submit" size="sm" className="gap-1.5" disabled={busy || json.trim().length < 10}>
              {save.isPending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />} Save &amp; test
            </Button>
            {s?.email && (
              <Button type="button" size="sm" variant="outline" className="gap-1.5 border-border" disabled={busy} onClick={() => clear.mutate()}>
                <Trash2 className="w-3.5 h-3.5" /> Remove
              </Button>
            )}
          </div>
        </form>
      )}
      {sheets && (
        <ul className="mt-3 space-y-1 text-xs">
          {sheets.map((x) => (
            <li key={x.label} className="flex items-start gap-1.5">
              {x.ok ? <CheckCircle2 className="w-3.5 h-3.5 mt-px text-emerald-600 dark:text-emerald-400 shrink-0" /> : <XCircle className="w-3.5 h-3.5 mt-px text-red-600 dark:text-red-400 shrink-0" />}
              <span><b className="text-foreground">{x.label}</b> — {x.detail}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * Filevine API (server/filevine.ts): the service account's token, Client ID and
 * Client Secret, saved encrypted and tested from the server, which can reach
 * Filevine. Nothing is read from Filevine yet.
 */
function FilevineCard() {
  const utils = trpc.useUtils();
  const status = trpc.settings.filevineStatus.useQuery();
  const s = status.data;
  const [f, setF] = useState({ pat: "", clientId: "", clientSecret: "", orgId: "", userId: "", account: "" });
  useEffect(() => {
    if (s) setF((p) => ({ ...p, orgId: p.orgId || s.orgId || "", userId: p.userId || s.userId || "", account: p.account || s.account || "" }));
  }, [s]);
  const refresh = () => utils.settings.filevineStatus.invalidate();
  const report = (r: { ok: true; userId: string | null; orgs: { id: string; name: string }[]; orgMatches: boolean | null } | { ok: false; error: string }) => {
    if (!r.ok) return void toast.error(r.error, { duration: 15000 });
    const orgs = r.orgs.map((o) => `${o.name} (${o.id})`).join(", ") || "no organizations";
    if (r.orgMatches === false) toast.warning(`Connected as user ${r.userId ?? "?"}, but the Org ID doesn't match: the token sees ${orgs}.`, { duration: 15000 });
    else toast.success(`Filevine connected — user ${r.userId ?? "?"} · ${orgs}.`, { duration: 10000 });
  };
  const save = trpc.settings.saveFilevine.useMutation({
    onSuccess: (r) => { report(r); setF((p) => ({ ...p, pat: "", clientId: "", clientSecret: "" })); refresh(); },
    onError: (e) => toast.error(e.message),
  });
  const test = trpc.settings.testFilevine.useMutation({ onSuccess: report, onError: (e) => toast.error(e.message) });
  const off = trpc.settings.disconnectFilevine.useMutation({ onSuccess: () => { toast.success("Filevine disconnected."); refresh(); } });
  const busy = save.isPending || test.isPending || off.isPending;
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF((p) => ({ ...p, [k]: e.target.value }));
  const secretInput = (k: "pat" | "clientId" | "clientSecret", label: string, saved: boolean) => (
    <Input type="password" autoComplete="new-password" spellCheck={false} value={f[k]} onChange={set(k)} aria-label={label}
      placeholder={saved ? `${label} — saved (paste to replace)` : label} className="bg-card border-border" />
  );

  return (
    <div className="rounded-2xl border border-border bg-card p-5 shadow-sm mb-6">
      <div className="flex items-center gap-2 mb-1">
        <span className="w-7 h-7 rounded-lg bg-primary/10 text-primary flex items-center justify-center"><Scale className="w-4 h-4" /></span>
        <div className="text-sm font-semibold text-foreground">Filevine — API connection</div>
        {s?.patTail && (
          <span className="ml-auto inline-flex items-center gap-1 text-xs font-medium text-emerald-600 dark:text-emerald-400">
            <CheckCircle2 className="w-3.5 h-3.5" /> Token saved · ending {s.patTail}
          </span>
        )}
      </div>
      <p className="text-xs text-muted-foreground mb-4">
        The service account's Personal Access Token, with the Client ID and Client Secret Filevine issued with it. Secrets are stored encrypted and
        never shown again; a blank field keeps what's saved. Saving tests the login straight away. Nothing is read from Filevine yet.
      </p>
      {!s?.fromServer && (
        <form className="grid gap-2 sm:grid-cols-2 max-w-2xl" onSubmit={(e) => {
          e.preventDefault();
          save.mutate({ pat: f.pat.trim() || undefined, clientId: f.clientId.trim() || undefined, clientSecret: f.clientSecret.trim() || undefined,
            orgId: f.orgId, userId: f.userId, account: f.account });
        }}>
          <div className="sm:col-span-2">{secretInput("pat", "Personal Access Token", !!s?.patTail)}</div>
          <Input value={f.clientId} onChange={set("clientId")} spellCheck={false} autoComplete="off" aria-label="Client ID"
            placeholder={s?.hasClientId ? "Client ID — saved (paste to replace)" : "Client ID"} className="bg-card border-border" />
          {secretInput("clientSecret", "Client Secret", !!s?.hasClientSecret)}
          <Input value={f.account} onChange={set("account")} placeholder="Service account (email)" aria-label="Service account" className="bg-card border-border sm:col-span-2" />
          <Input value={f.orgId} onChange={set("orgId")} placeholder="Org ID" aria-label="Org ID" inputMode="numeric" className="bg-card border-border" />
          <Input value={f.userId} onChange={set("userId")} placeholder="User ID" aria-label="User ID" inputMode="numeric" className="bg-card border-border" />
          {(s?.hasClientId || s?.hasClientSecret) && (
            <p className="sm:col-span-2 text-xs text-muted-foreground">
              Saved: Client ID ending <b>{s.clientIdTail ?? "—"}</b> ({s.clientIdLength} characters) · Client Secret ending <b>{s.secretTail ?? "—"}</b> ({s.secretLength} characters)
            </p>
          )}
          <div className="sm:col-span-2 flex flex-wrap gap-2">
            <Button type="submit" size="sm" className="gap-1.5" disabled={busy || (!s?.patTail && !f.pat.trim())}>
              {save.isPending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />} Save &amp; test
            </Button>
            {s?.patTail && (
              <>
                <Button type="button" size="sm" variant="outline" className="border-border" disabled={busy} onClick={() => test.mutate()}>
                  {test.isPending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : null} Test connection
                </Button>
                <Button type="button" size="sm" variant="outline" className="gap-1.5 border-border" disabled={busy} onClick={() => off.mutate()}>
                  <Trash2 className="w-3.5 h-3.5" /> Disconnect
                </Button>
              </>
            )}
          </div>
        </form>
      )}
      {s?.fromServer && (
        <Button size="sm" variant="outline" className="border-border" disabled={busy} onClick={() => test.mutate()}>
          {test.isPending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : null} Test connection
        </Button>
      )}
    </div>
  );
}

/**
 * Asana — the Marketing board behind the Digital Marketing Report's Asana tab
 * (server/asana.ts). The token is tested before it's saved, stored encrypted,
 * and never shown again; a token saved here wins over ASANA_TOKEN on the server.
 */
function AsanaCard() {
  const utils = trpc.useUtils();
  const status = trpc.settings.asanaStatus.useQuery(undefined, { refetchInterval: 60_000 });
  const [token, setToken] = useState("");
  const [project, setProject] = useState("");
  const refresh = () => Promise.all([utils.settings.asanaStatus.invalidate(), utils.marketing.asanaBoard.invalidate()]);
  const save = trpc.settings.saveAsana.useMutation({
    onSuccess: (r) => {
      if (!r.ok) return void toast.error(r.error);
      if (r.syncError) toast.warning(`Saved — "${r.project}" is reachable, but the sync failed: ${r.syncError}`);
      else toast.success(`Saved — synced ${r.tasks} task${r.tasks === 1 ? "" : "s"} from "${r.project}".`);
      setToken(""); setProject("");
      void refresh();
    },
    onError: (e) => toast.error(e.message),
  });
  const test = trpc.settings.testAsana.useMutation({
    onSuccess: (r) => (r.ok ? toast.success(`Asana answered — the token can see "${r.project}".`) : toast.error(r.error)),
    onError: (e) => toast.error(e.message),
  });
  const sync = trpc.settings.syncAsana.useMutation({
    onSuccess: (r) => { r.ok ? toast.success(`Synced ${r.tasks} task${r.tasks === 1 ? "" : "s"} from Asana.`) : toast.error(`Sync failed: ${r.error}`); void refresh(); },
    onError: (e) => toast.error(e.message),
  });
  const clear = trpc.settings.clearAsanaToken.useMutation({
    onSuccess: () => { toast.success("Token removed from Settings."); void refresh(); },
    onError: (e) => toast.error(e.message),
  });
  const s = status.data;
  const busy = save.isPending || test.isPending || sync.isPending || clear.isPending;
  const last = s?.lastSync;

  return (
    <div className="rounded-2xl border border-border bg-card p-5 shadow-sm mb-6">
      <div className="flex items-center gap-2 mb-1">
        <span className="w-7 h-7 rounded-lg bg-primary/10 text-primary flex items-center justify-center"><ListChecks className="w-4 h-4" /></span>
        <div className="text-sm font-semibold text-foreground">Asana — Marketing board</div>
        {s?.connected && (
          <span className="ml-auto inline-flex items-center gap-1 text-xs font-medium text-emerald-600 dark:text-emerald-400">
            <CheckCircle2 className="w-3.5 h-3.5" /> Connected · token ending {s.tokenTail} {s.source === "server" ? "(from the server)" : "(saved here)"}
          </span>
        )}
      </div>
      <p className="text-xs text-muted-foreground mb-4">
        Feeds the Asana tab on the Digital Marketing Report. Paste a personal access token from Asana → Settings → Apps → Developer apps
        (Personal access tokens); its owner must be on the board. It's tested before it's saved, stored encrypted and never shown again.
        The board syncs automatically every {s?.intervalMinutes ?? 10} minutes.
      </p>

      <form className="flex flex-col gap-2 max-w-xl" onSubmit={(e) => {
        e.preventDefault();
        if (!token.trim() && !project.trim()) return;
        save.mutate({ token: token.trim() || undefined, projectId: project.trim() || undefined });
      }}>
        <Input type="password" autoComplete="new-password" spellCheck={false} value={token} onChange={(e) => setToken(e.target.value)}
          placeholder={s?.connected ? "Paste a new token to replace it" : "Asana personal access token"} aria-label="Asana token" className="bg-card border-border" />
        <div className="flex flex-wrap items-center gap-2">
          <Input inputMode="numeric" spellCheck={false} value={project} onChange={(e) => setProject(e.target.value)}
            placeholder={`Board (project) id — now ${s?.projectId ?? "…"}`} aria-label="Asana project id" className="bg-card border-border max-w-xs" />
          <Button type="submit" size="sm" className="gap-1.5" disabled={(!token.trim() && !project.trim()) || busy}>
            {save.isPending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
            {s?.connected ? "Test & save" : "Connect"}
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">
          Board: <b>{s?.projectName ?? s?.projectId ?? "…"}</b>{s?.projectFromSettings && (
            <> · <button type="button" className="underline" disabled={busy} onClick={() => save.mutate({ projectId: null })}>use the default board</button></>
          )}. The id is the long number in the board's Asana link.
        </p>
      </form>

      {s?.connected && (
        <>
          <div className="flex flex-wrap items-center gap-2 mt-3">
            <Button size="sm" variant="outline" className="gap-1.5 border-border" disabled={busy} onClick={() => sync.mutate()}>
              {sync.isPending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />} Sync now
            </Button>
            <Button size="sm" variant="outline" className="border-border" disabled={busy} onClick={() => test.mutate()}>
              {test.isPending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : null} Test
            </Button>
            {s.source === "settings" && (
              <Button size="sm" variant="outline" className="gap-1.5 border-border" disabled={busy}
                onClick={() => { if (confirm(s.hasServerToken ? "Remove the token saved here? The server's ASANA_TOKEN will be used instead." : "Remove the token? The Asana tab stops syncing until a new one is saved.")) clear.mutate(); }}>
                <Trash2 className="w-3.5 h-3.5" /> Remove token
              </Button>
            )}
          </div>
          <p className="text-xs text-muted-foreground mt-3">
            {last ? (
              <>
                {last.ok
                  ? <>Last sync {formatDistanceToNow(new Date(last.at), { addSuffix: true })} ({last.trigger === "auto" ? "automatic" : "manual"}): {last.tasks} tasks.</>
                  : <span className="text-destructive">Last sync {formatDistanceToNow(new Date(last.at), { addSuffix: true })} failed: {last.error}</span>}
                {s.nextSyncAt && <> Next automatic sync {formatDistanceToNow(new Date(s.nextSyncAt), { addSuffix: true })}.</>}
              </>
            ) : "Not synced since the server last started — the first automatic sync runs within a couple of minutes."}
          </p>
        </>
      )}
    </div>
  );
}
