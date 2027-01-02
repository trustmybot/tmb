// Claude Code's PreToolUse, PostToolUseFailure and SubagentStop hooks, translated into tmb events and answered.
import { expectRequestsAsCost, workIn } from "../../../lib/model-requests.ts";
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, setSystemTime, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Database } from "bun:sqlite";
import type { Store } from "../../../../src/engine/record/index.ts";
import { adapter } from "../../../../src/adapters/claude-code/index.ts";
import { HookTranslator } from "../../../../src/adapters/claude-code/hook.ts";
import { SettingsFile } from "../../../../src/adapters/claude-code/settings.ts";
import { routeOfTranscriptFile, sessionTranscriptFile, subagentTranscriptFile } from "../../../../src/adapters/claude-code/usage.ts";
import { useParentClimb } from "../../../lib/test-flag.ts";
import { ATTENDED, breakRecord, createRecord, gateCalls, preToolUse, project, subfolder, useTempProject } from "./hook-fixture.ts";
import { openRecord, withRecordAt } from "../../../lib/record.ts";

setDefaultTimeout(30_000);

useTempProject({ checkRequests: true });

const withStore = <T>(use: (store: Store) => T): T => withRecordAt(project, use);

describe("hook pre-tool-use", () => {
  test("translates each guarded tool into its tmb event and action, allowing with no output", () => {
    createRecord();
    // A subagent start names the role of the agent starting, and its start prompt is the action.
    const calls: [string, Record<string, unknown>, string, string, string][] = [
      ["Agent", { subagent_type: "Explore", prompt: "look around" }, "before-agent-start", "Explore", "look around"],
      ["Task", { subagent_type: "reviewer", prompt: "review it" }, "before-agent-start", "reviewer", "review it"],
      ["Agent", { prompt: "no type given" }, "before-agent-start", "general-purpose", "no type given"],
    ];
    for (const [tool, input] of calls) expect(preToolUse(tool, input)).toBe("");

    const recorded = gateCalls().map((decision) => JSON.parse(decision.event));
    expect(recorded).toEqual(calls.map(([, , type, role, action]) => ({ type, role, action })));
  });

  test("denies a worker start whose prompt names no open task, in Claude Code's form", () => {
    createRecord();
    const output = JSON.parse(preToolUse("Agent", { subagent_type: "worker", prompt: "fix the bug" }));
    expect(output.hookSpecificOutput.permissionDecision).toBe("deny");
    expect(output.hookSpecificOutput.permissionDecisionReason).toContain("task_id=<id>");
    const [recorded] = gateCalls();
    expect(recorded).toMatchObject({ decision: "deny" });
    expect(JSON.parse(recorded!.event)).toEqual({ type: "before-agent-start", role: "worker", action: "fix the bug" });
  });

  test("a prepared work title appears in a denied Claude Agent start without its record ID", () => {
    createRecord();
    const title = "Show work titles";
    const planner = { kind: "agent", role: "planner", host: "claude-code" } as const;
    const opened = openRecord({}, project);
    let taskId: string;
    try {
      const issueId = opened.store.createIssue(planner, { title });
      taskId = opened.store.appendTask(planner, { issueId, title, state: "in_progress" });
    } finally {
      opened.store.close();
    }
    const { hookSpecificOutput } = JSON.parse(preToolUse("Agent", { subagent_type: "worker", description: title, prompt: `task_id=${taskId}\n${title}` }));
    expect(hookSpecificOutput.permissionDecision).toBe("deny");
    expect(hookSpecificOutput.permissionDecisionReason).toContain(title);
    expect(hookSpecificOutput.permissionDecisionReason).not.toContain(taskId);
  });

  test("takes the role from agent_type inside a subagent, and records under it and the host", () => {
    createRecord();
    expect(preToolUse("mcp__tmb__task_brief", { id: "t-1" }, { agent_id: "a1", agent_type: "worker" })).toBe("");
    const [recorded] = gateCalls();
    expect(recorded!.createdBy).toEqual({ kind: "agent", role: "worker", host: "claude-code" });
    expect(JSON.parse(recorded!.event)).toMatchObject({ type: "worker-in-folder", role: "worker" });
  });

  test("answers nothing and records nothing for a tool it does not guard", () => {
    createRecord();
    expect(preToolUse("Read", { file_path: "/p/a.ts" })).toBe("");
    expect(preToolUse("Writer", { file_path: "/p/a.ts" })).toBe("");
    for (const tool of ["Write", "Edit", "MultiEdit", "NotebookEdit"]) expect(preToolUse(tool, { file_path: "/p/a.ts" }, { agent_id: "a1", agent_type: "reviewer" })).toBe("");
    expect(gateCalls()).toHaveLength(0);
  });

  describe("change_claim", () => {
    const LIST = { action: "list" };
    const SUBAGENT = { session_id: "s-1", agent_id: "a1", agent_type: "worker" };
    const throughToolCall = (input: Record<string, unknown>, extra: Record<string, unknown>, role?: string) =>
      preToolUse("mcp__tmb__tool_call", { name: "change_claim", input, ...(role === undefined ? {} : { role }) }, extra);

    test.each(["worker", "reviewer", "Explore", undefined])("is denied to a %s subagent, directly and through tool_call, and nothing is recorded", (agent_type) => {
      createRecord();
      const extra = { ...SUBAGENT, agent_type };
      const answers = [LIST, { action: "claim", change: "01KA0000000000000000000000" }, { ...LIST, role: "planner" }].flatMap((input) => [preToolUse("mcp__tmb__change_claim", input, extra), throughToolCall(input, extra)]);
      for (const answer of [...answers, throughToolCall(LIST, extra, "planner")]) {
        expect(JSON.parse(answer)).toEqual({
          hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: expect.stringMatching(/planner's own session.*reports to the agent that started it/) },
        });
      }
      expect(gateCalls()).toEqual([]);
    });

    test("passes for the main agent, also one started with --agent or under a new session id", () => {
      createRecord();
      for (const extra of [{}, { session_id: "s-1" }, { session_id: "s-2" }, { session_id: "s-1", agent_type: "planner" }]) {
        expect(preToolUse("mcp__tmb__change_claim", LIST, extra)).toBe("");
        expect(throughToolCall(LIST, extra)).toBe("");
      }
    });

    test("of a subagent that names another role goes on to the tool server's permission check, and a read of its definition passes", () => {
      createRecord();
      for (const role of ["worker", "reviewer"]) {
        expect(preToolUse("mcp__tmb__change_claim", { ...LIST, role }, SUBAGENT)).toBe("");
        expect(throughToolCall({ ...LIST, role }, SUBAGENT)).toBe("");
        expect(throughToolCall(LIST, SUBAGENT, role)).toBe("");
      }
      expect(preToolUse("mcp__tmb__tool_call", { name: "change_claim" }, SUBAGENT)).toBe("");
    });

    test("alone is denied: a subagent's other tools pass", () => {
      createRecord();
      for (const tool of ["issue_get", "run_list", "task_brief", "task_close"]) {
        expect(preToolUse(`mcp__tmb__${tool}`, { id: "t-1" }, SUBAGENT)).toBe("");
        expect(preToolUse("mcp__tmb__tool_call", { name: tool, input: { id: "t-1" } }, SUBAGENT)).toBe("");
      }
    });
  });

  test("reads no shell command: a push that skips git's hook is not refused by tmb, whatever the role", () => {
    createRecord();
    for (const agent_type of [undefined, "worker", "reviewer"]) {
      const extra = agent_type === undefined ? {} : { agent_id: "a1", agent_type };
      expect(preToolUse("Bash", { command: "git push --no-verify origin dev" }, extra)).toBe("");
      expect(preToolUse("Bash", { command: "gh pr create --title x --body y" }, extra)).toBe("");
      expect(preToolUse("Bash", { command: "tmb feature waive feat/x --reason r" }, extra)).toBe("");
    }
    expect(gateCalls()).toHaveLength(0);
  });

  test("allows with no output and records nothing when the project has no record", () => {
    expect(preToolUse("Agent", { subagent_type: "Explore", prompt: "look" })).toBe("");
  });

  test("denies in Claude Code's form, with a reason naming the cause, when the record cannot be read", () => {
    breakRecord();
    const output = JSON.parse(preToolUse("Agent", { subagent_type: "Explore", prompt: "look" }));
    expect(output).toEqual({
      hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: expect.any(String) },
    });
    expect(output.hookSpecificOutput.permissionDecisionReason).toContain("cannot read the project's record");
    expect(output.hookSpecificOutput.permissionDecisionReason).toContain("trajectory.db");
  });

  describe("from a subfolder of the project", () => {
    // These find the record from a subfolder, a climb the test flag turns off.
    useParentClimb();

    function denies(output: string): boolean {
      return output !== "" && JSON.parse(output).hookSpecificOutput.permissionDecision === "deny";
    }

    test("denies when the record cannot be read, finding it from the input's cwd or Claude Code's project dir", () => {
      breakRecord();
      const sub = subfolder();
      expect(denies(preToolUse("Agent", { subagent_type: "Explore", prompt: "look" }, { cwd: sub }))).toBe(true);

      process.env.CLAUDE_PROJECT_DIR = sub;
      expect(denies(preToolUse("Agent", { subagent_type: "Explore", prompt: "look" }, { cwd: tmpdir() }))).toBe(true);
    });

    test("prefers Claude Code's project dir over the input's cwd", () => {
      breakRecord();
      const elsewhere = mkdtempSync(path.join(tmpdir(), "tmb-elsewhere-"));
      try {
        process.env.CLAUDE_PROJECT_DIR = project;
        expect(denies(preToolUse("Agent", { subagent_type: "Explore", prompt: "look" }, { cwd: elsewhere }))).toBe(true);
      } finally {
        rmSync(elsewhere, { recursive: true, force: true });
      }
    });

    test("records the decision in the project's readable record", () => {
      createRecord();
      expect(preToolUse("Agent", { subagent_type: "Explore", prompt: "look" }, { cwd: subfolder() })).toBe("");
      expect(gateCalls().map((decision) => JSON.parse(decision.event))).toEqual([
        { type: "before-agent-start", role: "Explore", action: "look" },
      ]);
    });
  });

  describe("a worker's task_close from a task's worktree", () => {
    const PLANNER = { kind: "agent", role: "planner", host: "claude-code" } as const;
    const WORKER = { agent_id: "a1", agent_type: "worker" };

    /** An open task whose worktree folder exists in the project. */
    function openTask(name: string): { id: string; worktree: string } {
      const worktree = path.join(project, ".tmb", "worktrees", name);
      mkdirSync(worktree, { recursive: true });
      const opened = openRecord({}, project);
      try {
        const issueId = opened.store.createIssue(PLANNER, { title: "goal" });
        return { id: opened.store.appendTask(PLANNER, { issueId, title: name, spec: "{}", state: "in_progress", worktree }), worktree };
      } finally {
        opened.store.close();
      }
    }

    // Inside a worker, Claude Code keeps CLAUDE_PROJECT_DIR at the main folder and gives the worker's folder as cwd.
    function call(tool: string, taskId: string, cwd: string): string {
      process.env.CLAUDE_PROJECT_DIR = project;
      return preToolUse(tool, { id: taskId.toLowerCase(), role: "worker" }, { ...WORKER, cwd });
    }

    test("denies a close of task A from inside open task B's worktree, in Claude Code's form, naming B", () => {
      const a = openTask("a");
      const b = openTask("b");
      const output = JSON.parse(call("mcp__tmb__task_close", a.id, b.worktree));
      expect(output).toEqual({
        hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: expect.any(String) },
      });
      expect(output.hookSpecificOutput.permissionDecisionReason).toContain("worktree for “b”");
      expect(JSON.parse(gateCalls()[0]!.event)).toMatchObject({ type: "worker-in-folder", task: a.id, closing: true });
    });

    // `claude --agent worker`: the main agent's hooks name the agent's type and no agent_id.
    test("judges a main session started with --agent worker as the worker, and one started as no agent not at all", () => {
      const a = openTask("a");
      const b = openTask("b");
      process.env.CLAUDE_PROJECT_DIR = project;
      const close = (extra: Record<string, unknown>) => preToolUse("mcp__tmb__task_close", { id: a.id }, { ...extra, session_id: "s-1", cwd: b.worktree });
      expect(close({})).toBe("");
      expect(gateCalls()).toEqual([]);
      const output = JSON.parse(close({ agent_type: "worker" }));
      expect(output.hookSpecificOutput).toMatchObject({ permissionDecision: "deny", permissionDecisionReason: expect.stringContaining("worktree for “b”") });
      const [decision] = gateCalls();
      expect(JSON.parse(decision!.event)).toEqual({ type: "worker-in-folder", role: "worker", task: a.id, action: b.worktree, closing: true });
      expect(decision!.createdBy).toMatchObject({ kind: "agent", role: "worker", host: "claude-code" });
    });

    test("allows a close from the task's own worktree or from the main folder, with no output", () => {
      const a = openTask("a");
      openTask("b");
      expect(call("mcp__tmb__task_close", a.id, a.worktree)).toBe("");
      expect(call("mcp__tmb__task_close", a.id, project)).toBe("");
    });

    test("never denies task_brief, and sends no closing field for it", () => {
      const a = openTask("a");
      const b = openTask("b");
      expect(call("mcp__tmb__task_brief", a.id, b.worktree)).toBe("");
      expect(JSON.parse(gateCalls()[0]!.event)).toEqual({ type: "worker-in-folder", role: "worker", task: a.id, action: b.worktree, hostAgentId: "a1" });
    });

    test("judges a close by tool_call as a direct one, and lets a read of its definition go on", () => {
      const a = openTask("a");
      const b = openTask("b");
      process.env.CLAUDE_PROJECT_DIR = project;
      const direct = call("mcp__tmb__task_close", a.id, b.worktree);
      expect(direct).toContain("deny");
      expect(preToolUse("mcp__tmb__tool_call", { name: "task_close", input: { id: a.id } }, { ...WORKER, cwd: b.worktree })).toBe(direct);
      expect(preToolUse("mcp__tmb__tool_call", { name: "task_close" }, { ...WORKER, cwd: b.worktree })).toBe("");
      expect(gateCalls()).toHaveLength(2);
    });

    test("lets task_brief and task_close go on when the record cannot be read", () => {
      breakRecord();
      for (const tool of ["mcp__tmb__task_brief", "mcp__tmb__task_close"]) expect(call(tool, "01M9029PQ2D783WBSYVX06987Q", project)).toBe("");
    });

    test("lets task_brief and task_close go on when the gate cannot record its decision in a busy record", () => {
      const a = openTask("a");
      const b = openTask("b");
      const holder = new Database(path.join(project, ".tmb", "trajectory.db"));
      holder.run("BEGIN IMMEDIATE");
      try {
        // A close from another task's worktree would be denied for ownership, but the gate never gets to its rules.
        for (const tool of ["mcp__tmb__task_brief", "mcp__tmb__task_close"]) expect(call(tool, a.id, b.worktree)).toBe("");
      } finally {
        holder.run("ROLLBACK");
        holder.close();
      }
      expect(gateCalls()).toHaveLength(0);
    });
  });

  test("still throws on input that is not JSON", () => {
    expect(() => adapter.answerHook("pre-tool-use", "{ not json", ATTENDED)).toThrow();
  });
});

