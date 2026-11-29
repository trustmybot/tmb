import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  EMPTY_SETTINGS_HEADING,
  handleEvent,
  OPEN_WORK_HEADING,
  OPEN_WORK_MAX,
  openProjectStore,
  plannerRole,
  projectDbPath,
  SKILLS,
  UNATTENDED_SECTION,
  writeSetting,
} from "../../../src/engine/index.ts";
import type { Store } from "../../../src/engine/record/index.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

let project: string;

beforeEach(() => {
  project = mkdtempSync(path.join(tmpdir(), "tmb-session-"));
});

afterEach(() => {
  rmSync(project, { recursive: true, force: true });
});

function context(): string {
  return handleEvent({ type: "session-start", projectDir: project, unattended: false }).context;
}

function withStore(use: (store: Store) => void): void {
  const opened = openProjectStore(project, { create: true });
  if (!opened.ok) throw opened.error;
  try {
    use(opened.store);
  } finally {
    opened.store.close();
  }
}

describe("session start", () => {
  test("gives the role alone when the project has no record", () => {
    expect(context()).toBe(plannerRole);
  });

  test("cuts a state that no shorter list fits at its budget, and says which tools show the rest", () => {
    withStore((store) => store.createIssue({ kind: "human" }, { title: "Resume me" }));
    const budget = 2_000;
    const text = handleEvent({ type: "session-start", projectDir: project, unattended: false, doctor: () => "finding ".repeat(1_000), texts: { withRole: false, budget } }).context;
    expect(text.length).toBeLessThanOrEqual(budget);
    expect(text).not.toContain("# You are bro");
    expect(text).toContain("Resume me");
    expect(text).toContain("issue_list, task_list, settings_get and graph_map show the rest");
  });

  test("gives the role and one line naming the problem when the record cannot be read", () => {
    mkdirSync(path.dirname(projectDbPath(project)), { recursive: true });
    writeFileSync(projectDbPath(project), "this is not a database, only text long enough to look like a header");
    const text = context();
    expect(text).toStartWith(plannerRole.trimEnd());
    const extra = text.slice(plannerRole.trimEnd().length).trim();
    expect(extra.split("\n")).toHaveLength(1);
    expect(extra).toContain("tmb could not read the record");
    expect(extra).toContain("trajectory.db");
  });

  test("names a record made by a newer tmb", () => {
    withStore(() => {});
    const db = new Database(projectDbPath(project));
    db.run("PRAGMA user_version = 99");
    db.close();
    expect(context()).toContain("newer tmb");
  });

  test("lists the open issues newest first with their newest decision, and leaves closed ones out", () => {
    withStore((store) => {
      const older = store.createIssue({ kind: "human" }, { title: "Older issue" });
      store.appendDiscussion({ kind: "human" }, { issueId: older, kind: "decision", body: "First call" });
      store.appendDiscussion({ kind: "human" }, { issueId: older, kind: "decision", body: "Second call" });
      const closed = store.createIssue({ kind: "human" }, { title: "Closed issue" });
      store.updateIssue({ kind: "human" }, closed, { state: "closed" });
      store.createIssue({ kind: "agent", role: "planner", host: "h" }, { title: "Newer issue" });
    });
    const text = context();
    expect(text).toStartWith(plannerRole.trimEnd());
    const work = text.slice(text.indexOf(OPEN_WORK_HEADING));
    expect(work.indexOf("Newer issue")).toBeLessThan(work.indexOf("Older issue"));
    expect(work).toContain("Second call");
    expect(work).not.toContain("First call");
    expect(work).not.toContain("Closed issue");
  });

  test("lists the open tasks oldest first with their issue, feature branch and worktree, and leaves closed ones out", () => {
    let older = "";
    let newer = "";
    let issue = "";
    withStore((store) => {
      const human = { kind: "human" } as const;
      issue = store.createIssue(human, { title: "Has tasks" });
      const feature = store.createFeature(human, { name: "feat/goal", baseBranch: "main", baseCommit: "0".repeat(40) });
      older = store.appendTask(human, { issueId: issue, title: "Older task", state: "open", worktree: "/w/older", featureId: feature });
      store.appendTask(human, { issueId: issue, title: "Closed task", state: "closed", featureId: feature });
      newer = store.appendTask(human, { issueId: issue, title: "Newer task", state: "open", worktree: "/w/newer" });
    });
    const work = context().split(OPEN_WORK_HEADING)[1]!;
    expect(work).toContain(`- ${older} Older task (issue ${issue}, feature branch feat/goal, worktree /w/older)`);
    expect(work).toContain(`- ${newer} Newer task (issue ${issue}, worktree /w/newer)`);
    expect(work.indexOf("Has tasks")).toBeLessThan(work.indexOf("Older task"));
    expect(work.indexOf("Older task")).toBeLessThan(work.indexOf("Newer task"));
    expect(work).not.toContain("Closed task");
  });

  test("says so when nothing is open", () => {
    withStore(() => {});
    expect(context()).toContain(`${OPEN_WORK_HEADING}\n\nNo open issues.`);
  });

  test(`lists at most ${OPEN_WORK_MAX} issues and counts the rest`, () => {
    withStore((store) => {
      for (let i = 1; i <= OPEN_WORK_MAX + 3; i++) store.createIssue({ kind: "human" }, { title: `Issue number ${i}` });
    });
    const work = context().split(OPEN_WORK_HEADING)[1]!;
    const listed = work.split("\n").filter((line) => line.startsWith("- ") && line.includes("Issue number"));
    expect(listed).toHaveLength(OPEN_WORK_MAX);
    expect(listed[0]).toContain(`Issue number ${OPEN_WORK_MAX + 3}`);
    expect(work).not.toContain("Issue number 3\n");
    expect(work).toContain("3 older open issues");
  });
});

