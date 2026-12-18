// The feedback program (trustmybot/tmb#122): the setting per program, the first run's notice or
// question, and tmb feedback with its on, off and status.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { runFeedbackCommand } from "../../../../src/cli/commands/feedback.ts";
import { FEEDBACK_HEADING, firstRunAtInit, firstRunSection, markFirstRunTold } from "../../../../src/engine/feedback/first-run.ts";
import { feedbackStatus, keepLastError, readFeedbackState } from "../../../../src/engine/feedback/index.ts";
import { setFeedback } from "../../../../src/engine/feedback/setting.ts";
import { handleEvent, SKILLS } from "../../../../src/engine/index.ts";
import { fakeEnv, project, setUpEachTest, STABLE, stateDir } from "./feedback-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);
setUpEachTest();

describe("the setting", () => {
  test("is on by default on dev and rc, off on stable", () => {
    expect(feedbackStatus(stateDir, "dev", {})).toMatchObject({ on: true, reason: "default" });
    expect(feedbackStatus(stateDir, "rc", {})).toMatchObject({ on: true, reason: "default" });
    expect(feedbackStatus(stateDir, "stable", {})).toMatchObject({ on: false, reason: "default" });
  });

  test("TMB_NO_FEEDBACK=1 and DO_NOT_TRACK=1 turn it off whatever the setting says", async () => {
    await runFeedbackCommand(["on"], fakeEnv(), { out: () => {}, err: () => {}, ask: null, cwd: project });
    expect(feedbackStatus(stateDir, "dev", { TMB_NO_FEEDBACK: "1" })).toMatchObject({ on: false, reason: "TMB_NO_FEEDBACK" });
    expect(feedbackStatus(stateDir, "dev", { DO_NOT_TRACK: "1" })).toMatchObject({ on: false, reason: "DO_NOT_TRACK" });
    expect(feedbackStatus(stateDir, "dev", { DO_NOT_TRACK: "0" })).toMatchObject({ on: true, reason: "setting" });
  });

  test("tmb feedback on, off and status change and show it, kept in the program's own state folder", async () => {
    const lines: string[] = [];
    const io = { out: (line: string) => lines.push(line), err: () => {}, ask: null, cwd: project };
    expect(await runFeedbackCommand(["off"], fakeEnv(), io)).toBe(0);
    expect(readFeedbackState(stateDir).setting).toBe("off");
    expect(lines.at(-1)).toBe("The feedback program is off for tmb-dev (as you set it).");
    expect(await runFeedbackCommand(["status"], fakeEnv({ env: { TMB_NO_FEEDBACK: "1" } }), io)).toBe(0);
    expect(lines.some((line) => line.includes("TMB_NO_FEEDBACK=1 turns it off"))).toBe(true);
    expect(await runFeedbackCommand(["on", "now"], fakeEnv(), io)).toBe(2);
    // Another program's state folder holds its own setting.
    const other = mkdtempSync(path.join(tmpdir(), "tmb-feedback-other-"));
    try {
      expect(feedbackStatus(other, "dev", {})).toMatchObject({ on: true, reason: "default" });
    } finally {
      rmSync(other, { recursive: true, force: true });
    }
  });
});

