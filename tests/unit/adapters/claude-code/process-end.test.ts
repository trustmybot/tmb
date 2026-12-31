// A Claude Code process that ends with subagents at work, as an edit or a clear in the desktop app ends it: only SessionEnd
// tells of it, and each subagent's run ends with what the subagent's own files hold.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { HOST_CONVERSATION_VARIABLE, registerAppChats } from "../../../../src/adapters/claude-code/app-chats.ts";
import { adapter } from "../../../../src/adapters/claude-code/index.ts";
import type { Run, Store } from "../../../../src/engine/record/index.ts";
import { withRecordAt } from "../../../lib/record.ts";
import { ATTENDED, createRecord, preToolUse, project, useTempProject } from "./hook-fixture.ts";

setDefaultTimeout(30_000);
useTempProject();

const PLANNER = { kind: "agent", role: "planner", host: "claude-code" } as const;
const OLDER_THAN_ANY_RUN = "2026-01-01T00:00:00.000Z";
const DETAIL = "its host session ended while it ran";

const withStore = <T>(use: (store: Store) => T): T => withRecordAt(project, use);
const hook = (name: "session-start" | "session-end" | "subagent-stop" | "user-prompt-submit", session_id: string, input: Record<string, unknown> = {}) =>
  adapter.answerHook(name, JSON.stringify({ cwd: project, session_id, ...input }), ATTENDED);
const start = (session: string, source = "startup") => hook("session-start", session, { source });
const end = (session: string, reason?: string) => hook("session-end", session, reason === undefined ? {} : { reason });

const savedConfigFolder = process.env.CLAUDE_CONFIG_DIR;
let configFolder: string;
let task: string;
beforeEach(() => {
  configFolder = mkdtempSync(path.join(project, "claude-"));
  process.env.CLAUDE_CONFIG_DIR = configFolder;
  createRecord();
  task = newTask();
  start("a");
});
afterEach(() => {
  if (savedConfigFolder === undefined) delete process.env.CLAUDE_CONFIG_DIR;
  else process.env.CLAUDE_CONFIG_DIR = savedConfigFolder;
});

function newTask(): string {
  return withStore((store) => store.appendTask(PLANNER, { issueId: store.createIssue(PLANNER, { title: "goal" }), title: "task", spec: "{}", state: "in_progress", worktree: mkdtempSync(path.join(project, "wt-")) }));
}

function newBranch(name: string): string {
  return withStore((store) => store.createFeature(PLANNER, { name, baseBranch: "main", baseCommit: "a".repeat(40) }));
}

const createTester = () => withStore((store) => store.createRole({ kind: "human" }, { name: "tester", purpose: "Tests.", prompt: "Test." }));
const NO_WORK = "agent=tester\nlook around";

/** Starts a subagent as the planner's Agent call does, and returns its run. */
function startRun(role: string, prompt: string, session = "a"): string {
  expect(preToolUse("Agent", { subagent_type: role, prompt }, { session_id: session })).toBe("");
  return withStore((store) => store.openRuns(role).at(-1)!.id);
}

/** The subagent's own stop, as Claude Code raises it for one that ends by itself. */
const stopSubagent = (agent_id: string, agent_type: string) =>
  hook("subagent-stop", "a", { agent_id, agent_type, agent_transcript_path: path.join(subagentsFolder("a"), `agent-${agent_id}.jsonl`) });
const nameTask = (agent_id: string, session = "a", taskId = task) => preToolUse("mcp__tmb__task_brief", { id: taskId }, { session_id: session, agent_id, agent_type: "worker" });
const run = (id: string): Run => withStore((store) => store.getRun(id)!);
const agentOf = (role: string, agent: string) => withStore((store) => store.agentRun(role, "claude-code", agent)?.id ?? null);

type Files = { role?: string | null; prompt: string; outputTokens?: number; session?: string; startedAt?: string; meta?: string; endedByItselfAt?: Date; wentOnAt?: Date };
const subagentsFolder = (session: string) => path.join(configFolder, "projects", "-work", session, "subagents");

const metaFile = (id: string) => path.join(subagentsFolder("a"), `agent-${id}.meta.json`);
const markedAt = (id: string) => statSync(metaFile(id)).mtime.toISOString();

