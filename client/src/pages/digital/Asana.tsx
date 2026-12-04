/**
 * The Digital Marketing Report's "Asana" tab: the firm's Asana Marketing
 * board, read-only, via server/asana.ts. Open tasks plus those completed in
 * the last few weeks; every task links back to Asana, where it's edited.
 */
import { useState } from "react";
import { ExternalLink, Loader2, RefreshCw } from "lucide-react";
import { formatDistanceToNow } from "date-fns";
import { trpc } from "@/lib/trpc";
import { pacificToday } from "@/lib/pacificPeriods";
import { isOverdue, type AsanaTask } from "@shared/asana";
import { fmt } from "../SignupsDashboard";
import { LoadError } from "../signups/LoadError";

type Show = "open" | "done" | "all";
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** A due date (YYYY-MM-DD) as "Nov 2". It is a calendar day: no time-zone shift. */
const dayLabel = (d: string) => `${MONTHS[Number(d.slice(5, 7)) - 1]} ${Number(d.slice(8, 10))}`;
const NO_SECTION = "(no section)";

export function AsanaTab() {
  const utils = trpc.useUtils();
  const q = trpc.marketing.asanaBoard.useQuery({ fresh: false }, { staleTime: 60_000 });
  const [refreshing, setRefreshing] = useState(false);
  const [show, setShow] = useState<Show>("open");
  const [who, setWho] = useState("");
  const [search, setSearch] = useState("");

  const refresh = async () => {
    setRefreshing(true);
    try {
      const fresh = await utils.marketing.asanaBoard.fetch({ fresh: true });
      utils.marketing.asanaBoard.setData({ fresh: false }, fresh);
    } finally { setRefreshing(false); }
  };

  if (q.isError) return <LoadError what="the Asana Marketing board" message={q.error.message} onRetry={() => q.refetch()} />;
  if (!q.data) return <div className="sr-skel" style={{ height: 320 }} />;
  const d = q.data;

  if (!d.configured) {
    return (
      <div className="sr-panel">
        <div className="sr-panel-h"><div className="sr-ttl"><h2>Asana — Marketing board</h2></div></div>
        <p className="sr-nil">Asana isn't connected yet: the server has no ASANA_TOKEN. Ask the CRM owner to add it.</p>
      </div>
    );
  }

  const today = pacificToday();
  const open = d.tasks.filter((t) => !t.completed);
  const overdue = open.filter((t) => isOverdue(t, today));
  const weekOut = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
  const dueThisWeek = open.filter((t) => t.due && t.due >= today && t.due <= weekOut);
  const assignees = Array.from(new Set(d.tasks.map((t) => t.assignee || "Unassigned"))).sort();

  const k = search.trim().toLowerCase();
  const rows = d.tasks.filter((t) =>
    (show === "all" || (show === "done") === t.completed) &&
    (!who || (t.assignee || "Unassigned") === who) &&
    (!k || [t.name, t.assignee, t.section, t.notes].some((v) => v.toLowerCase().includes(k))));

  // Grouped by the board's sections, in the order they first appear (the board's own order).
  const sections = new Map<string, AsanaTask[]>();
  for (const t of rows) {
    const s = t.section || NO_SECTION;
    sections.set(s, [...(sections.get(s) ?? []), t]);
  }

  return (
    <>
      <div className="sr-panel">
        <div className="sr-panel-h" style={{ flexWrap: "wrap" }}>
          <div className="sr-ttl"><h2>Asana — {d.project?.name}</h2><span className="sr-count">{fmt(open.length)} open</span></div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            {d.project?.url && <a className="sr-btn2" href={d.project.url} target="_blank" rel="noreferrer"><ExternalLink /> Open in Asana</a>}
            <button className="sr-btn2" onClick={() => void refresh()} disabled={refreshing}>{refreshing ? <Loader2 className="sr-spin" /> : <RefreshCw />} Refresh</button>
          </div>
        </div>
        <p className="sr-sub">
          Live from Asana, read {d.fetchedAt ? formatDistanceToNow(new Date(d.fetchedAt), { addSuffix: true }) : "just now"}. Open tasks and those
          completed in the last {d.doneWithinDays} days. Read-only here — edit tasks in Asana.
        </p>
        <div className="dm-kpis">
          <div className="dm-kpi hl"><b>{fmt(open.length)}</b><span>Open tasks</span></div>
          <div className="dm-kpi"><b>{fmt(overdue.length)}</b><span>Overdue</span></div>
          <div className="dm-kpi"><b>{fmt(dueThisWeek.length)}</b><span>Due in the next 7 days</span></div>
          <div className="dm-kpi"><b>{fmt(open.filter((t) => !t.assignee).length)}</b><span>Unassigned</span></div>
          <div className="dm-kpi"><b>{fmt(d.tasks.length - open.length)}</b><span>Completed ({d.doneWithinDays} days)</span></div>
        </div>
      </div>

      <div className="sr-panel">
        <div className="sr-panel-h" style={{ flexWrap: "wrap" }}>
          <div className="sr-ttl"><h2>Tasks</h2><span className="sr-count">{fmt(rows.length)}</span></div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            <div className="sr-seg" role="group" aria-label="Status">
              <button className={show === "open" ? "on" : ""} onClick={() => setShow("open")}>Open</button>
              <button className={show === "done" ? "on" : ""} onClick={() => setShow("done")}>Completed</button>
              <button className={show === "all" ? "on" : ""} onClick={() => setShow("all")}>All</button>
            </div>
            <select className="sr-input" value={who} onChange={(e) => setWho(e.target.value)} aria-label="Assignee">
              <option value="">Everyone</option>
              {assignees.map((a) => <option key={a} value={a}>{a}</option>)}
            </select>
            <input className="sr-input" placeholder="Search task, section…" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search tasks" style={{ width: 220 }} />
          </div>
        </div>
        {rows.length === 0 ? <p className="sr-nil">{d.tasks.length ? "No tasks match." : "The board has no tasks."}</p> : (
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
                        <td className="nowrap">{t.assignee || <span className="muted">Unassigned</span>}</td>
                        <td className="nowrap" style={late ? { color: "var(--destructive, #c0392b)", fontWeight: 600 } : undefined}>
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
