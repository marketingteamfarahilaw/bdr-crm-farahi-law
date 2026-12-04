/**
 * The firm's Asana Marketing board, read-only, for the Digital Marketing
 * Report's "Asana" tab. Moved here from jfbot's Marketing page.
 *
 * ASANA_TOKEN (a personal access token) lives in the server's .env;
 * ASANA_MARKETING_PROJECT_ID picks the board and defaults to Marketing. The
 * board is kept in memory for a few minutes so opening the tab doesn't call
 * Asana every time; the tab's Refresh button asks for a fresh copy. Nothing is
 * stored and nothing is written to Asana.
 */
import { ASANA_TASK_FIELDS, shapeTask, sortTasks, type AsanaApiTask, type AsanaTask } from "@shared/asana";

const API = "https://app.asana.com/api/1.0";
const DEFAULT_PROJECT = "1204272828485240"; // "Marketing"
const FRESH_FOR_MS = 5 * 60 * 1000;
// Completed tasks older than this aren't fetched: the tab is about current work.
const DONE_WITHIN_DAYS = 30;

const token = () => process.env.ASANA_TOKEN?.trim() || "";
const projectGid = () => process.env.ASANA_MARKETING_PROJECT_ID?.trim() || DEFAULT_PROJECT;

async function get<T>(path: string, params: Record<string, string>): Promise<T> {
  const url = `${API}${path}?${new URLSearchParams(params)}`;
  const r = await fetch(url, { headers: { Authorization: `Bearer ${token()}`, Accept: "application/json" }, signal: AbortSignal.timeout(20_000) });
  if (r.status === 401) throw new Error("Asana rejected the token (401). Check ASANA_TOKEN in the server's .env.");
  if (r.status === 403 || r.status === 404) throw new Error(`The Asana token can't see the Marketing board (${r.status}).`);
  if (r.status === 429) throw new Error("Asana is rate-limiting us; try again in a minute.");
  if (!r.ok) throw new Error(`Asana answered ${r.status}.`);
  return (await r.json()) as T;
}

type Cached = { at: number; project: { gid: string; name: string; url: string }; tasks: AsanaTask[] };
let cache: Cached | null = null;
let loading: Promise<Cached> | null = null;

async function load(): Promise<Cached> {
  const gid = projectGid();
  const p = await get<{ data: { name?: string; permalink_url?: string } }>(`/projects/${gid}`, { opt_fields: "name,permalink_url" });
  const since = new Date(Date.now() - DONE_WITHIN_DAYS * 86_400_000).toISOString();
  const raw: AsanaApiTask[] = [];
  let offset: string | undefined;
  // 100 a page; 50 pages is far more than the board holds, and stops a runaway loop.
  for (let i = 0; i < 50; i++) {
    const j = await get<{ data?: AsanaApiTask[]; next_page?: { offset?: string } | null }>(`/projects/${gid}/tasks`, {
      opt_fields: ASANA_TASK_FIELDS, limit: "100", completed_since: since, ...(offset ? { offset } : {}),
    });
    raw.push(...(j.data ?? []));
    offset = j.next_page?.offset;
    if (!offset) break;
  }
  return {
    at: Date.now(),
    project: { gid, name: p.data.name || "Marketing", url: p.data.permalink_url || `https://app.asana.com/0/${gid}` },
    tasks: sortTasks(raw.map((t) => shapeTask(t, gid))),
  };
}

export async function getAsanaBoard(opts: { fresh: boolean }) {
  if (!token()) {
    return { configured: false as const, project: null, fetchedAt: null, doneWithinDays: DONE_WITHIN_DAYS, tasks: [] as AsanaTask[] };
  }
  if (opts.fresh || !cache || Date.now() - cache.at > FRESH_FOR_MS) {
    // One fetch at a time, however many people open the tab at once.
    loading ??= load().finally(() => { loading = null; });
    cache = await loading;
  }
  const c: Cached = cache;
  return { configured: true as const, project: c.project, fetchedAt: new Date(c.at).toISOString(), doneWithinDays: DONE_WITHIN_DAYS, tasks: c.tasks };
}
