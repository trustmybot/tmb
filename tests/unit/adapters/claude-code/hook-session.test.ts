// Claude Code's session hooks: start and end as the reviewer, the planner's session start, and UserPromptSubmit.
import { workIn } from "../../../lib/model-requests.ts";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { adapter, settingsFile } from "../../../../src/adapters/claude-code/index.ts";
import { HookTranslator } from "../../../../src/adapters/claude-code/hook.ts";
import { START_ON_ANOTHER_MODEL } from "../../../../src/adapters/claude-code/models.ts";
import { SettingsFile } from "../../../../src/adapters/claude-code/settings.ts";
import { routeOfTranscriptFile, sessionTranscriptFile, subagentTranscriptFile } from "../../../../src/adapters/claude-code/usage.ts";
import { ATTENDED, breakRecord, createRecord, project, useTempProject } from "./hook-fixture.ts";
import { openRecord } from "../../../lib/record.ts";

/** The engine's headings these tests look for. */
const AWAITING_REVIEW_HEADING = "## Feature branches waiting for your review";
const HOST_NOTE_HEADING = "## On this host";
const OUTSIDE_CHANGES_HEADING = "## Issues and pull requests changed outside this chat";
const UNATTENDED_SECTION = "## Unattended run\n\nNo one can answer in this run.";

setDefaultTimeout(30_000);

useTempProject({ checkRequests: true });