describe.each(["wake", "cwd-changed"])("the retired hook %s, which a chat on older settings still calls", (event) => {
  test("answers nothing, whatever its input, and neither opens the record nor makes the folder", () => {
    const input = JSON.stringify({ cwd: project, session_id: "s1", new_cwd: project });
    expect(adapter.answerHook(event, input, ATTENDED)).toBe("");
    expect(adapter.answerHook(event, "not json", ATTENDED)).toBe("");
    breakRecord();
    expect(adapter.answerHook(event, input, ATTENDED)).toBe("");
    expect(existsSync(path.join(project, ".tmb", "wake"))).toBe(false);
  });
});

describe("hook post-tool-use-failure (trustmybot/tmb#285)", () => {
  // A worker starts from the task's repo folder inside the project, a climb the test flag turns off.
  useParentClimb();
  const PLANNER = { kind: "agent", role: "planner", host: "claude-code" } as const;

  /** A workspace task in the repo api, whose worktree folder exists. */
  function openTask(): string {
    const repo = path.join(project, "api");
    mkdirSync(repo, { recursive: true });
    expect(spawnSync("git", ["init", "-q"], { cwd: repo, timeout: 10_000 }).status).toBe(0);
    const worktree = mkdtempSync(path.join(project, "wt-"));
    const opened = openRecord({}, project);
    try {
      const issueId = opened.store.createIssue(PLANNER, { title: "goal" });
      return opened.store.appendTask(PLANNER, { issueId, title: "task", spec: "{}", state: "in_progress", worktree, repo: "api" });
    } finally {
      opened.store.close();
    }
  }

  function openWorkerRuns(): number {
    const opened = openRecord({}, project);
    try {
      return opened.store.openRuns("worker").length;
    } finally {
      opened.store.close();
    }
  }

  function failure(extra: Record<string, unknown>): string {
    return adapter.answerHook("post-tool-use-failure", JSON.stringify({ hook_event_name: "PostToolUseFailure", cwd: project, error: "Cannot create agent worktree: not in a git repository", ...extra }), ATTENDED) as string;
  }

  test("a worker start from the workspace folder, which is no repo, opens its run on the task's repo (trustmybot/tmb#463)", () => {
    const taskId = openTask();
    expect(preToolUse("Agent", { subagent_type: "worker", prompt: `task_id=${taskId}` })).toBe("");
    expect(openWorkerRuns()).toBe(1);
  });

  test("an Agent call that failed after its start was allowed ends the run the start opened", () => {
    const taskId = openTask();
    const prompt = `task_id=${taskId}`;
    expect(preToolUse("Agent", { subagent_type: "worker", prompt }, { cwd: path.join(project, "api") })).toBe("");
    expect(openWorkerRuns()).toBe(1);

    // A call the user stopped may have started its worker, whose stop ends the run.
    expect(failure({ tool_name: "Agent", tool_input: { subagent_type: "worker", prompt }, is_interrupt: true })).toBe("");
    expect(openWorkerRuns()).toBe(1);
    // Another tool's failure is not a start.
    expect(failure({ tool_name: "Bash", tool_input: { command: prompt }, is_interrupt: false })).toBe("");
    expect(openWorkerRuns()).toBe(1);

    expect(failure({ tool_name: "Agent", tool_input: { subagent_type: "worker", prompt }, is_interrupt: false })).toBe("");
    expect(openWorkerRuns()).toBe(0);
    expect(JSON.parse(gateCalls().at(-1)!.event)).toEqual({ type: "agent-start-failed", role: "worker", action: prompt });
  });
});

