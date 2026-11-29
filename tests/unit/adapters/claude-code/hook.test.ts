// Claude Code's PreToolUse, SubagentStop and UserPromptSubmit hooks, translated into tmb events and answered.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { AWAITING_REVIEW_HEADING, handleEvent, HOST_NOTE_HEADING, openProjectStore, OUTSIDE_CHANGES_HEADING, projectDbPath, takeOutsideChanges, UNATTENDED_INSTRUCTION, writeSetting } from "../../../../src/engine/index.ts";
import type { GuardDecision } from "../../../../src/engine/record/index.ts";
import { adapter } from "../../../../src/adapters/claude-code/index.ts";
import { START_ON_ANOTHER_MODEL } from "../../../../src/adapters/claude-code/models.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

let project: string;
const savedProjectDir = process.env.CLAUDE_PROJECT_DIR;
const ATTENDED = { unattended: false };

beforeEach(() => {
  project = mkdtempSync(path.join(tmpdir(), "tmb-hook-"));
  delete process.env.CLAUDE_PROJECT_DIR;
});

afterEach(() => {
  rmSync(project, { recursive: true, force: true });
  if (savedProjectDir === undefined) delete process.env.CLAUDE_PROJECT_DIR;
  else process.env.CLAUDE_PROJECT_DIR = savedProjectDir;
});

function createRecord(): void {
  const opened = openProjectStore(project, { create: true });
  if (!opened.ok) throw opened.error;
  opened.store.close();
}

function breakRecord(): void {
  mkdirSync(path.dirname(projectDbPath(project)), { recursive: true });
  writeFileSync(projectDbPath(project), "this is not a database, only text long enough to look like a header");
}

/** A folder inside the project, where a session may have moved with cd. */
function subfolder(): string {
  const dir = path.join(project, "src", "deep");
  mkdirSync(dir, { recursive: true });
  return dir;
}

function guardDecisions(): GuardDecision[] {
  const opened = openProjectStore(project, { create: false });
  if (!opened.ok) throw opened.error;
  try {
    return opened.store.listGuardDecisions();
  } finally {
    opened.store.close();
  }
}

function preToolUse(toolName: string, toolInput: Record<string, unknown>, extra: Record<string, unknown> = {}): string {
  return adapter.answerHook(
    "pre-tool-use",
    JSON.stringify({ hook_event_name: "PreToolUse", cwd: project, tool_name: toolName, tool_input: toolInput, ...extra }),
    ATTENDED,
  );
}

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

    const recorded = guardDecisions().map((decision) => JSON.parse(decision.event));
    expect(recorded).toEqual(calls.map(([, , type, role, action]) => ({ type, role, action })));
  });

  test("denies a worker start whose prompt names no open task, in Claude Code's form", () => {
    createRecord();
    const output = JSON.parse(preToolUse("Agent", { subagent_type: "worker", prompt: "fix the bug" }));
    expect(output.hookSpecificOutput.permissionDecision).toBe("deny");
    expect(output.hookSpecificOutput.permissionDecisionReason).toContain("task_id=<id>");
    const [recorded] = guardDecisions();
    expect(recorded).toMatchObject({ decision: "deny" });
    expect(JSON.parse(recorded!.event)).toEqual({ type: "before-agent-start", role: "worker", action: "fix the bug" });
  });

  test("takes the role from agent_type inside a subagent, and records under it and the host", () => {
    createRecord();
    expect(preToolUse("mcp__tmb__task_brief", { id: "t-1" }, { agent_id: "a1", agent_type: "worker" })).toBe("");
    const [recorded] = guardDecisions();
    expect(recorded!.createdBy).toEqual({ kind: "agent", role: "worker", host: "claude-code" });
    expect(JSON.parse(recorded!.event)).toMatchObject({ type: "worker-in-folder", role: "worker" });
  });

  test("answers nothing and records nothing for a tool it does not guard", () => {
    createRecord();
    expect(preToolUse("Read", { file_path: "/p/a.ts" })).toBe("");
    expect(preToolUse("Writer", { file_path: "/p/a.ts" })).toBe("");
    for (const tool of ["Write", "Edit", "MultiEdit", "NotebookEdit"]) expect(preToolUse(tool, { file_path: "/p/a.ts" }, { agent_id: "a1", agent_type: "reviewer" })).toBe("");
    expect(guardDecisions()).toHaveLength(0);
  });

  test("reads no shell command: a push that skips git's hook is not refused by tmb, whatever the role", () => {
    createRecord();
    for (const agent_type of [undefined, "worker", "reviewer"]) {
      const extra = agent_type === undefined ? {} : { agent_id: "a1", agent_type };
      expect(preToolUse("Bash", { command: "git push --no-verify origin dev" }, extra)).toBe("");
      expect(preToolUse("Bash", { command: "gh pr create --title x --body y" }, extra)).toBe("");
      expect(preToolUse("Bash", { command: "tmb task waive T-1 --reason r" }, extra)).toBe("");
    }
    expect(guardDecisions()).toHaveLength(0);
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
      expect(guardDecisions().map((decision) => JSON.parse(decision.event))).toEqual([
        { type: "before-agent-start", role: "Explore", action: "look" },
      ]);
    });
  });

  test("still throws on input that is not JSON", () => {
    expect(() => adapter.answerHook("pre-tool-use", "{ not json", ATTENDED)).toThrow();
  });
});

