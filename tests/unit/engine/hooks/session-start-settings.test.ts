// The session start with settings to fill: unattended mode, and the section on empty settings.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { EMPTY_SETTINGS_HEADING, handleEvent, OPEN_WORK_HEADING, plannerRole, SKILLS, UNATTENDED_SECTION, writeSetting } from "../../../../src/engine/index.ts";
import { context, HUMAN, onboarded, setUpEachTest, withStore } from "./session-start-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);
let project: string;
setUpEachTest({
  get project() {
    return project;
  },
  set project(value) {
    project = value;
  },
});

describe("unattended mode", () => {
  function contextWith(unattended: boolean): string {
    return handleEvent({ type: "session-start", projectDir: project, unattended }).context;
  }

  test("when on, the answer is the unattended section followed by the attended one", () => {
    withStore((store) => {
      onboarded(store);
      store.createIssue({ kind: "human" }, { title: "Open issue" });
    });
    const attended = contextWith(false);
    const text = contextWith(true);
    expect(text).toBe(`${UNATTENDED_SECTION}\n\n${attended}`);
    expect(UNATTENDED_SECTION).toBe("## Unattended run\n\nNo one can answer in this run.");
  });

  // trustmybot/tmb#281: Claude Code keeps a hook's context over 10KB in a file and shows the agent
  // only its first 2KB, so a line at the end of the planner's long answer was seen only when bro
  // chose to read that file. It comes first, well inside that head, however long the rest.
  test("the section is at the head of a long answer, inside the first 2KB a host shows", () => {
    withStore((store) => {
      onboarded(store);
      for (let i = 0; i < 40; i++) store.createIssue({ kind: "human" }, { title: `Open issue ${i} ${"x".repeat(160)}` });
    });
    const text = contextWith(true);
    expect(text.length).toBeGreaterThan(10_000);
    expect(text.indexOf(UNATTENDED_SECTION)).toBe(0);
    expect(UNATTENDED_SECTION.length).toBeLessThan(1_000);
  });

  // trustmybot/tmb#281: the role's "ask the open questions" rule won over the unattended line, so an
  // unattended run stopped on a question it had already answered with a recommendation. The rule
  // for such a run is now stated once, in the role, beside the stated goal it qualifies.
  test("the planner role holds what to do in an unattended run, stated once", () => {
    const lines = plannerRole.split("\n");
    const statedGoal = lines.find((line) => line.startsWith("- **A stated goal.**"))!;
    expect(statedGoal).toContain("then ask them");
    expect(statedGoal).not.toContain("unattended");
    const unattended = lines.find((line) => line.startsWith("- **An unattended run.**"))!;
    expect(unattended).toContain("When the session start says no one can answer, apply your defaults and name each in your answer.");
    expect(unattended).toContain("A question you have a recommended answer for counts as answered: record it on its issue as a note marked as your assumption, with its origin, scope and reason, name it, and go on with the work. It never counts as the Human's decision.");
    expect(unattended).toContain("A choice left to the Human alone is never a default.");
    expect(unattended).toContain("Stop only when no default is safe, and say why.");
    expect(plannerRole.split("recommended answer").length).toBe(2);
  });

  test("when on and there is no record, the section is followed by the role", () => {
    expect(contextWith(true)).toBe(`${UNATTENDED_SECTION}\n\n${plannerRole}`);
  });

  test("when off, the answer is the role and the open work alone", () => {
    withStore(onboarded);
    expect(contextWith(false)).toBe(`${plannerRole.trimEnd()}\n\n${OPEN_WORK_HEADING}\n\nNo open issues.\n`);
  });
});