describe("hook subagent-stop", () => {
  test("records an after-agent-stop under the stopped agent's role and answers nothing", () => {
    createRecord();
    const input = { hook_event_name: "SubagentStop", cwd: project, agent_id: "a1", agent_type: "reviewer", stop_hook_active: false };
    expect(adapter.answerHook("subagent-stop", JSON.stringify(input), ATTENDED)).toBe("");
    const [recorded] = gateCalls();
    expect(recorded!.createdBy).toEqual({ kind: "agent", role: "reviewer", host: "claude-code" });
    expect(JSON.parse(recorded!.event)).toEqual({ type: "after-agent-stop", role: "reviewer", action: "reviewer", hostAgentId: "a1" });
  });

  test("answers nothing even when the record cannot be read", () => {
    breakRecord();
    expect(adapter.answerHook("subagent-stop", JSON.stringify({ cwd: project }), ATTENDED)).toBe("");
  });

  test("uses the prompt to stop the correct worker when Claude receives identical Agent descriptions", () => {
    createRecord();
    const planner = { kind: "agent", role: "planner", host: "claude-code" } as const;
    const opened = openRecord({}, project);
    const [first, second] = (() => {
      try {
        const issueId = opened.store.createIssue(planner, { title: "goal" });
        const task = () => opened.store.appendTask(planner, { issueId, title: "Show work titles", spec: "{}", state: "in_progress", worktree: mkdtempSync(path.join(project, "wt-")) });
        return [task(), task()];
      } finally {
        opened.store.close();
      }
    })();
    const description = "Show work titles";
    for (const taskId of [first, second]) {
      expect(preToolUse("Agent", { description, subagent_type: "worker", prompt: `task_id=${taskId}\n${description}` })).toBe("");
    }
    const transcript = path.join(project, "agent.jsonl");
    writeFileSync(
      transcript,
      [
        JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "text", text: `task_id=${second}\n${description}` }] } }),
        JSON.stringify({ type: "user", message: { role: "user", content: `task_id=${first}` } }),
      ].join("\n"),
    );
    const input = { hook_event_name: "SubagentStop", cwd: project, agent_type: "worker", agent_transcript_path: transcript };
    expect(adapter.answerHook("subagent-stop", JSON.stringify(input), ATTENDED)).toBe("");
    const reopened = openRecord({}, project);
    try {
      expect(reopened.store.openRuns("worker").map((run) => run.taskId)).toEqual([first]);
    } finally {
      reopened.store.close();
    }
  });

  /** The record's one reviewer run, as the hooks below leave it. */
  function reviewerRun() {
    const opened = openRecord({}, project);
    try {
      return opened.store.pageRuns({ role: "reviewer", limit: 1, offset: 0 }).runs[0]!;
    } finally {
      opened.store.close();
    }
  }
  const reviewerStop = (file: string) => adapter.answerHook("subagent-stop", JSON.stringify({ cwd: project, agent_type: "reviewer", agent_transcript_path: file }), ATTENDED);

  test("an Agent call's subagent_type, model and effort are the start's runner, requested model and effort", () => {
    createRecord();
    preToolUse("Agent", { subagent_type: "reviewer", model: "sonnet", effort: "max", prompt: "review it" });
    expect(reviewerRun()).toMatchObject({ role: "reviewer", runner: "reviewer", requestedModel: "sonnet", effort: "max" });
  });

  test("a stop's transcript gives its run the usage, effort and tool calls", () => {
    createRecord();
    preToolUse("Agent", { subagent_type: "reviewer", prompt: "review it" });
    const transcript = path.join(project, "agent.jsonl");
    const content = [{ type: "tool_use", id: "t1", name: "Read", input: {} }];
    writeFileSync(transcript, JSON.stringify({ type: "assistant", effort: "high", message: { id: "m1", model: "claude-opus-5-5", content, usage: { input_tokens: 10, output_tokens: 5 } } }));
    reviewerStop(transcript);
    expect(reviewerRun()).toMatchObject({ usageSource: "transcript", effort: "high", toolCalls: 1, tools: { Read: { calls: 1, resultChars: 0 } }, cost: [{ model: "claude-opus-5-5", inputTokens: 10, outputTokens: 5 }] });
  });

  test("a stop gives its run the provider the main session's transcript names, which the subagent's own does not (trustmybot/tmb#838)", () => {
    createRecord();
    const own = path.join(project, "agent.jsonl");
    const main = path.join(project, "main.jsonl");
    const reply = (id: string) => writeFileSync(own, JSON.stringify({ type: "assistant", message: { id, model: "claude-opus-5-5", usage: { input_tokens: 10, output_tokens: 5 } } }));
    reply("m1");
    writeFileSync(main, JSON.stringify({ type: "api-request-route", provider: "anthropic", credential: "login", sessionId: "cc-1" }));
    const stop = (transcript_path: string) => adapter.answerHook("subagent-stop", JSON.stringify({ cwd: project, agent_type: "reviewer", agent_transcript_path: own, transcript_path }), ATTENDED);
    preToolUse("Agent", { subagent_type: "reviewer", prompt: "review it" });
    stop(main);
    expect(reviewerRun().provider).toBe("anthropic");
    preToolUse("Agent", { subagent_type: "reviewer", prompt: "review it again" });
    reply("m2");
    stop(path.join(project, "missing.jsonl"));
    expect(reviewerRun().provider).toBeNull();
  });

  test("a stop records the requests of the agents started inside its run, at two levels, until such an agent's own run has them", () => {
    createRecord();
    const folder = path.join(project, "cc-1", "subagents");
    mkdirSync(folder, { recursive: true });
    const agent = (id: string, meta: Record<string, unknown>, input_tokens: number) => {
      const file = path.join(folder, `agent-${id}.jsonl`);
      writeFileSync(file, JSON.stringify({ type: "assistant", timestamp: new Date().toISOString(), message: { id: `m-${id}`, model: "m", usage: { input_tokens, output_tokens: 1 } } }));
      writeFileSync(file.replace(/jsonl$/, "meta.json"), JSON.stringify(meta));
      return file;
    };
    preToolUse("Agent", { subagent_type: "reviewer", prompt: "review it" }, { session_id: "cc-1" });
    const outer = agent("outer", { spawnDepth: 1 }, 1);
    const child = agent("child", { spawnDepth: 2, parentAgentId: "outer" }, 20);
    agent("grandchild", { spawnDepth: 3, parentAgentId: "child" }, 300);
    agent("unknown", { spawnDepth: 2 }, 4000);
    const stop = (agent_id: string, agent_transcript_path: string) =>
      adapter.answerHook("subagent-stop", JSON.stringify({ cwd: project, session_id: "cc-1", agent_type: "reviewer", agent_id, agent_transcript_path }), ATTENDED);
    const held = () => withStore((store) => store.agentRuns("reviewer", "claude-code", "outer").concat(store.agentRuns("reviewer", "claude-code", "child")).map((run) => [
      run.cost![0]!.inputTokens, expectRequestsAsCost(store, { of: "run", id: run.id }).map(({ id }) => id), store.modelRequests.ownUsageOf({ of: "run", id: run.id })![0]!.inputTokens, run.missingRequests,
    ]));
    stop("outer", outer);
    expect(held()).toEqual([[321, ["m-child", "m-grandchild"], 1, { starter_unknown: 1 }]]);
    preToolUse("Agent", { subagent_type: "reviewer", prompt: "review it" }, { session_id: "cc-1" });
    stop("child", child);
    expect(held()).toEqual([[1, [], 1, { starter_unknown: 1 }], [320, ["m-grandchild"], 20, { starter_unknown: 1 }]]);
  });

  describe.each([["the stop before the session's reading", ["subagent-stop", "user-prompt-submit"]], ["the session's reading before the stop", ["user-prompt-submit", "subagent-stop"]]] as const)("of a subagent whose transcript opens with its starter's lines, %s", (_, order) => {
    const line = (id: string, input_tokens: number, more: Record<string, unknown> = {}) =>
      JSON.stringify({ type: "assistant", sessionId: "cc-1", timestamp: "2026-12-21T10:00:00.000Z", ...more, message: { id, model: "m", usage: { input_tokens, output_tokens: 1 } } });
    const main = () => path.join(project, "cc-1.jsonl");
    const write = (id: string, meta: Record<string, unknown>, ...lines: string[]) => {
      const file = path.join(project, "cc-1", "subagents", `agent-${id}.jsonl`);
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, lines.join("\n"));
      writeFileSync(file.replace(/jsonl$/, "meta.json"), JSON.stringify(meta));
      return file;
    };
    /** Raises the hooks in `order`, then again, each stop that of these agents, and gives the ids the session and each agent's run hold. */
    function heldAfter(...agents: [id: string, file: string][]) {
      createRecord();
      const session = { cwd: project, session_id: "cc-1", transcript_path: main() };
      adapter.answerHook("session-start", JSON.stringify(session), ATTENDED);
      withStore((store) => workIn(store, "claude-code", "cc-1"));
      for (const hook of [...order, ...order]) {
        if (hook === "user-prompt-submit") adapter.answerHook(hook, JSON.stringify({ ...session, prompt: "go on" }), ATTENDED);
        else for (const [agent_id, agent_transcript_path] of agents) {
          if (withStore((store) => store.agentRuns("reviewer", "claude-code", agent_id)).length === 0) preToolUse("Agent", { subagent_type: "reviewer", prompt: "review it" }, { session_id: "cc-1" });
          adapter.answerHook(hook, JSON.stringify({ ...session, agent_type: "reviewer", agent_id, agent_transcript_path }), ATTENDED);
        }
      }
      return withStore((store) => {
        const ids = (of: "run" | "session", id: string) => store.modelRequests.requestsOf({ of, id }).map((request) => request.id).sort();
        return [ids("session", store.sessionOf("claude-code", "cc-1")!.id), ...agents.map(([id]) => ids("run", store.agentRuns("reviewer", "claude-code", id)[0]!.id))];
      });
    }

    test("leaves the session its requests, and the run has its own alone", () => {
      writeFileSync(main(), [line("m-1", 1000), line("m-2", 2000)].join("\n"));
      const fork = write("fork", { spawnDepth: 1 }, line("m-1", 1000), line("m-2", 2000), line("own", 50));
      expect(heldAfter(["fork", fork])).toEqual([["m-1", "m-2"], ["own"]]);
    });

    test("leaves the starter that is a subagent its requests too, whichever of the two stops first", () => {
      writeFileSync(main(), line("m-1", 1000));
      const outer = write("outer", { spawnDepth: 1 }, line("m-1", 1000), line("outer-1", 20));
      const inner = write("inner", { spawnDepth: 2, parentAgentId: "outer" }, line("m-1", 1000), line("outer-1", 20), line("inner-1", 3));
      expect(heldAfter(["inner", inner], ["outer", outer])).toEqual([["m-1"], ["inner-1"], ["outer-1"]]);
    });

    test("has its own requests also when the session's transcript holds them as a subagent's", () => {
      writeFileSync(main(), [line("m-1", 1000), line("own", 50, { isSidechain: true })].join("\n"));
      const file = write("agent", { spawnDepth: 1 }, line("own", 50, { isSidechain: true }));
      expect(heldAfter(["agent", file])).toEqual([["m-1"], ["own"]]);
    });
  });

  test("a stop whose transcript file is missing gives no usage and no tool calls", () => {
    createRecord();
    preToolUse("Agent", { subagent_type: "reviewer", prompt: "review it" });
    reviewerStop(path.join(project, "missing.jsonl"));
    expect(reviewerRun()).toMatchObject({ usageSource: "not_measured", toolCalls: null, cost: null });
  });

  test("reads the subagent's transcript once per stop, for its usage, tool calls and prompt alike", () => {
    createRecord();
    const transcript = path.join(project, "agent.jsonl");
    writeFileSync(transcript, `${JSON.stringify({ type: "user", message: { role: "user", content: "task_id=A" } })}\n`);
    const reads: (string | undefined)[] = [];
    const sessionReads: (string | undefined)[] = [];
    const routeReads: (string | undefined)[] = [];
    const hooks = new HookTranslator(
      new SettingsFile(),
      (file) => {
        sessionReads.push(file);
        return sessionTranscriptFile(file);
      },
      (file) => {
        reads.push(file);
        return subagentTranscriptFile(file);
      },
      (file) => {
        routeReads.push(file);
        return routeOfTranscriptFile(file);
      },
    );
    const input = { hook_event_name: "SubagentStop", cwd: project, agent_type: "worker", agent_transcript_path: transcript, transcript_path: path.join(project, "main.jsonl") };
    expect(hooks.answer("subagent-stop", JSON.stringify(input), ATTENDED)).toBe("");
    expect(hooks.answer("subagent-stop", JSON.stringify(input), ATTENDED)).toBe("");
    expect(reads).toEqual([transcript, transcript]);
    expect(routeReads).toEqual([input.transcript_path, input.transcript_path]);
    expect(sessionReads).toEqual([]);
  });

  describe("from a subfolder of the project", () => {
    // The stop is recorded from a subfolder, a climb the test flag turns off.
    useParentClimb();

    test("records the stop from a subfolder of the project", () => {
      createRecord();
      expect(adapter.answerHook("subagent-stop", JSON.stringify({ cwd: subfolder(), agent_type: "worker" }), ATTENDED)).toBe("");
      expect(gateCalls().map((decision) => JSON.parse(decision.event))).toEqual([
        { type: "after-agent-stop", role: "worker", action: "worker" },
      ]);
    });
  });
});

