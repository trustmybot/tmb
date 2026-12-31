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
      for (let service = 1; service <= 30; service++) {
        const issueId = store.createIssue(HUMAN, {
          title: `Service ${service}: retain rollback metadata when the release controller moves a canary between regions during a partial deployment`,
        });
        store.appendComment(HUMAN, {
          issueId,
          kind: "decision",
          body: "Persist the previous release and its configuration until the new release passes health checks in both regions. Keep automatic rollback enabled and alert the on-call engineer if rollback fails.",
        });
      }
    });
    const text = contextWith(true);
    expect(text).toContain("Service 30: retain rollback metadata");
    expect(text.length).toBeGreaterThan(10_000);
    expect(text.slice(0, 2_000)).toStartWith(UNATTENDED_SECTION);
  });

  // trustmybot/tmb#281: the rule for asking on open choices used to stop unattended work even
  // when the planner already had a recommendation it could safely apply.
  test("the planner role holds what to do in an unattended run, stated once", () => {
    expect(plannerRole).toContain("ask only when a material choice remains open or a gate requires the user");
    expect(plannerRole).toContain("When someone can answer, agree an unrecorded goal before posting it");
    const unattended = plannerRole.split("\n\n").find((paragraph) => paragraph.startsWith("When startup says no one can answer"));
    expect(unattended).toBeDefined();
    for (const instruction of [
      "Use safe, authorized defaults, including recommended answers",
      "Post an unrecorded goal as your reading",
      "Note each default on its issue as your assumption, with origin, scope and reason",
      "Name each in your answer",
      "Assumptions never count as user decisions",
      "Choices reserved to the user cannot be defaults",
      "Stop only the work without a safe default and say why",
    ]) {
      expect(unattended).toContain(instruction);
      expect(plannerRole.split(instruction)).toHaveLength(2);
    }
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
        "Issue sync is not set yet (all-activity, participating or ignore); until it is, all-activity is in force. The planner changes the settings when the user asks, or the user edits .tmb/config.toml.",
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

  test("once issue sync is set, it is not named again", () => {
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

// Finding 26: an unattended onboarding that set the rest leaves issue sync named at each session start
// until it is set.
describe("issue sync unset with the other settings set", () => {
  const unsetLine = "Issue sync is not set yet (all-activity, participating or ignore); until it is, all-activity is in force.";
  function setTheRest(store: Parameters<typeof onboarded>[0]): void {
    writeSetting(store, HUMAN, "base_branch", "main");
    writeSetting(store, HUMAN, "checks", ["bun test"]);
  }

  for (const unattended of [false, true]) {
    test(`names issue sync as a fact alone in one line (${unattended ? "unattended" : "attended"})`, () => {
      withStore(setTheRest);
      const text = handleEvent({ type: "session-start", projectDir: project, unattended }).context;
      expect(text).not.toContain(EMPTY_SETTINGS_HEADING);
      expect(text).toContain(`\n\n${unsetLine}`);
      expect(text.split("Issue sync is not set yet").length).toBe(2);
      const line = text.slice(text.indexOf(unsetLine)).split("\n")[0];
      expect(line).toBe(unsetLine);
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
    expect(text).toContain(unsetLine);
  });

  test("no unset setting is said twice in a cut start with settings unset", () => {
    withStore((store) => {
      for (let i = 0; i < 40; i++) store.createIssue({ kind: "human" }, { title: `Open issue ${i} ${"x".repeat(160)}` });
    });
    const text = handleEvent({ type: "session-start", projectDir: project, unattended: false, texts: { withRole: false, budget: 600 } }).context;
    expect(text.length).toBeLessThanOrEqual(600);
    expect(text).toContain("cut to fit");
    // The settings' section does not fit, so its short line stands for it, without the remote's line given whole.
    expect(text).toContain("Unset: base branch, checks. Load tmb-onboarding.");
    expect(text.split("Issue sync is not set yet")).toHaveLength(2);
  });

  const set: [string, SyncSettings][] = [["a preset alone", { preset: "all-activity" }], ["the old card's open", { issues: { state: "open" } }], ["the old card's off", SYNC_OFF]];
  for (const [name, sync] of set) {
    test(`once set by ${name}, the line is gone`, () => {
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

  test("a sync table with a separate key alone leaves the line, and one with a kind's own keys does not", () => {
    const start = () => handleEvent({ type: "session-start", projectDir: project, unattended: false }).context;
    withStore((store) => {
      setTheRest(store);
      writeSetting(store, HUMAN, "sync", { mentions_from: "members" });
    });
    expect(start()).toContain(unsetLine);
    withStore((store) => writeSetting(store, HUMAN, "sync", { pull_requests: { enabled: false } }));
    expect(start()).not.toContain("Issue sync");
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

describe("how a host is billed (trustmybot/tmb#1275)", () => {
  test("is not named, attended or not, while no host has an answer", () => {
    withStore((store) => {
      onboarded(store);
      writeSetting(store, HUMAN, "host_roles", { "host-a": "planner", "host-b": "planner" });
    });
    for (const unattended of [false, true]) expect(handleEvent({ type: "session-start", projectDir: project, unattended }).context).not.toContain("billed");
  });
});
