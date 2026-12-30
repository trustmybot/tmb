// Workflow simulation: a freeze from one session holds in a second (trustmybot/tmb#71, #64). While
// one host session runs, the Human freezes the project on a terminal. A second session, with a
// different session id, is told of the freeze at its start, its worker start is refused at the
// gate, and its task_start through the tool server is refused with nothing recorded. Once the
// Human unfreezes, a third session's start names no freeze and a worker start is allowed again.
// Scripted through the hooks, the tool server and the Human's terminal, with no model.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { openProjectStore, runningName } from "../../src/engine/index.ts";
import { usingStore } from "../lib/record.ts";
import { tmbProcesses } from "../lib/tmb-processes.ts";

setDefaultTimeout(30_000);

const { human, call, tool, setUpProject, sessionStart, startSubagent, stopSubagent, cleanup } = tmbProcesses("tmb-workflow-freeze-");
afterAll(cleanup);

const REASON = "the release is being cut, hold all merges";
const FROZEN_LINE = "The project is frozen:";

describe("a freeze from one session holds in a second", () => {
  test("the second session is told of the freeze and refused its starts; after the Human unfreezes, a third is not", () => {
    const project = setUpProject("true");

    // Session "first" runs, unfrozen, and starts the task a worker will later be sent to.
    expect(sessionStart(project, "first")).not.toContain(FROZEN_LINE);
    const issue = tool(project, "issue_create", { title: "Add dark mode" });
    tool(project, "feature_start", { name: "feat/dark-mode" });
    const task = tool(project, "task_start", { issue_id: issue.id, kind: "code", intent: "Add the dark mode toggle", files: ["src"], criteria: ["SC1: it toggles"] });
    const workerPrompt = `task_id=${task.id}\n\nCarry out the task.`;

    // The Human freezes the project on a terminal while "first" still runs.
    const froze = human(["freeze", "--reason", REASON], project);
    expect(froze).toContain("Froze the project: starting a task and closing one are refused");
    expect(froze).toContain(`${runningName()} unfreeze`);
    const freeze = usingStore(openProjectStore(project, { create: false }), (store) => store.activeFreeze());
    expect(freeze).not.toBeNull();
    const { id: freezeId, createdAt, reason, createdBy } = freeze!;
    expect(typeof freezeId).toBe("string");
    expect(freezeId).not.toBeEmpty();
    expect(reason).toBe(REASON);
    expect(createdBy.kind).toBe("human");
    expect(froze).not.toContain(freezeId);

    // Session "second" starts: its context names the freeze, who made it and why.
    const second = sessionStart(project, "second");
    const line = second.split("\n").find((text) => text.startsWith(FROZEN_LINE));
    expect(line).toBeDefined();
    expect(line).toContain("the user froze it");
    expect(line).toContain(`because: ${REASON}`);
    expect(line).toContain(`${runningName()} unfreeze`);
    expect(line).not.toContain(freezeId);

    // Its worker start is refused at the gate, naming the freeze.
    const refusal = startSubagent(project, "worker", workerPrompt, "second");
    expect(refusal).not.toBeNull();
    expect(refusal).toContain("the project is frozen, so a worker's start is refused and nothing was done");
    expect(refusal).toContain(`the user froze it at ${createdAt}, because: ${REASON}`);
    expect(refusal).toContain(`${runningName()} unfreeze`);
    expect(refusal).not.toContain(freezeId);

    // A tool call that changes work is refused too, and nothing is recorded.
    const before = tool(project, "task_list", {}).map((open: any) => open.id);
    const refused = call(project, "task_start", { issue_id: issue.id, kind: "code", intent: "Another task", files: ["src"], criteria: ["SC1: it works"] });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain("the project is frozen, so task_start is refused and nothing was done");
    expect(refused.text).toContain(`the user froze it at ${createdAt}, because: ${REASON}`);
    expect(refused.text).toContain(`${runningName()} unfreeze`);
    expect(refused.text).not.toContain(freezeId);
    expect(tool(project, "task_list", {}).map((open: any) => open.id)).toEqual(before);

    // The Human lifts the freeze: a third session is told of none, and its worker start is allowed.
    const lifted = human(["unfreeze"], project);
    expect(lifted).toContain("Lifted the project freeze. Work may go on.");
    expect(lifted).not.toContain(freezeId);
    usingStore(openProjectStore(project, { create: false }), (store) => {
      expect(store.activeFreeze()).toBeNull();
      expect(store.history(freezeId)).toMatchObject([
        { type: "created", actor: { kind: "human" }, data: { reason: REASON } },
        { type: "updated", actor: { kind: "human" }, data: { lifted_by: { kind: "human" }, lifted_at: expect.any(String) } },
      ]);
    });
    expect(sessionStart(project, "third")).not.toContain(FROZEN_LINE);
    expect(startSubagent(project, "worker", workerPrompt, "third")).toBeNull();
    stopSubagent(project, "worker", "third");
  });
});
