import { describe, expect, it } from "vitest";
import { isOverdue, shapeTask, sortTasks, trackedPerson } from "@shared/asana";

const PID = "123";

describe("shapeTask", () => {
  it("takes the section from this board, not another", () => {
    const t = shapeTask({
      gid: "1", name: " Post GBP update ", due_at: "2026-12-05T17:00:00.000Z", assignee: { name: "Ana" },
      memberships: [{ project: { gid: "999" }, section: { name: "Other board" } }, { project: { gid: PID }, section: { name: "In progress" } }],
    }, PID);
    expect(t).toMatchObject({ gid: "1", name: "Post GBP update", due: "2026-12-05", assignee: "Ana", section: "In progress", completed: false });
  });
  it("copes with empty fields and trims long notes", () => {
    const t = shapeTask({ gid: "2", name: null, assignee: null, memberships: null, notes: "x".repeat(500) }, PID);
    expect(t).toMatchObject({ name: "(untitled)", assignee: "", section: "", due: "" });
    expect(t.notes).toHaveLength(300);
  });
});

describe("sortTasks / isOverdue", () => {
  const base = shapeTask({ gid: "x" }, PID);
  it("puts due dates first, earliest first, then the rest by name", () => {
    const rows = sortTasks([
      { ...base, gid: "a", name: "B", due: "" },
      { ...base, gid: "b", name: "A", due: "" },
      { ...base, gid: "c", name: "Z", due: "2026-12-01" },
    ]);
    expect(rows.map((r) => r.gid)).toEqual(["c", "b", "a"]);
  });
  it("is overdue only when open and due before today", () => {
    expect(isOverdue({ ...base, due: "2026-12-03" }, "2026-12-04")).toBe(true);
    expect(isOverdue({ ...base, due: "2026-12-04" }, "2026-12-04")).toBe(false);
    expect(isOverdue({ ...base, due: "2026-12-03", completed: true }, "2026-12-04")).toBe(false);
    expect(isOverdue({ ...base, due: "" }, "2026-12-04")).toBe(false);
  });
});

describe("trackedPerson", () => {
  it("matches names and Asana's spellings, ignoring case and spacing", () => {
    expect(trackedPerson("Faye Ringor")).toBe("Faye Ringor");
    expect(trackedPerson("cyber  biasbas")).toBe("Cyber Bayasbas");
    expect(trackedPerson("Someone Else")).toBeNull();
    expect(trackedPerson("")).toBeNull();
  });
});
