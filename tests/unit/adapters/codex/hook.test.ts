// Codex's hooks through the adapter: the session start's plain text and the session it opens, the
// gate on tmb's tool calls answered as Codex reads a deny, the turn's and the end's hooks, and the
// session a tool call's _meta names. The inputs are Codex's own, as codex-cli 0.179.0 sends them.
import { expectRequestsAsCostAt, workIn } from "../../../lib/model-requests.ts";
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, setSystemTime, spyOn, test } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { adapter } from "../../../../src/adapters/codex/index.ts";
import { ASK_USER_NOTE, ASK_WAIT_MS, HOLD_LIMIT, holdReason, HOOK_TEXT_CAP_BYTES, HOST_NOTE_MAX_BYTES, LOCAL_RUN, SESSION_TEXT_BUDGET_BYTES, START_SUBAGENT_NOTE } from "../../../../src/adapters/codex/host.ts";
import type { ModelUsage, Store } from "../../../../src/engine/index.ts";
import { isolateCodexHome } from "../../../lib/codex-home.ts";
import { writeSettings } from "../../../lib/config.ts";
import { REPO_ROOT } from "../../../lib/paths.ts";
import { useParentClimb } from "../../../lib/test-flag.ts";
import { openRecord, readSettings, subagentRolesOf, withRecordAt } from "../../../lib/record.ts";
import { routed } from "../../../lib/outside-changes.ts";
import { breakRecord as breakRecordOf } from "../../../lib/project.ts";
import { useGateCalls } from "../../../lib/gate-calls.ts";
import { appendOpenTask, codexWorkerName } from "../../../lib/task-fixtures.ts";

/** The engine's heading these tests look for. */
const OPEN_WORK_HEADING = "## Open work in the record";

/** The open runs of `task` end as finished, as the task's close ends them. */
function finishRuns(store: Store, task: string): void {
  for (const run of store.listTaskRuns(task).filter((each) => each.endedAt === null)) store.endRun(PLANNER, run.id, { outcome: "finished" });
}

setDefaultTimeout(30_000);

const gateCalls = useGateCalls();

const SESSION = "01a2902c-829e-7a10-b197-8ff1ca60190c";
const TASK = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
/** A session the user opens has a transcript; none of these tests' files exists, so its readings are empty. */
const TRANSCRIPT = "/none/rollout.jsonl";
const RUN = { unattended: false };

let project: string;

beforeEach(() => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-codex-hook-")));
  const opened = openRecord({}, project);
  opened.store.close();
});

afterEach(() => {
  expectRequestsAsCostAt(project);
  rmSync(project, { recursive: true, force: true });
});

function breakRecord(): void {
  breakRecordOf(project);
}

function withStore<T>(read: (store: Store) => T): T {
  return withRecordAt(project, read);
}

const sessionStart = () =>
  JSON.stringify({ session_id: SESSION, transcript_path: TRANSCRIPT, cwd: project, hook_event_name: "SessionStart", model: "gpt-6-luna", permission_mode: "default", source: "startup" });
const sessionEnd = () => JSON.stringify({ session_id: SESSION, transcript_path: TRANSCRIPT, cwd: project, hook_event_name: "SessionEnd", permission_mode: "default", reason: "other" });
const userPrompt = () =>
  JSON.stringify({ session_id: SESSION, turn_id: "01a2902c-82ac-70e0-9875-26c1341939a6", transcript_path: TRANSCRIPT, cwd: project, hook_event_name: "UserPromptSubmit", model: "gpt-6-luna", permission_mode: "default", prompt: "go on" });
const toolCall = (toolName: string, toolInput: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    session_id: SESSION,
    turn_id: "01a2902c-82ac-70e0-9875-26c1341939a6",
    transcript_path: TRANSCRIPT,
    cwd: project,
    hook_event_name: "PreToolUse",
    model: "gpt-6-luna",
    permission_mode: "default",
    tool_name: toolName,
    tool_input: toolInput,
    tool_use_id: "exec-d8240d65",
    ...extra,
  });

test("refreshes changed Planner host guidance once in the same Codex session", () => {
  expect(adapter.answerHook("session-start", sessionStart(), RUN)).toContain(ASK_USER_NOTE);
  const revision = () => withStore((store) => store.sessions.plannerGuidance(store.sessionOf("codex", SESSION)!.id));
  const startup = revision();
  expect(startup).toMatchObject({ digest: expect.stringMatching(/^[a-f0-9]{64}$/), at: expect.any(String), source: "session-start" });
  expect(adapter.answerHook("user-prompt-submit", userPrompt(), RUN)).toBe("");

  const run = { unattended: true };
  const subagentPrompt = JSON.stringify({ ...JSON.parse(userPrompt()), agent_id: "worker-id", agent_type: "worker" });
  expect(adapter.answerHook("user-prompt-submit", subagentPrompt, run)).toBe("");
  expect(revision()).toEqual(startup);
  const changed = adapter.answerHook("user-prompt-submit", userPrompt(), run) as string;
  expect(changed).toContain("supersedes earlier tmb Planner guidance");
  expect(changed).toContain(START_SUBAGENT_NOTE);
  expect(changed).not.toContain(OPEN_WORK_HEADING);
  expect(changed).not.toContain(ASK_USER_NOTE);
  expect(Buffer.byteLength(changed)).toBeLessThanOrEqual(SESSION_TEXT_BUDGET_BYTES);
  const refreshed = revision();
  expect(refreshed?.source).toBe("user-prompt-submit");
  expect(refreshed?.digest).not.toBe(startup?.digest);
  expect(adapter.answerHook("user-prompt-submit", userPrompt(), run)).toBe("");
  expect(revision()).toEqual(refreshed);
});

