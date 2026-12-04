/**
 * The Digital Marketing Report's "Asana" tab: the firm's Asana Marketing
 * board, read-only, via server/asana.ts. Open tasks plus those completed in
 * the last few weeks; every task links back to Asana, where it's edited.
 *
 * It follows the active marketing team (TRACKED_PEOPLE in shared/asana.ts) by
 * default: a row per person, and the task list narrowed to them. "Everyone"
 * shows the whole board.
 */
import { useState } from "react";
import { ExternalLink, Loader2, RefreshCw } from "lucide-react";
import { formatDistanceToNow } from "date-fns";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { pacificToday } from "@/lib/pacificPeriods";
import { TRACKED_PEOPLE, isOverdue, trackedPerson, type AsanaTask } from "@shared/asana";
import { fmt } from "../SignupsDashboard";
import { LoadError } from "../signups/LoadError";

type Show = "open" | "done" | "all";
type Scope = "team" | "everyone";
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** A due date (YYYY-MM-DD) as "Nov 2". It is a calendar day: no time-zone shift. */
const dayLabel = (d: string) => `${MONTHS[Number(d.slice(5, 7)) - 1]} ${Number(d.slice(8, 10))}`;
const NO_SECTION = "(no section)";
/** Who a task is for, under the tracked person's own name when it's one of them. */
const personOf = (t: AsanaTask) => trackedPerson(t.assignee) ?? (t.assignee || "Unassigned");
const LATE = { color: "var(--destructive, #c0392b)", fontWeight: 600 } as const;

