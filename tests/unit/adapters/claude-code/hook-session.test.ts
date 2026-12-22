// Claude Code's session hooks: start and end as the reviewer, the planner's session start, and UserPromptSubmit.
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { AWAITING_REVIEW_HEADING, handleEvent, HOST_NOTE_HEADING, openProjectStore, OUTSIDE_CHANGES_HEADING, takeOutsideChanges, UNATTENDED_SECTION, writeSetting } from "../../../../src/engine/index.ts";
import { adapter } from "../../../../src/adapters/claude-code/index.ts";
import { SESSION_TEXT_BUDGET } from "../../../../src/adapters/claude-code/host.ts";
import { START_ON_ANOTHER_MODEL } from "../../../../src/adapters/claude-code/models.ts";
import { ATTENDED, breakRecord, createRecord, project, useTempProject } from "./hook-fixture.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

useTempProject();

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
    const texts = { withRole: true, budget: SESSION_TEXT_BUDGET, hostNote: START_ON_ANOTHER_MODEL };
    const attended = handleEvent({ type: "session-start", projectDir: project, unattended: false, texts }).context;
    expect(sessionStartContext(false)).toBe(attended);
    expect(sessionStartContext(true)).toBe(handleEvent({ type: "session-start", projectDir: project, unattended: true, texts }).context);
    expect(sessionStartContext(true)).toStartWith(`${UNATTENDED_SECTION}\n\n`);
    expect(attended).not.toContain(UNATTENDED_SECTION);
  });

  test("tells the planner how one Agent start names another model or effort", () => {
    createRecord();
    // As `tmb init` wires it, the role goes out in its own hook, so the state keeps the whole budget (trustmybot/tmb#558).
    mkdirSync(path.join(project, ".claude"), { recursive: true });
    const roleHook = { type: "command", command: `"${process.execPath}" "/tmb/src/cli/index.ts" hook session-start-role` };
    writeFileSync(path.join(project, ".claude", "settings.local.json"), JSON.stringify({ hooks: { SessionStart: [{ hooks: [roleHook] }] } }));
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

test("a main prompt records transcript usage before end", () => {
  createRecord();
  const session_id = "main-session";
  const input = { cwd: project, session_id };
  adapter.answerHook("session-start", JSON.stringify(input), ATTENDED);
  const transcript_path = path.join(project, "usage.jsonl");
  writeFileSync(transcript_path, JSON.stringify({ type: "assistant", message: { id: "msg", model: "m", usage: { input_tokens: 100, output_tokens: 5, cache_read_input_tokens: 8, cache_creation_input_tokens: 2 } } }));
  adapter.answerHook("user-prompt-submit", JSON.stringify({ ...input, transcript_path, agent_type: "worker" }), ATTENDED);
  const opened = openProjectStore(project, { create: false });
  if (!opened.ok) throw opened.error;
  try {
    expect(opened.store.sessionOf("claude-code", session_id)!.cost).toBeNull();
    adapter.answerHook("user-prompt-submit", JSON.stringify({ ...input, transcript_path }), ATTENDED);
    expect(opened.store.sessionOf("claude-code", session_id)).toMatchObject({ endedAt: null, cost: [{ model: "m", inputTokens: 100, outputTokens: 5, cacheReadTokens: 8, cacheWriteTokens: 2 }] });
  } finally {
    opened.store.close();
  }
});
