// The push gate's question at setup: asked once for every repo whose pre-push hook is another tool's,
// and only the user's yes to it adds tmb's line, to the hooks it named (trustmybot/tmb#1318).
import { beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { onboardAnswer, onboardQuestions, type OperationContext, settingsSet } from "../../../../src/engine/tools/handlers/index.ts";
import { pushGateOffLine, readSettings, writeSetting } from "../../../../src/engine/index.ts";
import { emptyRepo } from "../../../lib/project.ts";
import type { Shown } from "../../../lib/setup-questions.ts";
import { type CardLayout, context, HUMAN, PLANNER, project, questionUi, refusal, setUpEachTest, store } from "../../../lib/onboard-fixtures.ts";

setDefaultTimeout(30_000);
setUpEachTest();

const HUSKY = '#!/bin/sh\necho "lint: ok"\n';
const NODE = "#!/usr/bin/env node\nprocess.stdin.resume();\n";
const hookOf = (repo = ".") => path.join(project, repo, ".git", "hooks", "pre-push");
const write = (repo: string | undefined, text: string) => writeFileSync(hookOf(repo), text, { mode: 0o755 });
const read = (repo?: string) => readFileSync(hookOf(repo), "utf8");
const plain = (more: Partial<OperationContext> = {}): OperationContext => ({ ...context({ ui: false }), wiredProgram: () => "tmb-dev", ...more });
const answer = (answers: Record<string, unknown>, on = plain()) => onboardAnswer(store, PLANNER, { answers }, on);
const workspaceQuestions = async (on = plain()) => (await onboardQuestions(store, PLANNER, {}, on)).may_ask!.find(({ group }) => group === "workspace")!.questions;

describe("in a project of one repo", () => {
  beforeEach(() => write(undefined, HUSKY));

  test("is listed first in its group, with no value of tmb's and the hook's file, and is in no recommended value", async () => {
    const [first] = await workspaceQuestions();
    expect(first).toMatchObject({ id: "push_gate", sets: null });
    expect(first!.found).toEqual([expect.stringContaining(`${hookOf()} is another tool's, so the push gate is off there`)]);
    expect(JSON.stringify((await onboardQuestions(store, PLANNER, {}, plain())).recommended)).not.toContain("push");
  });

  test("a yes adds the line for the program the project is wired to and says that the gate is on; it is then not asked again", async () => {
    const result = answer({ push_gate: "yes" });
    expect(result).toEqual({ stored: ["Push gate"], unchanged: [], push_gate: [{ dir: project, on: true, said: expect.stringContaining("Added tmb's line first") }] });
    const [shebang, line, ...rest] = read().split("\n");
    expect(line).toContain("'tmb-dev' 'pre-push' '--project' '.'");
    expect([shebang, ...rest].join("\n")).toBe(HUSKY);
    expect(pushGateOffLine(project)).toBeNull();
    expect((await workspaceQuestions()).map(({ id }) => id)).not.toContain("push_gate");
    expect(answer({ push_gate: "yes" })).toMatchObject({ stored: [], unchanged: ["Push gate"], push_gate: [{ on: true }] });
  });

  test("a no changes and stores nothing, and the session start goes on saying that the gate is off", () => {
    expect(answer({ push_gate: "no" })).toEqual({ stored: [], unchanged: ["Push gate"] });
    expect(read()).toBe(HUSKY);
    expect(store.listSettingChanges()).toEqual([]);
    expect(pushGateOffLine(project)).toContain("The push gate is off");
  });

  test("an answer that is neither is refused, and the question asked again", () => {
    const { refused, next } = answer({ push_gate: "maybe", checks: ["make"] });
    expect(refused).toMatchObject([{ id: "push_gate" }]);
    expect(next).toContain('ask ["push_gate"]');
    expect(read()).toBe(HUSKY);
  });

  test("an unattended run is not asked, and its yes is refused with the whole call", async () => {
    const on = plain({ unattended: true });
    expect((await onboardQuestions(store, PLANNER, { ask: ["push_gate"] }, on)).may_ask).toEqual([]);
    expect(refusal(() => answer({ push_gate: "yes", checks: ["make"] }, on)).code).toBe("refused");
    expect(read()).toBe(HUSKY);
    expect(readSettings(store).checks).toBeNull();
  });

  test("settings_set takes no such field", () => {
    expect(refusal(() => settingsSet(store, PLANNER, { push_gate: "yes" }, plain())).code).toBe("invalid_input");
    expect(read()).toBe(HUSKY);
  });

  test("a hook that changed since it was asked is read again: one in another language, or gone, gets no line and the gate is off", () => {
    write(undefined, NODE);
    expect(answer({ push_gate: "yes" })).toMatchObject({ stored: [], unchanged: ["Push gate"], push_gate: [{ on: false, said: expect.stringContaining("is a node script") }] });
    expect(read()).toBe(NODE);
    rmSync(hookOf());
    expect(answer({ push_gate: "yes" })).toMatchObject({ stored: [], push_gate: [{ on: false, said: expect.stringContaining("is gone") }] });
  });

  test("a hook in another language is no question", async () => {
    write(undefined, NODE);
    expect((await workspaceQuestions()).map(({ id }) => id)).not.toContain("push_gate");
  });
});

describe("in a workspace", () => {
  beforeEach(() => {
    for (const repo of ["api", "web", "docs"]) emptyRepo(path.join(project, repo), "main");
    writeSetting(store, HUMAN, "repos", { api: { base_branch: "main" }, web: { base_branch: "main" }, docs: { base_branch: "main" } });
    write("api", HUSKY);
    write("web", HUSKY);
  });

  test("several hooks are one question, whose yes puts the gate on in each", async () => {
    const [first] = await workspaceQuestions();
    expect(first).toMatchObject({ id: "push_gate:api,web", sets: null });
    expect(first!.found).toEqual([expect.stringContaining(hookOf("api")), expect.stringContaining(hookOf("web"))]);
    expect(answer({ [first!.id]: "yes" }).push_gate).toMatchObject([{ dir: path.join(project, "api"), on: true }, { dir: path.join(project, "web"), on: true }]);
    expect(pushGateOffLine(project)).toBeNull();
  });

  test("a yes says for each repo whether the gate is on, where one hook takes no line", () => {
    write("web", NODE);
    expect(answer({ "push_gate:api,web": "yes" })).toMatchObject({ stored: ["Push gate"], push_gate: [{ on: true }, { on: false }] });
    expect(read("web")).toBe(NODE);
  });

  test("a yes under the question's text covers only the repos the question named", async () => {
    const on = plain({ questionUi });
    const { ask } = await onboardQuestions(store, PLANNER, { ask: ["push_gate:api,web"] }, on);
    const [text] = Object.keys((ask as Shown<CardLayout>)[0]!.show.ids);
    write("docs", HUSKY);
    expect(answer({ [text!]: "Yes, add the line" }, on).push_gate).toHaveLength(2);
    expect(read("docs")).toBe(HUSKY);
    expect(read("web")).not.toBe(HUSKY);
  });

  test("a yes that names a repo tmb no longer works in is refused, and changes no hook", () => {
    writeSetting(store, HUMAN, "repos", { api: { base_branch: "main" }, web: { exempt: true } });
    expect(refusal(() => answer({ "push_gate:api,web": "yes" })).code).toBe("invalid_input");
    expect(read("api")).toBe(HUSKY);
  });
});
