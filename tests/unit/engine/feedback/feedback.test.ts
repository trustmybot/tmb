// The feedback program (trustmybot/tmb#122): the setting per program and the first run's notice.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { FEEDBACK_HEADING, feedbackAtInit, firstRunSection, markFirstRunTold } from "../../../../src/engine/feedback/first-run.ts";
import { feedbackStatus, keepLastError, readFeedbackState, recentLastError, writeFeedbackState } from "../../../../src/engine/feedback/index.ts";
import { setFeedback } from "../../../../src/engine/feedback/setting.ts";
import { handleEvent, SKILLS } from "../../../../src/engine/index.ts";
import { fakeEnv, project, setUpEachTest, STABLE, stateDir } from "./feedback-fixtures.ts";

setDefaultTimeout(30_000);
setUpEachTest();

describe("the setting", () => {
  test.each(["dev", "rc", "stable"] as const)("is on by default on %s, and a stored off stays off", (channel) => {
    expect(feedbackStatus(stateDir, channel, {})).toMatchObject({ on: true, reason: "default" });
    setFeedback(stateDir, "off");
    expect(feedbackStatus(stateDir, channel, {})).toMatchObject({ on: false, reason: "setting" });
  });

  test("TMB_NO_FEEDBACK=1 and DO_NOT_TRACK=1 turn it off whatever the setting says", () => {
    setFeedback(stateDir, "on");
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
  const stable = () => fakeEnv({ program: STABLE, version: "1.0.0" });

  test.each([["dev", () => fakeEnv(), "tmb-dev"], ["stable", stable, "tmb"]] as const)("on %s, each init says in one line that the program is on and how to turn it off, and the first on a terminal adds what a report holds", (_, env, name) => {
    const line = `The feedback program is on for ${name}: a bug report about tmb goes out only on your yes. \`${name} feedback off\` turns the program off.`;
    expect(feedbackAtInit(env(), false)).toEqual([line]);
    expect(readFeedbackState(stateDir).firstRun).toBeNull();
    const first = feedbackAtInit(env(), true);
    expect(first).toEqual([line, expect.stringContaining("It never holds source code")]);
    expect(first[1]).not.toMatch(/feedback program|feedback off|your yes/);
    expect(readFeedbackState(stateDir).firstRun?.how).toBe("notice");
    expect(feedbackAtInit(env(), true)).toEqual([line]);
    expect(firstRunSection(env())).toBe("");
    setFeedback(stateDir, "off");
    expect(feedbackAtInit(env(), true)).toEqual([]);
  });

  test("an off switch in the environment says nothing and marks nothing", () => {
    expect(feedbackAtInit(fakeEnv({ env: { DO_NOT_TRACK: "1" } }), true)).toEqual([]);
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

  const startOnStable = () => handleEvent({ type: "session-start", projectDir: project, unattended: false, feedback: stable() }).context;

  test("on stable the first session gives the same notice once, and no session asks", () => {
    const first = startOnStable();
    expect(first).toContain("This is the first session of tmb on this machine. tmb's feedback program is on for the stable channel.");
    expect(first).not.toMatch(/needs their answer|joins/);
    expect(startOnStable()).not.toContain(FEEDBACK_HEADING);
  });

  test("on stable, someone an older tmb asked and who never answered is told once that the program is on", () => {
    writeFeedbackState(stateDir, { setting: null, firstRun: { at: "2026-11-20T10:00:00Z", how: "question" as "notice" } });
    expect(startOnStable()).toContain(FEEDBACK_HEADING);
    expect(startOnStable()).not.toContain(FEEDBACK_HEADING);
  });

  test.each(["on", "off"] as const)("on stable, someone who answered %s gets no notice", (setting) => {
    setFeedback(stateDir, setting);
    expect(startOnStable()).not.toContain(FEEDBACK_HEADING);
  });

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
    expect(skill.description).toContain("a notice once per program");
    expect(skill.description).toContain(FEEDBACK_HEADING.replace(/^## /, ""));
    expect(skill.prompt).toContain("tell the user once");
    expect(`${skill.description} ${skill.prompt}`).not.toMatch(/question at each session start|whether to join/);
  });
});
