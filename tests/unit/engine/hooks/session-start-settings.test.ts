// The session start with settings to fill: unattended mode, and the section on empty settings.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { EMPTY_SETTINGS_HEADING, handleEvent, OPEN_WORK_HEADING, plannerRole, SKILLS, UNATTENDED_SECTION, writeSetting } from "../../../../src/engine/index.ts";
import { context, HUMAN, onboarded, setUpEachTest, withStore } from "./session-start-fixtures.ts";
import type { SyncSettings } from "../../../../src/engine/workspace/index.ts";
import { SYNC_OFF } from "../../../lib/values.ts";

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
    expect(unattended).toContain("A question you have a recommended answer for counts as answered: record it on its issue as a note marked as your assumption, with its origin, scope and reason, name it, and go on with the work. It never counts as the user's decision.");
    expect(unattended).toContain("A choice left to the user alone is never a default.");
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
      `${EMPTY_SETTINGS_HEADING}\n\nNot set yet: base branch, checks. ` +
        "Issue sync is not answered yet (all-activity, participating or ignore); until it is, all-activity is in force. The planner changes the settings when the user asks, or the user edits .tmb/config.toml.",
    );
    expect(text).toContain("What tmb found in the project:");
    expect(text).toContain("- checks: `go test ./...`");
    expect(section(text)).not.toContain("branching strateg");
    expect(text).toContain("- issue sync: all-activity (everyone's work), participating (what involves the user's account) or ignore (the least: the user's own pull requests and the issues tmb is asked to work on)");
    expect(text.indexOf(OPEN_WORK_HEADING)).toBeLessThan(text.indexOf(EMPTY_SETTINGS_HEADING));
    // What to do with them is the onboarding skill's: the section tells the planner nothing to do.
    for (const instruction of ["settings_set", "settings_questions", "settings_answer", "Show the user", "do not set", "remind", "Name each"]) expect(section(text)).not.toContain(instruction);
  });

  test("the onboarding skill holds what the planner does, attended and unattended, and words no question", () => {
    expect(onboarding.description).toContain("the project's settings are not set");
    // The skill's meaning, not its wording: what the planner applies, what it shows, and what stays the Human's.
    expect(onboarding.prompt).toContain("`recommended`");
    expect(onboarding.prompt).toContain("Call MCP tool: `settings_set`");
    expect(onboarding.prompt).toContain("Tell the user what you applied");
    expect(onboarding.prompt).toContain("Say you change any value when they ask");
    expect(onboarding.prompt).toContain("In an unattended run, name each value");
    expect(onboarding.prompt).toContain("Call MCP tool: `settings_answer`");
    expect(onboarding.prompt).toContain("Ask nothing and store no answer");
    expect(onboarding.prompt).not.toContain("tmb onboard");
    expect(onboarding.prompt).not.toContain("?");
  });

  test("an unattended run shows the same facts", () => {
    writeFileSync(path.join(project, "go.mod"), "module x\n");
    withStore(() => {});
    const attended = section(contextWith(false));
    expect(attended).toContain("Not set yet: base branch, checks.");
    expect(section(contextWith(true))).toBe(attended);
  });

  test("once issue sync is chosen, it is not named again", () => {
    withStore((store) => writeSetting(store, HUMAN, "sync", { issues: { state: "all" } }));
    const text = contextWith(false);
    expect(text).toContain(EMPTY_SETTINGS_HEADING);
    expect(text).not.toContain("Issue sync");
    expect(text).not.toContain("- issue sync:");
  });

  test("name only the settings still empty", () => {
    withStore((store) => writeSetting(store, HUMAN, "base_branch", "main"));
    expect(contextWith(false)).toContain("Not set yet: checks.");
  });

  test("are not mentioned once set", () => {
    withStore(onboarded);
    expect(contextWith(false)).not.toContain(EMPTY_SETTINGS_HEADING);
  });
});