describe("a subagent Claude Code resumes after its stop (trustmybot/tmb#736)", () => {
  const planner = { kind: "agent", role: "planner", host: "claude-code" } as const;
  const REVIEWER = { agent_id: "r-1", agent_type: "reviewer" };
  const prompt = "Review the branch.\nfeature=feat/goal";

  const file = () => path.join(project, "agent-r-1.jsonl");
  const message = (id: string, inputTokens: number) =>
    JSON.stringify({ type: "assistant", message: { id, model: "m-1", usage: { input_tokens: inputTokens, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } });

  /** The subagent's one transcript file, as Claude Code keeps it: a resume goes on in the same file. */
  function transcript(...messages: string[]): string {
    writeFileSync(file(), [JSON.stringify({ type: "user", message: { role: "user", content: prompt } }), ...messages].join("\n"));
    return file();
  }

  function subagentStop(file: string): string {
    return adapter.answerHook("subagent-stop", JSON.stringify({ hook_event_name: "SubagentStop", cwd: project, ...REVIEWER, agent_transcript_path: file }), ATTENDED) as string;
  }

  test("the reviewer's feature_review reopens its run for the verdict, and the next stop ends it with the whole transcript's tokens, counted once", () => {
    createRecord();
    const featureId = withStore((store) => store.createFeature(planner, { name: "feat/goal", baseBranch: "main", baseCommit: "0".repeat(40) }));
    expect(preToolUse("Agent", { subagent_type: "reviewer", prompt })).toBe("");
    const runId = withStore((store) => store.openRuns("reviewer")[0]!.id);
    expect(subagentStop(transcript(message("msg-1", 10)))).toBe("");
    expect(withStore((store) => store.openRuns("reviewer"))).toHaveLength(0);

    // The main agent's own call of the tool raises nothing; the resumed reviewer's reopens its run.
    expect(preToolUse("mcp__tmb__feature_review", { feature: "feat/goal" })).toBe("");
    expect(withStore((store) => store.openRuns("reviewer"))).toHaveLength(0);
    expect(preToolUse("mcp__tmb__feature_review", { feature: "feat/goal" }, REVIEWER)).toBe("");
    expect(withStore((store) => store.openRuns("reviewer").map((run) => run.id))).toEqual([runId]);
    expect(JSON.parse(gateCalls().at(-1)!.event)).toEqual({ type: "agent-tool-call", role: "reviewer", action: "mcp__tmb__feature_review", hostAgentId: "r-1" });

    withStore((store) => store.appendReview(planner, { featureId, commitSha: "c".repeat(40), verdict: "pass", runId }));
    expect(subagentStop(transcript(message("msg-1", 10), message("msg-2", 5)))).toBe("");
    expect(withStore((store) => store.getRun(runId))).toMatchObject({
      outcome: "finished",
      cost: [{ model: "m-1", inputTokens: 15, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0 }],
    });
  });
});

describe("a worker Claude Code resumes on another task, all its turns in one transcript", () => {
  const planner = { kind: "agent", role: "planner", host: "claude-code" } as const;
  const WORKER = { session_id: "cc-1", agent_id: "w-1", agent_type: "worker" };
  let lines: string[];
  let first: string;
  let second: string;

  beforeEach(() => {
    lines = [];
    createRecord();
    [first, second] = [newTask(), newTask()];
  });
  afterEach(() => {
    setSystemTime();
  });

  const newTask = (): string =>
    withStore((store) => store.appendTask(planner, { issueId: store.createIssue(planner, { title: "goal" }), title: "task", spec: "{}", state: "in_progress", worktree: mkdtempSync(path.join(project, "wt-")) }));
  const at = (time: string) => `2026-12-01T${time}.000Z`;
  const clock = (time: string) => setSystemTime(new Date(at(time)));
  const wrote = (time: string, line: Record<string, unknown>) => void lines.push(JSON.stringify({ timestamp: at(time), ...line }));
  /** One answer with one tool call, written as two lines that repeat its tokens, and the call's result. */
  function answered(time: string, id: string, input_tokens: number, resultAt = time): void {
    const answer = (content: unknown) => ({ type: "assistant", effort: "high", message: { id, model: "claude-opus-5-5", content: [content], usage: { input_tokens, output_tokens: 1 } } });
    wrote(time, answer({ type: "text", text: "On it." }));
    wrote(time, answer({ type: "tool_use", id: `t-${id}`, name: "Read", input: {} }));
    wrote(resultAt, { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: `t-${id}`, content: "done" }] } });
  }
  const mainTranscript = () => path.join(project, "projects", "-work", "cc-1.jsonl");
  const ownTranscript = () => path.join(project, "projects", "-work", "cc-1", "subagents", "agent-w-1.jsonl");
  /** The worker's call naming `task`, as Claude Code raises it: with the main session's transcript, beside which the worker's own lies. */
  function callNaming(time: string, task: string): void {
    clock(time);
    expect(preToolUse("mcp__tmb__task_brief", { id: task }, { ...WORKER, transcript_path: mainTranscript() })).toBe("");
  }
  function nameTask(time: string, task: string): void {
    mkdirSync(path.dirname(ownTranscript()), { recursive: true });
    // Claude Code can be writing the last line.
    writeFileSync(ownTranscript(), `${lines.join("\n")}\n{"type":"assis`);
    callNaming(time, task);
  }
  function startOnFirst(): void {
    clock("10:00:00");
    expect(preToolUse("Agent", { subagent_type: "worker", prompt: `task_id=${first}` }, { session_id: "cc-1" })).toBe("");
    wrote("10:00:01", { type: "user", message: { role: "user", content: `task_id=${first}` } });
    nameTask("10:00:02", first);
  }
  function close(time: string, task: string): void {
    clock(time);
    withStore((store) => {
      store.updateTask(planner, task, { state: "in_review", move: { cause: "checks_passed", causeRef: null } });
      for (const { id } of store.openRuns("worker", task)) store.endRun(planner, id, { outcome: "finished", cost: null });
    });
  }
  function stop(time: string): void {
    clock(time);
    const file = path.join(project, "agent-w-1.jsonl");
    writeFileSync(file, lines.join("\n"));
    expect(adapter.answerHook("subagent-stop", JSON.stringify({ hook_event_name: "SubagentStop", cwd: project, ...WORKER, agent_transcript_path: file }), ATTENDED)).toBe("");
  }
  const runsOn = (task: string) => withStore((store) => store.listTaskRuns(task));
  const reads = (calls: number) => ({ toolCalls: calls, tools: { Read: { calls, resultChars: 4 * calls } } });

  test("has a run on each, whose tokens and tool calls add up to the transcript's", () => {
    startOnFirst();
    answered("10:04:00", "m1", 10);
    close("10:05:00", first);
    answered("10:05:30", "m2", 200);
    stop("10:06:00");
    const before = runsOn(first);
    expect(before).toMatchObject([{ outcome: "finished", cost: [{ inputTokens: 210, outputTokens: 2 }], ...reads(2) }]);

    wrote("10:10:00", { type: "user", message: { role: "user", content: "Now the other task." } });
    answered("10:10:01", "m3", 3000);
    nameTask("10:10:05", second);
    answered("10:14:00", "m4", 40_000);
    close("10:15:00", second);
    stop("10:16:00");
    expect(runsOn(second)).toMatchObject([
      { outcome: "finished", startedAt: at("10:10:05"), endedAt: at("10:15:00"), resumedFrom: before[0]!.id, model: "claude-opus-5-5", effort: "high", runner: "worker", usageSource: "transcript", cost: [{ inputTokens: 43_000, outputTokens: 2 }], ...reads(2) },
    ]);
    expect(runsOn(first)).toEqual(before);
  });

  test("or on the same task again, which it then closes, has one run with both stretches", () => {
    startOnFirst();
    answered("10:04:00", "m1", 10);
    stop("10:05:00");
    expect(runsOn(first)).toMatchObject([{ outcome: "stopped", cost: [{ inputTokens: 10, outputTokens: 1 }], ...reads(1) }]);

    wrote("10:10:00", { type: "user", message: { role: "user", content: "Go on." } });
    nameTask("10:10:05", first);
    answered("10:14:00", "m2", 200);
    close("10:15:00", first);
    stop("10:16:00");
    const both = runsOn(first);
    expect(both).toMatchObject([{ outcome: "finished", endedAt: at("10:15:00"), model: "claude-opus-5-5", effort: "high", usageSource: "transcript", cost: [{ inputTokens: 210, outputTokens: 2 }], ...reads(2) }]);
    stop("10:17:00");
    expect(runsOn(first)).toEqual(both);
  });

  test("in the same turn, its one stop measures both runs, a result after the first's close included", () => {
    startOnFirst();
    answered("10:04:00", "m1", 10, "10:05:01");
    close("10:05:00", first);
    answered("10:05:30", "m2", 200);
    nameTask("10:06:00", second);
    answered("10:07:00", "m3", 3000);
    close("10:08:00", second);
    stop("10:09:00");
    expect(runsOn(first)).toMatchObject([{ outcome: "finished", endedAt: at("10:05:00"), model: "claude-opus-5-5", cost: [{ inputTokens: 10 }], ...reads(1) }]);
    expect(runsOn(second)).toMatchObject([{ outcome: "finished", cost: [{ inputTokens: 3200 }], ...reads(2) }]);
  });

  test("in the same turn, after one more call on the first, has the same two runs", () => {
    startOnFirst();
    answered("10:04:00", "m1", 10);
    close("10:05:00", first);
    nameTask("10:05:10", first);
    answered("10:05:30", "m2", 200);
    nameTask("10:06:00", second);
    answered("10:07:00", "m3", 3000);
    close("10:08:00", second);
    stop("10:09:00");
    expect(runsOn(first)).toMatchObject([{ outcome: "finished", cost: [{ inputTokens: 10 }], ...reads(1) }]);
    expect(runsOn(second)).toMatchObject([{ outcome: "finished", resumedFrom: runsOn(first)[0]!.id, cost: [{ inputTokens: 3200 }], ...reads(2) }]);
  });

  describe("whose first call names another task,", () => {
    function startWorker(time: string, task: string): void {
      clock(time);
      expect(preToolUse("Agent", { subagent_type: "worker", prompt: `task_id=${task}` }, { session_id: "cc-1" })).toBe("");
    }
    const agentsOn = (task: string) => runsOn(task).map(({ id }) => withStore((store) => store.boundAgentId(id)));
    let other: string;
    beforeEach(() => {
      other = newTask();
      startWorker("10:00:00", first);
      startWorker("10:00:01", other);
      wrote("09:00:00", { type: "attachment", attachment: {} });
      wrote("10:00:02", { type: "user", message: { role: "user", content: `task_id=${first}\nÜber the whole task` } });
    });

    test("is bound to its own run by the start prompt in its file, and its next task gets a run", () => {
      nameTask("10:00:05", other);
      expect([first, other].map(agentsOn)).toEqual([["w-1"], [null]]);
      answered("10:04:00", "m1", 10);
      close("10:05:00", first);
      nameTask("10:06:00", second);
      answered("10:07:00", "m2", 3000);
      close("10:08:00", second);
      stop("10:09:00");
      expect(runsOn(first)).toMatchObject([{ outcome: "finished", cost: [{ inputTokens: 10 }] }]);
      expect(runsOn(second)).toMatchObject([{ outcome: "finished", resumedFrom: runsOn(first)[0]!.id, cost: [{ inputTokens: 3000 }] }]);
      expect(runsOn(other)).toMatchObject([{ endedAt: null, cost: null }]);
    });

    test("is bound by no call while its file is missing, and its stop ends its run", () => {
      callNaming("10:00:05", other);
      callNaming("10:00:06", first);
      expect([first, other].map(agentsOn)).toEqual([[null], [null]]);
      answered("10:04:00", "m1", 10);
      stop("10:05:00");
      expect(runsOn(first)).toMatchObject([{ outcome: "stopped", cost: [{ inputTokens: 10 }] }]);
      expect(runsOn(other)).toMatchObject([{ endedAt: null, cost: null }]);
    });

    test("has its file read up to the start prompt alone, however long it is", () => {
      mkdirSync(path.dirname(ownTranscript()), { recursive: true });
      writeFileSync(ownTranscript(), `${lines.join("\n")}\n`);
      // Too large to read whole; the added part takes no disk space.
      truncateSync(ownTranscript(), 2 ** 33);
      callNaming("10:00:05", other);
      expect([first, other].map(agentsOn)).toEqual([["w-1"], [null]]);
    });
  });
});