describe("the first run", () => {
  test("on dev, init's end gives the notice once", () => {
    const lines: string[] = [];
    firstRunAtInit(fakeEnv(), (line) => lines.push(line));
    expect(lines.join("\n")).toContain("The feedback program is on for tmb-dev, on the dev channel.");
    expect(lines.join("\n")).toContain("tmb-dev feedback off");
    expect(readFeedbackState(stateDir).firstRun?.how).toBe("notice");
    const again: string[] = [];
    firstRunAtInit(fakeEnv(), (line) => again.push(line));
    expect(again).toEqual([]);
  });

  // trustmybot/tmb#162: init asks nothing, so stable's question waits for the planner's first session.
  test("on stable, init's end asks nothing and leaves the question to the planner", () => {
    const lines: string[] = [];
    firstRunAtInit(fakeEnv({ program: STABLE, version: "1.0.0" }), (line) => lines.push(line));
    expect(lines).toEqual([]);
    expect(readFeedbackState(stateDir).firstRun).toBeNull();
    expect(readFeedbackState(stateDir).setting).toBeNull();
  });

  test("an off switch in the environment says nothing and marks nothing", async () => {
    const lines: string[] = [];
    firstRunAtInit(fakeEnv({ env: { DO_NOT_TRACK: "1" } }), (line) => lines.push(line));
    expect(lines).toEqual([]);
    expect(readFeedbackState(stateDir).firstRun).toBeNull();
    expect(firstRunSection(fakeEnv({ env: { TMB_NO_FEEDBACK: "1" } }))).toBe("");
  });

  test("else the planner's first session tells the Human once, and never in an unattended run", () => {
    const start = (unattended: boolean) => handleEvent({ type: "session-start", projectDir: project, unattended, feedback: fakeEnv() }).context;
    expect(start(true)).not.toContain(FEEDBACK_HEADING);
    expect(readFeedbackState(stateDir).firstRun).toBeNull();
    const first = start(false);
    expect(first).toContain(FEEDBACK_HEADING);
    expect(first).toContain("This is the first session of tmb-dev on this machine. tmb's feedback program is on for the dev channel.");
    expect(first.slice(first.indexOf(FEEDBACK_HEADING))).not.toContain("Tell the Human");
    expect(start(false)).not.toContain(FEEDBACK_HEADING);
  });

  test("on stable the first session asks, naming the commands for the answer", () => {
    const text = handleEvent({ type: "session-start", projectDir: project, unattended: false, feedback: fakeEnv({ program: STABLE, version: "1.0.0" }) }).context;
    expect(text).toContain("off on the stable channel until the Human joins: it needs their answer.");
    expect(text).toContain("`tmb feedback on` joins and `tmb feedback off` declines; no answer leaves it off, and the next session start asks again.");
    expect(text.slice(text.indexOf(FEEDBACK_HEADING))).not.toContain("Ask the Human");
  });

  // trustmybot/tmb#462: the question is settled only when the person answers.
  test("on stable a question with no answer is asked again at the next session start", () => {
    const start = () => handleEvent({ type: "session-start", projectDir: project, unattended: false, feedback: fakeEnv({ program: STABLE, version: "1.0.0" }) }).context;
    const first = start();
    expect(first).toContain("it needs their answer.");
    expect(first).not.toContain("This is the first session");
    expect(readFeedbackState(stateDir).firstRun).toBeNull();
    const second = start();
    expect(second).toContain(FEEDBACK_HEADING);
    expect(second).toContain("it needs their answer.");
    expect(readFeedbackState(stateDir).firstRun).toBeNull();
  });

  for (const answer of ["on", "off"] as const) {
    test(`on stable, once setFeedback stores ${answer}, the question is not asked again`, () => {
      const start = () => handleEvent({ type: "session-start", projectDir: project, unattended: false, feedback: fakeEnv({ program: STABLE, version: "1.0.0" }) }).context;
      expect(start()).toContain(FEEDBACK_HEADING);
      setFeedback(stateDir, "stable", answer);
      expect(readFeedbackState(stateDir)).toMatchObject({ setting: answer, firstRun: { how: "question" } });
      expect(start()).not.toContain(FEEDBACK_HEADING);
    });
  }

  // trustmybot/tmb#561: building the notice marks nothing; the session start marks it once it is sent.
  test("on dev the notice marks nothing until it is marked told, and then is not shown again", () => {
    expect(firstRunSection(fakeEnv())).toContain("tmb's feedback program is on for the dev channel.");
    expect(readFeedbackState(stateDir).firstRun).toBeNull();
    expect(firstRunSection(fakeEnv())).toContain("tmb's feedback program is on for the dev channel.");
    markFirstRunTold(fakeEnv());
    expect(readFeedbackState(stateDir).firstRun?.how).toBe("notice");
    expect(firstRunSection(fakeEnv())).toBe("");
  });

  test("on rc the notice marks nothing until it is marked told, and then is not shown again", () => {
    const rc = fakeEnv({ program: { name: "tmb-rc", channel: "rc" }, version: "1.0.0-rc.1" });
    expect(firstRunSection(rc)).toContain("tmb's feedback program is on for the rc channel.");
    expect(readFeedbackState(stateDir).firstRun).toBeNull();
    markFirstRunTold(rc);
    expect(readFeedbackState(stateDir).firstRun?.how).toBe("notice");
    expect(firstRunSection(rc)).toBe("");
  });

  test("on stable, marking told marks nothing, as only the person's answer settles the question", () => {
    markFirstRunTold(fakeEnv({ program: STABLE, version: "1.0.0" }));
    expect(readFeedbackState(stateDir).firstRun).toBeNull();
  });

  test("a notice the budget cuts from the sent text is not marked, and shows at the next session start", () => {
    const start = (budget?: number) => handleEvent({ type: "session-start", projectDir: project, unattended: false, feedback: fakeEnv(), texts: { withRole: false, ...(budget === undefined ? {} : { budget }) } }).context;
    const cut = start(200);
    expect(cut).toContain("…cut to fit tmb's budget");
    expect(cut).not.toContain(firstRunSection(fakeEnv()));
    expect(readFeedbackState(stateDir).firstRun).toBeNull();
    expect(start()).toContain(FEEDBACK_HEADING);
    expect(readFeedbackState(stateDir).firstRun?.how).toBe("notice");
    expect(start()).not.toContain(FEEDBACK_HEADING);
  });

  test("a session that refreshed host files shows the notice but does not mark it, so the next session start shows it again", () => {
    const start = (refreshed: string | null) => handleEvent({ type: "session-start", projectDir: project, unattended: false, feedback: fakeEnv(), refreshed }).context;
    expect(start("tmb refreshed the host files.")).toContain(FEEDBACK_HEADING);
    expect(readFeedbackState(stateDir).firstRun).toBeNull();
    expect(start(null)).toContain(FEEDBACK_HEADING);
    expect(readFeedbackState(stateDir).firstRun?.how).toBe("notice");
    expect(start(null)).not.toContain(FEEDBACK_HEADING);
  });

  test("what the planner does with the first-run section is the feedback skill's", () => {
    const skill = SKILLS.find((one) => one.name === "tmb-feedback")!;
    expect(skill.description).toContain("a question at each session start until they answer");
    expect(skill.description).toContain(FEEDBACK_HEADING.replace(/^## /, ""));
    expect(skill.prompt).toContain("tell the Human once");
    expect(skill.prompt).toContain("ask whether to join");
    expect(skill.prompt).not.toContain("ask once");
    expect(skill.prompt).toContain("the question at each session start until the Human answers");
  });
});

describe("tmb feedback", () => {
  function io(answers: (string | null)[] | null) {
    const out: string[] = [];
    const queue = answers === null ? null : [...answers];
    return {
      out,
      io: {
        out: (line: string) => out.push(line),
        err: (line: string) => out.push(`ERR ${line}`),
        ask: queue === null ? null : async () => (queue.length === 0 ? null : queue.shift()!),
        cwd: project,
      },
    };
  }

  test("without a terminal it only writes the draft to a file", async () => {
    const env = fakeEnv();
    const run = io(null);
    expect(await runFeedbackCommand(["tmb", "init", "hung", "forever."], env, run.io)).toBe(0);
    expect(run.out.join("\n")).toContain("nothing was sent");
    expect(env.github.issues).toHaveLength(0);
    const saved = run.out.find((line) => line.startsWith("The draft is saved at "))!;
    expect(readFileSync(saved.slice("The draft is saved at ".length, -1), "utf8")).toContain("tmb init hung forever.");
  });

  test("on a terminal it files the report on a yes, sends nothing on a no, and works while the program is off", async () => {
    const env = fakeEnv({ env: { TMB_NO_FEEDBACK: "1" } });
    const no = io(["n"]);
    expect(await runFeedbackCommand(["It", "broke."], env, no.io)).toBe(0);
    expect(no.out.at(-1)).toBe("Nothing was sent.");
    expect(env.github.issues).toHaveLength(0);
    const yes = io(["Closing a task broke.", "y"]);
    expect(await runFeedbackCommand([], env, yes.io)).toBe(0);
    expect(yes.out.at(-1)).toBe("Filed: https://github.com/trustmybot/tmb/issues/901");
    expect(env.github.issues[0]!.title).toBe("Closing a task broke.");
  });

  test("puts the last recent error in the report", async () => {
    keepLastError(stateDir, { at: "2026-11-20T09:30:00Z", command: "doctor", message: "no git repo in /Users/someone/app", stack: "Error: no git repo\n    at run (/$bunfs/root/tmb:1:1)" });
    const run = io(null);
    await runFeedbackCommand([], fakeEnv(), run.io);
    const text = run.out.join("\n");
    expect(text).toContain("Command or tool: tmb doctor");
    expect(text).toContain("no git repo in ~/app");
    expect(text).toContain("Title: no git repo in ~/app");
  });
});