describe("the session start", () => {
  test("prints the role and the project's state as plain text and opens the record's session under Codex's session_id", () => {
    const text = adapter.answerHook("session-start", sessionStart(), RUN);
    expect(typeof text).toBe("string");
    expect(text as string).toContain("bro");
    expect(text as string).toContain(OPEN_WORK_HEADING);
    expect(() => JSON.parse(text as string)).toThrow();
    expect(withStore((store) => store.sessionOf("codex", SESSION))).toMatchObject({ host: "codex", hostSessionId: SESSION, endedAt: null, launchFolder: "." });
  });

  describe("in a folder of the project", () => {
    // The record is found from a subfolder, a climb the test flag turns off.
    useParentClimb();

    test("records the input's cwd as the folder the session was launched in", () => {
      const repo = path.join(project, "shop");
      mkdirSync(repo);
      adapter.answerHook("session-start", JSON.stringify({ ...JSON.parse(sessionStart()), cwd: repo }), RUN);
      expect(withStore((store) => store.sessionOf("codex", SESSION)!.launchFolder)).toBe("shop");
    });
  });

  test("records no launch folder when the input holds no cwd, though the hook's own folder finds the project", () => {
    const { cwd: _cwd, ...input } = JSON.parse(sessionStart()) as Record<string, unknown>;
    const before = process.cwd();
    process.chdir(project);
    try {
      expect(adapter.answerHook("session-start", JSON.stringify(input), RUN) as string).toContain(OPEN_WORK_HEADING);
    } finally {
      process.chdir(before);
    }
    expect(withStore((store) => store.sessionOf("codex", SESSION))).toMatchObject({ endedAt: null, launchFolder: null });
  });

  test("in a local session, fits Codex's byte budget with the planner's local instruction first, then the whole role and what was left out, at startup, resume and compaction", () => {
    const localRun = { unattended: false, localSession: { server: "http://127.0.0.1:11434", model: "gpt-oss:20b" } };
    const human = { kind: "human" } as const;
    const record = openRecord({}, project);
    try {
      for (let i = 1; i <= 20; i++) record.store.createIssue(human, { title: `Existing issue ${i} with enough detail to look like a real project item` });
      record.builtAt("a".repeat(40));
      const graph = record.openGraph();
      try {
        for (let i = 1; i <= 14; i++) {
          graph
            .query("INSERT INTO dirs (layer, path, parent, depth, file_count, summary) VALUES ('base', ?, 'src', 2, 5, ?)")
            .run(`src/module-${String(i).padStart(2, "0")}`, `Handles module ${i} responsibilities in the project.`);
        }
      } finally {
        graph.close();
      }
    } finally {
      record.store.close();
    }
    // Baseline start so subsequent issues are "added since the last start".
    adapter.answerHook("session-start", sessionStart(), localRun);

    const roleOf = (name: "planner" | "reviewer"): string => {
      const file = readFileSync(path.join(REPO_ROOT, "prompts", "roles", name, "ROLE.md"), "utf8");
      return file.slice(file.indexOf("\n---\n", 3) + 5).trim();
    };
    const emptyDir = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-codex-role-")));
    const wholeRole = (() => {
      try {
        return (adapter.answerHook("session-start", JSON.stringify({ ...JSON.parse(sessionStart()), cwd: emptyDir }), RUN) as string).trim();
      } finally {
        rmSync(emptyDir, { recursive: true, force: true });
      }
    })();
    expect(wholeRole).toStartWith(roleOf("planner"));
    const endSentence = "Leave out each optional input of a tool that you do not need.";
    for (const source of ["startup", "resume", "compact"]) {
      withStore((store) => {
        for (let i = 1; i <= 10; i++) store.createIssue(human, { title: `New ${source} issue ${i} added since the last session start` });
      });
      const input = JSON.stringify({ ...JSON.parse(sessionStart()), source });
      const localText = adapter.answerHook("session-start", input, localRun) as string;
      expect(Buffer.byteLength(localText, "utf8")).toBeLessThanOrEqual(SESSION_TEXT_BUDGET_BYTES);
      expect(Buffer.byteLength(localText, "utf8")).toBeLessThanOrEqual(HOOK_TEXT_CAP_BYTES);
      expect(localText).toStartWith("tmb's tools are named ");
      expect(localText).toContain("mcp__tmb__issue_create");
      expect(localText).toContain("mcp__tmb__code_graph_find");
      expect(localText).toContain('pass role "planner"');
      expect(localText).toContain(LOCAL_RUN.plannerStartNote);
      expect(localText).toContain(endSentence);
      expect(localText).toContain(wholeRole);
      expect(localText.indexOf(endSentence)).toBeLessThan(localText.indexOf("# You are bro"));
      expect(localText).toMatch(/…and \d+ older open issues; issue_list shows them all\.|…cut to fit tmb's budget of \d+ bytes for this text; issue_list, feature_list, task_list, settings_get and code_graph_map show the rest\./);
      expect(localText).not.toContain(START_SUBAGENT_NOTE);
      expect(localText).not.toContain("spawn_agent");
    }
  });

  test("in a hosted session, keeps START_SUBAGENT_NOTE under the host note heading after the role, unchanged", () => {
    const hostedText = adapter.answerHook("session-start", sessionStart(), RUN) as string;
    expect(hostedText).toStartWith("# You are bro");
    expect(hostedText).toContain(`## On this host\n\n${START_SUBAGENT_NOTE}`);
    expect(hostedText.indexOf("# You are bro")).toBeLessThan(hostedText.indexOf(`## On this host\n\n${START_SUBAGENT_NOTE}`));
    expect(hostedText).not.toContain(LOCAL_RUN.plannerStartNote);
  });

  test("tells an attended planner to ask with Codex's own card, wait in the turn and fall back to plain text, and an unattended one nothing of it", () => {
    const text = adapter.answerHook("session-start", sessionStart(), RUN) as string;
    expect(text).toContain(`${START_SUBAGENT_NOTE}\n\n${ASK_USER_NOTE}`);
    for (const said of ["User's choice: `request_user_input_async` unasked, max 4 questions; `clock.sleep` 300000 ms, again after a partial reply.", "No tool or reply: open ones as numbered text with options.", "Claim no card; no Plan mode."]) expect(ASK_USER_NOTE).toContain(said);
    expect(adapter.answerHook("session-start", sessionStart(), { ...RUN, unattended: true }) as string).not.toContain("request_user_input_async");
  });

  test("keeps the two notes together within the host note's limit", () => {
    expect(Buffer.byteLength(`${START_SUBAGENT_NOTE}\n\n${ASK_USER_NOTE}`, "utf8")).toBeLessThanOrEqual(HOST_NOTE_MAX_BYTES);
  });

  test("with many issues including Chinese and emoji titles, fits Codex's 10,000-byte limit with the whole planner role, the subagent note and what was left out, at startup, resume and compaction", () => {
    const human = { kind: "human" } as const;
    withStore((store) => {
      for (let i = 1; i <= 40; i++) {
        const title = i % 2 === 0 ? `修复会话启动截断问题 ${i} 🚀🔧 中文标题测试` : `Issue ${i} with enough detail to exceed Codex's hook text cap in a busy project`;
        store.createIssue(human, { title });
      }
    });
    const emptyDir = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-codex-role-")));
    const wholeRole = (() => {
      try {
        return (adapter.answerHook("session-start", JSON.stringify({ ...JSON.parse(sessionStart()), cwd: emptyDir }), RUN) as string).trim();
      } finally {
        rmSync(emptyDir, { recursive: true, force: true });
      }
    })();

    for (const source of ["startup", "resume", "compact"]) {
      const input = JSON.stringify({ ...JSON.parse(sessionStart()), source });
      const text = adapter.answerHook("session-start", input, RUN) as string;
      expect(Buffer.byteLength(text, "utf8")).toBeLessThanOrEqual(SESSION_TEXT_BUDGET_BYTES);
      expect(Buffer.byteLength(text, "utf8")).toBeLessThanOrEqual(HOOK_TEXT_CAP_BYTES);
      expect(text).toContain(wholeRole);
      expect(text).toContain(`## On this host\n\n${START_SUBAGENT_NOTE}\n\n${ASK_USER_NOTE}`);
      expect(text.indexOf(wholeRole)).toBeLessThan(text.indexOf(`## On this host\n\n${START_SUBAGENT_NOTE}`));
      expect(text).toMatch(/…and \d+ older open issues; issue_list shows them all\.|…cut to fit tmb's budget of \d+ bytes for this text; issue_list, feature_list, task_list, settings_get and code_graph_map show the rest\./);
      expect(text).not.toContain("\uFFFD");
      expect(text.isWellFormed()).toBe(true);
    }
  });

  test("as a reviewer host, fits the same byte budget and keeps the whole reviewer role", () => {
    const reviewerProject = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-codex-reviewer-")));
    try {
      openRecord({ host_roles: { codex: "reviewer" } }, reviewerProject).close();
      const file = readFileSync(path.join(REPO_ROOT, "prompts", "roles", "reviewer", "ROLE.md"), "utf8");
      const reviewerBody = file.slice(file.indexOf("\n---\n", 3) + 5).trim();
      const input = JSON.stringify({ ...JSON.parse(sessionStart()), cwd: reviewerProject });
      const text = adapter.answerHook("session-start", input, { ...RUN, refresh: () => "中文🚀".repeat(2_000) }) as string;
      expect(Buffer.byteLength(text, "utf8")).toBeLessThanOrEqual(SESSION_TEXT_BUDGET_BYTES);
      expect(Buffer.byteLength(text, "utf8")).toBeLessThanOrEqual(HOOK_TEXT_CAP_BYTES);
      expect(text).toContain(reviewerBody);
      expect(text).toMatch(/…cut to fit tmb's budget of \d+ bytes for this text; issue_list, feature_list, task_list, settings_get and code_graph_map show the rest\./);
      expect(text.isWellFormed()).toBe(true);
    } finally {
      rmSync(reviewerProject, { recursive: true, force: true });
    }
  });

  test("hosted and local, with 1 and 40 open issues, keeps the refreshed files and doctor lines at resume and delivers an outside note exactly once within 10,000 bytes", () => {
    const human = { kind: "human" } as const;
    const emptyDir = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-codex-role-")));
    const wholeRole = (() => {
      try {
        return (adapter.answerHook("session-start", JSON.stringify({ ...JSON.parse(sessionStart()), cwd: emptyDir }), RUN) as string).trim();
      } finally {
        rmSync(emptyDir, { recursive: true, force: true });
      }
    })();

    for (const mode of ["hosted", "local"] as const) {
      for (const issueCount of [1, 40]) {
        const dir = realpathSync(mkdtempSync(path.join(tmpdir(), `tmb-codex-spill-${mode}-${issueCount}-`)));
        try {
          const opened = openRecord({}, dir);
          let firstIssueId = "";
          try {
            for (let i = 1; i <= issueCount; i++) {
              const id = opened.store.createIssue(human, { title: `Open issue ${i} in ${mode} mode with enough text to fill the state` });
              if (i === 1) firstIssueId = id;
            }
          } finally {
            opened.store.close();
          }
          const runBase = mode === "local" ? { unattended: false, localSession: { server: "http://127.0.0.1:11434", model: "gpt-oss:20b" } } : { unattended: false };
          const startInput = JSON.stringify({ ...JSON.parse(sessionStart()), cwd: dir, source: "startup" });
          const resumeInput = JSON.stringify({ ...JSON.parse(sessionStart()), cwd: dir, source: "resume" });
          const promptInput = JSON.stringify({ ...JSON.parse(userPrompt()), cwd: dir });

          // The first start sets where the news begins.
          adapter.answerHook("session-start", startInput, runBase);

          // Add a note outside the chat after the first start.
          const noteBody = `Dashboard note added outside chat (${mode}, ${issueCount})`;
          withRecordAt(dir, (store) => store.appendComment(human, { issueId: firstIssueId, kind: "note", body: noteBody }));

          const refreshedLine = "Refreshed Codex host files after tmb update.";
          const doctorLine = "2 things need a look; run tmb doctor.";
          const resumed = adapter.answerHook("session-start", resumeInput, {
            ...runBase,
            refresh: () => refreshedLine,
            doctor: () => doctorLine,
          }) as string;
          const firstTurn = adapter.answerHook("user-prompt-submit", promptInput, runBase) as string;
          const secondTurn = adapter.answerHook("user-prompt-submit", promptInput, runBase) as string;

          expect(Buffer.byteLength(resumed, "utf8")).toBeLessThanOrEqual(HOOK_TEXT_CAP_BYTES);
          expect(Buffer.byteLength(firstTurn, "utf8")).toBeLessThanOrEqual(HOOK_TEXT_CAP_BYTES);
          expect(Buffer.byteLength(secondTurn, "utf8")).toBeLessThanOrEqual(HOOK_TEXT_CAP_BYTES);
          expect(resumed).toContain(wholeRole);
          if (mode === "hosted") expect(resumed).toContain(`## On this host\n\n${START_SUBAGENT_NOTE}`);
          else expect(resumed).toContain(LOCAL_RUN.plannerStartNote);
          expect(resumed).toContain(refreshedLine);
          expect(resumed).toContain(doctorLine);

          const occurrences = [resumed, firstTurn].filter((text) => text.includes(noteBody)).length;
          expect(occurrences).toBe(1);
          expect(secondTurn).not.toContain(noteBody);
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
      }
    }
  });

  test("with 3 and 40 edits that gave way to GitHub, names each exactly once over session start and turns, only marking what was sent, within 10,000 bytes", () => {
    const human = { kind: "human" } as const;
    const syncer = { kind: "tmb", source: "syncer" } as const;
    const emptyDir = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-codex-role-")));
    const wholeRole = (() => {
      try {
        return (adapter.answerHook("session-start", JSON.stringify({ ...JSON.parse(sessionStart()), cwd: emptyDir }), RUN) as string).trim();
      } finally {
        rmSync(emptyDir, { recursive: true, force: true });
      }
    })();

    for (const editCount of [3, 40]) {
      const dir = realpathSync(mkdtempSync(path.join(tmpdir(), `tmb-codex-pending-${editCount}-`)));
      try {
        const opened = openRecord({}, dir);
        const issueIds: string[] = [];
        const changeEventIds = new Map<string, string>();
        try {
          for (let i = 1; i <= editCount; i++) {
            const issueId = opened.store.mirror.createMirrored(syncer, "issue", {
              title: `Mirrored issue ${i} with a descriptive title`,
              state: "open",
              remote: "github.com/o/r",
              remote_id: `I${i}`,
              remote_url: `https://github.com/o/r/issues/${i}`,
            });
            issueIds.push(issueId);
            const change = opened.store.pendingChanges.keep(human, {
              issueId,
              field: "title",
              value: `Mine ${i}`,
              base: `Old ${i}`,
              baseUpdatedAt: null,
              askedAt: new Date().toISOString(),
              state: "waiting",
              why: null,
              theirs: null,
            });
            opened.store.pendingChanges.update(syncer, change.id, { state: "superseded", why: "GitHub's change is newer" });
            const supersededEvent = opened.store.history(change.id).find((event) => event.data.state === "superseded")!;
            changeEventIds.set(issueId, supersededEvent.id);
          }
        } finally {
          opened.store.close();
        }

        const startInput = JSON.stringify({ ...JSON.parse(sessionStart()), cwd: dir, source: "startup" });
        const promptInput = JSON.stringify({ ...JSON.parse(userPrompt()), cwd: dir });

        const texts: string[] = [];
        const startText = adapter.answerHook("session-start", startInput, RUN) as string;
        expect(Buffer.byteLength(startText, "utf8")).toBeLessThanOrEqual(HOOK_TEXT_CAP_BYTES);
        expect(startText).toContain(wholeRole);
        expect(startText).toContain(`## On this host\n\n${START_SUBAGENT_NOTE}`);
        texts.push(startText);

        const expectedLine = (issueId: string, index: number) => `- title of ${issueId} "Mirrored issue ${index} with a descriptive title", "https://github.com/o/r/issues/${index}"`;

        // Every edit marked as told after session start must appear whole in startText.
        const toldEvents = () => withRecordAt(dir, (store) => store.deliveries.ofEvents([...changeEventIds.values()]).flatMap(({ eventId, toldAt }) => (toldAt === null ? [] : [eventId])));
        const toldAfterStart = toldEvents();
        for (const [index, issueId] of issueIds.entries()) {
          const eventId = changeEventIds.get(issueId)!;
          if (toldAfterStart.includes(eventId)) {
            expect(startText).toContain(expectedLine(issueId, index + 1));
          }
        }

        // Drain remaining turns (with safety bound).
        for (let step = 0; step < 20; step++) {
          const turnText = adapter.answerHook("user-prompt-submit", promptInput, RUN) as string;
          expect(Buffer.byteLength(turnText, "utf8")).toBeLessThanOrEqual(HOOK_TEXT_CAP_BYTES);
          const toldNow = toldEvents();
          if (turnText === "") break;
          texts.push(turnText);
          // Every edit newly marked as told must appear whole in one of the sent texts so far.
          for (const [index, issueId] of issueIds.entries()) {
            const eventId = changeEventIds.get(issueId)!;
            if (toldNow.includes(eventId)) {
              expect(texts.some((text) => text.includes(expectedLine(issueId, index + 1)))).toBe(true);
            }
          }
        }

        // Each of the editCount edits is named whole exactly once across session start + turns.
        for (const [index, issueId] of issueIds.entries()) {
          const line = expectedLine(issueId, index + 1);
          const count = texts.reduce((sum, text) => sum + (text.split(line).length - 1), 0);
          expect(count).toBe(1);
        }

        // One more turn repeats nothing.
        expect(adapter.answerHook("user-prompt-submit", promptInput, RUN)).toBe("");
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  test("an oversized outside change (10 failed checks with 3 long Chinese failure names each) and a user's note after it are both told within two turns, each at most 10,000 bytes", () => {
    const human = { kind: "human" } as const;
    const syncer = { kind: "tmb", source: "syncer" } as const;
    const startInput = JSON.stringify({ ...JSON.parse(sessionStart()), cwd: project, source: "startup" });
    const promptInput = JSON.stringify({ ...JSON.parse(userPrompt()), cwd: project });

    let issueId = "";
    let prId = "";
    withStore((store) => {
      issueId = store.createIssue(human, { title: "Ship feature" });
      const feature = store.createFeature(PLANNER, { name: "feat/ci", baseBranch: "main", baseCommit: "abc1234" });
      prId = store.mirror.createMirrored(syncer, "pull_request", {
        repo_id: store.mirror.repoId(syncer, "."),
        url: "https://github.com/o/r/pull/26",
        state: "open",
        checks: "pending",
        remote: "github.com/o/r",
        remote_id: "P26",
        feature_id: feature,
        link_source: "tmb",
      });
    });

    // The first start sets where the news begins.
    adapter.answerHook("session-start", startInput, RUN);

    const noteBody = "Please prioritize fixing the flaky check first";
    withStore((store) => {
      store.mirror.updateMirrored(syncer, "pull_request", prId, { head_commit: "aaa1111", checks: "failure" });
      store.recordFailedChecks(
        syncer,
        prId,
        Array.from({ length: 10 }, (_, n) => ({
          remoteId: `CR${n}`,
          name: `ci-job-${n}`,
          headCommit: "aaa1111",
          conclusion: "failure",
          endedAt: null,
          url: `https://ci.example/runs/${n}`,
          failures: Array.from({ length: 3 }, (_, k) => `测试失败详情_${n}_${k}_${"𠮷".repeat(70)}`),
        })),
      );
      store.appendComment(human, { issueId, kind: "note", body: noteBody });
    });

    const firstTurn = adapter.answerHook("user-prompt-submit", promptInput, RUN) as string;
    const secondTurn = adapter.answerHook("user-prompt-submit", promptInput, RUN) as string;
    const thirdTurn = adapter.answerHook("user-prompt-submit", promptInput, RUN) as string;

    expect(Buffer.byteLength(firstTurn, "utf8")).toBeLessThanOrEqual(HOOK_TEXT_CAP_BYTES);
    expect(Buffer.byteLength(secondTurn, "utf8")).toBeLessThanOrEqual(HOOK_TEXT_CAP_BYTES);
    expect(firstTurn).toContain("pull request #26 https://github.com/o/r/pull/26");
    expect(firstTurn).toContain('checks failed: "failure"');
    expect(firstTurn).toContain("failed_check_list");
    expect(firstTurn).toContain("cut to fit");
    const both = [firstTurn, secondTurn];
    expect(both.filter((text) => text.includes(noteBody))).toHaveLength(1);
    expect(thirdTurn).toBe("");
  });

  test("12 long failed checks, 30 comments and 8 short failed checks on one head commit stay within 9,500 bytes a turn and tell every comment", () => {
    const human = { kind: "human" } as const;
    const syncer = { kind: "tmb", source: "syncer" } as const;
    const startInput = JSON.stringify({ ...JSON.parse(sessionStart()), cwd: project, source: "startup" });
    const promptInput = JSON.stringify({ ...JSON.parse(userPrompt()), cwd: project });

    let issueId = "";
    let prId = "";
    withStore((store) => {
      issueId = store.createIssue(human, { title: "Many checks and comments" });
      const feature = store.createFeature(PLANNER, { name: "feat/ci-cut", baseBranch: "main", baseCommit: "abc1234" });
      prId = store.mirror.createMirrored(syncer, "pull_request", {
        repo_id: store.mirror.repoId(syncer, "."),
        url: "https://github.com/o/r/pull/27",
        state: "open",
        checks: "pending",
        remote: "github.com/o/r",
        remote_id: "P27",
        feature_id: feature,
        link_source: "tmb",
      });
    });

    // The first start sets where the news begins.
    adapter.answerHook("session-start", startInput, RUN);

    const commentTags: string[] = [];
    withStore((store) => {
      store.mirror.updateMirrored(syncer, "pull_request", prId, { head_commit: "eee5555", checks: "failure" });
      store.recordFailedChecks(
        syncer,
        prId,
        Array.from({ length: 12 }, (_, n) => ({
          remoteId: `LONG_CR_${n}`,
          name: `long-ci-job-${n}`,
          headCommit: "eee5555",
          conclusion: "failure",
          endedAt: null,
          url: `https://ci.example/runs/long-${n}`,
          failures: Array.from({ length: 3 }, (_, k) => `长测试失败名称_${n}_${k}_${"测".repeat(70)}`),
        })),
      );
      for (let i = 1; i <= 30; i++) {
        const tag = `CODEX_CMT_${String(i).padStart(2, "0")}`;
        commentTags.push(tag);
        store.mirror.createMirrored(syncer, "comment", {
          issue_id: issueId,
          kind: "comment",
          body: `${tag} ${"评".repeat(70)}`,
          url: `https://github.com/o/r/issues/27#issuecomment-${i}-${"a".repeat(120)}`,
          remote: "github.com/o/r",
          remote_id: `CODEX_C_${i}`,
          remote_author: "mia",
          author_association: "MEMBER",
        });
      }
      // The short checks are read after the line was routed, so they are news of their own until it names them.
      routed(store, store.sessionOf("codex", JSON.parse(promptInput).session_id)!.id);
      store.recordFailedChecks(
        syncer,
        prId,
        Array.from({ length: 8 }, (_, n) => ({
          remoteId: `SHORT_CR_${n}`,
          name: `short-${n}`,
          headCommit: "eee5555",
          conclusion: "failure",
          endedAt: null,
          url: null,
          failures: [],
        })),
      );
    });

    const turns: string[] = [];
    for (let step = 0; step < 20; step++) {
      const text = adapter.answerHook("user-prompt-submit", promptInput, RUN) as string;
      expect(Buffer.byteLength(text, "utf8")).toBeLessThanOrEqual(SESSION_TEXT_BUDGET_BYTES);
      if (text === "") break;
      turns.push(text);
    }
    expect(turns.length).toBeGreaterThan(0);
    expect(turns[0]).toContain('checks failed: "failure" (20 failed checks)');
    expect(turns[0]).toContain("failed_check_list");
    for (const tag of commentTags) {
      const count = turns.reduce((sum, text) => sum + (text.split(tag).length - 1), 0);
      expect(count).toBe(1);
    }
    expect(adapter.answerHook("user-prompt-submit", promptInput, RUN)).toBe("");
  });

  test("with 90 old issues and 19 new ones with long titles, one start and the turns after it tell each new one once and the count of the old ones once", () => {
    const syncer = { kind: "tmb", source: "syncer" } as const;
    const startInput = JSON.stringify({ ...JSON.parse(sessionStart()), cwd: project, source: "startup" });
    const resumeInput = JSON.stringify({ ...JSON.parse(sessionStart()), cwd: project, source: "resume" });
    const promptInput = JSON.stringify({ ...JSON.parse(userPrompt()), cwd: project });

    // The first start sets where the news begins.
    adapter.answerHook("session-start", startInput, RUN);

    const newIssueIds: string[] = [];
    withStore((store) => {
      for (let i = 1; i <= 90; i++) {
        store.mirror.createMirrored(syncer, "issue", {
          title: `Old issue ${i}`,
          state: "open",
          remote: "github.com/o/r",
          remote_id: `OLD${i}`,
          remote_url: `https://github.com/o/r/issues/old-${i}`,
          past: true,
        });
      }
      for (let i = 1; i <= 19; i++) {
        const id = store.mirror.createMirrored(syncer, "issue", {
          title: `新问题_${i}_${"长标题内容".repeat(20)}`,
          state: "open",
          remote: "github.com/o/r",
          remote_id: `NEW${i}`,
          remote_url: `https://github.com/o/r/issues/new-${i}-${"a".repeat(240)}`,
          remote_author: "mia",
          author_association: "MEMBER",
        });
        newIssueIds.push(id);
      }
    });

    const texts: string[] = [];
    const resumed = adapter.answerHook("session-start", resumeInput, RUN) as string;
    expect(Buffer.byteLength(resumed, "utf8")).toBeLessThanOrEqual(HOOK_TEXT_CAP_BYTES);
    texts.push(resumed);

    for (let step = 0; step < 20; step++) {
      const turnText = adapter.answerHook("user-prompt-submit", promptInput, RUN) as string;
      expect(Buffer.byteLength(turnText, "utf8")).toBeLessThanOrEqual(HOOK_TEXT_CAP_BYTES);
      if (turnText === "") break;
      texts.push(turnText);
    }

    const oldCount = texts.reduce((sum, text) => sum + (text.split("A whole read of the remote brought in 90 issues").length - 1), 0);
    expect(oldCount).toBe(1);
    for (const id of newIssueIds) {
      const count = texts.reduce((sum, text) => sum + (text.split(`- ${id} `).length - 1), 0);
      expect(count).toBe(1);
    }
    expect(adapter.answerHook("user-prompt-submit", promptInput, RUN)).toBe("");
  });

  test("hosted and local, with a freeze, refreshed files, doctor and 10 edits that gave way to GitHub, holds the freeze line and the planner's attribution lines within 10,000 bytes with the whole role", () => {
    const human = { kind: "human" } as const;
    const syncer = { kind: "tmb", source: "syncer" } as const;
    const emptyDir = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-codex-role-")));
    const wholeRole = (() => {
      try {
        return (adapter.answerHook("session-start", JSON.stringify({ ...JSON.parse(sessionStart()), cwd: emptyDir }), RUN) as string).trim();
      } finally {
        rmSync(emptyDir, { recursive: true, force: true });
      }
    })();

    for (const mode of ["hosted", "local"] as const) {
      const dir = realpathSync(mkdtempSync(path.join(tmpdir(), `tmb-codex-freeze-attr-${mode}-`)));
      try {
        const opened = openRecord({}, dir);
        try {
          opened.store.recordFreeze(human, { reason: "release freeze" });
          for (let i = 1; i <= 10; i++) {
            const issueId = opened.store.mirror.createMirrored(syncer, "issue", {
              title: `Mirrored issue ${i} with a descriptive title`,
              state: "open",
              remote: "github.com/o/r",
              remote_id: `I${i}`,
              remote_url: `https://github.com/o/r/issues/${i}`,
            });
            const change = opened.store.pendingChanges.keep(human, {
              issueId,
              field: "title",
              value: `Mine ${i}`,
              base: `Old ${i}`,
              baseUpdatedAt: null,
              askedAt: new Date().toISOString(),
              state: "waiting",
              why: null,
              theirs: null,
            });
            opened.store.pendingChanges.update(syncer, change.id, { state: "superseded", why: "GitHub's change is newer" });
          }
        } finally {
          opened.store.close();
        }

        const runBase = {
          unattended: false,
          refresh: () => "Refreshed Codex host files after tmb update.",
          doctor: () => "2 things need a look; run tmb doctor.",
          ...(mode === "local" ? { localSession: { server: "http://127.0.0.1:11434", model: "gpt-oss:20b" } } : {}),
        };
        const startInput = JSON.stringify({ ...JSON.parse(sessionStart()), cwd: dir, source: "startup" });
        const text = adapter.answerHook("session-start", startInput, runBase) as string;

        expect(Buffer.byteLength(text, "utf8")).toBeLessThanOrEqual(HOOK_TEXT_CAP_BYTES);
        expect(text).toContain(wholeRole);
        expect(text).toContain("release freeze");
        expect(text).toContain("## Attribution lines");
        expect(text).toContain("Powered by [Trust My Bot]");
        expect(text).toContain(mode === "local" ? "Posted by gpt-oss via [Trust My Bot]" : "Posted by Codex via [Trust My Bot]");
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });
});

describe("a tool call", () => {
  test("of a tmb tool a worker names its task with is asked of the gate under the session and allowed with no output", () => {
    expect(adapter.answerHook("pre-tool-use", toolCall("mcp__tmb__task_close", { id: TASK }), RUN)).toBe("");
    expect(adapter.answerHook("pre-tool-use", toolCall("mcp__tmb__task_brief", { id: TASK.toLowerCase(), role: "worker" }), RUN)).toBe("");
    const decisions = gateCalls();
    expect(decisions.map((row) => [JSON.parse(row.event).type, row.decision])).toEqual([
      ["worker-in-folder", "allow"],
      ["worker-in-folder", "allow"],
    ]);
    for (const decision of decisions) expect(decision.createdBy).toMatchObject({ kind: "agent", host: "codex" });
    expect(decisions[0]!.sessionId).toBe(withStore((store) => store.sessionOf("codex", SESSION)!.id));
  });

  test("the engine denies ends with exit code 2 and the engine's reason on stderr", () => {
    breakRecord();
    const reply = adapter.answerHook("pre-tool-use", toolCall("mcp__tmb__task_close", { id: TASK }), RUN);
    expect(reply).toEqual({ stdout: "", stderr: expect.stringContaining("cannot read the project's record"), exitCode: 2 });
  });

  test("of a tmb tool that needs a run open asks the engine, which finds no run of the main agent to reopen", () => {
    expect(adapter.answerHook("pre-tool-use", toolCall("mcp__tmb__feature_brief", { name: "x" }), RUN)).toBe("");
    breakRecord();
    expect(adapter.answerHook("pre-tool-use", toolCall("mcp__tmb__feature_brief", { name: "x" }), RUN)).toMatchObject({ exitCode: 2 });
  });

  test("the ordinary shared-hook path is silent and parses the same payload once across lease lookups", () => {
    const input = toolCall("exec_command", { cmd: "git status" }, { transcript_path: null });
    const parse = spyOn(JSON, "parse");
    try {
      expect(adapter.sharedHookStaysSilent(input)).toBe(false);
      expect(adapter.sessionProject(input)).toBe(project);
      expect(adapter.answerHook("pre-tool-use", input, RUN)).toBe("");
      expect(adapter.sessionProject(input)).toBe(project);
      expect(adapter.sessionId(input)).toBe(SESSION);
      expect(parse.mock.calls.filter(([text]) => text === input)).toHaveLength(1);
    } finally {
      parse.mockRestore();
    }
    expect(gateCalls()).toEqual([]);
  });

  test("of any other tool, or a naming call with no task id, raises nothing", () => {
    for (const input of [toolCall("shell", { command: ["ls"] }), toolCall("mcp__tmb__issue_list", {}), toolCall("mcp__tmb__task_close", {}), JSON.stringify({ cwd: project, hook_event_name: "PreToolUse" })]) {
      expect(adapter.answerHook("pre-tool-use", input, RUN)).toBe("");
    }
    expect(gateCalls()).toEqual([]);
  });
});

describe("the turn and the end", () => {
  test("a prompt answers with what changed outside the chat as plain text, nothing when nothing did", () => {
    adapter.answerHook("session-start", sessionStart(), RUN);
    expect(adapter.answerHook("user-prompt-submit", userPrompt(), RUN)).toBe("");
  });

  test("the session's end ends the record's session, with no cost, and says nothing", () => {
    adapter.answerHook("session-start", sessionStart(), RUN);
    expect(adapter.answerHook("session-end", sessionEnd(), RUN)).toBe("");
    const session = withStore((store) => store.sessionOf("codex", SESSION));
    expect(session!.endedAt).not.toBeNull();
    expect(session!.cost).toBeNull();
  });

  test("an unknown hook or input that is no JSON throws, for `tmb hook` to report", () => {
    expect(() => adapter.answerHook("post-tool-use", sessionEnd(), RUN)).toThrow("unknown hook event 'post-tool-use'");
    expect(() => adapter.answerHook("pre-tool-use", "{not json", RUN)).toThrow();
  });
});

describe("what the command line reads from Codex's input", () => {
  // Under a test run tmb does not walk up from the cwd, so the cwd here is the project's own folder.
  test("the project is the input's cwd, and the session is its session_id", () => {
    expect(adapter.sessionProject(JSON.stringify({ cwd: project }))).toBe(project);
    expect(adapter.sessionId(sessionStart())).toBe(SESSION);
    expect(adapter.sessionId(JSON.stringify({ cwd: project }))).toBeNull();
    expect(adapter.sessionProject("{not json")).toBeNull();
    expect(adapter.sessionId("{not json")).toBeNull();
  });

  test("a tool call's session is its _meta's sessionId, none when the call names none", () => {
    expect(adapter.toolCallSessionId({ sessionId: SESSION, turnId: "t", model: "gpt-6-luna" })).toBe(SESSION);
    for (const meta of [undefined, null, "x", { sessionId: "  " }, { sessionId: 7 }, { progressToken: 1 }]) expect(adapter.toolCallSessionId(meta)).toBeNull();
  });
});

// The tool server refuses a subagent's change_claim on this answer (tests/unit/engine/tools/tool-call-session.test.ts).
describe("whether a tool call's _meta shows a subagent", () => {
  const THREAD = "01a2902c-9a10-7c31-8f7e-5b1d2c3e4f60";
  const turn = (thread_source: string) => ({ "x-codex-turn-metadata": { thread_source, model: "gpt-6-luna" } });

  test.each<[string, unknown, boolean]>([
    ["a subagent's turn", { sessionId: SESSION, threadId: THREAD, ...turn("subagent") }, true],
    ["a thread other than the session, with no thread_source", { sessionId: SESSION, threadId: THREAD }, true],
    ["the main thread", { sessionId: SESSION, threadId: SESSION, ...turn("user") }, false],
    ["a user's thread whose id differs", { sessionId: SESSION, threadId: THREAD, ...turn("user") }, false],
    ["the session alone", { sessionId: SESSION }, false],
    ["a thread and no session", { threadId: THREAD }, false],
    ["neither", { progressToken: 1 }, false],
    ["nothing", undefined, false],
  ])("%s", (_, meta, shown) => {
    expect(adapter.isSubagentCall(meta)).toBe(shown);
  });
});

// Inside a subagent codex-cli 0.179.0 adds agent_type, the agent file's name, and agent_id, its thread id.
const AGENT_ID = "019b4c2e-5f1a-7d30-a8e1-3c4d5e6f7a8b";
const inSubagent = (role: string) => ({ agent_type: role, agent_id: AGENT_ID });
const subagentHook = (hookEventName: string, role: string) =>
  JSON.stringify({ session_id: SESSION, turn_id: "t2", transcript_path: null, cwd: project, hook_event_name: hookEventName, model: "gpt-6-luna", permission_mode: "default", ...inSubagent(role) });
const spawn = (toolInput: Record<string, unknown>) => toolCall("collaborationspawn_agent", { task_name: "work", fork_turns: 0, ...toolInput });
const PLANNER = { kind: "agent", role: "planner", host: "codex" } as const;

/** A task in progress whose worktree folder exists. */
function openTask(): string {
  return withStore((store) => appendOpenTask(store, project, PLANNER));
}

function taskName(id: string): string {
  return withStore((store) => codexWorkerName(store, id));
}

function agentRollout(name: string, agentId = AGENT_ID, parent = SESSION): string {
  const file = path.join(project, `agent-${agentId}.jsonl`);
  writeFileSync(file, JSON.stringify({ type: "session_meta", payload: { id: agentId, source: { subagent: { thread_spawn: { agent_path: `/root/${name}`, parent_thread_id: parent } } } } }) + "\n");
  return file;
}

function targetedHook(event: string, role: string, name: string, agentId = AGENT_ID, parent = SESSION): string {
  const key = event === "SubagentStart" ? "transcript_path" : "agent_transcript_path";
  return JSON.stringify({ ...JSON.parse(subagentHook(event, role)), agent_id: agentId, [key]: agentRollout(name, agentId, parent) });
}

const lastEvent = () => JSON.parse(gateCalls().at(-1)!.event) as Record<string, unknown>;

describe("the title Codex shows for a chat", () => {
  isolateCodexHome();

  const titleIs = (title: string) => appendFileSync(path.join(process.env.CODEX_HOME!, "session_index.jsonl"), `${JSON.stringify({ id: SESSION, thread_name: title, updated_at: "2026-12-26T10:00:00Z" })}\n`);
  const storedTitle = () => withStore((store) => store.sessionOf("codex", SESSION)?.hostName);
  const inWorker = (hook: string) => JSON.stringify({ ...JSON.parse(hook), ...inSubagent("worker") });

  test("is stored at the session start", () => {
    titleIs("Billing");
    adapter.answerHook("session-start", sessionStart(), RUN);
    expect(storedTitle()).toBe("Billing");
  });

  test("is stored at the first prompt after Codex made it, and a rename at the next one", () => {
    adapter.answerHook("session-start", sessionStart(), RUN);
    expect(storedTitle()).toBeNull();
    for (const title of ["Billing", "Invoices"]) {
      titleIs(title);
      adapter.answerHook("user-prompt-submit", userPrompt(), RUN);
      expect(storedTitle()).toBe(title);
    }
  });

  test("is not stored by a subagent's hooks", () => {
    adapter.answerHook("session-start", sessionStart(), RUN);
    titleIs("Billing");
    adapter.answerHook("session-start", inWorker(sessionStart()), RUN);
    adapter.answerHook("user-prompt-submit", inWorker(userPrompt()), RUN);
    expect(storedTitle()).toBeNull();
  });

  test("stays as stored when the file is gone or holds something else", () => {
    titleIs("Billing");
    adapter.answerHook("session-start", sessionStart(), RUN);
    const index = path.join(process.env.CODEX_HOME!, "session_index.jsonl");
    for (const change of [() => rmSync(index), () => writeFileSync(index, "not json\n{}")]) {
      change();
      expect(adapter.answerHook("session-start", sessionStart(), RUN)).toContain(OPEN_WORK_HEADING);
      expect(adapter.answerHook("user-prompt-submit", userPrompt(), RUN)).toBe("");
      expect(storedTitle()).toBe("Billing");
    }
  });
});

describe("a session Codex keeps no transcript of, as the app starts for itself", () => {
  const bare = (hook: string) => JSON.stringify({ ...JSON.parse(hook), transcript_path: null });
  const without = (hook: string) => JSON.stringify({ ...JSON.parse(hook), transcript_path: undefined });
  const sessionRow = () => withStore((store) => store.sessionOf("codex", SESSION));
  const localSession = { server: "http://127.0.0.1:11434", model: "gpt-oss:20b" };

  test("gets no text and leaves no trace, at each of the main session's hooks", () => {
    const task = openTask();
    // Each of these would otherwise be answered or recorded: the spawn opens a run, the start a session.
    const hooks: [string, string][] = [
      ["session-start", sessionStart()],
      ["user-prompt-submit", userPrompt()],
      ["pre-tool-use", spawn({ agent_type: "worker", task_name: taskName(task) })],
      ["pre-tool-use", spawn({ agent_type: "worker", task_name: "no_task" })],
      ["stop", JSON.stringify({ ...JSON.parse(userPrompt()), hook_event_name: "Stop" })],
      ["session-end", sessionEnd()],
    ];
    for (const [event, input] of hooks) expect([event, adapter.answerHook(event, bare(input), RUN)]).toEqual([event, ""]);
    expect(sessionRow()).toBeNull();
    expect(withStore((store) => store.openRuns("worker"))).toEqual([]);
    expect(gateCalls()).toEqual([]);
  });

  test("a session with a transcript is told and recorded, however soon it ends", () => {
    expect(adapter.answerHook("session-start", sessionStart(), RUN)).toContain(OPEN_WORK_HEADING);
    adapter.answerHook("session-end", sessionEnd(), RUN);
    expect(sessionRow()?.endedAt).toEqual(expect.any(String));
  });

  describe("in a task's worktree", () => {
    // The record is found from the worktree, a climb the test flag turns off.
    useParentClimb();

    test("a session tmb started for a role goes on, and claims its run", () => {
      const task = openTask();
      const cwd = withStore((store) => store.getTask(task)!.worktree!);
      const input = JSON.stringify({ ...JSON.parse(bare(sessionStart())), cwd });
      expect(adapter.answerHook("session-start", input, { ...RUN, start: { line: `task_id=${task}`, id: "start-1" } })).toContain("You are a worker");
      expect(withStore((store) => store.runOfStart("start-1")?.taskId)).toBe(task);
    });
  });

  test.each([
    ["a local model's session", bare, { ...RUN, localSession }],
    ["an unattended run", bare, { unattended: true }],
    ["an input without the field, from an older Codex", without, RUN],
  ] as const)("%s goes on", (_name, edit, run) => {
    expect(adapter.answerHook("session-start", edit(sessionStart()), run)).toContain("bro");
    expect(sessionRow()).toMatchObject({ endedAt: null });
    adapter.answerHook("session-end", edit(sessionEnd()), run);
    expect(sessionRow()?.endedAt).toEqual(expect.any(String));
  });
});

describe("a subagent's tool call", () => {
  test("is judged as its agent_type's role, and the main session's as the main agent's", () => {
    const task = openTask();
    expect(adapter.answerHook("pre-tool-use", toolCall("mcp__tmb__task_brief", { id: task }, inSubagent("worker")), RUN)).toBe("");
    const [subagent] = gateCalls();
    expect(subagent!.createdBy).toMatchObject({ kind: "agent", role: "worker", host: "codex" });
    expect(JSON.parse(subagent!.event)).toMatchObject({ type: "worker-in-folder", role: "worker", task });
    expect(adapter.answerHook("pre-tool-use", toolCall("mcp__tmb__task_brief", { id: task }), RUN)).toBe("");
    // The main agent takes the host's role in the record, the planner's by default.
    expect(lastEvent()).toMatchObject({ type: "worker-in-folder", role: "planner" });
  });

  test("passes the subagent's agent_id on, so a resumed reviewer's tmb call reopens the run its stop ended", () => {
    withStore((store) => store.createFeature(PLANNER, { name: "feat/x", baseBranch: "main", baseCommit: "0".repeat(40) }));
    expect(adapter.answerHook("pre-tool-use", spawn({ agent_type: "reviewer", task_name: "feat_x", message: "feature=feat/x\nReview it." }), RUN)).toBe("");
    adapter.answerHook("subagent-stop", targetedHook("SubagentStop", "reviewer", "feat_x"), RUN);
    expect(withStore((store) => store.openRuns("reviewer"))).toHaveLength(0);
    expect(adapter.answerHook("pre-tool-use", toolCall("mcp__tmb__feature_brief", { name: "feat/x" }, inSubagent("reviewer")), RUN)).toBe("");
    expect(lastEvent()).toMatchObject({ type: "agent-tool-call", role: "reviewer" });
    expect(withStore((store) => store.openRuns("reviewer"))).toHaveLength(1);
  });

  test("by tool_call is judged as the tool it runs, and a read of a definition raises nothing", () => {
    const task = openTask();
    adapter.answerHook("pre-tool-use", toolCall("mcp__tmb__task_close", { id: task }), RUN);
    const direct = lastEvent();
    adapter.answerHook("pre-tool-use", toolCall("mcp__tmb__tool_call", { name: "task_close", input: { id: task } }), RUN);
    adapter.answerHook("pre-tool-use", toolCall("mcp__tmb__tool_call", { name: "task_close" }), RUN);
    adapter.answerHook("pre-tool-use", toolCall("mcp__tmb__tool_call", { name: "task_list", input: {} }), RUN);
    expect(direct).toMatchObject({ type: "worker-in-folder", closing: true });
    expect(gateCalls().map(({ event }) => JSON.parse(event))).toEqual([direct, direct]);
  });

  test("of another subagent naming a task is the call that may reopen its run, not a worker's", () => {
    withStore((store) => store.createFeature(PLANNER, { name: "feat/x", baseBranch: "main", baseCommit: "0".repeat(40) }));
    expect(adapter.answerHook("pre-tool-use", spawn({ agent_type: "reviewer", task_name: "feat_x", message: "feature=feat/x" }), RUN)).toBe("");
    adapter.answerHook("subagent-stop", targetedHook("SubagentStop", "reviewer", "feat_x"), RUN);
    expect(adapter.answerHook("pre-tool-use", toolCall("mcp__tmb__task_brief", { id: TASK }, inSubagent("reviewer")), RUN)).toBe("");
    expect(lastEvent()).toMatchObject({ type: "agent-tool-call", role: "reviewer", action: "mcp__tmb__task_brief" });
    expect(withStore((store) => store.openRuns("reviewer"))).toHaveLength(1);
  });
});

describe("a subagent's start", () => {
  test("with no titled spawn name is denied with exit code 2 and the reason on stderr", () => {
    const reply = adapter.answerHook("pre-tool-use", spawn({ agent_type: "worker", message: "Do the task." }), RUN);
    expect(reply).toEqual({ stdout: "", stderr: expect.stringContaining("does not identify a current start"), exitCode: 2 });
    expect(lastEvent()).toMatchObject({ type: "before-agent-start", role: "worker", action: "" });
  });

  test("in a role with a range, a call that names another model than the agent file is refused, and one that agrees runs as the file says", () => {
    const task = openTask();
    const luna = { model: "luna", effort: "medium" };
    writeSettings(project, { role_models: { codex: { worker: { ...luna, range: [luna, luna] } } } });
    const agentFile = path.join(project, ".codex", "agents", "worker.toml");
    mkdirSync(path.dirname(agentFile), { recursive: true });
    const start = (fileModel: string) => {
      writeFileSync(agentFile, `name = "worker"\nmodel = "${fileModel}"\nmodel_reasoning_effort = "medium"\n`);
      return adapter.answerHook("pre-tool-use", spawn({ agent_type: "worker", task_name: taskName(task), model: "gpt-6-luna" }), RUN);
    };
    expect(start("gpt-6.2-sol")).toMatchObject({ exitCode: 2, stderr: expect.stringContaining("tmb role start worker --host codex") });
    expect(withStore((store) => store.listTaskRuns(task))).toEqual([]);
    expect(start("gpt-6-luna")).toBe("");
    expect(withStore((store) => store.listTaskRuns(task))).toMatchObject([{ requestedModel: "gpt-6-luna", effort: "medium" }]);
  });

  test("under Codex's source name spawn_agent is gated the same way", () => {
    expect(adapter.answerHook("pre-tool-use", toolCall("spawn_agent", { agent_type: "worker", message: "Do it." }), RUN)).toMatchObject({ exitCode: 2 });
  });

  test("with the brief's title opens the worker's run, the stop ends it and names the subagent", () => {
    const task = openTask();
    const name = taskName(task);
    expect(adapter.answerHook("pre-tool-use", spawn({ agent_type: "worker", task_name: name, message: `task_id=${task}\nGo.` }), RUN)).toBe("");
    expect(adapter.answerHook("subagent-start", targetedHook("SubagentStart", "worker", name), RUN)).toBe("");
    expect(withStore((store) => store.openRuns("worker").map((run) => run.taskId))).toEqual([task]);
    expect(adapter.answerHook("subagent-stop", subagentHook("SubagentStop", "worker"), RUN)).toBe("");
    expect(withStore((store) => store.openRuns("worker"))).toEqual([]);
    const ended = withStore((store) => store.agentStoppedRun("worker", "codex", AGENT_ID));
    expect(ended).toMatchObject({ taskId: task, cost: null });
  });

  describe("with a rollout", () => {
    const rolloutFile = (...lines: string[]) => {
      const file = path.join(project, "rollout.jsonl");
      writeFileSync(file, `${lines.join("\n")}\n`);
      return file;
    };
    const FULL = [
      JSON.stringify({ type: "turn_context", payload: { model: "gpt-5-codex", effort: "high" } }),
      JSON.stringify({ type: "event_msg", payload: { type: "token_count", info: { total_token_usage: { input_tokens: 1200, cached_input_tokens: 800, output_tokens: 90 } } } }),
      JSON.stringify({ type: "response_item", payload: { type: "custom_tool_call", call_id: "c1", name: "exec", input: "ls" } }),
      JSON.stringify({ type: "response_item", payload: { type: "custom_tool_call_output", call_id: "c1", output: "a.txt" } }),
    ];
    const stopWith = (transcript: string | null) => {
      const task = openTask();
      const name = taskName(task);
      adapter.answerHook("pre-tool-use", spawn({ agent_type: "worker", task_name: name, message: `task_id=${task}\nGo.` }), RUN);
      adapter.answerHook("subagent-start", targetedHook("SubagentStart", "worker", name), RUN);
      const stop = JSON.stringify({ ...JSON.parse(subagentHook("SubagentStop", "worker")), agent_transcript_path: transcript });
      adapter.answerHook("subagent-stop", stop, RUN);
      return withStore((store) => store.agentStoppedRun("worker", "codex", AGENT_ID)!);
    };

    test("a late stop uses the parent and spawn name without a start binding", () => {
      const first = openTask();
      const second = openTask();
      const firstName = taskName(first);
      for (const task of [first, second]) {
        adapter.answerHook("pre-tool-use", spawn({ agent_type: "worker", task_name: taskName(task) }), RUN);
      }
      const runs = withStore((store) => store.openRuns("worker"));
      withStore((store) => {
        for (const task of [first, second]) {
          store.updateTask(PLANNER, task, { state: "done", move: { cause: "checks_passed", causeRef: null } });
          finishRuns(store, task);
        }
      });
      const file = rolloutFile(
        JSON.stringify({ type: "session_meta", payload: { id: AGENT_ID, source: { subagent: { thread_spawn: { agent_path: `/root/${firstName}`, parent_thread_id: SESSION } } } } }),
        ...FULL,
      );
      const stop = JSON.stringify({ ...JSON.parse(subagentHook("SubagentStop", "worker")), agent_transcript_path: file });
      adapter.answerHook("subagent-stop", stop, RUN);
      adapter.answerHook("subagent-stop", stop, RUN);
      expect(withStore((store) => store.getRun(runs[0]!.id))).toMatchObject({ outcome: "finished", effort: "high", effortSource: "transcript", cost: [{ model: "gpt-5-codex", inputTokens: 400, outputTokens: 90, cacheReadTokens: 800, cacheWriteTokens: 0 }] });
      expect(withStore((store) => store.getRun(runs[1]!.id))).toMatchObject({ outcome: "finished", cost: null });
    });

    test("a stop ends the run with the resolved model, effort, usage and tool calls from the transcript", () => {
      const run = stopWith(rolloutFile(...FULL));
      expect(run).toMatchObject({ toolCalls: 1, tools: { exec: { calls: 1, resultChars: 5 } } });
      expect(run).toMatchObject({ model: "gpt-5-codex", effort: "high", effortSource: "transcript", usageSource: "transcript", cost: [{ model: "gpt-5-codex", inputTokens: 400, outputTokens: 90, cacheReadTokens: 800, cacheWriteTokens: 0 }] });
    });

    test("a bound worker whose task closed before its stop ends with the effort its rollout names", () => {
      const task = openTask();
      const name = taskName(task);
      adapter.answerHook("pre-tool-use", spawn({ agent_type: "worker", task_name: name, message: `task_id=${task}\nGo.` }), RUN);
      adapter.answerHook("subagent-start", targetedHook("SubagentStart", "worker", name), RUN);
      const run = withStore((store) => {
        store.updateTask(PLANNER, task, { state: "done", move: { cause: "checks_passed", causeRef: null } });
        finishRuns(store, task);
        return store.listTaskRuns(task)[0]!;
      });
      expect(run).toMatchObject({ endedAt: expect.any(String), effort: "medium", effortSource: "asked" });
      adapter.answerHook("subagent-stop", JSON.stringify({ ...JSON.parse(subagentHook("SubagentStop", "worker")), agent_transcript_path: rolloutFile(...FULL) }), RUN);
      expect(withStore((store) => store.getRun(run.id))).toMatchObject({ endedAt: run.endedAt, outcome: "finished", model: "gpt-5-codex", effort: "high", effortSource: "transcript" });
    });

    const unmeasured = [
      ["null", () => null],
      ["missing", () => path.join(project, "absent.jsonl")],
      ["line-less", () => rolloutFile(JSON.stringify({ type: "session_meta", payload: {} }))],
    ] as const;
    for (const [name, transcript] of unmeasured) {
      test(`a ${name} transcript ends the run with no cost and no guessed model, and keeps the effort its start asked for`, () => {
        const run = stopWith(transcript());
        expect(run).toMatchObject({ cost: null, usageSource: "not_measured", effort: "medium", effortSource: "asked" });
        expect(run.model).toBeNull();
      });
    }

    test("the session's end records the main rollout's usage on the session row", () => {
      adapter.answerHook("session-start", sessionStart(), RUN);
      withStore((store) => workIn(store, "codex", SESSION));
      adapter.answerHook("session-end", JSON.stringify({ ...JSON.parse(sessionEnd()), transcript_path: rolloutFile(...FULL) }), RUN);
      expect(withStore((store) => store.sessionOf("codex", SESSION))!.cost).toEqual([{ model: "gpt-5-codex", inputTokens: 400, outputTokens: 90, cacheReadTokens: 800, cacheWriteTokens: 0 }]);
    });
  });

  // codex-cli 0.179.0 encrypts a spawn's message before the hook sees it; only task_name is plain.
  const CIPHER = "gAAAAABpZ3x0T1d2cXlKbm9fZ2lYa0xwR3Z6UWJfT2ZrZ3dKc0pQN0VfX1lqVnNlRk5mR2tqT0x6c0dHZ0pB";

  test("with an encrypted message and a titled task_name opens the worker's run on that task", () => {
    const task = openTask();
    expect(adapter.answerHook("pre-tool-use", spawn({ agent_type: "worker", task_name: "task", message: CIPHER }), RUN)).toBe("");
    const expectedEvent = { type: "before-agent-start", role: "worker", action: `task_id=${task}` };
    expect(lastEvent()).toMatchObject(expectedEvent);
    expect(withStore((store) => store.openRuns("worker").map((run) => run.taskId))).toEqual([task]);
    withStore((store) => store.rebuildProjections());
    expect(lastEvent()).toMatchObject(expectedEvent);
  });

  test("task_name wins over a plain message that names another task", () => {
    const task = openTask();
    expect(adapter.answerHook("pre-tool-use", spawn({ agent_type: "worker", task_name: taskName(task), message: `task_id=${TASK}` }), RUN)).toBe("");
    expect(withStore((store) => store.openRuns("worker").map((run) => run.taskId))).toEqual([task]);
  });

  test("an encrypted message with a task_name naming no task, or an unknown one, is denied with how to set task_name", () => {
    for (const taskName of ["work", `task_${TASK.toLowerCase()}`]) {
      const reply = adapter.answerHook("pre-tool-use", spawn({ agent_type: "worker", task_name: taskName, message: CIPHER }), RUN);
      expect(reply).toEqual({ stdout: "", stderr: expect.stringContaining("copy the titled `spawnName`"), exitCode: 2 });
    }
    expect(withStore((store) => store.openRuns("worker"))).toEqual([]);
  });

  test("a denied spawn lists the valid spawn names with their titles, and keeps the instruction", () => {
    const task = openTask();
    for (const invalidName of ["worker", `task_${TASK.toLowerCase()}`]) {
      const reply = adapter.answerHook("pre-tool-use", spawn({ agent_type: "worker", task_name: invalidName, message: CIPHER }), RUN) as { stderr: string; exitCode: number };
      expect(reply.exitCode).toBe(2);
      expect(reply.stderr).toContain("copy the titled `spawnName`");
      expect(reply.stderr).toContain(`\`${taskName(task)}\` (task)`);
    }
  });

  test("a denied spawn lists no worker already running, and says so when nothing is startable", () => {
    const task = openTask();
    const name = taskName(task);
    adapter.answerHook("pre-tool-use", spawn({ agent_type: "worker", task_name: name, message: CIPHER }), RUN);
    adapter.answerHook("subagent-start", targetedHook("SubagentStart", "worker", name), RUN);
    const reply = adapter.answerHook("pre-tool-use", spawn({ agent_type: "worker", task_name: "worker", message: CIPHER }), RUN) as { stderr: string };
    expect(reply.stderr).not.toContain(taskName(task));
    expect(reply.stderr).toContain("No task or feature branch has a launch name available now");
  });

  test("a denied spawn lists at most five names", () => {
    const tasks = [1, 2, 3, 4, 5, 6].map((n) => {
      const worktree = path.join(project, ".tmb", "worktrees", `many-${n}`);
      mkdirSync(worktree, { recursive: true });
      return withStore((store) => store.appendTask(PLANNER, { issueId: store.createIssue(PLANNER, { title: `goal ${n}` }), title: `task ${n}`, spec: "{}", state: "in_progress", worktree }));
    });
    const reply = adapter.answerHook("pre-tool-use", spawn({ agent_type: "worker", task_name: "worker", message: CIPHER }), RUN) as { stderr: string };
    expect(tasks.filter((task) => reply.stderr.includes(taskName(task)))).toHaveLength(5);
  });

  test("a pending reviewer question blocks only its own host and an answer permits a fresh start", () => {
    const feature = withStore((store) => {
      const featureId = store.createFeature(PLANNER, { name: "feat/x", baseBranch: "main", baseCommit: "abc" });
      const reviewer = { kind: "agent", role: "reviewer", host: "claude-code" } as const;
      const runId = store.appendRun(reviewer, { role: "reviewer", featureId });
      store.questions.ask(reviewer, { runId, question: "What did you intend?" });
      return featureId;
    });
    const start = (name: string) => adapter.answerHook("pre-tool-use", spawn({ agent_type: "reviewer", task_name: name }), RUN);
    expect(start("feat_x")).toBe("");
    const question = withStore((store) => {
      expect(store.openRuns("reviewer").map(({ host }) => host)).toEqual(["claude-code", "codex"]);
      const run = store.openRuns("reviewer").find(({ host }) => host === "codex")!;
      return store.questions.ask({ kind: "agent", role: "reviewer", host: "codex" }, { runId: run.id, question: "Does Codex need to wait?" });
    });
    expect(start("feat_x__attempt_2")).toMatchObject({ exitCode: 2, stderr: expect.stringContaining("“feat/x” is waiting for a user reply.") });
    withStore((store) => store.questions.answer(PLANNER, question.id, "You can start.", "user"));
    expect(start("feat_x__attempt_2")).toBe("");
    expect(withStore((store) => store.openRuns("reviewer").map((run) => run.featureId))).toEqual([feature, feature]);
  });

  test("a titled review name starts a reviewer on its branch and an old ID-based name is denied", () => {
    const feature = withStore((store) => store.createFeature(PLANNER, { name: "feat/x", baseBranch: "main", baseCommit: "0".repeat(40) }));
    expect(adapter.answerHook("pre-tool-use", spawn({ agent_type: "reviewer", task_name: "feat_x", message: CIPHER }), RUN)).toBe("");
    expect(withStore((store) => store.openRuns("reviewer").map((run) => run.featureId))).toEqual([feature]);
    expect(adapter.answerHook("pre-tool-use", spawn({ agent_type: "reviewer", task_name: `feature_${TASK.toLowerCase()}`, message: CIPHER }), RUN)).toMatchObject({ exitCode: 2 });
    expect(withStore((store) => store.openRuns("reviewer").map((run) => run.featureId))).toEqual([feature]);
    adapter.answerHook("subagent-stop", targetedHook("SubagentStop", "reviewer", "feat_x"), RUN);
    expect(withStore((store) => store.agentStoppedRun("reviewer", "codex", AGENT_ID)?.featureId)).toBe(feature);
    withStore((store) => store.updateFeature(PLANNER, feature, { state: "abandoned" }, { reason: "closed work" }));
    const denied = adapter.answerHook("pre-tool-use", spawn({ agent_type: "reviewer", task_name: "feat_x__attempt_2", message: CIPHER }), RUN);
    expect(denied).toMatchObject({ exitCode: 2, stderr: expect.stringContaining("feat/x") });
  });

  test("uses stored aliases to route all-non-Latin work and a retry", () => {
    const worktree = path.join(project, ".tmb", "worktrees", "non-latin");
    mkdirSync(worktree, { recursive: true });
    const { task, feature } = withStore((store) => {
      const issueId = store.createIssue(PLANNER, { title: "登录" });
      const task = store.appendTask(PLANNER, { issueId, title: "修复登录", state: "in_progress", worktree, spec: "{}" });
      const feature = store.createFeature(PLANNER, { name: "修复登录", baseBranch: "main", baseCommit: "0".repeat(40) });
      store.setSpawnAlias(PLANNER, "task", task, "Fix login");
      store.setSpawnAlias(PLANNER, "feature", feature, "Fix login");
      return { task, feature };
    });
    const start = (role: string, name: string) => adapter.answerHook("pre-tool-use", spawn({ agent_type: role, task_name: name, message: CIPHER }), RUN);
    expect(start("reviewer", "fix_login")).toMatchObject({ exitCode: 2 });
    expect(start("worker", "fix_login")).toBe("");
    expect(start("reviewer", "fix_login_2")).toBe("");
    expect(start("worker", "fix_login__attempt_2")).toBe("");
    expect(withStore((store) => store.openRuns("worker").map(({ taskId }) => taskId))).toEqual([task]);
    expect(withStore((store) => store.openRuns("reviewer").map(({ featureId }) => featureId))).toEqual([feature]);
  });

  for (const [role, kind] of [["worker", "task"], ["reviewer", "feature"]] as const) {
    test(`a delayed ${role} start cannot supersede a run started under a newer alias`, () => {
      const worktree = path.join(project, ".tmb", "worktrees", "non-latin");
      mkdirSync(worktree, { recursive: true });
      const target = withStore((store) => {
        const id = kind === "task"
          ? store.appendTask(PLANNER, { issueId: store.createIssue(PLANNER, { title: "登录" }), title: "修复登录", state: "in_progress", worktree, spec: "{}" })
          : store.createFeature(PLANNER, { name: "修复登录", baseBranch: "main", baseCommit: "0".repeat(40) });
        store.setSpawnAlias(PLANNER, kind, id, "Fix login");
        return id;
      });
      const start = (task_name: string) => adapter.answerHook("pre-tool-use", spawn({ agent_type: role, task_name, message: CIPHER }), RUN);
      const openRuns = () => withStore((store) => store.openRuns(role).map((run) => ({ ...run, spawnName: store.runs.spawnName(run.id) })));
      let newerId: string | undefined;
      const storePrototype = withStore((store) => Object.getPrototypeOf(store) as Store);
      const { transaction } = storePrototype;
      const ask = spyOn(storePrototype, "askGateDecision");
      const interleave = spyOn(storePrototype, "transaction").mockImplementation(function <T>(this: Store, work: () => T): T {
        const result = transaction.call(this, work) as T;
        if (ask.mock.results.some((call) => call.type === "return" && call.value === result)) {
          interleave.mockRestore();
          withStore((store) => store.setSpawnAlias(PLANNER, kind, target, "Restore login"));
          expect(start("restore_login")).toBe("");
          newerId = openRuns()[0]?.id;
        }
        return result;
      });
      let delayed;
      try {
        delayed = start("fix_login");
      } finally {
        interleave.mockRestore();
        ask.mockRestore();
      }
      expect(delayed).toMatchObject({ exitCode: 2 });
      const binding = kind === "task" ? { taskId: target } : { featureId: target };
      expect(openRuns()).toMatchObject([{ ...binding, id: newerId, spawnName: "restore_login" }]);
      expect(start("restore_login")).toMatchObject({ exitCode: 2 });
      expect(openRuns()).toMatchObject([{ id: newerId }]);
      expect(start("restore_login__attempt_2")).toBe("");
      expect(openRuns()).toMatchObject([{ ...binding, spawnName: "restore_login__attempt_2" }]);
    });
  }

  test("rejects a renamed, wrong-role or frozen start without exposing record IDs", () => {
    const task = openTask();
    const oldName = taskName(task);
    withStore((store) => store.updateTask(PLANNER, task, { title: "Display activity titles" }));
    const send = (role: string, name: string) => adapter.answerHook("pre-tool-use", spawn({ agent_type: role, task_name: name, message: `task_id=${task}` }), RUN) as { stderr: string; exitCode: number };
    for (const reply of [send("worker", oldName), send("reviewer", taskName(task))]) {
      expect(reply.exitCode).toBe(2);
      expect(reply.stderr).not.toContain(task);
    }
    withStore((store) => store.recordFreeze({ kind: "human" }, { reason: "release freeze" }));
    expect(send("worker", taskName(task)).stderr).toContain("release freeze");
    expect(withStore((store) => store.openRuns("worker"))).toEqual([]);
  });

  test("Codex's own agents with any task_name are allowed, as no role rule gates them", () => {
    expect(adapter.answerHook("pre-tool-use", spawn({ agent_type: "explorer", task_name: "look_around", message: CIPHER }), RUN)).toBe("");
  });

  test("naming no agent_type is judged as Codex's default agent, which no role rule gates", () => {
    expect(adapter.answerHook("pre-tool-use", spawn({ message: "Look around." }), RUN)).toBe("");
    expect(lastEvent()).toMatchObject({ type: "before-agent-start", role: "default" });
  });

  test("a stop or start that names no agent raises nothing", () => {
    const bare = JSON.stringify({ session_id: SESSION, cwd: project, hook_event_name: "SubagentStop" });
    expect(adapter.answerHook("subagent-stop", bare, RUN)).toBe("");
    expect(adapter.answerHook("subagent-start", bare, RUN)).toBe("");
    expect(gateCalls()).toEqual([]);
  });
});

describe("a worker given a follow-up turn on another task", () => {
  const at = (time: string) => `2026-12-01T${time}.000Z`;
  const clock = (time: string) => setSystemTime(new Date(at(time)));
  const file = () => path.join(project, `agent-${AGENT_ID}.jsonl`);
  let first: string;
  let second: string;

  beforeEach(() => {
    clock("10:00:00");
    first = openTask();
    second = withStore((store) => store.appendTask(PLANNER, { issueId: store.createIssue(PLANNER, { title: "goal" }), title: "Restore login", spec: "{}", state: "in_progress", worktree: mkdtempSync(path.join(project, "wt-")) }));
    const spawned = { subagent: { thread_spawn: { agent_path: `/root/${taskName(first)}`, parent_thread_id: SESSION } } };
    writeFileSync(file(), "");
    wrote("10:00:01", "session_meta", { id: AGENT_ID, source: spawned });
    expect(adapter.answerHook("pre-tool-use", spawn({ agent_type: "worker", task_name: taskName(first), message: "gAAAAA" }), RUN)).toBe("");
    hook("subagent-start", "SubagentStart", "t1", "transcript_path");
  });
  afterEach(() => {
    setSystemTime();
  });

  const wrote = (time: string, type: string, payload: Record<string, unknown>) => appendFileSync(file(), `${JSON.stringify({ timestamp: at(time), type, payload })}\n`);
  const counted = (time: string, output_tokens: number) => wrote(time, "event_msg", { type: "token_count", info: { total_token_usage: { input_tokens: 0, cached_input_tokens: 0, output_tokens } } });
  function turnBegins(time: string, turn_id: string): void {
    wrote(time, "event_msg", { type: "task_started", turn_id });
    wrote(time, "turn_context", { turn_id, model: "gpt-6-luna", effort: "high" });
  }
  const hook = (name: string, event: string, turn_id: string, key: string) =>
    expect(adapter.answerHook(name, JSON.stringify({ ...JSON.parse(subagentHook(event, "worker")), turn_id, [key]: file() }), RUN)).toBe("");
  function nameTask(time: string, task: string): void {
    clock(time);
    const cwd = withStore((store) => store.getTask(task)!.worktree!);
    expect(adapter.answerHook("pre-tool-use", toolCall("mcp__tmb__task_brief", { id: task }, { ...inSubagent("worker"), cwd }), RUN)).toBe("");
  }
  function close(time: string, task: string): void {
    clock(time);
    withStore((store) => {
      store.updateTask(PLANNER, task, { state: "in_review", move: { cause: "checks_passed", causeRef: null } });
      finishRuns(store, task);
    });
  }
  function stop(time: string, turnId: string): void {
    clock(time);
    hook("subagent-stop", "SubagentStop", turnId, "agent_transcript_path");
    wrote(time, "event_msg", { type: "task_complete", turn_id: turnId });
  }
  const runsOn = (task: string) => withStore((store) => store.listTaskRuns(task));

  describe("whose calls come from its worktree", () => {
    // tmb climbs from the worktree to the record, which a test run turns off.
    useParentClimb();

    test("ends a run on that task with the turn's own tokens, and none on the first", () => {
      turnBegins("10:00:02", "t1");
      nameTask("10:00:03", first);
      counted("10:04:00", 100);
      close("10:05:00", first);
      counted("10:05:30", 110);
      stop("10:06:00", "t1");
      const before = runsOn(first);
      expect(before).toMatchObject([{ outcome: "finished", cost: [{ outputTokens: 110 }] }]);

      turnBegins("10:10:00", "t2");
      counted("10:10:02", 113);
      nameTask("10:10:05", second);
      counted("10:14:00", 150);
      close("10:15:00", second);
      counted("10:15:30", 151);
      stop("10:16:00", "t2");
      expect(runsOn(second)).toMatchObject([{ outcome: "finished", resumedFrom: before[0]!.id, startedAt: at("10:10:05"), model: "gpt-6-luna", effort: "high", cost: [{ outputTokens: 41 }] }]);
      expect(runsOn(first)).toEqual(before);
    });
  });
});

describe("a reviewer given follow-up turns after a second start Codex refused", () => {
  const at = (time: string) => `2026-12-01T${time}.000Z`;
  const clock = (time: string) => setSystemTime(new Date(at(time)));
  let lines: string[];
  let feature: string;

  beforeEach(() => {
    clock("10:00:00");
    feature = withStore((store) => store.createFeature(PLANNER, { name: "feat/x", baseBranch: "main", baseCommit: "0".repeat(40) }));
    lines = [JSON.stringify({ timestamp: at("10:00:01"), type: "session_meta", payload: { id: AGENT_ID, source: { subagent: { thread_spawn: { agent_path: "/root/feat_x", parent_thread_id: SESSION } } } } })];
  });
  afterEach(() => {
    setSystemTime();
  });

  const wrote = (time: string, type: string, payload: Record<string, unknown>) => void lines.push(JSON.stringify({ timestamp: at(time), type, payload }));
  /** A turn's lines up to its last token count, whose total is the thread's so far. */
  function turnBegins(turnId: string, began: string, counted: string, outputTotal: number): void {
    wrote(began, "event_msg", { type: "task_started", turn_id: turnId });
    wrote(began, "turn_context", { turn_id: turnId, model: "gpt-6-luna", effort: "high" });
    wrote(counted, "event_msg", { type: "token_count", info: { total_token_usage: { input_tokens: 0, cached_input_tokens: 0, output_tokens: outputTotal } } });
  }
  const turnCompletes = (turnId: string, time: string) => wrote(time, "event_msg", { type: "task_complete", turn_id: turnId });

  function hookAt(time: string, hook: "SubagentStart" | "SubagentStop", turnId: string): void {
    clock(time);
    const file = path.join(project, `agent-${AGENT_ID}.jsonl`);
    writeFileSync(file, `${lines.join("\n")}\n`);
    const [name, key] = hook === "SubagentStart" ? ["subagent-start", "transcript_path"] : ["subagent-stop", "agent_transcript_path"];
    expect(adapter.answerHook(name!, JSON.stringify({ ...JSON.parse(subagentHook(hook, "reviewer")), turn_id: turnId, [key!]: file }), RUN)).toBe("");
  }
  function spawnAt(time: string, name: string): string {
    clock(time);
    expect(adapter.answerHook("pre-tool-use", spawn({ agent_type: "reviewer", task_name: name, message: "gAAAAA" }), RUN)).toBe("");
    return withStore((store) => store.openRuns("reviewer")[0]!.id);
  }
  const runOf = (id: string) => withStore((store) => store.getRun(id)!);
  const outputOf = (id: string) => runOf(id).cost?.map((each) => each.outputTokens);
  const openCount = () => withStore((store) => store.openRuns("reviewer").length);

  /** The first turn as Codex raises it, then the second start, which opens a run and is refused. */
  function refusedSecondStart(): [first: string, second: string] {
    const first = spawnAt("10:00:00", "feat_x");
    hookAt("10:00:01", "SubagentStart", "t1");
    turnBegins("t1", "10:00:02", "10:04:00", 100);
    hookAt("10:05:00", "SubagentStop", "t1");
    turnCompletes("t1", "10:05:01");
    expect(runOf(first)).toMatchObject({ featureId: feature, endedAt: at("10:05:00") });
    return [first, spawnAt("10:10:00", "feat_x__attempt_2")];
  }

  test("the first follow-up's stop ends the second run, the next gets its own, and each holds its own turn's tokens", () => {
    const [first, second] = refusedSecondStart();
    expect(runOf(second)).toMatchObject({ endedAt: null, model: null });
    turnBegins("t2", "10:10:04", "10:14:00", 130);
    hookAt("10:15:00", "SubagentStop", "t2");
    turnCompletes("t2", "10:15:01");
    expect(openCount()).toBe(0);
    expect(runOf(second)).toMatchObject({ endedAt: at("10:15:00"), model: "gpt-6-luna", effort: "high" });
    expect(outputOf(second)).toEqual([30]);

    turnBegins("t3", "10:20:00", "10:24:00", 135);
    hookAt("10:25:00", "SubagentStop", "t3");
    expect(openCount()).toBe(0);
    expect(runOf(second).endedAt).toBe(at("10:15:00"));
    expect(outputOf(second)).toEqual([30]);
    const third = withStore((store) => store.agentRun("reviewer", "codex", AGENT_ID)!);
    expect(third).toMatchObject({ featureId: feature, resumedFrom: second, startedAt: at("10:20:00"), endedAt: at("10:25:00") });
    expect(outputOf(third.id)).toEqual([5]);
    expect(runOf(first).endedAt).toBe(at("10:05:00"));
    expect(outputOf(first)).toEqual([100]);
  });

  test("the same stop given again later ends a run left open, when the rollout says its turn ended", () => {
    const [first, second] = refusedSecondStart();
    turnBegins("t2", "10:10:04", "10:14:00", 130);
    turnCompletes("t2", "10:15:01");
    hookAt("20:00:00", "SubagentStop", "t2");
    expect(openCount()).toBe(0);
    expect(runOf(second).endedAt).toBe(at("10:15:01"));
    expect(outputOf(second)).toEqual([30]);
    expect(outputOf(first)).toEqual([100]);
    const runs = () => withStore((store) => store.agentRuns("reviewer", "codex", AGENT_ID));
    const ended = runs();
    hookAt("21:00:00", "SubagentStop", "t2");
    expect(runs()).toEqual(ended);
  });

  describe("whose later turns are all in the rollout when their stops are given", () => {
    const LATER = ["t2", "t3", "t4"];
    const T1 = [at("10:00:00"), at("10:05:00"), 100];
    const T2 = [at("10:10:04"), at("10:15:01"), 30];
    const T3 = [at("10:20:00"), at("10:25:01"), 5];
    const T4 = [at("14:00:00"), at("14:05:01"), 7];

    function firstTurn(): void {
      spawnAt("10:00:00", "feat_x");
      hookAt("10:00:01", "SubagentStart", "t1");
      turnBegins("t1", "10:00:02", "10:04:00", 100);
      hookAt("10:05:00", "SubagentStop", "t1");
      turnCompletes("t1", "10:05:01");
    }
    function laterTurns(): void {
      turnBegins("t2", "10:10:04", "10:14:00", 130);
      turnCompletes("t2", "10:15:01");
      turnBegins("t3", "10:20:00", "10:24:00", 135);
      turnCompletes("t3", "10:25:01");
      turnBegins("t4", "14:00:00", "14:04:00", 142);
      turnCompletes("t4", "14:05:01");
    }
    const runs = () => withStore((store) => store.agentRuns("reviewer", "codex", AGENT_ID));
    const figures = () => runs().map((run) => [run.startedAt, run.endedAt, run.cost?.[0]?.outputTokens]);
    /** Gives the stops in order, then each of them, the first turn's too, once more. */
    function giveStops(): void {
      for (const turnId of LATER) hookAt("20:00:00", "SubagentStop", turnId);
      const given = runs();
      for (const turnId of ["t1", ...LATER]) hookAt("21:00:00", "SubagentStop", turnId);
      expect(runs()).toEqual(given);
      expect(openCount()).toBe(0);
    }

    test("each turn gets its own run and figures, the first of them in the run the refused start left open", () => {
      refusedSecondStart();
      laterTurns();
      giveStops();
      expect(figures()).toEqual([T1, [at("10:10:00"), at("10:15:01"), 30], T3, T4]);
    });

    test("the first follow-up's stop alone ends the open run at that turn's end with that turn's figures", () => {
      const [, second] = refusedSecondStart();
      laterTurns();
      hookAt("20:00:00", "SubagentStop", "t2");
      expect(openCount()).toBe(0);
      expect(runOf(second).endedAt).toBe(at("10:15:01"));
      expect(outputOf(second)).toEqual([30]);
    });

    test("each turn gets a run of its own when no start left one open", () => {
      firstTurn();
      laterTurns();
      giveStops();
      expect(figures()).toEqual([T1, T2, T3, T4]);
    });

    test("a run opened during a turn goes to the next one", () => {
      firstTurn();
      spawnAt("10:12:00", "feat_x__attempt_2");
      laterTurns();
      giveStops();
      expect(figures()).toEqual([T1, T2, [at("10:12:00"), at("10:25:01"), 5], T4]);
    });

    test("the first turn's stop, which never came, ends the first run with that turn's figures only", () => {
      spawnAt("10:00:00", "feat_x");
      turnBegins("t1", "10:00:02", "10:04:00", 100);
      turnCompletes("t1", "10:05:01");
      laterTurns();
      hookAt("19:00:00", "SubagentStop", "t1");
      expect(figures()).toEqual([[at("10:00:00"), at("10:05:01"), 100]]);
      giveStops();
      expect(figures()).toEqual([[at("10:00:00"), at("10:05:01"), 100], T2, T3, T4]);
    });
  });
});

describe("the model a subagent's start asks for", () => {
  isolateCodexHome();

  function askedModel(role: "worker" | "reviewer", set: Record<string, unknown> | undefined, model?: string, run: Parameters<typeof adapter.answerHook>[2] = RUN, beforeStart: () => void = () => {}): string | null {
    const task = openTask();
    withStore((store) => store.createFeature(PLANNER, { name: "feat/x", baseBranch: "main", baseCommit: "0".repeat(40) }));
    if (set !== undefined) openRecord({ role_models: { codex: { [role]: set } } }, project).store.close();
    writeAgentFiles();
    const name = role === "worker" ? taskName(task) : "feat_x";
    beforeStart();
    expect(adapter.answerHook("pre-tool-use", spawn({ agent_type: role, task_name: name, ...(model === undefined ? {} : { model }) }), run)).toBe("");
    const started = withStore((store) => store.openRuns(role)[0]!);
    expect(started.model).toBeNull();
    return started.requestedModel;
  }
  const writeAgentFiles = () => adapter.writeRoles(project, withStore((store) => subagentRolesOf(store, "codex")));
  /** The model the role's agent file names, as tmb wrote it for this project. */
  function fileModel(role: string): unknown {
    return (Bun.TOML.parse(readFileSync(path.join(project, ".codex", "agents", `${role}.toml`), "utf8")) as Record<string, unknown>).model;
  }

  test("is the one its agent file names when the call names another model", () => {
    expect(askedModel("worker", { model: "gpt-6-luna", effort: "high" }, "gpt-6.2-sol")).toBe("gpt-6-luna");
    expect(fileModel("worker")).toBe("gpt-6-luna");
    expect(withStore((store) => store.openRuns("worker")[0])).toMatchObject({ effort: "high", effortSource: "asked" });
  });

  for (const role of ["worker", "reviewer"] as const) {
    test(`is the one the ${role}'s agent file names when the call names none`, () => {
      expect(askedModel(role, { model: "gpt-6-luna", effort: "high" })).toBe("gpt-6-luna");
      expect(fileModel(role)).toBe("gpt-6-luna");
    });
  }

  test("is the Codex counterpart the agent file names for a role with no setting", () => {
    const asked = askedModel("worker", undefined);
    expect(asked).toBe("gpt-6.2-sol");
    expect(fileModel("worker")).toBe("gpt-6.2-sol");
  });

  test("is none for a role on the session's model", () => {
    expect(askedModel("worker", { model: "session" })).toBeNull();
    expect(fileModel("worker")).toBeUndefined();
  });

  test("still comes from the agent file when unrelated settings cannot be read", () => {
    const breakSettings = () => {
      adapter.answerHook("session-start", sessionStart(), RUN);
      writeFileSync(path.join(withStore((store) => store.folder), "config.toml"), "not = [toml");
      expect(() => withStore(readSettings)).toThrow();
    };
    expect(askedModel("worker", undefined, undefined, RUN, breakSettings)).toBe("gpt-6.2-sol");
  });

  test("keeps the local session's model and effort for a role with no range", () => {
    const localSession = { server: "http://127.0.0.1:11434", model: "gpt-oss:20b", effort: "low" };
    expect(askedModel("worker", { model: "gpt-6-luna", effort: "high" }, "gpt-6.2-sol", { unattended: false, localSession })).toBe("gpt-oss:20b");
    expect(fileModel("worker")).toBe("gpt-6-luna");
    expect(withStore((store) => store.openRuns("worker")[0])).toMatchObject({ effort: "low", effortSource: "asked" });
  });

  test("is the call's model when the agent file cannot be read", () => {
    const breakAgentFile = () => writeFileSync(path.join(project, ".codex", "agents", "worker.toml"), "not = [toml");
    expect(askedModel("worker", { model: "gpt-6-luna" }, "gpt-6.2-sol", RUN, breakAgentFile)).toBe("gpt-6.2-sol");
  });
});

describe("a worker forked from its planner's session", () => {
  isolateCodexHome();
  const PARENT = SESSION;
  const line = (time: string, type: string, payload: Record<string, unknown>) => JSON.stringify({ timestamp: `2026-12-01T${time}Z`, type, payload });
  const context = (time: string) => line(time, "turn_context", { model: "m" });
  const counted = (time: string, total: [number, number], last: [number, number]) => {
    const counts = ([input_tokens, output_tokens]: [number, number]) => ({ input_tokens, cached_input_tokens: 0, output_tokens });
    return line(time, "event_msg", { type: "token_count", info: { total_token_usage: counts(total), last_token_usage: counts(last) } });
  };
  const parentLines = [counted("10:00:01", [1000, 100], [1000, 100]), counted("10:00:02", [3000, 300], [2000, 200])];
  /** A rollout in Codex's sessions folder, or beside it, where no look-up finds it. */
  function rolloutOf(thread: string, isFound: boolean, ...lines: string[]): string {
    const file = path.join(isFound ? path.join(process.env.CODEX_HOME!, "sessions", "2026", "12", "01") : project, `rollout-2026-12-01T10-00-00-${thread}.jsonl`);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, `${lines.join("\n")}\n`);
    return file;
  }
  type Shape = { hasContext: boolean; isNamed: boolean; isParentFound: boolean };

  /** Plays the worker's stop and its session's reading in this order, then both again, and gives the tokens each holds. */
  function usageAfter(order: readonly ("stop" | "prompt")[], { hasContext, isNamed, isParentFound }: Shape) {
    const meta = (id: string, more = {}) => line("10:00:00", "session_meta", { id, ...more });
    const parent = rolloutOf(PARENT, isParentFound, meta(PARENT), context("10:00:00"), ...parentLines);
    const task = openTask();
    const name = taskName(task);
    const fork = rolloutOf(AGENT_ID, true,
      meta(AGENT_ID, { forked_from_id: PARENT, source: { subagent: { thread_spawn: { agent_path: `/root/${name}`, parent_thread_id: PARENT } } } }),
      meta(PARENT), ...(hasContext ? [context("10:00:00")] : []), ...parentLines,
      ...(isNamed ? [line("11:00:00", "event_msg", { type: "thread_settings_applied", thread_id: AGENT_ID })] : []),
      context("11:00:01"), counted("11:00:02", [3050, 305], [50, 5]));
    adapter.answerHook("session-start", sessionStart(), RUN);
    withStore((store) => workIn(store, "codex", SESSION));
    adapter.answerHook("pre-tool-use", spawn({ agent_type: "worker", task_name: name }), RUN);
    adapter.answerHook("subagent-start", targetedHook("SubagentStart", "worker", name), RUN);
    const raise = {
      stop: () => adapter.answerHook("subagent-stop", JSON.stringify({ ...JSON.parse(subagentHook("SubagentStop", "worker")), agent_transcript_path: fork }), RUN),
      prompt: () => adapter.answerHook("user-prompt-submit", JSON.stringify({ ...JSON.parse(userPrompt()), transcript_path: parent }), RUN),
    };
    for (const hook of [...order, ...order]) raise[hook]();
    const tokens = (cost: ModelUsage[] | null) => (cost ?? []).map(({ inputTokens, outputTokens }) => [inputTokens, outputTokens]);
    return withStore((store) => ({ session: tokens(store.sessionOf("codex", SESSION)!.cost), run: tokens(store.agentStoppedRun("worker", "codex", AGENT_ID)!.cost) }));
  }

  const EACH_ITS_OWN = { session: [[3000, 300]], run: [[50, 5]] };
  const ORDERS = [["prompt", "stop"], ["stop", "prompt"]] as const;
  for (const order of ORDERS) {
    for (const hasContext of [true, false]) {
      const copy = `a copy with ${hasContext ? "a" : "no"} turn_context, the ${order.join(" before the ")}`;
      test(`leaves the session its requests and has its own alone: ${copy}`, () => {
        expect(usageAfter(order, { hasContext, isNamed: true, isParentFound: false })).toEqual(EACH_ITS_OWN);
      });

      test(`tells the copy by the session's rollout when no line names the worker's thread: ${copy}`, () => {
        expect(usageAfter(order, { hasContext, isNamed: false, isParentFound: true })).toEqual(EACH_ITS_OWN);
      });
    }
  }

  test("leaves the session what it holds when nothing tells the copy", () => {
    expect(usageAfter(["prompt", "stop"], { hasContext: true, isNamed: false, isParentFound: false })).toEqual(EACH_ITS_OWN);
  });
});

describe("two workers open in one session", () => {
  const AGENT_A = "019b4c2e-5f1a-7d30-a8e1-00000000000a";
  const AGENT_B = "019b4c2e-5f1a-7d30-a8e1-00000000000b";
  const workerHook = (hookEventName: string, agentId: string) => JSON.stringify({ ...JSON.parse(subagentHook(hookEventName, "worker")), agent_id: agentId });

  /** A task in progress with its own worktree folder. */
  function taskIn(folder: string): string {
    const worktree = path.join(project, ".tmb", "worktrees", folder);
    mkdirSync(worktree, { recursive: true });
    return withStore((store) => store.appendTask(PLANNER, { issueId: store.createIssue(PLANNER, { title: "goal" }), title: folder, spec: "{}", state: "in_progress", worktree }));
  }

  /** Spawns a worker on `task` and starts it as the subagent `agentId`, as Codex does one after the other. */
  function startWorker(task: string, agentId: string): void {
    const name = taskName(task);
    expect(adapter.answerHook("pre-tool-use", spawn({ agent_type: "worker", task_name: name, message: "gAAAAA" }), RUN)).toBe("");
    expect(adapter.answerHook("subagent-start", targetedHook("SubagentStart", "worker", name, agentId), RUN)).toBe("");
  }

  const openTasks = () => withStore((store) => store.openRuns("worker").map((run) => run.taskId));
  const stoppedTask = (agentId: string) => withStore((store) => store.agentStoppedRun("worker", "codex", agentId)?.taskId);

  for (const order of [["a", "b"], ["b", "a"]] as const) {
    test(`each stop ends its own run, stopping ${order.join(" then ")}`, () => {
      const tasks = { a: taskIn("a"), b: taskIn("b") };
      const agents = { a: AGENT_A, b: AGENT_B };
      startWorker(tasks.a, AGENT_A);
      startWorker(tasks.b, AGENT_B);
      expect(openTasks()).toEqual([tasks.a, tasks.b]);
      const [first, second] = order;
      adapter.answerHook("subagent-stop", workerHook("SubagentStop", agents[first]), RUN);
      expect(openTasks()).toEqual([tasks[second]]);
      expect(stoppedTask(agents[first])).toBe(tasks[first]);
      adapter.answerHook("subagent-stop", workerHook("SubagentStop", agents[second]), RUN);
      expect(openTasks()).toEqual([]);
      expect(stoppedTask(agents[second])).toBe(tasks[second]);
    });
  }

  test("uses a plain title regardless of creation order", () => {
    taskIn("Something else");
    const task = taskIn("Export activity");
    expect(taskName(task)).toBe("export_activity");
  });

  test("uses the issue title for a non-Latin task and keeps its reserved alias after a rename", () => {
    const worktree = path.join(project, ".tmb", "worktrees", "non-latin");
    mkdirSync(worktree, { recursive: true });
    const existing = withStore((store) => store.appendTask(PLANNER, {
      issueId: store.createIssue(PLANNER, { title: "Export activity" }), title: "导出审查 2", state: "in_progress", worktree, spec: "{}",
    }));
    expect(taskName(existing)).toBe("export_activity");
    withStore((store) => store.updateTask(PLANNER, existing, { title: "Export review" }));
    const added = taskIn("Export activity");
    expect(taskName(added)).toBe("export_activity_2");
    expect(adapter.answerHook("pre-tool-use", spawn({ agent_type: "worker", task_name: "export_activity" }), RUN)).toMatchObject({ exitCode: 2 });
    expect(adapter.answerHook("pre-tool-use", spawn({ agent_type: "worker", task_name: taskName(added) }), RUN)).toBe("");
    expect(openTasks()).toEqual([added]);
  });

  for (const transcript of [undefined, null]) test(`a single worker binds and stops with a ${transcript === null ? "null" : "missing"} child transcript`, () => {
    const task = taskIn("Export activity");
    expect(adapter.answerHook("pre-tool-use", spawn({ agent_type: "worker", task_name: taskName(task) }), RUN)).toBe("");
    adapter.answerHook("subagent-start", JSON.stringify({ ...JSON.parse(workerHook("SubagentStart", AGENT_A)), transcript_path: transcript }), RUN);
    const run = withStore((store) => store.openRuns("worker")[0]!);
    expect(withStore((store) => store.boundAgentId(run.id))).toBe(AGENT_A);
    adapter.answerHook("subagent-stop", JSON.stringify({ ...JSON.parse(workerHook("SubagentStop", AGENT_A)), agent_transcript_path: transcript }), RUN);
    expect(stoppedTask(AGENT_A)).toBe(task);
  });

  test("starts identical titles in reverse spawn order, and ignores a stop from a different parent", () => {
    const taskA = taskIn("Café");
    const taskB = taskIn("Second worktree");
    withStore((store) => store.updateTask(PLANNER, taskB, { title: "Café" }));
    const nameA = taskName(taskA);
    const nameB = taskName(taskB);
    expect([nameA, nameB]).toEqual(["cafe", "cafe_2"]);
    for (const name of [nameA, nameB]) {
      expect(adapter.answerHook("pre-tool-use", spawn({ agent_type: "worker", task_name: name }), RUN)).toBe("");
    }
    expect(adapter.answerHook("pre-tool-use", spawn({ agent_type: "worker", task_name: nameA }), RUN)).toMatchObject({ exitCode: 2 });
    adapter.answerHook("subagent-start", targetedHook("SubagentStart", "worker", nameB, AGENT_B), RUN);
    adapter.answerHook("subagent-start", targetedHook("SubagentStart", "worker", nameA, AGENT_A), RUN);
    withStore((store) => store.updateTask(PLANNER, taskB, { title: "Updated title" }));
    adapter.answerHook("subagent-stop", targetedHook("SubagentStop", "worker", nameB, AGENT_B, "different-parent"), RUN);
    adapter.answerHook("subagent-stop", targetedHook("SubagentStop", "worker", nameA, AGENT_B), RUN);
    expect(openTasks()).toEqual([taskA, taskB]);
    adapter.answerHook("subagent-stop", targetedHook("SubagentStop", "worker", nameB, AGENT_B), RUN);
    expect(openTasks()).toEqual([taskA]);
    expect(stoppedTask(AGENT_B)).toBe(taskB);
  });

  test("after one closes its task and stops, the other's stop still ends its own run", () => {
    const taskA = taskIn("a");
    const taskB = taskIn("b");
    startWorker(taskA, AGENT_A);
    startWorker(taskB, AGENT_B);
    // The close moves the task on and ends its runs, as task_close does.
    withStore((store) => {
      store.updateTask(PLANNER, taskA, { state: "done", move: { cause: "checks_passed", causeRef: null } });
      finishRuns(store, taskA);
    });
    adapter.answerHook("subagent-stop", workerHook("SubagentStop", AGENT_A), RUN);
    expect(openTasks()).toEqual([taskB]);
    adapter.answerHook("subagent-stop", workerHook("SubagentStop", AGENT_B), RUN);
    expect(openTasks()).toEqual([]);
    expect(stoppedTask(AGENT_B)).toBe(taskB);
    expect(lastEvent()).toMatchObject({ type: "after-agent-stop", role: "worker" });
  });

  test("a stop with rollout evidence ends the right run without a start binding", () => {
    const task = taskIn("a");
    const name = taskName(task);
    expect(adapter.answerHook("pre-tool-use", spawn({ agent_type: "worker", task_name: name, message: "gAAAAA" }), RUN)).toBe("");
    adapter.answerHook("subagent-stop", targetedHook("SubagentStop", "worker", name, AGENT_B), RUN);
    expect(openTasks()).toEqual([]);
    expect(stoppedTask(AGENT_B)).toBe(task);
  });

  test("another session can retry an unbound launch after its parent ends", () => {
    const task = taskIn("Export activity");
    const first = taskName(task);
    const other = "01a2902c-829e-7a10-b197-8ff1ca60190d";
    const start = (name: string, parent: string) => adapter.answerHook("pre-tool-use", toolCall(
      "collaborationspawn_agent", { agent_type: "worker", task_name: name }, { session_id: parent },
    ), RUN);
    expect(start(first, SESSION)).toBe("");
    const retry = taskName(task);
    const denied = start(retry, other);
    expect(denied).toMatchObject({ exitCode: 2, stderr: expect.stringContaining("in another session") });
    expect(denied).not.toMatchObject({ stderr: expect.stringContaining(`\`${retry}\``) });

    adapter.answerHook("session-end", sessionEnd(), RUN);
    expect(withStore((store) => store.sessionOf("codex", SESSION)?.endedAt)).toEqual(expect.any(String));
    const hint = start("missing", other);
    expect(hint).toMatchObject({ exitCode: 2, stderr: expect.stringContaining(`\`${retry}\` (Export activity)`) });
    adapter.answerHook("subagent-start", targetedHook("SubagentStart", "worker", first, AGENT_A), RUN);
    expect(start(retry, other)).toBe("");

    adapter.answerHook("subagent-stop", targetedHook("SubagentStop", "worker", first, AGENT_A), RUN);
    const replacement = withStore((store) => store.openRuns("worker")[0]!);
    expect(replacement.sessionId).toBe(withStore((store) => store.sessionOf("codex", other)!.id));
    expect(withStore((store) => store.boundAgentId(replacement.id))).toBeNull();
    adapter.answerHook("subagent-start", targetedHook("SubagentStart", "worker", retry, AGENT_B, other), RUN);
    expect(withStore((store) => store.boundAgentId(replacement.id))).toBe(AGENT_B);
    expect(start(taskName(task), SESSION)).toMatchObject({ exitCode: 2, stderr: expect.stringContaining("in another session") });
    expect(withStore((store) => store.openRuns("worker").map((run) => run.id))).toEqual([replacement.id]);
  });

  for (const alreadyEnded of [false, true]) {
    test(`a replacement uses its own attempt name when the unbound launch ${alreadyEnded ? "already ended" : "failed without a stop"}`, () => {
      const task = taskIn("Export activity");
      const name = taskName(task);
      const start = (taskName: string) => adapter.answerHook("pre-tool-use", spawn({ agent_type: "worker", task_name: taskName }), RUN);
      expect(start(name)).toBe("");
      const earlier = withStore((store) => store.openRuns("worker")[0]!);
      if (alreadyEnded) withStore((store) => store.endRun(PLANNER, earlier.id, { outcome: "stopped", cost: null }));
      const retry = taskName(task);
      expect(retry).toBe("export_activity__attempt_2");
      expect(start(retry)).toBe("");
      adapter.answerHook("subagent-start", targetedHook("SubagentStart", "worker", name, AGENT_A), RUN);
      adapter.answerHook("subagent-stop", targetedHook("SubagentStop", "worker", name, AGENT_A), RUN);
      adapter.answerHook("subagent-stop", workerHook("SubagentStop", AGENT_A), RUN);
      const replacement = withStore((store) => store.openRuns("worker")[0]!);
      expect(replacement.id).not.toBe(earlier.id);
      expect(withStore((store) => store.boundAgentId(replacement.id))).toBeNull();
      adapter.answerHook("subagent-start", targetedHook("SubagentStart", "worker", retry, AGENT_B), RUN);
      expect(withStore((store) => store.boundAgentId(replacement.id))).toBe(AGENT_B);
      adapter.answerHook("subagent-stop", workerHook("SubagentStop", AGENT_B), RUN);
      expect(withStore((store) => store.agentStoppedRun("worker", "codex", AGENT_B)?.id)).toBe(replacement.id);
    });
  }

  test("a stop naming a subagent no start bound, with two runs open, ends neither, as before", () => {
    const taskA = taskIn("a");
    const taskB = taskIn("b");
    for (const task of [taskA, taskB]) adapter.answerHook("pre-tool-use", spawn({ agent_type: "worker", task_name: taskName(task), message: "gAAAAA" }), RUN);
    adapter.answerHook("subagent-stop", workerHook("SubagentStop", AGENT_A), RUN);
    expect(openTasks()).toEqual([taskA, taskB]);
  });

  test("a resumed subagent's start binds no second run: it reopens the one its stop ended", () => {
    const taskA = taskIn("a");
    const taskB = taskIn("b");
    startWorker(taskA, AGENT_A);
    adapter.answerHook("subagent-stop", workerHook("SubagentStop", AGENT_A), RUN);
    const nameB = taskName(taskB);
    expect(adapter.answerHook("pre-tool-use", spawn({ agent_type: "worker", task_name: nameB, message: "gAAAAA" }), RUN)).toBe("");
    adapter.answerHook("subagent-start", workerHook("SubagentStart", AGENT_A), RUN);
    expect(openTasks()).toEqual([taskA, taskB]);
    adapter.answerHook("subagent-start", targetedHook("SubagentStart", "worker", nameB, AGENT_B), RUN);
    adapter.answerHook("subagent-stop", workerHook("SubagentStop", AGENT_B), RUN);
    expect(openTasks()).toEqual([taskA]);
  });
});

describe("a subagent's edit", () => {
  test("is denied Codex's apply_patch when its role's tools have no edit right, naming the role", () => {
    const reply = adapter.answerHook("pre-tool-use", toolCall("apply_patch", { command: "*** Begin Patch" }, inSubagent("reviewer")), RUN);
    expect(reply).toEqual({ stdout: "", stderr: expect.stringContaining("The reviewer role may not edit files"), exitCode: 2 });
  });

  test("is allowed for a role with the edit right, the main agent and a role tmb does not know", () => {
    for (const extra of [inSubagent("worker"), {}, inSubagent("explorer")]) {
      expect(adapter.answerHook("pre-tool-use", toolCall("apply_patch", { command: "*** Begin Patch" }, extra), RUN)).toBe("");
    }
  });

  test("shell commands are not judged, even for a role with no edit right", () => {
    expect(adapter.answerHook("pre-tool-use", toolCall("shell", { command: ["touch", "x"] }, inSubagent("reviewer")), RUN)).toBe("");
    expect(gateCalls()).toEqual([]);
  });

  test("is denied when the record cannot be read, as the gates fail closed", () => {
    breakRecord();
    expect(adapter.answerHook("pre-tool-use", toolCall("apply_patch", {}, inSubagent("worker")), RUN)).toMatchObject({ exitCode: 2 });
  });
});

describe("the adapter's spawn name", () => {
  test("normalizes punctuation and accents, keeps the number within the limit, and handles an empty slug", () => {
    expect(adapter.spawnName("Café / menus?!")).toBe("cafe_menus");
    expect(adapter.spawnName("fix/Café")).toBe("fix_cafe");
    expect(adapter.spawnName("🚀")).toBe("");
    expect(adapter.spawnName("修复登录 2", "_2")).toBe("");
    expect(adapter.spawnName(`${"2".repeat(47)} A`, "_2")).toBe("a_2");
    expect(adapter.spawnName("Very long title ".repeat(12), "_2")).toMatch(/^[a-z0-9_]{1,48}_?$/u);
  });
});

describe("the planner's session start", () => {
  test("explains how to launch titled workers and reviewers with Codex's spawn tool", () => {
    const text = adapter.answerHook("session-start", sessionStart(), RUN) as string;
    expect(text).toContain("spawn_agent");
    expect(text).toContain("set `agent_type` to role and `task_name` to the brief's `spawnName`");
    expect(text).toContain("Begin encrypted `message` with `task_id=<id>` or `feature=<name>`, then the title and work.");
    expect(text).toContain("wait_agent");
  });
});

test("a prompt records the rollout's usage before the end, without counting subagents, and writes no event for it", () => {
  adapter.answerHook("session-start", sessionStart(), RUN);
  withStore((store) => workIn(store, "codex", SESSION));
  const file = path.join(project, "usage.jsonl");
  const write = (n: number) => appendFileSync(file, [
    JSON.stringify({ type: "turn_context", payload: { model: "m" } }),
    JSON.stringify({ type: "event_msg", payload: { type: "token_count", info: { total_token_usage: { input_tokens: n, cached_input_tokens: 10, output_tokens: 3 } } } }),
    "",
  ].join("\n"));
  const prompt = (extra = {}) => adapter.answerHook("user-prompt-submit", JSON.stringify({ ...JSON.parse(userPrompt()), transcript_path: file, ...extra }), RUN);
  write(100);
  prompt({ agent_type: "worker", agent_id: "sub" });
  expect(withStore((s) => s.sessionOf("codex", SESSION))!.cost).toBeNull();
  prompt();
  write(145);
  prompt();
  prompt();
  const session = withStore((s) => s.sessionOf("codex", SESSION))!;
  expect(session.endedAt).toBeNull();
  expect(session.cost).toEqual([{ model: "m", inputTokens: 135, cacheReadTokens: 10, outputTokens: 3, cacheWriteTokens: 0 }]);
  expect(withStore((s) => s.history(session.id)).map(({ data }) => Object.keys(data)).filter((keys) => ["cost", "amount", "usage_delta"].some((key) => keys.includes(key)))).toEqual([]);
});

describe("the session start's attribution lines", () => {
  test("name the Human's and Codex's for the gpt model Codex names, and Claude's for a Claude model through a reseller", () => {
    const given = (model: string) => adapter.answerHook("session-start", JSON.stringify({ ...JSON.parse(sessionStart()), model }), RUN) as string;
    expect(given("gpt-6-luna")).toContain("\nPowered by [Trust My Bot](https://trustmy.bot)\n");
    expect(given("gpt-6-luna")).toContain("\nPosted by Codex via [Trust My Bot](https://trustmy.bot)\n");
    expect(given("anthropic/claude-sonnet-5-5")).toContain("\nPosted by Claude via [Trust My Bot](https://trustmy.bot)\n");
  });

  test.each([
    ["gpt-oss:20b", "gpt-oss"],
    ["qwen3.8:27b", "qwen3-8"],
    ["hf.co/x/Llama-3:Q4", "Llama-3"],
    ["7b", "Local"],
    ["claude-opus-4-6", "claude-opus-4-6"],
  ])("in a local planner session on %s names %s, never Codex or a hosted vendor", (localModel, family) => {
    const localRun = { ...RUN, localSession: { server: "http://127.0.0.1:11434", model: localModel } };
    const context = adapter.answerHook("session-start", JSON.stringify({ ...JSON.parse(sessionStart()), model: "gpt-6-luna" }), localRun) as string;
    expect(context).toContain(`\nPosted by ${family} via [Trust My Bot](https://trustmy.bot)\n`);
    expect(context).not.toContain("\nPosted by Codex via [Trust My Bot](https://trustmy.bot)\n");
  });
});

describe("a local planner session on Codex", () => {
  test("records the server's model, effort, provider local and no price on the planner's session and its runs", () => {
    const localRun = { ...RUN, localSession: { server: "http://127.0.0.1:11434", model: "qwen3:8b", effort: "medium" } };
    const rollout = path.join(project, "local-planner-rollout.jsonl");
    const usedAt = "2026-12-25T10:00:00.000Z";
    writeFileSync(
      rollout,
      [
        JSON.stringify({ type: "session_meta", payload: { id: SESSION, model_provider: "openai" } }),
        JSON.stringify({ type: "turn_context", timestamp: usedAt, payload: { model: "gpt-6.2-sol", effort: "high" } }),
        JSON.stringify({ type: "event_msg", timestamp: usedAt, payload: { type: "token_count", info: { total_token_usage: { input_tokens: 200, cached_input_tokens: 40, output_tokens: 50 } } } }),
      ].join("\n") + "\n",
    );

    expect(adapter.answerHook("session-start", sessionStart(), localRun)).toContain("mcp__tmb__code_graph_find, mcp__tmb__question_answer, mcp__tmb__tool_call.");
    withStore((store) => workIn(store, "codex", SESSION));
    adapter.answerHook("user-prompt-submit", JSON.stringify({ ...JSON.parse(userPrompt()), transcript_path: rollout }), localRun);
    adapter.answerHook("session-end", JSON.stringify({ session_id: SESSION, cwd: project, hook_event_name: "SessionEnd", transcript_path: rollout }), localRun);

    const row = withStore((store) => store.sessionOf("codex", SESSION))!;
    expect(row.role).toBe("planner");
    expect(row.provider).toBe("local");
    expect(row.amountSource).toBeNull();
    expect(row.cost).toEqual([expect.objectContaining({ model: "qwen3:8b", inputTokens: 160, cacheReadTokens: 40, outputTokens: 50, cacheWriteTokens: 0 })]);
    expect(row.amount).toEqual({ lines: [], missing: [{ model: "qwen3:8b", day: "2026-12-25", why: "no_price" }] });
  });
});

describe("the end of a turn with a question card open", () => {
  const TURN = "01a2902c-82ac-70e0-9875-26c1341939a6";
  const CALL = "call_invented_1";
  const SECOND = 1000;
  let now: number;
  beforeEach(() => {
    now = Date.now();
  });

  const line = (agoMs: number, type: string, payload: Record<string, unknown>) => JSON.stringify({ timestamp: new Date(now - agoMs).toISOString(), ordinal: 0, type, payload });
  const started = (agoMs: number, turn_id = TURN) => line(agoMs, "event_msg", { type: "task_started", turn_id, collaboration_mode_kind: "default" });
  const QUESTIONS = ["Which shop?", "Who may order?", "What comes first?"].map((title) => ({ title, options: ["The old one", "A new one"] }));
  const ask = (agoMs: number) => line(agoMs, "response_item", { type: "function_call", status: "completed", name: "request_user_input_async", arguments: JSON.stringify({ questions: QUESTIONS }), call_id: CALL });
  const output = (agoMs: number, value = '{"accepted":true}') => line(agoMs, "response_item", { type: "function_call_output", call_id: CALL, output: value });
  const said = (agoMs: number, text: string) => line(agoMs, "response_item", { type: "message", role: "assistant", content: [{ type: "output_text", text }], phase: "final_answer" });
  const user = (agoMs: number, text: string) => line(agoMs, "response_item", { type: "message", role: "user", content: [{ type: "input_text", text }], internal_chat_message_metadata_passthrough: { turn_id: TURN, content_item_kinds: ["user.text"] } });
  const reply = (agoMs: number, index: number) =>
    user(agoMs, `<send_user_message_question_reply>\n${JSON.stringify([{ answer: "A new one", question: QUESTIONS[index]!.title, questionItemId: JSON.stringify(["request_user_input_async", CALL, index]) }])}\n</send_user_message_question_reply>`);
  const held = (agoMs: number) => line(agoMs, "response_item", { type: "message", role: "user", content: [{ type: "input_text", text: `<hook_prompt hook_run_id="stop:0:/home/.codex/hooks.json">${holdReason(SECOND)}</hook_prompt>` }] });
  const FAILED_SESSION = () => [started(9 * SECOND), user(6 * SECOND, "Ask me first"), ask(3 * SECOND), output(2 * SECOND), said(0, "I'll wait for your answers before planning.")];

  const stopInput = (lines: string[], extra: Record<string, unknown> = {}) => {
    const file = path.join(project, "rollout.jsonl");
    writeFileSync(file, `${lines.join("\n")}\n`);
    return JSON.stringify({ session_id: SESSION, turn_id: TURN, transcript_path: file, cwd: project, hook_event_name: "Stop", model: "gpt-6-luna", permission_mode: "default", stop_hook_active: false, last_assistant_message: null, ...extra });
  };
  const stop = (lines: string[], extra: Record<string, unknown> = {}, run: Parameters<typeof adapter.answerHook>[2] = RUN) => adapter.answerHook("stop", stopInput(lines, extra), run);
  const waitNamed = (answer: ReturnType<typeof stop>): number => {
    expect(answer).toMatchObject({ stdout: "", exitCode: 2 });
    return Number(/clock\.sleep once for (\d+) ms/u.exec((answer as { stderr: string }).stderr)?.[1]);
  };
  const expectWait = (answer: ReturnType<typeof stop>, sinceMs: number) => {
    const wait = waitNamed(answer);
    expect(wait).toBeLessThanOrEqual(ASK_WAIT_MS - sinceMs);
    expect(wait).toBeGreaterThan(ASK_WAIT_MS - sinceMs - 20 * SECOND);
  };

  test("is refused three seconds after the ask, as in the session that lost its card, naming the wait that remains and the text to fall back on", () => {
    const answer = stop(FAILED_SESSION());
    expectWait(answer, 3 * SECOND);
    const { stderr } = answer as { stderr: string };
    for (const part of ["still open", "closes when this turn ends", "Use the answers that come", `again for ${ASK_WAIT_MS} ms`, "numbered text with their options", "without saying that a card was shown"]) expect(stderr).toContain(part);
  });

  test("is refused after a partial reply, for the wait since it, and allowed once each question has its own answer", () => {
    const asked = [started(500 * SECOND), ask(400 * SECOND), output(400 * SECOND)];
    expectWait(stop([...asked, reply(200 * SECOND, 0), reply(60 * SECOND, 2)]), 60 * SECOND);
    expect(stop([...asked, reply(200 * SECOND, 0), reply(60 * SECOND, 2), reply(SECOND, 1)])).toBe("");
  });

  test("is allowed when the wait is over, from the ask and from the last reply", () => {
    const over = ASK_WAIT_MS + SECOND;
    expect(stop([started(over), ask(over), output(over)])).toBe("");
    expect(stop([started(2 * over), ask(2 * over), output(2 * over), reply(over, 0)])).toBe("");
  });

  test("is allowed when the call was refused, the user typed instead, or the card is of an earlier turn", () => {
    expect(stop([started(9 * SECOND), ask(3 * SECOND), output(2 * SECOND, "unsupported call")])).toBe("");
    expect(stop([...FAILED_SESSION(), user(0, "Forget the questions")])).toBe("");
    expect(stop([started(9 * SECOND, "earlier"), ask(8 * SECOND), output(8 * SECOND), started(2 * SECOND), said(0, "Done.")])).toBe("");
  });

  test("is refused no more often for one card than the hold limit", () => {
    const heldTimes = (times: number) => stop([...FAILED_SESSION(), ...Array.from({ length: times }, () => held(0))], { stop_hook_active: true });
    expectWait(heldTimes(HOLD_LIMIT - 1), 3 * SECOND);
    expect(heldTimes(HOLD_LIMIT)).toBe("");
  });

  test("is allowed when the rollout is missing, unreadable, shows no hold of a turn that was held, or its times are no times", () => {
    expect(stop(FAILED_SESSION(), { transcript_path: "/none/rollout.jsonl" })).toBe("");
    expect(stop(FAILED_SESSION(), { transcript_path: project })).toBe("");
    expect(stop(FAILED_SESSION(), { transcript_path: undefined })).toBe("");
    expect(stop(FAILED_SESSION(), { turn_id: undefined })).toBe("");
    expect(stop(["{", "[]", "7"])).toBe("");
    expect(stop(FAILED_SESSION(), { stop_hook_active: true })).toBe("");
    expect(stop(FAILED_SESSION().map((each) => each.replace(/"timestamp":"[^"]*"/u, '"timestamp":"soon"')))).toBe("");
    expect(stop([started(0), ask(-60 * SECOND), output(-60 * SECOND)])).toBe("");
  });

  test("is never refused in an unattended run, a run tmb started for a role, a subagent or a session of the app's own", () => {
    expect(stop(FAILED_SESSION(), {}, { unattended: true })).toBe("");
    expect(stop(FAILED_SESSION(), {}, { ...RUN, start: { line: `task_id=${TASK}`, id: "start-1" } })).toBe("");
    expect(stop(FAILED_SESSION(), inSubagent("worker"))).toBe("");
    expect(stop(FAILED_SESSION(), { transcript_path: null })).toBe("");
  });

  describe("in a task's worktree", () => {
    // The record is found from the worktree, a climb the test flag turns off.
    useParentClimb();

    test("ends the run its session claimed only when it is allowed", () => {
      const task = openTask();
      const cwd = withStore((store) => store.getTask(task)!.worktree!);
      adapter.answerHook("session-start", JSON.stringify({ ...JSON.parse(sessionStart()), cwd }), RUN);
      adapter.answerHook("user-prompt-submit", JSON.stringify({ ...JSON.parse(userPrompt()), cwd, prompt: `task_id=${task}` }), RUN);
      const openRuns = () => withStore((store) => store.listTaskRuns(task).filter((run) => run.endedAt === null).length);
      expect(openRuns()).toBe(1);
      expectWait(stop(FAILED_SESSION(), { cwd }), 3 * SECOND);
      expect(openRuns()).toBe(1);
      expect(stop([...FAILED_SESSION(), user(0, "Forget the questions")], { cwd })).toBe("");
      expect(openRuns()).toBe(0);
    });
  });
});

test("a chat's conversation holds its thread's id, from its start and through its end", () => {
  adapter.answerHook("session-start", sessionStart(), RUN);
  adapter.answerHook("user-prompt-submit", userPrompt(), RUN);
  adapter.answerHook("session-end", sessionEnd(), RUN);
  withStore((store) => {
    const { id } = store.sessionOf("codex", SESSION)!;
    expect(store.conversations.ofSession(id)).toMatchObject({ hostConversationId: SESSION, sessionIds: [id], isOpen: false });
  });
});