describe("the session start's attribution lines on Claude Code", () => {
  const startText = (model: string, localModel?: string): string => {
    adapter.parts.settings.install(project, ["tmb"]);
    const run = localModel === undefined ? ATTENDED : { ...ATTENDED, localSession: { server: "http://127.0.0.1:11434", model: localModel } };
    const out = adapter.answerHook("session-start", JSON.stringify({ cwd: project, model }), run) as string;
    return JSON.parse(out).hookSpecificOutput.additionalContext as string;
  };

  test("a hosted session names Claude for claude-opus-4-6", () => {
    createRecord();
    expect(startText("claude-opus-4-6")).toContain("\nPosted by Claude via [Trust My Bot](https://trustmy.bot)\n");
  });

  test.each([
    ["gpt-oss:20b", "gpt-oss"],
    ["qwen3.8:27b", "qwen3-8"],
    ["hf.co/x/Llama-3:Q4", "Llama-3"],
    ["7b", "Local"],
    ["claude-opus-4-6", "claude-opus-4-6"],
  ])("a local planner session on %s names %s even when Claude Code reports claude-opus-4-6", (localModel, family) => {
    createRecord();
    const context = startText("claude-opus-4-6", localModel);
    expect(context).toContain(`\nPosted by ${family} via [Trust My Bot](https://trustmy.bot)\n`);
    expect(context).not.toContain("\nPosted by Claude via [Trust My Bot](https://trustmy.bot)\n");
  });
});