export function AsanaTab() {
  const utils = trpc.useUtils();
  const q = trpc.marketing.asanaBoard.useQuery({ fresh: false }, { staleTime: 60_000 });
  const [show, setShow] = useState<Show>("open");
  const [scope, setScope] = useState<Scope>("team");
  const [who, setWho] = useState("");
  const [search, setSearch] = useState("");

  const sync = trpc.marketing.asanaSync.useMutation({
    onSuccess: async (r) => {
      if (r.ok) toast.success(`Synced with Asana — ${r.tasks} task${r.tasks === 1 ? "" : "s"}.`);
      else toast.error(`Asana sync failed: ${r.error}`);
      await utils.marketing.asanaBoard.invalidate();
    },
    onError: (e) => toast.error(e.message),
  });

  if (q.isError) return <LoadError what="the Asana Marketing board" message={q.error.message} onRetry={() => q.refetch()} />;
  if (!q.data) return <div className="sr-skel" style={{ height: 320 }} />;
  const d = q.data;

  if (!d.configured) {
    return (
      <div className="sr-panel">
        <div className="sr-panel-h"><div className="sr-ttl"><h2>Asana — Marketing board</h2></div></div>
        <p className="sr-nil">Asana isn't connected yet. A super admin can add the token in Settings → Asana.</p>
      </div>
    );
  }

  const today = pacificToday();
  const weekOut = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
  const dueSoon = (t: AsanaTask) => !t.completed && !!t.due && t.due >= today && t.due <= weekOut;

  const inScope = scope === "team" ? d.tasks.filter((t) => trackedPerson(t.assignee)) : d.tasks;
  const open = inScope.filter((t) => !t.completed);
  const overdue = open.filter((t) => isOverdue(t, today));

  // One row per tracked person, zeros included: someone with nothing on the board is worth seeing too.
  const team = TRACKED_PEOPLE.map(({ name }) => {
    const mine = d.tasks.filter((t) => trackedPerson(t.assignee) === name);
    const mineOpen = mine.filter((t) => !t.completed);
    const next = mineOpen.filter((t) => t.due).sort((a, b) => a.due.localeCompare(b.due))[0] ?? null;
    const lastDone = mine.filter((t) => t.completedAt).sort((a, b) => b.completedAt.localeCompare(a.completedAt))[0] ?? null;
    return {
      name, open: mineOpen.length, overdue: mineOpen.filter((t) => isOverdue(t, today)).length,
      soon: mineOpen.filter(dueSoon).length, done: mine.length - mineOpen.length, next, lastDone,
    };
  });

  const people = scope === "team"
    ? TRACKED_PEOPLE.map((p) => p.name)
    : Array.from(new Set(d.tasks.map(personOf))).sort();
  const k = search.trim().toLowerCase();
  const rows = inScope.filter((t) =>
    (show === "all" || (show === "done") === t.completed) &&
    (!who || personOf(t) === who) &&
    (!k || [t.name, t.assignee, t.section, t.notes].some((v) => v.toLowerCase().includes(k))));

  // Grouped by the board's sections, in the order they first appear (the board's own order).
  const sections = new Map<string, AsanaTask[]>();
  for (const t of rows) {
    const s = t.section || NO_SECTION;
    sections.set(s, [...(sections.get(s) ?? []), t]);
  }

  const pickScope = (s: Scope) => { setScope(s); if (s === "team" && who && !TRACKED_PEOPLE.some((p) => p.name === who)) setWho(""); };

  return (
    <>
      <div className="sr-panel">
        <div className="sr-panel-h" style={{ flexWrap: "wrap" }}>
          <div className="sr-ttl"><h2>Asana — {d.project?.name}</h2><span className="sr-count">{fmt(open.length)} open</span></div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            <div className="sr-seg" role="group" aria-label="Whose tasks">
              <button className={scope === "team" ? "on" : ""} onClick={() => pickScope("team")}>Tracked team ({TRACKED_PEOPLE.length})</button>
              <button className={scope === "everyone" ? "on" : ""} onClick={() => pickScope("everyone")}>Everyone</button>
            </div>
            {d.project?.url && <a className="sr-btn2" href={d.project.url} target="_blank" rel="noreferrer"><ExternalLink /> Open in Asana</a>}
            <button className="sr-btn2" onClick={() => sync.mutate()} disabled={sync.isPending}>{sync.isPending ? <Loader2 className="sr-spin" /> : <RefreshCw />} Sync now</button>
          </div>
        </div>
        <p className="sr-sub">
          Synced from Asana {d.fetchedAt ? formatDistanceToNow(new Date(d.fetchedAt), { addSuffix: true }) : "just now"}, automatically every {d.intervalMinutes} minutes
          {d.nextSyncAt && <> (next {formatDistanceToNow(new Date(d.nextSyncAt), { addSuffix: true })})</>}. Open tasks and those
          completed in the last {d.doneWithinDays} days{scope === "team" ? ", for the tracked team only" : ", everyone on the board"}. Read-only here — edit tasks in Asana.
        </p>
        {d.lastSync && !d.lastSync.ok && (
          <p className="sr-sub" style={{ color: "var(--destructive, #c0392b)" }}>
            The last sync, {formatDistanceToNow(new Date(d.lastSync.at), { addSuffix: true })}, failed: {d.lastSync.error} Showing the last good copy.
          </p>
        )}
        <div className="dm-kpis">
          <div className="dm-kpi hl"><b>{fmt(open.length)}</b><span>Open tasks</span></div>
          <div className="dm-kpi"><b>{fmt(overdue.length)}</b><span>Overdue</span></div>
          <div className="dm-kpi"><b>{fmt(open.filter(dueSoon).length)}</b><span>Due in the next 7 days</span></div>
          {scope === "everyone" && <div className="dm-kpi"><b>{fmt(open.filter((t) => !t.assignee).length)}</b><span>Unassigned</span></div>}
          <div className="dm-kpi"><b>{fmt(inScope.length - open.length)}</b><span>Completed ({d.doneWithinDays} days)</span></div>
        </div>
      </div>

      <div className="sr-panel">
        <div className="sr-panel-h"><div className="sr-ttl"><h2>Tracked team</h2><span className="sr-count">{fmt(TRACKED_PEOPLE.length)}</span></div></div>
        <p className="sr-sub">Each person's tasks on the board. Click a name to list only their tasks below.</p>
        <div className="sr-scroll">
          <table className="sr-t dm-t" style={{ minWidth: 900 }}>
            <thead>
              <tr>
                <th>Person</th><th className="num">Open</th><th className="num">Overdue</th><th className="num">Due in 7 days</th>
                <th className="num">Completed ({d.doneWithinDays} days)</th><th>Next due</th><th>Last completed</th>
              </tr>
            </thead>
            <tbody>
              {team.map((p) => (
                <tr key={p.name} className={who === p.name ? "on" : undefined}>
                  <td className="l">
                    <button className="dm-cell" onClick={() => { setScope("team"); setWho(who === p.name ? "" : p.name); }}><b>{p.name}</b></button>
                  </td>
                  <td className="num">{fmt(p.open)}</td>
                  <td className="num" style={p.overdue ? LATE : undefined}>{fmt(p.overdue)}</td>
                  <td className="num">{fmt(p.soon)}</td>
                  <td className="num">{fmt(p.done)}</td>
                  <td>{p.next ? <><span style={isOverdue(p.next, today) ? LATE : undefined}>{dayLabel(p.next.due)}</span> · {p.next.url ? <a href={p.next.url} target="_blank" rel="noreferrer">{p.next.name}</a> : p.next.name}</> : <span className="muted">—</span>}</td>
                  <td>{p.lastDone ? <>{dayLabel(p.lastDone.completedAt.slice(0, 10))} · {p.lastDone.name}</> : <span className="muted">—</span>}</td>
                </tr>
              ))}
              {team.every((p) => !p.open && !p.done) && <tr><td className="l muted" colSpan={7}>None of the tracked team has tasks on this board.</td></tr>}
            </tbody>
          </table>
        </div>
      </div>

      <div className="sr-panel">
        <div className="sr-panel-h" style={{ flexWrap: "wrap" }}>
          <div className="sr-ttl"><h2>Tasks{who ? ` — ${who}` : ""}</h2><span className="sr-count">{fmt(rows.length)}</span></div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            <div className="sr-seg" role="group" aria-label="Status">
              <button className={show === "open" ? "on" : ""} onClick={() => setShow("open")}>Open</button>
              <button className={show === "done" ? "on" : ""} onClick={() => setShow("done")}>Completed</button>
              <button className={show === "all" ? "on" : ""} onClick={() => setShow("all")}>All</button>
            </div>
            <select className="sr-input" value={who} onChange={(e) => setWho(e.target.value)} aria-label="Person">
              <option value="">{scope === "team" ? "Whole tracked team" : "Everyone"}</option>
              {people.map((a) => <option key={a} value={a}>{a}</option>)}
            </select>
            <input className="sr-input" placeholder="Search task, section…" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search tasks" style={{ width: 220 }} />
          </div>
        </div>
        {rows.length === 0 ? <p className="sr-nil">{inScope.length ? "No tasks match." : scope === "team" ? "The tracked team has no tasks on this board." : "The board has no tasks."}</p> : (
          <div className="sr-scroll">
            <table className="sr-t dm-t" style={{ minWidth: 760 }}>
              <thead><tr><th>Task</th><th>Assignee</th><th>Due</th><th>Status</th></tr></thead>
              {Array.from(sections.entries()).map(([section, tasks]) => (
                <tbody key={section}>
                  <tr className="foot"><td className="l" colSpan={4}>{section} <span className="muted">· {fmt(tasks.length)}</span></td></tr>
                  {tasks.map((t) => {
                    const late = isOverdue(t, today);
                    return (
                      <tr key={t.gid}>
                        <td className="l" title={t.notes || undefined}>
                          {t.url ? <a href={t.url} target="_blank" rel="noreferrer"><b>{t.name}</b></a> : <b>{t.name}</b>}
                        </td>
                        <td className="nowrap">{t.assignee ? personOf(t) : <span className="muted">Unassigned</span>}</td>
                        <td className="nowrap" style={late ? LATE : undefined}>
                          {t.due ? dayLabel(t.due) : <span className="muted">—</span>}{late && " · overdue"}
                        </td>
                        <td className="nowrap">{t.completed ? <span className="muted">Done{t.completedAt ? ` ${dayLabel(t.completedAt.slice(0, 10))}` : ""}</span> : "Open"}</td>
                      </tr>
                    );
                  })}
                </tbody>
              ))}
            </table>
          </div>
        )}
      </div>
    </>
  );
}
