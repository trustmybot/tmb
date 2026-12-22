import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { scoreSession } from "../../prompts/scoring.ts";

setDefaultTimeout(30_000);

const use = (id: string, name: string, input: object) => ({ type: "assistant", message: { content: [{ type: "tool_use", id, name, input }] } });
const result = (id: string, is_error = false) => ({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, is_error }] } });
const stream = (...events: object[]) => events.map((event) => JSON.stringify(event)).join("\n");
const skill = use("s", "Skill", { skill: "plugin:target" });
const read = use("r", "Read", { file_path: "/x/.claude/skills/target/SKILL.md" });
const end = { type: "result", subtype: "success" };
const cutoff = { type: "result", subtype: "error_max_turns" };

describe("prompt session scoring", () => {
  test("only matching successful tool results load skills", () => {
    expect(scoreSession(stream(skill, result("other"), end)).loaded).toEqual([]);
    expect(scoreSession(stream(skill, result("s", true), read, end)).loaded).toEqual([]);
    expect(scoreSession(stream(skill, result("s"), read, result("r"), end)).loaded).toEqual(["target"]);
    expect(scoreSession(stream(read, result("r", true), end)).loaded).toEqual([]);
  });

  test("preloading requires a successful matching agent call", () => {
    const agent = use("a", "Agent", { subagent_type: "worker" });
    expect(scoreSession(stream(agent, result("a", true), end)).preloadedRoles).toEqual([]);
    expect(scoreSession(stream(agent, result("other"), end)).preloadedRoles).toEqual([]);
    expect(scoreSession(stream(agent, result("a"), end)).preloadedRoles).toEqual(["worker"]);
    expect(scoreSession(stream(use("t", "Task", { subagent_type: "worker" }), { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t" }] } }, end)).preloadedRoles).toEqual(["worker"]);
  });

  test("only expected triggering cutoffs tolerate a nonzero exit", () => {
    const failed = stream(use("x", "Read", {}), result("x", true), { type: "result", subtype: "error_during_execution" });
    expect(scoreSession(failed).completed(1, true)).toBe(false);
    expect(scoreSession(stream(skill, result("s"), end)).completed(1, false)).toBe(false);
    expect(scoreSession(stream(cutoff)).completed(1, true)).toBe(true);
    expect(scoreSession(stream(cutoff)).completed(1, false)).toBe(false);
    expect(scoreSession(stream(cutoff)).completed(-1, true)).toBe(false);
    expect(scoreSession(stream({ type: "result", subtype: "success", is_error: true })).completed(0, true)).toBe(false);
    expect(scoreSession("").completed(0, true)).toBe(false);
    expect(scoreSession(stream(end)).completed(0, false)).toBe(true);
  });
});