/** Gives the session tmb work, without which none of its usage is kept. */
const giveWork = (sessionId: string) => withStore((store) => workIn(store, "claude-code", sessionId));

test.each(["user-prompt-submit", "session-end"])("a main session's totals at its %s leave out the requests copied from another session", (event) => {
  createRecord();
  const session_id = "edited-chat";
  const transcript_path = path.join(project, `${session_id}.jsonl`);
  const request = (id: string, sessionId: string, inputTokens: number) => JSON.stringify({ type: "assistant", sessionId, message: { id, model: "m", usage: { input_tokens: inputTokens, output_tokens: 1 } } });
  writeFileSync(transcript_path, [request("copied", "first-chat", 100), request("own", session_id, 7)].join("\n"));
  const input = JSON.stringify({ cwd: project, session_id, transcript_path });
  adapter.answerHook("session-start", input, ATTENDED);
  giveWork(session_id);
  adapter.answerHook(event, input, ATTENDED);
  const { store } = openRecord({}, project);
  try {
    expect(store.sessionOf("claude-code", session_id)!.cost).toEqual([{ model: "m", inputTokens: 7, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 }]);
  } finally {
    store.close();
  }
});

test.each(["user-prompt-submit", "session-end"])("a session recorded with copied requests keeps its amount at its %s while its own count passes only some counters", (event) => {
  createRecord();
  const session_id = "edited-chat";
  const model = "claude-opus-5-6";
  const timestamp = "2026-12-21T10:00:00.000Z";
  const transcript_path = path.join(project, `${session_id}.jsonl`);
  const usage = { input_tokens: 137, output_tokens: 0, cache_read_input_tokens: 30, service_tier: "standard" };
  writeFileSync(transcript_path, JSON.stringify({ type: "assistant", sessionId: session_id, timestamp, message: { id: "own", model, usage } }));
  const input = JSON.stringify({ cwd: project, session_id, transcript_path });
  adapter.answerHook("session-start", input, ATTENDED);

  const sessionAfter = (write: (store: Store) => void = () => {}) => {
    const { store } = openRecord({}, project);
    try {
      write(store);
      return store.sessionOf("claude-code", session_id)!;
    } finally {
      store.close();
    }
  };
  const tokens = { inputTokens: 107, outputTokens: 0, cacheReadTokens: 100_010, cacheWriteTokens: 0 };
  const price = { vendor: "anthropic", model, cacheTtl: null, tier: "standard", promptOver: null, promptUpTo: null, region: null, currency: "USD", validFrom: "2026-12-01T00:00:00Z", validFromBasis: "published" as const, fetchedAt: timestamp, source: "https://example.test/prices" };
  const before = sessionAfter((store) => {
    store.sessions.recordUsage("claude-code", session_id, [{ model, ...tokens, parts: [{ firstUsedAt: timestamp, tier: "standard", region: null, promptOver: null, promptUpTo: null, ...tokens }] }]);
    store.prices.addPrices({ prices: [{ ...price, kind: "input", amount: 4 }, { ...price, kind: "cache_read", amount: 0.2 }], days: [] }, store.modelRequests.modelsByProvider());
  });
  expect(before.amount!.lines).toHaveLength(1);
  expect(before.amount!.missing).toEqual([]);

  adapter.answerHook(event, input, ATTENDED);
  const after = sessionAfter();
  expect(after.endedAt !== null).toBe(event === "session-end");
  expect(after.cost).toEqual(before.cost);
  expect(after.amount).toEqual(before.amount);
});

