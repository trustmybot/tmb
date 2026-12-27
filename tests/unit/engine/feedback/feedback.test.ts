// The feedback program (trustmybot/tmb#122): the setting per program and the first run's notice or
// question.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { FEEDBACK_HEADING, firstRunAtInit, firstRunSection, markFirstRunTold } from "../../../../src/engine/feedback/first-run.ts";
import { feedbackStatus, keepLastError, readFeedbackState, recentLastError } from "../../../../src/engine/feedback/index.ts";
import { setFeedback } from "../../../../src/engine/feedback/setting.ts";
import { handleEvent, SKILLS } from "../../../../src/engine/index.ts";
import { fakeEnv, project, setUpEachTest, STABLE, stateDir } from "./feedback-fixtures.ts";

setDefaultTimeout(30_000);
setUpEachTest();

describe("the setting", () => {
  test("is on by default on dev and rc, off on stable", () => {
    expect(feedbackStatus(stateDir, "dev", {})).toMatchObject({ on: true, reason: "default" });
    expect(feedbackStatus(stateDir, "rc", {})).toMatchObject({ on: true, reason: "default" });
    expect(feedbackStatus(stateDir, "stable", {})).toMatchObject({ on: false, reason: "default" });
  });

  test("TMB_NO_FEEDBACK=1 and DO_NOT_TRACK=1 turn it off whatever the setting says", () => {
    setFeedback(stateDir, "dev", "on");
    expect(feedbackStatus(stateDir, "dev", { TMB_NO_FEEDBACK: "1" })).toMatchObject({ on: false, reason: "TMB_NO_FEEDBACK" });
    expect(feedbackStatus(stateDir, "dev", { DO_NOT_TRACK: "1" })).toMatchObject({ on: false, reason: "DO_NOT_TRACK" });
    expect(feedbackStatus(stateDir, "dev", { DO_NOT_TRACK: "0" })).toMatchObject({ on: true, reason: "setting" });
  });

});

describe("the last error", () => {
  test("is kept whatever its parts are, and never throws", () => {
    const at = "2026-11-20T09:30:00Z";
    const read = () => recentLastError(stateDir, new Date(at));
    keepLastError(stateDir, { at, command: "doctor", message: { code: 7 }, stack: 7 } as unknown as Parameters<typeof keepLastError>[1]);
    expect(read()).toEqual({ at, command: "doctor", message: "[object Object]", stack: null });
    keepLastError(stateDir, { at, command: "init", message: undefined, stack: undefined } as unknown as Parameters<typeof keepLastError>[1]);
    expect(read()).toEqual({ at, command: "init", message: "undefined", stack: null });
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
    expect(first.slice(first.indexOf(FEEDBACK_HEADING))).not.toContain("Tell the user");
    expect(start(false)).not.toContain(FEEDBACK_HEADING);
  });

  test("on stable the first session asks, naming the commands for the answer", () => {
    const text = handleEvent({ type: "session-start", projectDir: project, unattended: false, feedback: fakeEnv({ program: STABLE, version: "1.0.0" }) }).context;
    expect(text).toContain("off on the stable channel until the user joins: it needs their answer.");
    expect(text).toContain("`tmb feedback on` joins and `tmb feedback off` declines; no answer leaves it off, and the next session start asks again.");
    expect(text.slice(text.indexOf(FEEDBACK_HEADING))).not.toContain("Ask the user");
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

  const startSaying = (refreshed: string | null) => handleEvent({ type: "session-start", projectDir: project, unattended: false, feedback: fakeEnv(), refreshed }).context;
  const AGE = "This brief is the record as of the last sync: github.com/o/r (last synced 2026-11-20T09:00:00.000Z). Read an issue again before you act on it.";
  const REFRESHED = "tmb refreshed this project's host files from tmb 1.0.0 to 1.1.0: 2 changes, kept in the record.";

  test.each([
    ["alone", REFRESHED],
    ["followed by the brief's age", `${REFRESHED}\n${AGE}`],
    ["that did not finish", "tmb could not finish refreshing this project's host files from tmb 1.0.0 to 1.1.0: the hook was not written."],
    ["that failed on the way", "tmb could not refresh this project's host files from tmb 1.0.0 to 1.1.0: disk full."],
  ])("a host-file refresh %s shows the notice but does not mark it, so the next session start shows it again", (_name, refreshed) => {
    expect(startSaying(refreshed)).toContain(FEEDBACK_HEADING);
    expect(readFeedbackState(stateDir).firstRun).toBeNull();
    expect(startSaying(null)).toContain(FEEDBACK_HEADING);
    expect(readFeedbackState(stateDir).firstRun?.how).toBe("notice");
    expect(startSaying(null)).not.toContain(FEEDBACK_HEADING);
  });

  test.each([
    ["the brief's age while GitHub is read", "GitHub is being read now, so this brief is the record as of the last sync: github.com/o/r (never synced)."],
    ["the brief's age alone", AGE],
    ["a remote that could not be read", "The remote could not be read at the last try, so this brief is from the record as it is: github.com/o/r (no_network: offline; never synced)."],
    ["the push gate", "The push gate is off in /p (its hook /p/.git/hooks/pre-push is another tool's)."],
    ["edited files", "tmb kept a file of its own the user edited: a.md; ask the user which way."],
    ["edited files and the brief's age", `tmb kept a file of its own the user edited: a.md; ask the user which way.\n${AGE}`],
    ["a check of the host files that failed", "tmb could not check whether this project's host files match tmb 1.1.0: disk full."],
  ])("a start that says only %s refreshed no host file, so the notice is marked told", (_name, refreshed) => {
    expect(startSaying(refreshed)).toContain(FEEDBACK_HEADING);
    expect(readFeedbackState(stateDir).firstRun?.how).toBe("notice");
    expect(startSaying(refreshed)).not.toContain(FEEDBACK_HEADING);
  });

  test("what the planner does with the first-run section is the feedback skill's", () => {
    const skill = SKILLS.find((one) => one.name === "tmb-feedback")!;
    expect(skill.description).toContain("a question at each session start until they answer");
    expect(skill.description).toContain(FEEDBACK_HEADING.replace(/^## /, ""));
    expect(skill.prompt).toContain("tell the user once");
    expect(skill.prompt).toContain("ask whether to join");
    expect(skill.prompt).not.toContain("ask once");
    expect(skill.prompt).toContain("the question at each session start until the user answers");
  });
});
