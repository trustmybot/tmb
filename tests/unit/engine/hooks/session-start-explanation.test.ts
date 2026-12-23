// The Human's explanation style (IP-16): kept beside the feedback program's setting in the
// program's state folder, told only in the planner's session start, never to a worker or the reviewer.
import { beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { AWAITING_REVIEW_HEADING, EXPLANATION_HEADING, handleEvent, readExplanationStyle, setExplanationStyle, writeSetting } from "../../../../src/engine/index.ts";
import { fakeEnv, project, setUpEachTest, stateDir } from "../feedback/feedback-fixtures.ts";
import { HUMAN, onboarded } from "./session-start-fixtures.ts";
import { openCopiedProjectStore } from "../../../lib/record.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

setUpEachTest();

const REVIEWER_HOST = "host-b";
const SESSION_TEXT_BUDGET = 8_000;

function plannerStart(budget?: number): string {
  return handleEvent({ type: "session-start", projectDir: project, unattended: false, host: "host-a", feedback: fakeEnv(), texts: { withRole: false, budget } }).context;
}

function onboard(): void {
  const opened = openCopiedProjectStore(project);
  if (!opened.ok) throw opened.error;
  try {
    onboarded(opened.store);
    writeSetting(opened.store, HUMAN, "host_roles", { "host-a": "planner", [REVIEWER_HOST]: "reviewer" });
  } finally {
    opened.store.close();
  }
}

describe("the explanation style setting", () => {
  test("refuses a value outside the allowed ones, naming them, and stores nothing", () => {
    expect(() => setExplanationStyle(stateDir, "chatty")).toThrow("explanation style must be one of adaptive, plain, technical, got 'chatty'");
    expect(readExplanationStyle(stateDir).isDefault).toBe(true);
  });
});

describe("the planner's session start", () => {
  beforeEach(onboard);

  test("says adaptive with no setting", () => {
    const text = plannerStart();
    expect(text).toContain(EXPLANATION_HEADING);
    expect(text).toContain("explanation style is adaptive");
  });

  test("says plain after it is set to plain, and technical after technical", () => {
    setExplanationStyle(stateDir, "plain");
    expect(plannerStart()).toContain("explanation style is plain: lead with the outcome in everyday words");
    setExplanationStyle(stateDir, "technical");
    expect(plannerStart()).toContain("explanation style is technical: use the field's precise terms");
  });

  test("says the style applies only to replies to the Human, and docs, specs, decisions and agent messages stay precise", () => {
    expect(plannerStart()).toContain("applies only to your replies to the Human; docs, specs, issues, decisions and messages to workers and reviewers keep precise field terms in every style");
  });

  test("stays within the session text budget with the line in it", () => {
    setExplanationStyle(stateDir, "plain");
    const text = plannerStart(SESSION_TEXT_BUDGET);
    expect(text.length).toBeLessThanOrEqual(SESSION_TEXT_BUDGET);
    expect(text).toContain(EXPLANATION_HEADING);
  });
});

describe("the reviewer's session start", () => {
  beforeEach(onboard);

  test("the reviewer host's session start carries no explanation style", () => {
    setExplanationStyle(stateDir, "plain");
    const text = handleEvent({ type: "session-start", projectDir: project, unattended: false, host: REVIEWER_HOST, feedback: fakeEnv() }).context;
    expect(text).toContain(AWAITING_REVIEW_HEADING);
    expect(text).not.toContain(EXPLANATION_HEADING);
    expect(text).not.toContain("explanation style");
  });
});