describe.each(["user-prompt-submit", "session-end"])("a local planner session's %s", (event) => {
  const session_id = "local-chat";
  const model = "local-m";
  const localRun = { ...ATTENDED, localSession: { server: "http://127.0.0.1:11434", model } };
  const request = (id: string, named: string, timestamp: string, input_tokens: number, output_tokens: number, cache_read_input_tokens = 0) =>
    JSON.stringify({ type: "assistant", sessionId: session_id, timestamp, message: { id, model: named, usage: { input_tokens, output_tokens, cache_read_input_tokens, service_tier: "standard" } } });

  function costAfter(...readings: string[][]) {
    createRecord();
    const transcript_path = path.join(project, `${session_id}.jsonl`);
    const input = JSON.stringify({ cwd: project, session_id, transcript_path });
    adapter.answerHook("session-start", input, localRun);
    giveWork(session_id);
    readings.forEach((requests, i) => {
      writeFileSync(transcript_path, requests.join("\n"));
      adapter.answerHook(i === readings.length - 1 ? event : "user-prompt-submit", input, localRun);
    });
    const { store } = openRecord({}, project);
    try {
      return store.sessionOf("claude-code", session_id)!.cost!;
    } finally {
      store.close();
    }
  }

  test("adds the local requests to those of the hosted chat it resumed", () => {
    const hosted = request("hosted", "claude-opus-5-6", "2026-12-21T10:00:00.000Z", 100, 5000, 900_000);
    const local = [request("local-1", model, "2026-12-21T11:00:00.000Z", 200_000, 5000), request("local-2", model, "2026-12-21T12:00:00.000Z", 250_000, 7000)];
    const cost = costAfter([hosted], [hosted, ...local]);
    expect(cost).toHaveLength(1);
    expect(cost[0]).toMatchObject({ model, inputTokens: 450_100, outputTokens: 17_000, cacheReadTokens: 900_000, cacheWriteTokens: 0, firstUsedAt: "2026-12-21T10:00:00.000Z", lastUsedAt: "2026-12-21T12:00:00.000Z" });
    expect(cost[0]!.parts!.reduce((sum, { inputTokens }) => sum + inputTokens, 0)).toBe(450_100);
  });

  test("adds up the two models its transcript names", () => {
    const cost = costAfter([request("one", "a-model", "2026-12-21T10:00:00.000Z", 1000, 50), request("two", "b-model", "2026-12-21T11:00:00.000Z", 100, 800)]);
    expect(cost).toHaveLength(1);
    expect(cost[0]).toMatchObject({ model, inputTokens: 1100, outputTokens: 850, cacheReadTokens: 0, cacheWriteTokens: 0 });
  });
});