describe("hook post-tool-use-failure (trustmybot/tmb#285)", () => {
  const PLANNER = { kind: "agent", role: "planner", host: "claude-code" } as const;

  /** A workspace task in the repo api, whose worktree folder exists. */
  function openTask(): string {
    const repo = path.join(project, "api");
    mkdirSync(repo, { recursive: true });
    expect(spawnSync("git", ["init", "-q"], { cwd: repo, timeout: 10_000 }).status).toBe(0);
    const worktree = mkdtempSync(path.join(project, "wt-"));
    const opened = openProjectStore(project, { create: true });
    if (!opened.ok) throw opened.error;
    try {
      const issueId = opened.store.createIssue(PLANNER, { title: "goal" });
      return opened.store.appendTask(PLANNER, { issueId, title: "task", spec: "{}", state: "open", worktree, repo: "api" });
    } finally {
      opened.store.close();
    }
  }

  function openWorkerRuns(): number {
    const opened = openProjectStore(project, { create: false });
    if (!opened.ok) throw opened.error;
    try {
      return opened.store.openRuns("worker").length;
    } finally {
      opened.store.close();
    }
  }

  function failure(extra: Record<string, unknown>): string {
    return adapter.answerHook("post-tool-use-failure", JSON.stringify({ hook_event_name: "PostToolUseFailure", cwd: project, error: "Cannot create agent worktree: not in a git repository", ...extra }), ATTENDED);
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
    expect(JSON.parse(guardDecisions().at(-1)!.event)).toEqual({ type: "agent-start-failed", role: "worker", action: prompt });
  });
});

describe("hook subagent-stop", () => {
  test("records an after-agent-stop under the stopped agent's role and answers nothing", () => {
    createRecord();
    const input = { hook_event_name: "SubagentStop", cwd: project, agent_id: "a1", agent_type: "reviewer", stop_hook_active: false };
    expect(adapter.answerHook("subagent-stop", JSON.stringify(input), ATTENDED)).toBe("");
    const [recorded] = guardDecisions();
    expect(recorded!.createdBy).toEqual({ kind: "agent", role: "reviewer", host: "claude-code" });
    expect(JSON.parse(recorded!.event)).toEqual({ type: "after-agent-stop", role: "reviewer", action: "reviewer" });
  });

  test("answers nothing even when the record cannot be read", () => {
    breakRecord();
    expect(adapter.answerHook("subagent-stop", JSON.stringify({ cwd: project }), ATTENDED)).toBe("");
  });

  test("records the stop from a subfolder of the project", () => {
    createRecord();
    expect(adapter.answerHook("subagent-stop", JSON.stringify({ cwd: subfolder(), agent_type: "worker" }), ATTENDED)).toBe("");
    expect(guardDecisions().map((decision) => JSON.parse(decision.event))).toEqual([
      { type: "after-agent-stop", role: "worker", action: "worker" },
    ]);
  });
});