describe("Claude Code set up as the reviewer", () => {
  function setUpAsReviewer(): void {
    openRecord({ host_roles: { "claude-code": "reviewer" } }, project).close();
  }

  function openReviewerRuns(): number {
    const opened = openRecord({}, project);
    try {
      return opened.store.openRuns("reviewer").length;
    } finally {
      opened.store.close();
    }
  }

  test("its session start briefs the reviewer and opens its run; its session end closes it", () => {
    setUpAsReviewer();
    const started = JSON.parse(adapter.answerHook("session-start", JSON.stringify({ hook_event_name: "SessionStart", cwd: project }), ATTENDED) as string);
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
    const output = JSON.parse(adapter.answerHook("session-start", input, { unattended }) as string);
    return output.hookSpecificOutput.additionalContext as string;
  }

  /** As `tmb init` wires it, the role goes out in its own hook, so the state keeps the whole budget (trustmybot/tmb#558). */
  function wireRoleHook(): void {
    createRecord();
    mkdirSync(path.join(project, ".claude"), { recursive: true });
    const roleHook = { type: "command", command: `"${process.execPath}" "/tmb/src/cli/index.ts" hook session-start-role` };
    writeFileSync(path.join(project, ".claude", "settings.local.json"), JSON.stringify({ hooks: { SessionStart: [{ hooks: [roleHook] }] } }));
  }

  test("says a run is unattended only when the run's flag says so", () => {
    createRecord();
    const attended = sessionStartContext(false);
    expect(sessionStartContext(true)).toStartWith(`${UNATTENDED_SECTION}\n\n`);
    expect(attended).not.toContain(UNATTENDED_SECTION);
  });

  test("tells the planner how one Agent start names another model or effort", () => {
    wireRoleHook();
    const context = sessionStartContext(false);
    expect(context).toContain(`${HOST_NOTE_HEADING}\n\nFor worker and reviewer Agent calls, put the work title in description.`);
    expect(context).toContain(START_ON_ANOTHER_MODEL);
    expect(START_ON_ANOTHER_MODEL).toContain("`model`");
    expect(START_ON_ANOTHER_MODEL).toContain("`effort`");
    expect(START_ON_ANOTHER_MODEL).toContain("Agent tool call");
  });

  test("gives the two attribution lines, the planner's own naming Claude", () => {
    wireRoleHook();
    const context = sessionStartContext(false);
    expect(context).toContain("\nPowered by [Trust My Bot](https://trustmy.bot)\n");
    expect(context).toContain("\nPosted by Claude via [Trust My Bot](https://trustmy.bot)\n");
  });

  test("names the family of the model the input names, and Claude for a name that tells no vendor", () => {
    wireRoleHook();
    const given = (model: string) => JSON.parse(adapter.answerHook("session-start", JSON.stringify({ hook_event_name: "SessionStart", cwd: project, model }), ATTENDED) as string).hookSpecificOutput.additionalContext as string;
    expect(given("gpt-6-luna")).toContain("\nPosted by Codex via [Trust My Bot](https://trustmy.bot)\n");
    expect(given("some-local-model")).toContain("\nPosted by Claude via [Trust My Bot](https://trustmy.bot)\n");
  });

  test("names no model on a session start without a record", () => {
    expect(sessionStartContext(false)).not.toContain(HOST_NOTE_HEADING);
  });
});

describe("hook user-prompt-submit", () => {
  const prompt = (extra: Record<string, unknown> = {}) =>
    adapter.answerHook("user-prompt-submit", JSON.stringify({ hook_event_name: "UserPromptSubmit", cwd: project, session_id: "main-session", prompt: "go on", ...extra }), ATTENDED);

  function closeAsHuman(title: string): string {
    const opened = openRecord({}, project);
    try {
      const id = opened.store.createIssue({ kind: "agent", role: "planner", host: "claude-code" }, { title });
      // The planner's turn takes what there is to tell, so only the close is new.
      prompt();
      opened.store.updateIssue({ kind: "human" }, id, { state: "closed" });
      return id;
    } finally {
      opened.store.close();
    }
  }

  test("refreshes a session without a guidance revision once and stays silent on unchanged turns or without a record", () => {
    expect(prompt()).toBe("");
    createRecord();
    const output = JSON.parse(prompt() as string);
    expect(output.hookSpecificOutput.hookEventName).toBe("UserPromptSubmit");
    expect(output.hookSpecificOutput.additionalContext).toStartWith("Use the following tmb Planner guidance. It supersedes earlier tmb Planner guidance.");
    expect(prompt()).toBe("");
    expect(prompt()).toBe("");
  });

  test("adds the Human's changes after the prompt once, in Claude Code's form", () => {
    const id = closeAsHuman("Add a dark mode toggle");
    const output = JSON.parse(prompt() as string);
    expect(output.hookSpecificOutput.hookEventName).toBe("UserPromptSubmit");
    expect(output.hookSpecificOutput.additionalContext).toStartWith(OUTSIDE_CHANGES_HEADING);
    expect(output.hookSpecificOutput.additionalContext).toContain(`${id} "Add a dark mode toggle": closed, by the user`);
    expect(prompt()).toBe("");
  });

  test("tells no subagent, and leaves the change for the planner", () => {
    const id = closeAsHuman("Fix the login typo");
    expect(prompt({ agent_type: "worker", agent_id: "agent-1" })).toBe("");
    expect(prompt({ agent_type: "reviewer", agent_id: "agent-2" })).toBe("");
    expect(prompt()).toContain(id);
  });

  test("prints nothing when the record cannot be read", () => {
    breakRecord();
    expect(prompt()).toBe("");
  });
});

test("a main prompt records transcript usage before end", () => {
  createRecord();
  const session_id = "main-session";
  const input = { cwd: project, session_id };
  adapter.answerHook("session-start", JSON.stringify(input), ATTENDED);
  const transcript_path = path.join(project, "usage.jsonl");
  writeFileSync(transcript_path, JSON.stringify({ type: "assistant", message: { id: "msg", model: "m", usage: { input_tokens: 100, output_tokens: 5, cache_read_input_tokens: 8, cache_creation_input_tokens: 2 } } }));
  adapter.answerHook("user-prompt-submit", JSON.stringify({ ...input, transcript_path, agent_type: "worker", agent_id: "agent-1" }), ATTENDED);
  const opened = openRecord({}, project);
  try {
    workIn(opened.store, "claude-code", session_id);
    expect(opened.store.sessionOf("claude-code", session_id)!.cost).toBeNull();
    adapter.answerHook("user-prompt-submit", JSON.stringify({ ...input, transcript_path }), ATTENDED);
    expect(opened.store.sessionOf("claude-code", session_id)).toMatchObject({ endedAt: null, cost: [{ model: "m", inputTokens: 100, outputTokens: 5, cacheReadTokens: 8, cacheWriteTokens: 2 }] });
  } finally {
    opened.store.close();
  }
});

test("the hooks' session_id names the session: opened at its start, named by a subagent start's run, ended with the main transcript's tokens", () => {
  createRecord();
  const session_id = "cc-1";
  const transcript_path = path.join(project, "main.jsonl");
  writeFileSync(transcript_path, JSON.stringify({ type: "assistant", message: { id: "msg", model: "m", usage: { input_tokens: 100, output_tokens: 5 } } }));
  const hook = (name: string, input: Record<string, unknown>) => adapter.answerHook(name, JSON.stringify({ cwd: project, session_id, ...input }), ATTENDED);
  const read = () => {
    const opened = openRecord({}, project);
    try {
      return { session: opened.store.sessionOf("claude-code", session_id), run: opened.store.openRuns("reviewer")[0] };
    } finally {
      opened.store.close();
    }
  };

  hook("session-start", { hook_event_name: "SessionStart" });
  const { session } = read();
  expect(session).toMatchObject({ endedAt: null, cost: null });
  hook("pre-tool-use", { hook_event_name: "PreToolUse", tool_name: "Agent", tool_input: { subagent_type: "reviewer", prompt: "review it" } });
  expect(read().run).toMatchObject({ sessionId: session!.id });
  hook("session-end", { hook_event_name: "SessionEnd", transcript_path, reason: "exit" });
  expect(read().session).toMatchObject({ id: session!.id, endedAt: expect.any(String), cost: [{ model: "m", inputTokens: 100, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 }] });
});

/** The line Claude Code writes for a main session's request, as 2.1.358 writes it, with a credential to look for. */
const CREDENTIAL = "credential-of-the-route-line";
const route = (provider: string) => JSON.stringify({ type: "api-request-route", provider, credential: CREDENTIAL, sessionId: "cc-route" });

/** The files under the project's .tmb folder, its record and any log, that hold `text`. */
function tmbFilesHolding(text: string): string[] {
  const folder = path.join(project, ".tmb");
  const files = readdirSync(folder, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => path.join(entry.parentPath, entry.name));
  return files.filter((file) => readFileSync(file).includes(text));
}

test.each(["user-prompt-submit", "session-end"])("the main transcript's route line names the session's provider at its %s, and tmb stores its credential nowhere (trustmybot/tmb#838)", (event) => {
  createRecord();
  const input = { cwd: project, session_id: "cc-route", transcript_path: path.join(project, "main.jsonl") };
  const session = () => {
    const opened = openRecord({}, project);
    try {
      return opened.store.sessionOf("claude-code", input.session_id)!;
    } finally {
      opened.store.close();
    }
  };
  adapter.answerHook("session-start", JSON.stringify(input), ATTENDED);
  writeFileSync(input.transcript_path, route("unrecorded"));
  adapter.answerHook("user-prompt-submit", JSON.stringify(input), ATTENDED);
  expect(session().provider).toBeNull();
  writeFileSync(input.transcript_path, [route("unrecorded"), route("anthropic")].join("\n"));
  adapter.answerHook(event, JSON.stringify(input), ATTENDED);
  expect(session().provider).toBe("anthropic");
  // The provider is found the same way, so the search does see the record's rows and events.
  expect(tmbFilesHolding("anthropic")).not.toEqual([]);
  expect(tmbFilesHolding(CREDENTIAL)).toEqual([]);
});

describe("the folder a session was opened in", () => {
  const names = ["TMB_TEST", "HOME", "CLAUDE_CONFIG_DIR", "CODEX_HOME"] as const;
  const saved = names.map((name) => [name, process.env[name]] as const);
  beforeEach(() => {
    const home = folderAt("home");
    Object.assign(process.env, { HOME: home, CLAUDE_CONFIG_DIR: path.join(home, ".claude"), CODEX_HOME: path.join(home, ".codex") });
    // Without the flag tmb finds the project above a subfolder, as an installed one does.
    delete process.env.TMB_TEST;
  });
  afterEach(() => {
    for (const [name, value] of saved) if (value === undefined) delete process.env[name]; else process.env[name] = value;
  });

  const folderAt = (...parts: string[]) => {
    const folder = path.join(project, ...parts);
    mkdirSync(folder, { recursive: true });
    return folder;
  };
  const started = (session_id: string, cwd: string | undefined, source = "startup") =>
    adapter.answerHook("session-start", JSON.stringify({ hook_event_name: "SessionStart", session_id, cwd, source }), ATTENDED);
  const launchFolders = (...ids: string[]) => {
    const { store, close } = openRecord({}, project);
    try {
      return ids.map((id) => store.sessionOf("claude-code", id)!.launchFolder);
    } finally {
      close();
    }
  };

  test("is the input's cwd while Claude Code names no project dir", () => {
    createRecord();
    started("root", project);
    started("repo", folderAt("shop"));
    expect(launchFolders("root", "repo")).toEqual([".", "shop"]);
  });

  test.each(["startup", "clear", "fork", "resume", "compact"])("is the project dir Claude Code names at a start by %s, wherever the agent works", (source) => {
    createRecord();
    const shop = folderAt("shop");
    const worktree = folderAt(".tmb", "worktrees", "one");
    process.env.CLAUDE_PROJECT_DIR = project;
    for (const [id, cwd] of [["in-root", project], ["in-repo", shop], ["in-worktree", worktree], ["outside", path.dirname(project)], ["none", undefined]] as const) started(id, cwd, source);
    process.env.CLAUDE_PROJECT_DIR = shop;
    started("moved-up", project, source);
    process.env.CLAUDE_PROJECT_DIR = worktree;
    started("left-worktree", project, source);
    expect(launchFolders("in-root", "in-repo", "in-worktree", "outside", "none", "moved-up", "left-worktree")).toEqual([".", ".", ".", ".", ".", "shop", ".tmb/worktrees/one"]);
  });
});

test("the session-start hook runs the run's refresh for its project and passes the line on", () => {
  createRecord();
  // With the role in its own hook, as init wires it, the state keeps its whole budget.
  settingsFile.install(project, ["/opt/tmb/bin/tmb"]);
  const seen: string[] = [];
  const line = "tmb refreshed this project's host files from tmb 1.0.0 to 1.1.0: 2 changes, kept in the record.";
  const output = adapter.answerHook("session-start", JSON.stringify({ cwd: project }), {
    unattended: false,
    refresh: (projectDir) => {
      seen.push(projectDir);
      return line;
    },
  });
  expect(seen).toEqual([project]);
  expect(JSON.parse(output as string).hookSpecificOutput.additionalContext).toContain(line);
});

test("a clear, as Claude Code's session end and start name it, carries the planner's session on under its new id; another end or start does not", () => {
  createRecord();
  const hook = (event: "session-start" | "session-end", input: Record<string, string>) => adapter.answerHook(event, JSON.stringify({ cwd: project, ...input }), ATTENDED);
  hook("session-start", { session_id: "one", source: "startup" });
  hook("session-end", { session_id: "one", reason: "clear" });
  hook("session-start", { session_id: "two", source: "clear" });
  hook("session-end", { session_id: "two", reason: "other" });
  hook("session-start", { session_id: "three", source: "clear" });
  const { store } = openRecord({}, project);
  try {
    const [one, two, three] = ["one", "two", "three"].map((id) => store.sessionOf("claude-code", id)!);
    expect(two!.conversationId).toBe(one!.conversationId);
    expect(three!.conversationId).not.toBe(one!.conversationId);
  } finally {
    store.close();
  }
});

test.each([false, true])("a session's end and its reason are in the record before its transcript is read, and the usage is added after; resumed meanwhile: %p", (resumed) => {
  createRecord();
  const input = { cwd: project, session_id: "long", transcript_path: path.join(project, "long.jsonl") };
  writeFileSync(input.transcript_path, JSON.stringify({ type: "assistant", message: { id: "msg", model: "m", usage: { input_tokens: 100, output_tokens: 5 } } }));
  adapter.answerHook("session-start", JSON.stringify({ ...input, source: "startup" }), ATTENDED);
  const { store } = openRecord({}, project);
  const session = () => store.sessionOf("claude-code", input.session_id)!;
  workIn(store, "claude-code", input.session_id);
  const atRead: unknown[] = [];
  const hooks = new HookTranslator(
    new SettingsFile(),
    sessionTranscriptFile,
    (file) => {
      atRead.push([session().endedAt, session().cost, store.sessions.endedByClear().map(({ id }) => id)]);
      if (resumed) adapter.answerHook("session-start", JSON.stringify({ ...input, source: "resume" }), ATTENDED);
      return subagentTranscriptFile(file);
    },
    routeOfTranscriptFile,
  );
  try {
    hooks.answer("session-end", JSON.stringify({ ...input, reason: "clear" }), ATTENDED);
    expect(atRead).toEqual([[expect.any(String), null, [session().id]]]);
    expect(session()).toMatchObject({ endedAt: resumed ? null : expect.any(String), cost: [{ model: "m", inputTokens: 100, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 }] });
  } finally {
    store.close();
  }
});
