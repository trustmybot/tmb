// "Last activity" per host: the last write of the files the host keeps for a subagent or a session, from
// made-up folders. A host, a session or a subagent whose files are not found gives null, never a guess.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { lastActivityOf as claudeCodeActivity } from "../../../src/adapters/claude-code/activity.ts";
import { lastActivityOf as codexActivity, rolloutOf } from "../../../src/adapters/codex/activity.ts";
import { adapter as claudeCode } from "../../../src/adapters/claude-code/index.ts";
import { activityProbeOf, adapterById, HOST_ADAPTERS } from "../../../src/adapters/index.ts";
import type { Store } from "../../../src/engine/record/index.ts";
import { openRecord } from "../../lib/record.ts";
import { writeGateDecision, writeOlderGateDecision } from "../../lib/record-rows.ts";

setDefaultTimeout(30_000);

const EARLY = new Date("2026-12-01T10:00:00.000Z");
const LATE = new Date("2026-12-01T12:00:00.000Z");
const VARIABLES = ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "CLAUDE_PROJECT_DIR"] as const;
const saved = Object.fromEntries(VARIABLES.map((name) => [name, process.env[name]]));

let home: string;
beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), "tmb-activity-"));
  for (const name of VARIABLES) delete process.env[name];
});
afterEach(() => {
  rmSync(home, { recursive: true, force: true });
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

/** A file under the home folder last written at `at`; its text is no transcript, as only its time is read. */
function written(at: Date, ...parts: string[]): void {
  const file = path.join(home, ...parts);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, "not a transcript");
  utimesSync(file, at, at);
}

const target = (hostSessionId: string, hostAgentId: string | null = null) => ({ projectDir: "/work/app", hostSessionId, hostAgentId });

describe("Claude Code", () => {
  beforeEach(() => {
    written(EARLY, ".claude", "projects", "-work-app", "s1.jsonl");
    written(EARLY, ".claude", "projects", "-work-app", "s1", "subagents", "agent-a1.jsonl");
    written(LATE, ".claude", "projects", "-work-app", "s1", "subagents", "agent-a2.jsonl");
  });

  test("gives the last write of the subagent's own transcript in its session's folder", () => {
    expect(claudeCodeActivity(target("s1", "a1"), { HOME: home })).toEqual(EARLY);
    expect(claudeCodeActivity(target("s1", "a2"), { HOME: home })).toEqual(LATE);
  });

  test("a session with no subagent named is as active as its newest transcript", () => {
    expect(claudeCodeActivity(target("s1"), { HOME: home })).toEqual(LATE);
  });

  test("reads the folder CLAUDE_CONFIG_DIR names", () => {
    expect(claudeCodeActivity(target("s1", "a1"), { HOME: "/nowhere", CLAUDE_CONFIG_DIR: path.join(home, ".claude") })).toEqual(EARLY);
  });

  test("lists the projects once for the lookups made without a pause, and again for the next ones", async () => {
    expect(claudeCodeActivity(target("s1"), { HOME: home })).toEqual(LATE);
    written(LATE, ".claude", "projects", "-work-app", "s2.jsonl");
    written(LATE, ".claude", "projects", "-work-new", "s3", "subagents", "agent-a1.jsonl");
    expect(claudeCodeActivity(target("s2"), { HOME: home })).toBeNull();
    expect(claudeCodeActivity(target("s3", "a1"), { HOME: home })).toBeNull();
    expect(claudeCodeActivity(target("s1", "a1"), { HOME: home })).toEqual(EARLY);
    await Promise.resolve();
    expect(claudeCodeActivity(target("s2"), { HOME: home })).toEqual(LATE);
    expect(claudeCodeActivity(target("s3", "a1"), { HOME: home })).toEqual(LATE);
  });

  test("a session found in two projects' folders is as active as the newest of them", () => {
    written(new Date("2026-12-01T13:00:00.000Z"), ".claude", "projects", "-work-app-moved", "s1.jsonl");
    expect(claudeCodeActivity(target("s1"), { HOME: home })).toEqual(new Date("2026-12-01T13:00:00.000Z"));
  });

  test("gives null for an unknown subagent, session or folder, and for an id that is no file name", () => {
    for (const [session, agent] of [["s1", "a3"], ["s2", "a1"], ["s2", null], ["../-work-app/s1", "a1"], ["s1", "x/../agent-a1"]] as const) {
      expect(claudeCodeActivity(target(session, agent), { HOME: home })).toBeNull();
    }
    expect(claudeCodeActivity(target("s1", "a1"), { HOME: path.join(home, "none") })).toBeNull();
  });
});

describe("Codex", () => {
  const THREAD = "019b4c2e-5f1a-7d30-a8e1-3c4d5e6f7a8b";
  const SESSION = "01a2902c-829e-7a10-b197-8ff1ca60190c";
  beforeEach(() => {
    written(EARLY, ".codex", "sessions", "2026", "11", "30", `rollout-2026-11-30T09-00-00-${SESSION}.jsonl`);
    written(LATE, ".codex", "sessions", "2026", "12", "01", `rollout-2026-12-01T09-00-00-${THREAD}.jsonl`);
  });

  test("gives the last write of the subagent's rollout, and of the session's own with no subagent", () => {
    expect(codexActivity(target(SESSION, THREAD), { HOME: home })).toEqual(LATE);
    expect(codexActivity(target(SESSION), { HOME: home })).toEqual(EARLY);
    expect(codexActivity(target(SESSION), { HOME: "/nowhere", CODEX_HOME: path.join(home, ".codex") })).toEqual(EARLY);
  });

  test("reads the day folders once for the lookups made without a pause, and again for the next ones", async () => {
    const later = "019b4c2e-1111-7d30-a8e1-3c4d5e6f7a8b";
    expect(codexActivity(target(SESSION), { HOME: home })).toEqual(EARLY);
    written(LATE, ".codex", "sessions", "2026", "12", "02", `rollout-2026-12-02T09-00-00-${later}.jsonl`);
    expect(codexActivity(target(SESSION, later), { HOME: home })).toBeNull();
    expect(codexActivity(target(SESSION, THREAD), { HOME: home })).toEqual(LATE);
    await Promise.resolve();
    expect(codexActivity(target(SESSION, later), { HOME: home })).toEqual(LATE);
  });

  test("gives null when no rollout names the thread", () => {
    expect(codexActivity(target(SESSION, "019b4c2e-0000-7d30-a8e1-3c4d5e6f7a8b"), { HOME: home })).toBeNull();
    expect(codexActivity(target(SESSION, THREAD), { HOME: path.join(home, "none") })).toBeNull();
  });

  describe("of a thread with edited messages", () => {
    const PAGE = "019b4c30-0000-7000-8000-000000000001";
    const NEXT_PAGE = "019b4c31-0000-7000-8000-000000000001";
    const NEWEST = new Date("2026-12-01T13:00:00.000Z");
    const page = (at: Date, day: string, time: string, thread: string, id: string) => written(at, ".codex", "sessions", "2026", "12", day, `rollout-2026-12-${day}T${time}-${thread}_${id}.jsonl`);
    const rolloutIn = (day: string, name: string) => path.join(home, ".codex", "sessions", "2026", "12", day, `rollout-2026-12-${day}T${name}.jsonl`);

    test("comes from its newest page", () => {
      page(NEWEST, "02", "09-00-00", THREAD, PAGE);
      expect(codexActivity(target(SESSION, THREAD), { HOME: home })).toEqual(NEWEST);
      expect(rolloutOf(THREAD, { HOME: home })).toBe(rolloutIn("02", `09-00-00-${THREAD}_${PAGE}`));
    });

    test("takes the newest page by its id, as a clock change can put an earlier time in its name", () => {
      page(LATE, "02", "01-50-00", THREAD, PAGE);
      page(NEWEST, "01", "23-10-00", THREAD, NEXT_PAGE);
      expect(codexActivity(target(SESSION, THREAD), { HOME: home })).toEqual(NEWEST);
      expect(rolloutOf(THREAD, { HOME: home })).toBe(rolloutIn("01", `23-10-00-${THREAD}_${NEXT_PAGE}`));
    });

    test("is not that of another thread's page, a page's id or an id that is only the end of a thread's", () => {
      page(NEWEST, "02", "09-00-00", SESSION, PAGE);
      expect(codexActivity(target(SESSION, THREAD), { HOME: home })).toEqual(LATE);
      for (const id of [PAGE, `${SESSION}_${PAGE}`, THREAD.slice(THREAD.indexOf("-") + 1), SESSION.slice(SESSION.lastIndexOf("-") + 1)]) {
        expect(rolloutOf(id, { HOME: home })).toBeNull();
      }
    });
  });
});

describe("the probe over every host", () => {
  test("asks the host's own adapter; Antigravity and a host tmb does not know cannot tell", () => {
    process.env.CLAUDE_CONFIG_DIR = path.join(home, ".claude");
    written(LATE, ".claude", "projects", "-work-app", "s1", "subagents", "agent-a1.jsonl");
    const probe = activityProbeOf(HOST_ADAPTERS);
    expect(probe("claude-code", target("s1", "a1"))).toEqual(LATE);
    expect(adapterById("antigravity").lastActivity).toBeUndefined();
    expect(probe("antigravity", target("s1", "a1"))).toBeNull();
    expect(probe("other", target("s1", "a1"))).toBeNull();
  });
});

describe("the subagent on a Claude Code run", () => {
  function withStore<T>(use: (store: Store) => T): T {
    const opened = openRecord({}, home);
    try {
      return use(opened.store);
    } finally {
      opened.store.close();
    }
  }

  test("is the one whose call named the run's task while the run is open, each among two", () => {
    const planner = { kind: "agent", role: "planner", host: "claude-code" } as const;
    const tasks = withStore((store) => {
      const issueId = store.createIssue(planner, { title: "goal" });
      return ["a", "b"].map((title) => store.appendTask(planner, { issueId, title, spec: "{}", state: "in_progress", worktree: mkdtempSync(path.join(home, "wt-")) }));
    });
    for (const task of tasks) {
      const start = { hook_event_name: "PreToolUse", cwd: home, session_id: "s1", tool_name: "Agent", tool_input: { subagent_type: "worker", prompt: `task_id=${task}` } };
      claudeCode.answerHook("pre-tool-use", JSON.stringify(start), { unattended: false });
    }
    const agents = () => withStore((store) => store.unendedRuns().map((run) => store.runningAgentId(run)));
    expect(agents()).toEqual([null, null]);
    tasks.forEach((task, index) => {
      const input = { hook_event_name: "PreToolUse", cwd: home, session_id: "s1", agent_type: "worker", agent_id: `a${index}`, tool_name: "mcp__tmb__task_brief", tool_input: { id: task } };
      claudeCode.answerHook("pre-tool-use", JSON.stringify(input), { unattended: false });
    });
    expect(agents()).toEqual(["a0", "a1"]);
    // Naming a task binds nothing: only the subagent's start prompt does, which these calls do not give.
    expect(withStore((store) => store.unendedRuns().map((run) => store.boundAgentId(run.id)))).toEqual([null, null]);
  });

  test("is the one of the newest call naming the task since the run began, among decisions of an older tmb and new calls, a stop's left out", () => {
    withStore((store) => {
      const session = store.openSession({ host: "claude-code", hostSessionId: "s1", role: "planner" });
      const planner = { kind: "agent", role: "planner", host: "claude-code", session } as const;
      const task = store.appendTask(planner, { issueId: store.createIssue(planner, { title: "goal" }), title: "a", spec: "{}", state: "in_progress" });
      const run = store.getRun(store.appendRun(planner, { role: "worker", taskId: task, startedAt: "2026-12-01T10:00:00.000Z" }))!;
      const call = (write: typeof writeGateDecision | typeof writeOlderGateDecision, minute: number, hostAgentId: string, fields = {}) =>
        store.backdated(`2026-12-01T10:${minute}:00.000Z`, () => write(store, planner, { event: JSON.stringify({ type: "worker-in-folder", role: "worker", task, hostAgentId, ...fields }), decision: "allow", reason: "ok" }));
      store.backdated("2026-12-01T09:59:00.000Z", () => writeOlderGateDecision(store, planner, { event: JSON.stringify({ type: "worker-in-folder", role: "worker", task, hostAgentId: "before" }), decision: "allow" }));
      expect(store.runningAgentId(run)).toBeNull();
      call(writeOlderGateDecision, 10, "older");
      expect(store.runningAgentId(run)).toBe("older");
      call(writeGateDecision, 20, "newer");
      call(writeGateDecision, 30, "stopped", { type: "after-agent-stop" });
      call(writeGateDecision, 31, "reviewer", { role: "reviewer" });
      expect(store.runningAgentId(run)).toBe("newer");
      call(writeOlderGateDecision, 40, "older");
      expect(store.runningAgentId(run)).toBe("older");
    });
  });
});