const HUMAN = { kind: "human" } as const;

/** The project settings onboarding fills, so a session start has none to ask for. */
function onboarded(store: Store): void {
  writeSetting(store, HUMAN, "base_branch", "main");
  writeSetting(store, HUMAN, "review_mode", "agile");
  writeSetting(store, HUMAN, "checks", ["bun test"]);
}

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
    expect(unattended).toContain("A question you have a recommended answer for counts as answered: record it as a decision on its issue, name it, and go on with the work.");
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
      `${EMPTY_SETTINGS_HEADING}\n\nNot set yet: base branch, review mode, checks. task_start is refused until the review mode is set. ` +
        "Issue sync is not answered yet; until it is, it reads as open. `tmb onboard` changes the settings at any time.",
    );
    expect(text).toContain("What tmb found in the project:");
    expect(text).toContain("- checks: `go test ./...`");
    expect(text).toContain("- review modes: agile (one review of each feature branch as a whole; the fewer tokens) or truest (a review of every task before its push; more tokens, as every task is reviewed)");
    expect(text).toContain("- issue sync: open (only the issues open on the remote, and those that close later; fast, and a small record), or all (");
    expect(text.indexOf(OPEN_WORK_HEADING)).toBeLessThan(text.indexOf(EMPTY_SETTINGS_HEADING));
    // What to do with them is the onboarding skill's: the section tells the planner nothing to do.
    for (const instruction of ["settings_set", "onboard_questions", "onboard_answer", "Show the Human", "do not set", "remind", "Name each"]) expect(section(text)).not.toContain(instruction);
  });

  test("the onboarding skill holds what the planner does, attended and unattended, and words no question", () => {
    expect(onboarding.description).toContain("the project's settings are not set");
    // The skill's meaning, not its wording: what the planner applies, what it shows, and what stays the Human's.
    expect(onboarding.prompt).toContain("`recommended`");
    expect(onboarding.prompt).toContain("Apply them with `settings_set`");
    expect(onboarding.prompt).toContain("Show the Human what you applied");
    expect(onboarding.prompt).toContain("`tmb onboard` changes the settings at any time");
    expect(onboarding.prompt).toContain("In an unattended run, name each value you applied");
    expect(onboarding.prompt).toContain("store their answers with `onboard_answer`");
    expect(onboarding.prompt).toContain("Leave both unset");
    expect(onboarding.prompt).toContain("`task_start` is refused until the Human runs `tmb onboard`");
    expect(onboarding.prompt).not.toContain("?");
  });

  test("an unattended run shows the same facts", () => {
    writeFileSync(path.join(project, "go.mod"), "module x\n");
    withStore(() => {});
    const attended = section(contextWith(false));
    expect(attended).toContain("Not set yet: base branch, review mode, checks.");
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
    expect(contextWith(false)).toContain("Not set yet: review mode, checks.");
  });

  test("with only the review mode empty, name it and that task_start waits for it", () => {
    withStore((store) => {
      writeSetting(store, HUMAN, "base_branch", "main");
      writeSetting(store, HUMAN, "checks", []);
    });
    expect(contextWith(false)).toContain("Not set yet: review mode. task_start is refused until the review mode is set.");
  });

  test("with the review mode set, task_start is not said to wait", () => {
    withStore((store) => writeSetting(store, HUMAN, "review_mode", "agile"));
    const text = contextWith(false);
    expect(text).toContain("Not set yet: base branch, checks.");
    expect(text).not.toContain("task_start is refused");
  });

  test("are not mentioned once set", () => {
    withStore(onboarded);
    expect(contextWith(false)).not.toContain(EMPTY_SETTINGS_HEADING);
  });
});