/**
 * Claude Code's files of a subagent: a line shared with others and older than it, its start prompt, and one answer with a tool call. With
 * `endedByItselfAt`, the role file carries the mark of a subagent that ended by itself, written then; with `wentOnAt`, one more line has that time.
 */
function writeSubagent(id: string, { role = "worker", prompt, outputTokens = 20, session = "a", startedAt = new Date().toISOString(), endedByItselfAt, wentOnAt, meta = JSON.stringify({ agentType: role, ...(endedByItselfAt === undefined ? {} : { finished: true }) }) }: Files): void {
  const folder = subagentsFolder(session);
  mkdirSync(folder, { recursive: true });
  const usage = { input_tokens: 100, output_tokens: outputTokens, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
  const lines = [
    { type: "attachment", timestamp: OLDER_THAN_ANY_RUN, attachment: {} },
    { type: "user", timestamp: startedAt, message: { role: "user", content: prompt } },
    { type: "assistant", timestamp: startedAt, effort: "high", message: { id: `m-${id}`, model: "claude-opus-5-5", usage, content: [{ type: "tool_use", id: `t-${id}`, name: "Bash", input: {} }] } },
    ...(wentOnAt === undefined ? [] : [{ type: "user", timestamp: wentOnAt.toISOString(), message: { role: "user", content: "go on" } }]),
  ];
  writeFileSync(path.join(folder, `agent-${id}.jsonl`), `${lines.map((line) => JSON.stringify(line)).join("\n")}\n{"type":"assis`);
  if (role === null) return;
  const file = path.join(folder, `agent-${id}.meta.json`);
  writeFileSync(file, meta);
  if (endedByItselfAt !== undefined) utimesSync(file, endedByItselfAt, endedByItselfAt);
}

type Ending = Pick<Run, "outcome" | "stopCause" | "stopDetail" | "usageSource"> & { ended: boolean; outputTokens: number | null };
/** What the end of a run left on it, its tokens as the output of its one model. */
const ending = (id: string): Ending => {
  const { endedAt, outcome, stopCause, stopDetail, usageSource, cost } = run(id);
  return { ended: endedAt !== null, outcome, stopCause, stopDetail, usageSource, outputTokens: cost?.[0]?.outputTokens ?? null };
};
const canceled = (outputTokens: number | null): Ending => ({ ended: true, outcome: "stopped", stopCause: "canceled", stopDetail: DETAIL, usageSource: outputTokens === null ? "not_measured" : "transcript", outputTokens });
const endedByItself = (outcome: "finished" | "stopped", outputTokens: number | null): Ending => ({ ...canceled(outputTokens), outcome, stopCause: null, stopDetail: null });

describe("a session end that takes the process down", () => {
  test.each([["other"], ["prompt_input_exit"], [undefined]])("with reason %p ends a worker's run with its own transcript's usage, and the task stays in progress", (reason) => {
    const id = startRun("worker", `task_id=${task}`);
    nameTask("w1");
    writeSubagent("w1", { prompt: `task_id=${task}` });
    writeFileSync(path.join(configFolder, "projects", "-work", "a.jsonl"), JSON.stringify({ type: "api-request-route", provider: "anthropic", credential: "login" }));
    end("a", reason);
    expect(ending(id)).toEqual(canceled(20));
    const { cost, model, effort, effortSource, toolCalls, provider, billing } = run(id);
    expect(cost![0]!.inputTokens).toBe(100);
    expect({ model, effort, effortSource, toolCalls, provider, billing }).toEqual({ model: "claude-opus-5-5", effort: "high", effortSource: "transcript", toolCalls: 1, provider: "anthropic", billing: "subscription" });
    expect(agentOf("worker", "w1")).toBe(id);
    expect(withStore((store) => store.getTask(task)!.state)).toBe("in_progress");
  });

  test("ends a reviewer's run that names no subagent by its role and its branch, whatever other subagents ran", () => {
    newBranch("fix/one");
    newBranch("fix/two");
    const id = startRun("reviewer", "feature=fix/one");
    writeSubagent("r1", { role: "reviewer", prompt: "feature=fix/one\nreview it" });
    writeSubagent("r2", { role: "reviewer", prompt: "feature=fix/two", outputTokens: 7 });
    writeSubagent("x1", { role: "Explore", prompt: "feature=fix/one", outputTokens: 8 });
    end("a", "other");
    expect(ending(id)).toEqual(canceled(20));
    expect(agentOf("reviewer", "r1")).toBe(id);
  });

  test("gives the run on a task the newest subagent that started after it, not the one before it", () => {
    const first = startRun("worker", `task_id=${task}`);
    writeSubagent("w1", { prompt: `task_id=${task}`, outputTokens: 5, startedAt: run(first).startedAt });
    Bun.sleepSync(5);
    const second = startRun("worker", `task_id=${task}`);
    // The first one goes on after the second's start, and names the task in its call.
    nameTask("w1");
    writeSubagent("w2", { prompt: `task_id=${task}`, outputTokens: 9 });
    end("a", "other");
    expect(ending(second)).toEqual(canceled(9));
    expect(run(first).cost).toBeNull();
  });

  test("gives each of two open runs of a created role on one task its own subagent", () => {
    createTester();
    const ids = [5, 9].map((outputTokens) => {
      const id = startRun("tester", `task_id=${task}`);
      writeSubagent(`t${outputTokens}`, { role: "tester", prompt: `task_id=${task}`, outputTokens });
      Bun.sleepSync(5);
      return id;
    });
    end("a", "other");
    expect(ids.map(ending)).toEqual([canceled(5), canceled(9)]);
  });

  test("ends a run that waits for an answer as waiting for it", () => {
    const id = startRun("worker", `task_id=${task}`);
    nameTask("w1");
    writeSubagent("w1", { prompt: `task_id=${task}` });
    withStore((store) => store.questions.ask({ kind: "agent", role: "worker", host: "claude-code" }, { runId: id, question: "Which one?" }));
    end("a", "other");
    expect(ending(id)).toEqual({ ...canceled(20), stopCause: "input_required", stopDetail: "Which one?" });
  });

  test("leaves a run that its subagent's own resume opens again and its stop ends again", () => {
    const id = startRun("worker", `task_id=${task}`);
    writeSubagent("w1", { prompt: `task_id=${task}` });
    end("a", "other");
    expect(ending(id)).toEqual(canceled(20));
    start("a", "resume");
    nameTask("w1");
    expect(ending(id)).toMatchObject({ ended: false, outcome: null, stopCause: null });
    writeSubagent("w1", { prompt: `task_id=${task}`, outputTokens: 50 });
    stopSubagent("w1", "worker");
    expect(ending(id)).toEqual({ ended: true, outcome: "stopped", stopCause: null, stopDetail: null, usageSource: "transcript", outputTokens: 50 });
  });
});

describe("a run that names no work", () => {
  beforeEach(createTester);

  test("ends with the usage of the only subagent of its role that names none either", () => {
    const id = startRun("tester", NO_WORK);
    writeSubagent("t0", { role: "tester", prompt: NO_WORK, outputTokens: 5, startedAt: OLDER_THAN_ANY_RUN });
    writeSubagent("t1", { role: "tester", prompt: NO_WORK });
    writeSubagent("t2", { role: "tester", prompt: `task_id=${task}`, outputTokens: 7 });
    writeSubagent("x1", { role: "Explore", prompt: NO_WORK, outputTokens: 8 });
    end("a", "other");
    expect(ending(id)).toEqual(canceled(20));
    expect(agentOf("tester", "t1")).toBe(id);
  });

  test("ends not measured when two subagents can be its", () => {
    const id = startRun("tester", NO_WORK);
    for (const agent of ["t1", "t2"]) writeSubagent(agent, { role: "tester", prompt: NO_WORK });
    end("a", "other");
    expect(ending(id)).toEqual(canceled(null));
  });

  test("ends not measured, as does the other such run, when the only subagent can be either's", () => {
    const ids = [startRun("tester", NO_WORK), startRun("tester", NO_WORK)];
    writeSubagent("t1", { role: "tester", prompt: NO_WORK });
    end("a", "other");
    expect(ids.map(ending)).toEqual([canceled(null), canceled(null)]);
    expect(agentOf("tester", "t1")).toBeNull();
  });
});

describe("a session end that leaves the process running", () => {
  test.each(["clear", "resume"])("with reason %s ends no subagent's run", (reason) => {
    const id = startRun("worker", `task_id=${task}`);
    nameTask("w1");
    writeSubagent("w1", { prompt: `task_id=${task}` });
    end("a", reason);
    expect(run(id).endedAt).toBeNull();
  });

  test("the process's own end under the conversation's next session then ends the run left from the earlier one", () => {
    const id = startRun("worker", `task_id=${task}`);
    writeSubagent("w1", { prompt: `task_id=${task}` });
    end("a", "clear");
    start("b", "clear");
    end("b", "other");
    expect(ending(id)).toEqual(canceled(20));
  });
});

describe("a subagent whose files were copied to the conversation's next session", () => {
  /** Writes the subagent's files to session a and a copy marked finished to session b, then ends the process under b and returns what the planner is told. */
  function endAfterCopy(id: string, original: Files, copy: Partial<Files> = {}): string {
    writeSubagent(id, original);
    end("a", "clear");
    start("b", "clear");
    writeSubagent(id, { ...original, session: "b", endedByItselfAt: new Date(), ...copy });
    end("b", "other");
    return String(hook("user-prompt-submit", "b", { prompt: "go on" }));
  }

  test("counts as one for two runs on no work, so both are stopped and told", () => {
    createTester();
    const ids = [startRun("tester", NO_WORK), startRun("tester", NO_WORK)];
    const told = endAfterCopy("t1", { role: "tester", prompt: NO_WORK, startedAt: new Date().toISOString() });
    expect(ids.map(ending)).toEqual([canceled(null), canceled(null)]);
    expect(told.split("- The tester, on work the record does not name.")).toHaveLength(3);
  });

  test("counts as killed on its task though the copy is marked finished, its usage on one run only", () => {
    createTester();
    const ids = [startRun("tester", `task_id=${task}`), startRun("tester", `task_id=${task}`)];
    endAfterCopy("t1", { role: "tester", prompt: `task_id=${task}`, startedAt: new Date().toISOString() });
    expect(ids.map(ending)).toEqual([canceled(null), canceled(20)]);
  });

  test("is read from the next session's files when it was resumed and went on there", () => {
    const id = startRun("worker", `task_id=${task}`);
    nameTask("w1");
    const copied = new Date();
    endAfterCopy("w1", { prompt: `task_id=${task}`, startedAt: copied.toISOString(), endedByItselfAt: copied }, { endedByItselfAt: copied, outputTokens: 50, wentOnAt: new Date(copied.getTime() + 1_001) });
    expect(ending(id)).toEqual(canceled(50));
  });
});

describe("a run that did not end with the process stays open:", () => {
  test("one of a later session of the conversation", () => {
    end("a", "clear");
    start("b", "clear");
    const id = startRun("worker", `task_id=${task}`, "b");
    writeSubagent("w1", { prompt: `task_id=${task}`, session: "b" });
    end("a", "other");
    expect(run(id).endedAt).toBeNull();
    end("b", "other");
    expect(run(id).endedAt).not.toBeNull();
  });

  test("one of another conversation, and one of another host", () => {
    start("c");
    const elsewhere = startRun("worker", `task_id=${task}`, "c");
    const onCodex = withStore((store) => {
      const session = store.openSession({ host: "codex", hostSessionId: "a", role: "planner" });
      return store.appendRun({ kind: "agent", role: "planner", host: "codex", session }, { role: "reviewer" });
    });
    end("a", "other");
    expect([elsewhere, onCodex].map((id) => run(id).endedAt)).toEqual([null, null]);
  });

  test("one a session claimed as its own, which its own end ends with no cause of the process", () => {
    newBranch("fix/one");
    const claimed = withStore((store) => {
      const session = store.openSession({ host: "claude-code", hostSessionId: "own", role: "reviewer" });
      const id = store.appendRun({ kind: "agent", role: "reviewer", host: "claude-code", session }, { role: "reviewer" });
      store.bindRunAgent({ kind: "agent", role: "reviewer", host: "claude-code", session }, id, "own");
      return id;
    });
    end("a", "other");
    expect(run(claimed).endedAt).toBeNull();
    end("own", "other");
    expect(ending(claimed)).toEqual({ ended: true, outcome: "stopped", stopCause: null, stopDetail: null, usageSource: "not_measured", outputTokens: null });
  });
});

describe("a run whose subagent cannot be told or read ends with its usage not measured:", () => {
  test("no folder of Claude Code's", () => {
    const id = startRun("worker", `task_id=${task}`);
    rmSync(configFolder, { recursive: true });
    expect(end("a", "other")).toBe("");
    expect(ending(id)).toEqual(canceled(null));
  });

  test("the subagent it names left no transcript, and another one on its task did", () => {
    const id = startRun("worker", `task_id=${task}`);
    nameTask("w1");
    writeSubagent("w2", { prompt: `task_id=${task}` });
    end("a", "other");
    expect(ending(id)).toEqual(canceled(null));
    expect(agentOf("worker", "w1")).toBe(id);
    expect(agentOf("worker", "w2")).toBeNull();
  });

  test.each([
    ["no role file", { role: null }],
    ["a damaged role file", { meta: "{" }],
    ["a role file of another shape", { meta: "[1]" }],
    ["another task in its prompt", { prompt: "task_id=01MB5RKNBCGV9GDHDTEB287TY6" }],
    ["no task in its prompt", { prompt: "go on" }],
    ["no time on its prompt", { startedAt: "soon" }],
    ["a start before the run's", { startedAt: OLDER_THAN_ANY_RUN }],
  ] as [string, Partial<Files>][])("the only subagent has %s", (_, files) => {
    const id = startRun("worker", `task_id=${task}`);
    writeSubagent("w1", { prompt: `task_id=${task}`, ...files });
    expect(end("a", "other")).toBe("");
    expect(ending(id)).toEqual(canceled(null));
    expect(agentOf("worker", "w1")).toBeNull();
  });

  test("the only subagent on its branch is one another run names", () => {
    newBranch("fix/one");
    const other = startRun("reviewer", "review it");
    const id = startRun("reviewer", "feature=fix/one");
    writeSubagent("r1", { role: "reviewer", prompt: "feature=fix/one" });
    withStore((store) => store.endRun({ ...PLANNER, role: "reviewer" }, other, { outcome: "stopped", hostAgentId: "r1" }));
    end("a", "other");
    expect(ending(id)).toEqual(canceled(null));
  });

  test("a run that names its subagent needs no role file", () => {
    const id = startRun("worker", `task_id=${task}`);
    nameTask("w1");
    writeSubagent("w1", { prompt: `task_id=${task}`, role: null });
    end("a", "other");
    expect(ending(id)).toEqual(canceled(20));
  });
});

describe("the next prompt after an edit that took the process down", () => {
  const prompt = (session: string) => hook("user-prompt-submit", session, { prompt: "go on" });
  const TOLD = "## Work of yours that stopped";
  const CHAT = "local_1";
  /** The desktop app's file of the chat, which lists these sessions, the last its current one. */
  function listAsOneChat(...sessions: string[]): void {
    const folder = path.join(project, "chats", "account", "org");
    mkdirSync(folder, { recursive: true });
    writeFileSync(path.join(folder, `${CHAT}.json`), JSON.stringify({ sessionId: CHAT, cliSessionId: sessions.at(-1), priorCliSessionIds: sessions.slice(0, -1) }));
    registerAppChats({ [HOST_CONVERSATION_VARIABLE]: CHAT }, () => path.join(project, "chats"));
  }
  afterEach(() => registerAppChats());

  test.each([
    ["starts before the old session's end is handled", ["start", "end"]],
    ["starts after it", ["end", "start"]],
  ] as const)("names the stopped worker and reviewer once, when the next session %s", (_, order) => {
    newBranch("fix/one");
    startRun("worker", `task_id=${task}`);
    startRun("reviewer", "feature=fix/one");
    writeSubagent("w1", { prompt: `task_id=${task}` });
    listAsOneChat("a", "b");
    for (const step of order) step === "end" ? end("a", "other") : start("b");
    const told = prompt("b");
    expect(told).toContain(TOLD);
    expect(told).toContain(`The worker on task ${task} \\"task\\". The task's worktree keeps what was not committed.`);
    expect(told).toContain('The reviewer on feature branch \\"fix/one\\".');
    expect(prompt("b")).not.toContain(TOLD);
  });

  /** Ends the process, starts the next session of the chat, and returns what its first prompt is told. */
  function toldAfterKill(): ReturnType<typeof prompt> {
    listAsOneChat("a", "b");
    end("a", "other");
    start("b");
    return prompt("b");
  }

  test("names a created role's agent on no task that was killed", () => {
    createTester();
    const id = startRun("tester", NO_WORK);
    writeSubagent("t1", { role: "tester", prompt: NO_WORK });
    expect(toldAfterKill()).toContain("- The tester, on work the record does not name.");
    expect(ending(id)).toEqual(canceled(20));
  });

  test("says nothing of one that ended by its own stop before", () => {
    createTester();
    const id = startRun("tester", NO_WORK);
    writeSubagent("t1", { role: "tester", prompt: NO_WORK });
    stopSubagent("t1", "tester");
    expect(toldAfterKill()).not.toContain(TOLD);
    expect(ending(id)).toEqual(endedByItself("finished", 20));
  });

  const namedTesters = (told: ReturnType<typeof prompt>) => String(told).split("- The tester, on work the record does not name.").length - 1;

  describe("of agents of a created role on no task whose runs are both open", () => {
    let ids: string[];
    beforeEach(() => {
      createTester();
      ids = [startRun("tester", NO_WORK), startRun("tester", NO_WORK)];
    });
    const write = (id: string, outputTokens: number, isKilled = false) => {
      Bun.sleepSync(5);
      const now = new Date();
      writeSubagent(id, { role: "tester", prompt: NO_WORK, outputTokens, startedAt: now.toISOString(), ...(isKilled ? {} : { endedByItselfAt: now }) });
    };

    test("says nothing when both ended by themselves, each finished then with its own usage", () => {
      write("t1", 5);
      write("t2", 9);
      for (const agent of ["t1", "t2"]) stopSubagent(agent, "tester");
      expect(ids.map((id) => run(id).endedAt)).toEqual([null, null]);
      expect(toldAfterKill()).not.toContain(TOLD);
      expect(ids.map(ending)).toEqual([endedByItself("finished", 5), endedByItself("finished", 9)]);
      expect(ids.map((id) => run(id).endedAt)).toEqual(["t1", "t2"].map(markedAt));
      expect(["t1", "t2"].map((agent) => agentOf("tester", agent))).toEqual(ids);
    });

    test.each([[0], [1]])("names only the killed one, number %d", (killed) => {
      write("t1", 5, killed === 0);
      write("t2", 9, killed === 1);
      expect(namedTesters(toldAfterKill())).toBe(1);
      expect(ids.map(ending)).toEqual([5, 9].map((tokens, index) => (index === killed ? canceled(tokens) : endedByItself("finished", tokens))));
    });

    test("names both, and measures none, when fewer subagents than runs all ended by themselves", () => {
      write("t1", 5);
      expect(namedTesters(toldAfterKill())).toBe(2);
      expect(ids.map(ending)).toEqual([canceled(null), canceled(null)]);
    });

    test("takes the runs that fewer subagents started after as killed, and an earlier one as finished", () => {
      for (const agent of ["t1", "t2", "t3"]) write(agent, 5);
      Bun.sleepSync(5);
      const later = [startRun("tester", NO_WORK), startRun("tester", NO_WORK)];
      write("t4", 5);
      write("t5", 5);
      const last = startRun("tester", NO_WORK);
      end("a", "other");
      expect([...ids, ...later, last].map(ending)).toEqual([endedByItself("finished", null), endedByItself("finished", null), canceled(null), canceled(null), canceled(null)]);
    });

    test("names only the one that went on after its mark and was killed, though its run never ended in between", () => {
      write("t1", 5);
      Bun.sleepSync(5);
      const resumed = new Date();
      writeSubagent("t2", { role: "tester", prompt: NO_WORK, outputTokens: 9, endedByItselfAt: resumed, wentOnAt: new Date(resumed.getTime() + 1_001) });
      expect(namedTesters(toldAfterKill())).toBe(1);
      expect(ids.map(ending)).toEqual([endedByItself("finished", 5), canceled(9)]);
    });

    test("names both when both went on after their marks and were killed", () => {
      for (const [index, agent] of ["t1", "t2"].entries()) {
        Bun.sleepSync(5);
        const marked = new Date();
        writeSubagent(agent, { role: "tester", prompt: NO_WORK, outputTokens: 5 + index, endedByItselfAt: marked, wentOnAt: new Date(marked.getTime() + 60_000) });
      }
      expect(namedTesters(toldAfterKill())).toBe(2);
      expect(ids.map(ending)).toEqual([canceled(5), canceled(6)]);
    });

    test("says nothing, and measures none, when more subagents than runs all ended by themselves", () => {
      for (const agent of ["t1", "t2", "t3"]) write(agent, 5);
      expect(toldAfterKill()).not.toContain(TOLD);
      expect(ids.map(ending)).toEqual([endedByItself("finished", null), endedByItself("finished", null)]);
    });

    test("names both, and measures none, when one of more subagents than runs was killed", () => {
      for (const agent of ["t1", "t2", "t3"]) write(agent, 5, agent === "t2");
      expect(namedTesters(toldAfterKill())).toBe(2);
      expect(ids.map(ending)).toEqual([canceled(null), canceled(null)]);
    });

    test("names both when no subagent left files", () => {
      expect(toldAfterKill()).toContain(TOLD);
      expect(ids.map(ending)).toEqual([canceled(null), canceled(null)]);
    });

    test("pairs no run with a subagent that started before it, and takes a run none started after as killed", () => {
      for (const [index, agent] of ["t1", "t2", "t3"].entries()) write(agent, 5 + index);
      Bun.sleepSync(5);
      const later = startRun("tester", NO_WORK);
      end("a", "other");
      expect([...ids, later].map(ending)).toEqual([endedByItself("finished", null), endedByItself("finished", null), canceled(null)]);
    });
  });

  test("says nothing of a worker that had ended by itself, whose task is still in progress", () => {
    const id = startRun("worker", `task_id=${task}`);
    nameTask("w1");
    writeSubagent("w1", { prompt: `task_id=${task}`, endedByItselfAt: new Date() });
    expect(toldAfterKill()).not.toContain(TOLD);
    expect(ending(id)).toEqual(endedByItself("stopped", 20));
    expect(withStore((store) => store.getTask(task)!.state)).toBe("in_progress");
  });

  test.each([
    ["before its mark", -1],
    ["at the end of the second after it", 1_000],
  ])("says nothing of a worker whose last line was written %s", (_, afterMark) => {
    const id = startRun("worker", `task_id=${task}`);
    nameTask("w1");
    const marked = new Date();
    writeSubagent("w1", { prompt: `task_id=${task}`, endedByItselfAt: marked, wentOnAt: new Date(marked.getTime() + afterMark) });
    expect(toldAfterKill()).not.toContain(TOLD);
    expect(ending(id)).toEqual(endedByItself("stopped", 20));
  });

  test("names a worker that went on after its mark and was killed, though its run never ended in between", () => {
    const id = startRun("worker", `task_id=${task}`);
    nameTask("w1");
    const marked = new Date();
    writeSubagent("w1", { prompt: `task_id=${task}`, endedByItselfAt: marked, wentOnAt: new Date(marked.getTime() + 1_001) });
    expect(toldAfterKill()).toContain(TOLD);
    expect(ending(id)).toEqual(canceled(20));
  });

  test("says nothing of a created role's agent that had ended by itself, whose task is still in progress", () => {
    createTester();
    const id = startRun("tester", `task_id=${task}`);
    writeSubagent("t1", { role: "tester", prompt: `task_id=${task}`, endedByItselfAt: new Date() });
    expect(toldAfterKill()).not.toContain(TOLD);
    expect(ending(id)).toEqual(endedByItself("stopped", 20));
  });

  test("says nothing of a reviewer that names no work and had ended by itself", () => {
    const id = startRun("reviewer", "review it");
    writeSubagent("r1", { role: "reviewer", prompt: "review it", endedByItselfAt: new Date() });
    expect(toldAfterKill()).not.toContain(TOLD);
    expect(ending(id)).toEqual(endedByItself("stopped", 20));
  });

  test("says nothing of a worker that had ended by itself after a question, whose run waits for the answer", () => {
    const id = startRun("worker", `task_id=${task}`);
    nameTask("w1");
    writeSubagent("w1", { prompt: `task_id=${task}`, endedByItselfAt: new Date() });
    withStore((store) => store.questions.ask({ kind: "agent", role: "worker", host: "claude-code" }, { runId: id, question: "Which one?" }));
    expect(toldAfterKill()).not.toContain(TOLD);
    expect(ending(id)).toEqual({ ...endedByItself("stopped", 20), stopCause: "input_required", stopDetail: "Which one?" });
  });

  test("says nothing of a reviewer that had ended by itself with no verdict", () => {
    newBranch("fix/one");
    const id = startRun("reviewer", "feature=fix/one");
    writeSubagent("r1", { role: "reviewer", prompt: "feature=fix/one", endedByItselfAt: new Date() });
    expect(toldAfterKill()).not.toContain(TOLD);
    expect(ending(id)).toEqual(endedByItself("stopped", 20));
  });

  test.each([
    ["no role file", { role: null }],
    ["a damaged role file", { meta: "{" }],
    ["a role file with no mark", {}],
    ["a mark that is not true", { meta: JSON.stringify({ agentType: "worker", finished: "true" }) }],
  ] as [string, Partial<Files>][])("names a worker with %s, as one that was killed", (_, files) => {
    const id = startRun("worker", `task_id=${task}`);
    nameTask("w1");
    writeSubagent("w1", { prompt: `task_id=${task}`, ...files });
    expect(toldAfterKill()).toContain(TOLD);
    expect(ending(id)).toEqual(canceled(20));
  });

  describe("after a reviewer gave a verdict and was resumed for a later round,", () => {
    let id: string;
    let branch: string;
    const giveVerdict = () => withStore((store) => store.appendReview({ kind: "agent", role: "reviewer", host: "claude-code" }, { featureId: branch, commitSha: "a".repeat(40), verdict: "fail", findings: [], runId: id }));
    beforeEach(() => {
      branch = newBranch("fix/one");
      id = startRun("reviewer", "feature=fix/one");
      writeSubagent("r1", { role: "reviewer", prompt: "feature=fix/one" });
      giveVerdict();
      stopSubagent("r1", "reviewer");
      expect(run(id).outcome).toBe("finished");
      Bun.sleepSync(5);
      preToolUse("mcp__tmb__feature_brief", { feature: "fix/one" }, { session_id: "a", agent_id: "r1", agent_type: "reviewer" });
      expect(run(id).endedAt).toBeNull();
    });

    test("names the review when it was killed in that round", () => {
      expect(toldAfterKill()).toContain('- The reviewer on feature branch \\"fix/one\\".');
      expect(ending(id)).toEqual(canceled(20));
    });

    test("names the review when its mark is from before it was resumed", () => {
      writeSubagent("r1", { role: "reviewer", prompt: "feature=fix/one", endedByItselfAt: new Date(Date.parse(withStore((store) => store.runOpenSince(run(id)))) - 2) });
      expect(toldAfterKill()).toContain('- The reviewer on feature branch \\"fix/one\\".');
      expect(ending(id)).toEqual(canceled(20));
    });

    test("says nothing when it ended by itself in that round, as its own stop would have ended it", () => {
      writeSubagent("r1", { role: "reviewer", prompt: "feature=fix/one", endedByItselfAt: new Date() });
      expect(toldAfterKill()).not.toContain(TOLD);
      expect(ending(id)).toEqual(endedByItself("finished", 20));
    });

    test("says nothing when it was killed after that round's verdict", () => {
      giveVerdict();
      expect(toldAfterKill()).not.toContain(TOLD);
      expect(ending(id)).toEqual(endedByItself("finished", 20));
    });
  });
});