describe("empty settings", () => {
  function contextWith(unattended: boolean): string {
    return handleEvent({ type: "session-start", projectDir: project, unattended }).context;
  }
  function section(text: string): string {
    const start = text.indexOf(EMPTY_SETTINGS_HEADING);
    const end = text.indexOf("\n## ", start + EMPTY_SETTINGS_HEADING.length);
    return text.slice(start, end === -1 ? undefined : end);
  }
  const onboarding = SKILLS.find((skill) => skill.name === "tmb-onboarding")!;

  test("name what is not set and what tmb found, as facts alone", () => {
    writeFileSync(path.join(project, "go.mod"), "module x\n");
    withStore(() => {});
    const text = contextWith(false);
    expect(text).toContain(
      `${EMPTY_SETTINGS_HEADING}\n\nNot set yet: base branch, branching strategy, checks. task_start is refused until the branching strategy is set. ` +
        "Issue sync is not answered yet; until it is, it reads as open. The planner changes the settings when the Human asks, or the Human edits .tmb/config.toml.",
    );
    expect(text).toContain("What tmb found in the project:");
    expect(text).toContain("- checks: `go test ./...`");
    expect(text).toContain(
      "- branching strategies: Feature branch (`feature-branch`): one review of each feature branch as a whole; the fewer tokens; " +
        "or GitHub Flow (`github-flow`): a review of every task before its pull request; more tokens, as every task is reviewed; " +
        "or Trunk-based development (`trunk-based`): a review of every task before its pull request; more tokens, as every task is reviewed",
    );
    expect(section(text)).not.toContain("review mode");
    expect(text).toContain("- issue sync: open (only the issues open on the remote, and those that close later; fast, and a small record), or all (");
    expect(text.indexOf(OPEN_WORK_HEADING)).toBeLessThan(text.indexOf(EMPTY_SETTINGS_HEADING));
    // What to do with them is the onboarding skill's: the section tells the planner nothing to do.
    for (const instruction of ["settings_set", "settings_questions", "settings_answer", "Show the Human", "do not set", "remind", "Name each"]) expect(section(text)).not.toContain(instruction);
  });

  test("the onboarding skill holds what the planner does, attended and unattended, and words no question", () => {
    expect(onboarding.description).toContain("the project's settings are not set");
    // The skill's meaning, not its wording: what the planner applies, what it shows, and what stays the Human's.
    expect(onboarding.prompt).toContain("`recommended`");
    expect(onboarding.prompt).toContain("Call MCP tool: `settings_set`");
    expect(onboarding.prompt).toContain("Tell the Human what you applied");
    expect(onboarding.prompt).toContain("Say you change any value when they ask");
    expect(onboarding.prompt).toContain("In an unattended run, name each value");
    expect(onboarding.prompt).toContain("Call MCP tool: `settings_answer`");
    expect(onboarding.prompt).toContain("Ask nothing and store no answer");
    expect(onboarding.prompt).toContain("only the Human changes it");
    expect(onboarding.prompt).not.toContain("tmb onboard");
    expect(onboarding.prompt).not.toContain("?");
  });

  test("an unattended run shows the same facts", () => {
    writeFileSync(path.join(project, "go.mod"), "module x\n");
    withStore(() => {});
    const attended = section(contextWith(false));
    expect(attended).toContain("Not set yet: base branch, branching strategy, checks.");
    expect(section(contextWith(true))).toBe(attended);
  });

  test("once issue sync is chosen, it is not named again", () => {
    withStore((store) => writeSetting(store, HUMAN, "issue_sync", "all"));
    const text = contextWith(false);
    expect(text).toContain(EMPTY_SETTINGS_HEADING);
    expect(text).not.toContain("Issue sync");
    expect(text).not.toContain("- issue sync:");
  });

  test("name only the settings still empty", () => {
    withStore((store) => writeSetting(store, HUMAN, "base_branch", "main"));
    expect(contextWith(false)).toContain("Not set yet: branching strategy, checks.");
  });

  test("with only the branching strategy empty, name it and that task_start waits for it", () => {
    withStore((store) => {
      writeSetting(store, HUMAN, "base_branch", "main");
      writeSetting(store, HUMAN, "checks", []);
    });
    expect(contextWith(false)).toContain("Not set yet: branching strategy. task_start is refused until the branching strategy is set.");
  });

  test("with the review mode set, task_start is not said to wait", () => {
    withStore((store) => writeSetting(store, HUMAN, "branching_strategy", "feature-branch"));
    const text = contextWith(false);
    expect(text).toContain("Not set yet: base branch, checks.");
    expect(text).not.toContain("task_start is refused");
  });

  test("are not mentioned once set", () => {
    withStore(onboarded);
    expect(contextWith(false)).not.toContain(EMPTY_SETTINGS_HEADING);
  });
});

// Finding 26: issue sync is the Human's own question, so an unattended onboarding that set the rest
// leaves it named at each session start until the Human answers.
describe("issue sync unanswered with the other settings set", () => {
  const unansweredLine = "Issue sync is not answered yet; until it is, it reads as open.";
  function setTheRest(store: Parameters<typeof onboarded>[0]): void {
    writeSetting(store, HUMAN, "base_branch", "main");
    writeSetting(store, HUMAN, "branching_strategy", "feature-branch");
    writeSetting(store, HUMAN, "checks", ["bun test"]);
  }

  for (const unattended of [false, true]) {
    test(`names issue sync as a fact alone in one line (${unattended ? "unattended" : "attended"})`, () => {
      withStore(setTheRest);
      const text = handleEvent({ type: "session-start", projectDir: project, unattended }).context;
      expect(text).not.toContain(EMPTY_SETTINGS_HEADING);
      expect(text).toContain(`\n\n${unansweredLine}`);
      expect(text.split("Issue sync is not answered yet").length).toBe(2);
      const line = text.slice(text.indexOf(unansweredLine)).split("\n")[0];
      expect(line).toBe(unansweredLine);
      for (const tool of ["settings_set", "settings_questions", "settings_answer"]) expect(line).not.toContain(tool);
    });
  }

  test("the line stays inside a small budget", () => {
    withStore((store) => {
      setTheRest(store);
      for (let i = 0; i < 40; i++) store.createIssue({ kind: "human" }, { title: `Open issue ${i} ${"x".repeat(160)}` });
    });
    const text = handleEvent({ type: "session-start", projectDir: project, unattended: false, texts: { withRole: false, budget: 4_000 } }).context;
    expect(text.length).toBeLessThanOrEqual(4_000);
    expect(text).toContain(unansweredLine);
  });

  test("once answered, the line is gone", () => {
    withStore((store) => {
      setTheRest(store);
      writeSetting(store, HUMAN, "issue_sync", "off");
    });
    const text = handleEvent({ type: "session-start", projectDir: project, unattended: false }).context;
    expect(text).not.toContain("Issue sync");
    expect(text).not.toContain(EMPTY_SETTINGS_HEADING);
  });
});