// Finding 26: issue sync is the Human's own question, so an unattended onboarding that set the rest
// leaves it named at each session start until the Human answers.
describe("issue sync unanswered with the other settings set", () => {
  const unansweredLine = "Issue sync is not answered yet (all-activity, participating or ignore); until it is, all-activity is in force.";
  function setTheRest(store: Parameters<typeof onboarded>[0]): void {
    writeSetting(store, HUMAN, "base_branch", "main");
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

  test("no unanswered question is said twice in a cut start with settings unset", () => {
    withStore((store) => {
      for (let i = 0; i < 40; i++) store.createIssue({ kind: "human" }, { title: `Open issue ${i} ${"x".repeat(160)}` });
    });
    const text = handleEvent({ type: "session-start", projectDir: project, unattended: false, texts: { withRole: false, budget: 600 } }).context;
    expect(text.length).toBeLessThanOrEqual(600);
    expect(text).toContain("cut to fit");
    // The settings' section does not fit, so its short line stands for it, without the question given whole.
    expect(text).toContain("Unset: base branch, checks. Load tmb-onboarding.");
    expect(text.split("Issue sync is not answered yet")).toHaveLength(2);
    expect(text).not.toContain("Unanswered:");
  });

  const answered: [string, SyncSettings][] = [["a preset alone", { preset: "all-activity" }], ["the old card's open", { issues: { state: "open" } }], ["the old card's off", SYNC_OFF]];
  for (const [name, sync] of answered) {
    test(`once answered by ${name}, the line is gone`, () => {
      withStore((store) => {
        setTheRest(store);
        writeSetting(store, HUMAN, "sync", sync);
      });
      const text = handleEvent({ type: "session-start", projectDir: project, unattended: false }).context;
      expect(text).not.toContain("Issue sync");
      expect(text).not.toContain(EMPTY_SETTINGS_HEADING);
    });
  }

  for (const enabled of [false, true]) {
    test(`says nothing once sync.enabled = ${enabled} is set`, () => {
      withStore((store) => {
        setTheRest(store);
        writeSetting(store, HUMAN, "sync", { enabled });
      });
      expect(handleEvent({ type: "session-start", projectDir: project, unattended: false }).context).not.toContain("Issue sync");
    });
  }

  test("a sync table with neither leaves the line, naming the preset in force", () => {
    withStore((store) => {
      setTheRest(store);
      writeSetting(store, HUMAN, "sync", { pull_requests: { enabled: false } });
    });
    const text = handleEvent({ type: "session-start", projectDir: project, unattended: false }).context;
    expect(text).toContain("Issue sync is not answered yet (all-activity, participating or ignore); until it is, custom is in force.");
  });
});

describe("in a workspace, what each repo's own account decides (trustmybot/tmb#1048)", () => {
  const REMOTE = "github.com/o/r";
  const SYNCER = { kind: "tmb", source: "syncer" } as const;
  const WORD = "quokka";

  test("titles, assignees, missing fields and tasks left behind are told by the account of the issue's repo", () => {
    const ids: Record<string, string> = {};
    withStore((store) => {
      onboarded(store);
      writeSetting(store, HUMAN, "account", "carol");
      writeSetting(store, HUMAN, "required", { milestone: true });
      writeSetting(store, HUMAN, "repos", { web: { base_branch: "main", account: ["sam"] }, api: { base_branch: "main" } });
      for (const [at, repo] of ["web", "api"].entries()) {
        const row = (number: number, state: string) =>
          store.mirror.createMirrored(SYNCER, "issue", { title: `${WORD} ${number}`, body: "", state, assignees: ["sam"], repo_id: store.mirror.repoId(SYNCER, repo), remote_author: "sam", author_association: "NONE", remote: REMOTE, remote_id: `I${number}`, remote_url: `https://${REMOTE}/issues/${number}` });
        ids[repo] = row(at + 1, "open");
        const closed = row(at + 11, "closed");
        store.appendTask({ kind: "agent", role: "planner", host: "test" }, { issueId: closed, title: "Work", state: "in_progress" });
        ids[`${repo} closed`] = closed;
      }
    });
    const lines = context().split("\n");
    const saying = (text: string) => lines.filter((line) => line.startsWith("- ") && line.includes(text));
    expect(saying(ids.web!)).toEqual([`- ${ids.web} ${WORD} 1`]);
    expect(saying(ids.api!)).toEqual([expect.stringMatching(/title withheld: opened by "sam" \(NONE\).*\(assigned to sam\)/)]);
    expect(saying("/issues/1 ")).toEqual([expect.stringContaining(`"${WORD} 1": milestone`)]);
    expect(saying("/issues/2 ")).toEqual([expect.stringContaining("title withheld")]);
    expect(saying(`- issue ${ids["web closed"]}`)).toEqual([expect.stringContaining(`"${WORD} 11"`)]);
    expect(saying(`- issue ${ids["api closed"]}`)).toEqual([expect.stringContaining("title withheld")]);
    expect(lines.filter((line) => line.includes(WORD) && /quokka (2|12)/.test(line))).toEqual([]);
  });
});

describe("how a host is billed, while not answered (trustmybot/tmb#838)", () => {
  const told = (unattended = false) => handleEvent({ type: "session-start", projectDir: project, unattended }).context;
  const line = "How host-a is billed is not answered yet; until it is, new runs there say unknown unless the host's session file says.";

  test("a project set up before the setting is told once per start, until the Human answers, Not sure included", () => {
    withStore((store) => {
      onboarded(store);
      writeSetting(store, HUMAN, "host_roles", { "host-a": "planner" });
    });
    expect(told().split(line)).toHaveLength(2);
    expect(told(true)).toBe(`${UNATTENDED_SECTION}\n\n${told()}`);
    withStore((store) => writeSetting(store, HUMAN, "host_billing", { "host-a": "unknown" }));
    expect(told()).not.toContain("billed");
  });

  test("names every host with no answer in one line", () => {
    withStore((store) => {
      onboarded(store);
      writeSetting(store, HUMAN, "host_roles", { "host-a": "planner", "host-b": "planner", "host-c": "planner" });
      writeSetting(store, HUMAN, "host_billing", { "host-b": "api" });
    });
    expect(told()).toContain("How host-a, host-c are billed is not answered yet; until it is, new runs there say unknown unless the host's session file says.");
  });
});