describe("Claude Code set up as the reviewer", () => {
  function setUpAsReviewer(): void {
    const opened = openProjectStore(project, { create: true });
    if (!opened.ok) throw opened.error;
    writeSetting(opened.store, { kind: "human" }, "host_roles", { "claude-code": "reviewer" });
    opened.store.close();
  }

  function openReviewerRuns(): number {
    const opened = openProjectStore(project, { create: false });
    if (!opened.ok) throw opened.error;
    try {
      return opened.store.openRuns("reviewer").length;
    } finally {
      opened.store.close();
    }
  }

  test("its session start briefs the reviewer and opens its run; its session end closes it", () => {
    setUpAsReviewer();
    const started = JSON.parse(adapter.answerHook("session-start", JSON.stringify({ hook_event_name: "SessionStart", cwd: project }), ATTENDED));
    expect(started.hookSpecificOutput.additionalContext).toContain(AWAITING_REVIEW_HEADING);
    expect(openReviewerRuns()).toBe(1);
    expect(adapter.answerHook("session-end", JSON.stringify({ hook_event_name: "SessionEnd", cwd: project, reason: "exit" }), ATTENDED)).toBe("");
    expect(openReviewerRuns()).toBe(0);
  });

  test("a session end answers nothing even when the record cannot be read", () => {
    breakRecord();
    expect(adapter.answerHook("session-end", JSON.stringify({ cwd: project }), ATTENDED)).toBe("");
  });
});

describe("hook session-start", () => {
  function sessionStartContext(unattended: boolean): string {
    const input = JSON.stringify({ hook_event_name: "SessionStart", cwd: project });
    const output = JSON.parse(adapter.answerHook("session-start", input, { unattended }));
    return output.hookSpecificOutput.additionalContext as string;
  }

  test("puts the run's unattended flag in the engine's session-start event", () => {
    createRecord();
    const texts = { withRole: true, hostNote: START_ON_ANOTHER_MODEL };
    const attended = handleEvent({ type: "session-start", projectDir: project, unattended: false, texts }).context;
    expect(sessionStartContext(false)).toBe(attended);
    expect(sessionStartContext(true)).toBe(handleEvent({ type: "session-start", projectDir: project, unattended: true, texts }).context);
    expect(sessionStartContext(true)).toStartWith(`${UNATTENDED_INSTRUCTION}\n\n`);
    expect(attended).not.toContain(UNATTENDED_INSTRUCTION);
  });

  test("tells the planner how one Agent start names another model or effort", () => {
    createRecord();
    const context = sessionStartContext(false);
    expect(context).toContain(`${HOST_NOTE_HEADING}\n\n${START_ON_ANOTHER_MODEL}`);
    expect(START_ON_ANOTHER_MODEL).toContain("`model`");
    expect(START_ON_ANOTHER_MODEL).toContain("`effort`");
    expect(START_ON_ANOTHER_MODEL).toContain("Agent tool call");
  });

  test("names no model on a session start without a record", () => {
    expect(sessionStartContext(false)).not.toContain(HOST_NOTE_HEADING);
  });
});

describe("hook user-prompt-submit", () => {
  const prompt = (extra: Record<string, unknown> = {}) =>
    adapter.answerHook("user-prompt-submit", JSON.stringify({ hook_event_name: "UserPromptSubmit", cwd: project, prompt: "go on", ...extra }), ATTENDED);

  function closeAsHuman(title: string): string {
    const opened = openProjectStore(project, { create: true });
    if (!opened.ok) throw opened.error;
    try {
      const id = opened.store.createIssue({ kind: "agent", role: "planner", host: "claude-code" }, { title });
      takeOutsideChanges(opened.store);
      opened.store.updateIssue({ kind: "human" }, id, { state: "closed" });
      return id;
    } finally {
      opened.store.close();
    }
  }

  test("prints nothing when nothing changed outside the chat, or with no record", () => {
    expect(prompt()).toBe("");
    createRecord();
    expect(prompt()).toBe("");
    expect(prompt()).toBe("");
  });

  test("adds the Human's changes after the prompt once, in Claude Code's form", () => {
    const id = closeAsHuman("Add a dark mode toggle");
    const output = JSON.parse(prompt());
    expect(output.hookSpecificOutput.hookEventName).toBe("UserPromptSubmit");
    expect(output.hookSpecificOutput.additionalContext).toStartWith(OUTSIDE_CHANGES_HEADING);
    expect(output.hookSpecificOutput.additionalContext).toContain(`${id} "Add a dark mode toggle": closed, by the Human`);
    expect(prompt()).toBe("");
  });

  test("tells no subagent, and leaves the change for the planner", () => {
    const id = closeAsHuman("Fix the login typo");
    expect(prompt({ agent_type: "worker" })).toBe("");
    expect(prompt({ agent_type: "reviewer" })).toBe("");
    expect(prompt()).toContain(id);
  });

  test("prints nothing when the record cannot be read", () => {
    breakRecord();
    expect(prompt()).toBe("");
  });
});
