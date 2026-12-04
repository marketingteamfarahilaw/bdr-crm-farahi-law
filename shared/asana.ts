/**
 * The Asana Marketing board as the Digital Marketing Report's "Asana" tab
 * shows it. Shared so the server shapes tasks and the client reads them with
 * the same type; shapeTask is pure so it can be tested without Asana.
 */

export type AsanaTask = {
  gid: string;
  name: string;
  completed: boolean;
  /** ISO timestamp, or "" while open. */
  completedAt: string;
  /** YYYY-MM-DD, or "" with no due date. */
  due: string;
  start: string;
  assignee: string;
  /** The task's column on this board ("" if it has none). */
  section: string;
  url: string;
  modifiedAt: string;
  /** The first 300 characters of the description: enough to tell tasks apart. */
  notes: string;
};

/** What Asana's /projects/{gid}/tasks returns for the fields we ask for. */
export type AsanaApiTask = {
  gid?: string;
  name?: string | null;
  completed?: boolean | null;
  completed_at?: string | null;
  due_on?: string | null;
  due_at?: string | null;
  start_on?: string | null;
  assignee?: { name?: string | null } | null;
  memberships?: { project?: { gid?: string } | null; section?: { name?: string | null } | null }[] | null;
  permalink_url?: string | null;
  notes?: string | null;
  modified_at?: string | null;
};

export const ASANA_TASK_FIELDS = [
  "name", "completed", "completed_at", "due_on", "due_at", "start_on", "assignee.name",
  "memberships.section.name", "memberships.project.gid", "permalink_url", "notes", "modified_at",
].join(",");

export function shapeTask(t: AsanaApiTask, projectGid: string): AsanaTask {
  // A task can sit on several boards; its column is the one on this board.
  const m = (t.memberships ?? []).find((x) => x?.project?.gid === projectGid);
  return {
    gid: t.gid ?? "",
    name: t.name?.trim() || "(untitled)",
    completed: !!t.completed,
    completedAt: t.completed_at ?? "",
    due: t.due_on || (t.due_at ?? "").slice(0, 10),
    start: t.start_on ?? "",
    assignee: t.assignee?.name ?? "",
    section: m?.section?.name ?? "",
    url: t.permalink_url ?? "",
    modifiedAt: t.modified_at ?? "",
    notes: (t.notes ?? "").slice(0, 300),
  };
}

/** Due date first (none last), then name — the board's natural reading order. */
export function sortTasks(rows: AsanaTask[]): AsanaTask[] {
  return [...rows].sort((a, b) => (a.due || "9999-99-99").localeCompare(b.due || "9999-99-99") || a.name.localeCompare(b.name));
}

/** Open and due before `today` (a Pacific YYYY-MM-DD). */
export const isOverdue = (t: AsanaTask, today: string) => !t.completed && !!t.due && t.due < today;

/**
 * The people the Asana tab tracks: the active marketing team, as named by the
 * team's lead. Asana spells some names differently, so each lists the spellings
 * that count as them. Edit this list when someone joins or leaves.
 */
export const TRACKED_PEOPLE: { name: string; aliases: string[] }[] = [
  { name: "Cyber Bayasbas", aliases: ["Cyber Biasbas"] },
  { name: "Faye Ringor", aliases: [] },
  { name: "Mario Alaniz", aliases: [] },
  { name: "Perla Reyes", aliases: [] },
  { name: "Christina Gonzales", aliases: [] },
  { name: "Rodrigo Villasana", aliases: [] },
  { name: "Nina Sioson", aliases: [] },
  { name: "Rupert Musni", aliases: [] },
];

const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");
const TRACKED_BY_NAME = new Map(TRACKED_PEOPLE.flatMap((p) => [p.name, ...p.aliases].map((n) => [norm(n), p.name] as const)));

/** The tracked person an Asana assignee is, by name or alias, or null if not tracked. */
export const trackedPerson = (assignee: string): string | null => (assignee ? TRACKED_BY_NAME.get(norm(assignee)) ?? null : null);
