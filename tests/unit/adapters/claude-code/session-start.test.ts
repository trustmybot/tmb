// Claude Code's session-start hook as the adapter answers it: the role, the project's state, and their budget.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { adapter, settingsFile } from "../../../../src/adapters/claude-code/index.ts";
import { HOOK_TEXT_CAP, SESSION_TEXT_BUDGET } from "../../../../src/adapters/claude-code/host.ts";
import { withinHookCap } from "../../../../src/adapters/claude-code/hook.ts";
import { useParentClimb } from "../../../lib/test-flag.ts";
import { ATTENDED, BINARY, project, tmbHooks, useTempProject } from "./adapter-fixture.ts";
import { REPO_ROOT } from "../../../lib/paths.ts";
import { openRecord } from "../../../lib/record.ts";

/** The engine's headings these tests look for, and how its roles begin. */
const OPEN_WORK_HEADING = "## Open work in the record";
const UNATTENDED_SECTION = "## Unattended run\n\nNo one can answer in this run.";
const PLANNER_ROLE_START = "# You are bro, the planner";

setDefaultTimeout(30_000);

useTempProject();

describe("hook session-start", () => {
  /** The planner's role as the adapter gives it to a project with no record. */
  const role = () => JSON.parse(adapter.answerHook("session-start", JSON.stringify({ hook_event_name: "SessionStart", cwd: project }), ATTENDED) as string).hookSpecificOutput.additionalContext as string;

  test("answers with the planner role alone when the project has no record", () => {
    const output = JSON.parse(adapter.answerHook("session-start", JSON.stringify({ hook_event_name: "SessionStart", source: "startup", cwd: project }), ATTENDED) as string);
    expect(output).toEqual({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: expect.stringMatching(/^# You are bro, the planner/) } });
  });

  describe("from a subfolder of the project", () => {
    // The record is found from a subfolder, a climb the test flag turns off.
    useParentClimb();

    test("takes the project from CLAUDE_PROJECT_DIR, then cwd in the input, looking up from a subfolder", () => {
      // The role goes out in its own hook, as `tmb init` wires it, so the state keeps its whole budget whatever the role's length.
      settingsFile.install(project, BINARY);
      const opened = openRecord({}, project);
      opened.store.createIssue({ kind: "human" }, { title: "Resume me" });
      opened.store.close();
      const sub = path.join(project, "src", "deep");
      mkdirSync(sub, { recursive: true });

      const fromCwd = JSON.parse(adapter.answerHook("session-start", JSON.stringify({ cwd: sub }), ATTENDED) as string);
      expect(fromCwd.hookSpecificOutput.additionalContext).toContain(OPEN_WORK_HEADING);
      expect(fromCwd.hookSpecificOutput.additionalContext).toContain("Resume me");

      process.env.CLAUDE_PROJECT_DIR = sub;
      const fromEnv = JSON.parse(adapter.answerHook("session-start", JSON.stringify({ cwd: tmpdir() }), ATTENDED) as string);
      expect(fromEnv.hookSpecificOutput.additionalContext).toContain("Resume me");
    });
  });

  const textOf = (event: string, run = ATTENDED) => {
    const answer = adapter.answerHook(event, JSON.stringify({ hook_event_name: "SessionStart", cwd: project }), run) as string;
    return answer === "" ? "" : (JSON.parse(answer).hookSpecificOutput.additionalContext as string);
  };

  test("with both hooks wired, the role and the project's state are two texts", () => {
    const plannerRole = role();
    settingsFile.install(project, BINARY);
    const opened = openRecord({}, project);
    opened.store.createIssue({ kind: "human" }, { title: "Resume me" });
    opened.store.close();

    expect(textOf("session-start-role")).toBe(plannerRole);
    const state = textOf("session-start");
    expect(state).toContain("Resume me");
    expect(state).not.toContain(PLANNER_ROLE_START);
    expect(textOf("session-start", { unattended: true })).toStartWith(UNATTENDED_SECTION);
  });

  test("refreshes changed Planner guidance on a turn after the split startup", () => {
    settingsFile.install(project, BINARY);
    const opened = openRecord({}, project);
    try {
      const sessionId = "planner-split-start";
      const answer = (hook: string, extra = {}) =>
        adapter.answerHook(hook, JSON.stringify({ session_id: sessionId, cwd: project, ...extra }), ATTENDED) as string;
      const context = (output: string) => JSON.parse(output).hookSpecificOutput.additionalContext as string;
      expect(context(answer("session-start-role"))).toStartWith(PLANNER_ROLE_START);
      expect(opened.store.sessionOf("claude-code", sessionId)).toBeNull();
      const state = context(answer("session-start"));
      expect(state).toContain("For worker and reviewer Agent calls");
      expect(state).not.toContain(PLANNER_ROLE_START);

      const id = opened.store.sessionOf("claude-code", sessionId)!.id;
      const startup = opened.store.sessions.plannerGuidance(id);
      expect(startup).toMatchObject({ digest: expect.any(String), at: expect.any(String), source: "split-start-scheduled" });
      expect(answer("user-prompt-submit", { prompt: "Continue." })).toBe("");

      opened.store.sessions.markPlannerGuidance(id, "previous-build-digest", "split-start-scheduled");
      expect(answer("user-prompt-submit", { agent_id: "worker-id", agent_type: "worker", prompt: "Continue." })).toBe("");
      const refreshed = context(answer("user-prompt-submit", { prompt: "Continue." }));
      expect(refreshed).toContain("supersedes earlier tmb Planner guidance");
      expect(refreshed).toContain(PLANNER_ROLE_START);
      expect(refreshed).toContain("For worker and reviewer Agent calls");
      expect(refreshed).not.toContain(OPEN_WORK_HEADING);
      expect(refreshed.length).toBeLessThanOrEqual(HOOK_TEXT_CAP);
      expect(opened.store.sessions.plannerGuidance(id)).toMatchObject({ digest: startup?.digest, source: "user-prompt-submit" });
      expect(answer("user-prompt-submit", { prompt: "Continue." })).toBe("");
    } finally {
      opened.store.close();
    }
  });

  test("settings an older tmb wired, with no role hook, get the role in the state's text, and doctor and init agree on the gap", () => {
    const old = tmbHooks(BINARY);
    old.SessionStart = old.SessionStart.filter((group) => !group.hooks[0]!.command.endsWith("session-start-role"));
    mkdirSync(path.dirname(settingsFile.path(project)), { recursive: true });
    writeFileSync(settingsFile.path(project), JSON.stringify({ hooks: old, enabledMcpjsonServers: ["tmb"] }));

    expect(textOf("session-start")).toStartWith("# You are bro, the planner");
    expect(settingsFile.gaps(project, BINARY)).toEqual([".claude/settings.local.json lacks tmb's current SessionStart hook"]);
    expect(settingsFile.install(project, BINARY).hooksAdded).toEqual(["SessionStart"]);
    expect(settingsFile.gaps(project, BINARY)).toEqual([]);
    expect(textOf("session-start")).not.toContain("# You are bro");
  });

  test("tmb cuts the state to its budget, below Claude Code's cap, listing the newest and naming the tool for the rest", () => {
    expect(SESSION_TEXT_BUDGET).toBeLessThan(HOOK_TEXT_CAP);
    settingsFile.install(project, BINARY);
    const opened = openRecord({}, project);
    for (let i = 1; i <= 30; i++) opened.store.createIssue({ kind: "human" }, { title: `Issue ${i} ${"long words ".repeat(50)}` });
    opened.store.close();

    for (const run of [ATTENDED, { unattended: true }]) {
      const state = textOf("session-start", run);
      expect(state.length).toBeLessThanOrEqual(SESSION_TEXT_BUDGET);
      expect(state).toContain("Issue 30 ");
      expect(state).not.toContain("Issue 1 ");
      expect(state).toMatch(/…and \d+ older open issues; issue_list shows them all\./);
    }
  });

  // trustmybot/tmb#558: with no role hook the role and the state are one text, which must fit Claude Code's cap.
  test("with no role hook, the role and a state that fills its budget fit Claude Code's cap together", () => {
    const plannerRole = role();
    const old = tmbHooks(BINARY);
    old.SessionStart = old.SessionStart.filter((group) => !group.hooks[0]!.command.endsWith("session-start-role"));
    mkdirSync(path.dirname(settingsFile.path(project)), { recursive: true });
    writeFileSync(settingsFile.path(project), JSON.stringify({ hooks: old, enabledMcpjsonServers: ["tmb"] }));
    const opened = openRecord({}, project);
    for (let service = 1; service <= 100; service++) {
      const name = `service-${service}-release-audit`;
      opened.store.recordExtensionInstall({
        kind: "tool_server",
        name,
        source: `npm:@workspace/${name}@2.4.0`,
        broken: true,
      }, { kind: "human" });
    }
    opened.store.close();

    for (const run of [ATTENDED, { unattended: true }]) {
      const text = textOf("session-start", run);
      expect(text).toContain(plannerRole);
      expect(text).toContain("Broken extensions");
      const cutNotice = text.split("\n").find((line) => line.includes("cut to fit"));
      expect(cutNotice).toBeDefined();
      for (const tool of ["issue_list", "feature_list", "task_list", "settings_get", "code_graph_map"]) {
        expect(cutNotice).toContain(tool);
      }
      expect(text.length).toBeLessThanOrEqual(SESSION_TEXT_BUDGET);
      expect(text.length).toBeLessThanOrEqual(HOOK_TEXT_CAP);
    }
  });

  test("a hook text over Claude Code's cap is cut to the cap, saying so; one within it is kept whole", () => {
    expect(withinHookCap("short")).toBe("short");
    const cut = withinHookCap("x".repeat(HOOK_TEXT_CAP + 500));
    expect(cut.length).toBeLessThanOrEqual(HOOK_TEXT_CAP);
    expect(cut).toContain(`cut to Claude Code's cap of ${HOOK_TEXT_CAP} characters`);
    const exact = "y".repeat(HOOK_TEXT_CAP);
    expect(withinHookCap(exact)).toBe(exact);
  });

  for (const host of ["reviewer", "planner"]) {
    test(`the ${host}'s role fits its session-start text's budget`, () => {
      openRecord({ host_roles: { "claude-code": host } }, project).close();
      const text = textOf("session-start-role");
      // The whole role file after its header, not only its start.
      const file = readFileSync(path.join(REPO_ROOT, "prompts", "roles", host, "ROLE.md"), "utf8");
      expect(text).toStartWith(file.slice(file.indexOf("\n---\n", 3) + 5).trim());
      expect(text.length).toBeLessThanOrEqual(SESSION_TEXT_BUDGET);
    });
  }

  test("rejects an unknown event", () => {
    expect(() => adapter.answerHook("nope", "", ATTENDED)).toThrow();
  });
});
