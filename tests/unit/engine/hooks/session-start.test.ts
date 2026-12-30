// The session start's context: what it shows the planner and the worker, and its area line.
import { Database } from "bun:sqlite";
import { beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { AWAITING_REVIEW_HEADING, DOCTOR_HEADING, handleEvent, HOST_NOTE_HEADING, OPEN_WORK_HEADING, OPEN_WORK_MAX, plannerRole, projectDbPath, reviewerRole, writeSetting } from "../../../../src/engine/index.ts";
import type { Actor, Store } from "../../../../src/engine/record/index.ts";
import { namingProgram } from "../../../../src/engine/platform/program.ts";
import { areaLine, BROKEN_CONCEPTS_MAX } from "../../../../src/engine/session/project-map.ts";
import { indexProject } from "../../../../src/engine/workspace/fresh.ts";
import { graphAreaUpsert } from "../../../../src/engine/tools/handlers/graph-areas.ts";
import { graphConceptUpsert } from "../../../../src/engine/tools/handlers/graph-concepts.ts";
import { git } from "../../../lib/git.ts";
import { gitRepo, RECORD_IGNORE } from "../../../lib/project.ts";
import { context, HUMAN, onboarded, setUpEachTest, withStore } from "./session-start-fixtures.ts";
import { openCopiedProjectStore } from "../../../lib/record.ts";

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

describe("session start", () => {
  test("while a freeze is in force, shows one line naming who froze the project, when, why and tmb unfreeze; with none, nothing new (trustmybot/tmb#64)", () => {
    withStore(onboarded);
    const unfrozen = context();
    expect(unfrozen).not.toContain("frozen");

    let id = "";
    withStore((store) => {
      id = store.recordFreeze({ kind: "human" }, { reason: "the release\nis out" });
    });
    const text = context();
    const lines = text.split("\n").filter((line) => line.includes("The project is frozen"));
    expect(lines).toHaveLength(1);
    let at = "";
    withStore((store) => {
      at = store.activeFreeze()!.createdAt;
    });
    expect(lines[0]).toBe(
      `The project is frozen: the user froze it at ${at}, because: the release is out. Starting a task and closing one are refused until the user lifts the freeze with \`tmb unfreeze\`.`,
    );
    // The line comes before the open work, and the rest of the state is as it was.
    expect(text.indexOf(lines[0]!)).toBeLessThan(text.indexOf(OPEN_WORK_HEADING));
    expect(text.replace(`${lines[0]}\n\n`, "")).toBe(unfrozen);

    withStore((store) => store.liftFreeze({ kind: "human" }, id, new Date().toISOString()));
    expect(context()).toBe(unfrozen);
  });

  test("records the launch folder of a host set up as the reviewer, in a repo of the workspace, and answers as before for a folder outside it", () => {
    withStore((store) => writeSetting(store, HUMAN, "host_roles", { "host-r": "reviewer" }));
    const repo = path.join(project, "shop");
    mkdirSync(repo);
    const started = (hostSessionId: string, folder: string) => handleEvent({ type: "session-start", projectDir: project, unattended: false, host: "host-r", hostSessionId, folder }).context;
    expect(started("outside", path.dirname(project))).toBe(started("inside", repo));
    withStore((store) => {
      expect(store.sessionOf("host-r", "inside")).toMatchObject({ role: "reviewer", launchFolder: "shop" });
      expect(store.sessionOf("host-r", "outside")).toMatchObject({ role: "reviewer", launchFolder: null });
    });
  });

  test("gives the role alone when the project has no record", () => {
    expect(context()).toBe(plannerRole);
  });

  test("cuts a state that no shorter list fits at its budget, keeping hostNote, refreshed and doctor first and saying which tools show the rest", () => {
    withStore((store) => {
      for (let i = 1; i <= 40; i++) store.createIssue({ kind: "human" }, { title: `Resume me ${i} ${"detail ".repeat(10)}` });
    });
    const budget = 700;
    const hostNote = "Keep this host instruction intact even when the state is cut.";
    const text = handleEvent({
      type: "session-start",
      projectDir: project,
      unattended: false,
      refreshed: "Refreshed host files.",
      doctor: () => "1 finding to check",
      texts: { withRole: false, budget, hostNote },
    }).context;
    expect(text.length).toBeLessThanOrEqual(budget);
    expect(text).not.toContain("# You are bro");
    expect(text).toStartWith(`${HOST_NOTE_HEADING}\n\n${hostNote}`);
    expect(text).toContain("Refreshed host files.");
    expect(text).toContain("1 finding to check");
    expect(text).toContain("issue_list, feature_list, task_list, settings_get and code_graph_map show the rest");
  });

  test("places texts.opening before unattended, role and state, counts it against budget, and leaves output unchanged when omitted or blank", () => {
    withStore((store) => store.createIssue({ kind: "human" }, { title: "Resume me" }));
    const plain = handleEvent({ type: "session-start", projectDir: project, unattended: true, texts: { withRole: true, hostNote: "Host line." } }).context;
    const blank = handleEvent({ type: "session-start", projectDir: project, unattended: true, texts: { withRole: true, opening: "   ", hostNote: "Host line." } }).context;
    expect(blank).toBe(plain);

    const opening = "Open with this instruction first.";
    const withOpening = handleEvent({ type: "session-start", projectDir: project, unattended: true, texts: { withRole: true, opening, hostNote: "Host line." } }).context;
    expect(withOpening).toStartWith(`${opening}\n\n## Unattended run`);
    expect(withOpening.indexOf(opening)).toBeLessThan(withOpening.indexOf("## Unattended run"));
    expect(withOpening.indexOf("## Unattended run")).toBeLessThan(withOpening.indexOf("# You are bro"));
    expect(withOpening.indexOf("# You are bro")).toBeLessThan(withOpening.indexOf(`${HOST_NOTE_HEADING}\n\nHost line.`));
    expect(withOpening.slice(`${opening}\n\n`.length)).toBe(plain);

    const budget = 1_500;
    const fitted = handleEvent({
      type: "session-start",
      projectDir: project,
      unattended: false,
      doctor: () => "finding ".repeat(1_000),
      texts: { withRole: false, budget, opening },
    }).context;
    expect(fitted).toStartWith(`${opening}\n\n`);
    expect(fitted.length).toBeLessThanOrEqual(budget);
  });

  test("measures opening, head, role and state in UTF-8 bytes when budgetUnit is bytes", () => {
    withStore((store) => {
      for (let i = 1; i <= 30; i++) store.createIssue({ kind: "human" }, { title: `中文任务 ${i} 🚀 ${"详细说明".repeat(20)}` });
    });
    const opening = "启动提示 🚀 中文说明";
    const budget = 2_000;
    const text = handleEvent({
      type: "session-start",
      projectDir: project,
      unattended: true,
      texts: { withRole: false, budget, budgetUnit: "bytes", opening, hostNote: "Host line." },
    }).context;
    expect(Buffer.byteLength(text, "utf8")).toBeLessThanOrEqual(budget);
    expect(text).toStartWith(`${opening}\n\n## Unattended run`);
    expect(text).toContain(`${HOST_NOTE_HEADING}\n\nHost line.`);
    expect(text.isWellFormed()).toBe(true);
  });

  for (const [host, budgetUnit] of [["codex", "bytes"], ["claude-code", "characters"]] as const) {
    test(`preserves open work as the combined ${host} role and state budget grows`, () => {
      const titles = ["Resume café 中文 🚀", "Retake α 👩🏽‍💻", "Resume 東京 🇯🇵", "Finish naïve résumé"];
      withStore((store) => {
        for (const title of titles) store.createIssue(HUMAN, { title });
      });
      const role = namingProgram(plannerRole).trimEnd();
      const size = (text: string) => budgetUnit === "bytes" ? Buffer.byteLength(text) : text.length;
      const start = (budget: number) => handleEvent({
        type: "session-start",
        projectDir: project,
        unattended: false,
        host,
        texts: { withRole: true, budget, budgetUnit, hostNote: "Résumé 中文 🚀" },
      }).context;
      const full = start(size(role) + 2_000).slice(role.length).trim();
      const headings = new Set(full.split("\n").filter((line) => line.startsWith("#")));
      const previouslyShown = new Set<string>();
      for (const remaining of [0, 1, 13, 14, 15, 18, 19, 20, 21, 22, ...Array.from({ length: 42 }, (_, index) => 30 + 24 * index)]) {
        const budget = size(role) + 2 + remaining;
        const text = start(budget);
        expect(size(text)).toBeLessThanOrEqual(budget);
        expect(text.isWellFormed()).toBe(true);
        expect(text).toStartWith(role);
        const state = text.slice(role.length).trim();
        if (remaining < 14) expect(state).toBe("");
        if (remaining >= 14 && remaining < 19) expect(state).toBe("Work omitted.");
        if (remaining >= 19) expect(state).toMatch(/Open work (?:omitted|in the record)/);
        for (const line of state.split("\n").filter((line) => line.startsWith("#"))) expect(headings.has(line)).toBe(true);
        for (const fact of previouslyShown) expect(state).toContain(fact);
        for (const fact of [...titles, "Résumé 中文 🚀", OPEN_WORK_HEADING]) if (state.includes(fact)) previouslyShown.add(fact);
      }
      for (const title of titles) expect(previouslyShown.has(title)).toBe(true);
    });
  }

  test("fits whole reviewer assignments in queue order and counts what is left out", () => {
    const base = gitRepo(project, { ".gitignore": RECORD_IGNORE });
    const tip = git(project, "commit-tree", "HEAD^{tree}", "-p", base, "-m", "Reviewable work");
    const names = Array.from({ length: 38 }, (_, index) => `feat/review-${index}-${"résumé-東京-🚀-".repeat(9)}work`);
    for (const name of names) git(project, "branch", name, tip);
    withStore((store) => {
      writeSetting(store, HUMAN, "host_roles", { codex: "reviewer", "claude-code": "reviewer" });
      const issueId = store.createIssue(HUMAN, { title: "Review the changes" });
      for (const [index, name] of names.entries()) {
        const featureId = store.createFeature(HUMAN, { name, baseBranch: "main", baseCommit: base });
        store.appendTask(HUMAN, { issueId, title: name, state: "done", featureId, baseCommit: base, commitSha: tip, branch: `tmb/review-${index}` });
      }
    });

    for (const [host, budgetUnit] of [["codex", "bytes"], ["claude-code", "characters"]] as const) {
      const role = namingProgram(reviewerRole).trimEnd();
      const size = (text: string) => budgetUnit === "bytes" ? Buffer.byteLength(text) : text.length;
      const start = (remaining?: number) => {
        const budget = remaining === undefined ? undefined : size(role) + 2 + remaining;
        const text = handleEvent({
          type: "session-start",
          projectDir: project,
          unattended: false,
          host,
          refreshed: "Refreshed host files.",
          texts: { withRole: true, budget, budgetUnit },
        }).context;
        if (budget !== undefined) expect(size(text)).toBeLessThanOrEqual(budget);
        expect(text).toStartWith(role);
        expect(text.isWellFormed()).toBe(true);
        return text.slice(role.length).trim();
      };
      const rows = (state: string) => state.split("\n").filter((line) => line.startsWith("- "));
      const full = start();
      const allRows = rows(full);
      expect(allRows).toHaveLength(names.length);
      expect(allRows[0]).toContain(names[0]!);

      const firstRowSize = size(`${AWAITING_REVIEW_HEADING}\n\n${allRows[0]}\n\n${names.length - 1} more reviews omitted.\n`);
      expect(start(15)).toBe("Work omitted.");
      expect(start(firstRowSize - 1)).not.toContain(AWAITING_REVIEW_HEADING);
      expect(rows(start(firstRowSize))).toEqual(allRows.slice(0, 1));

      const partial = start(4_672);
      const shown = rows(partial);
      expect(shown.length).toBeGreaterThan(1);
      expect(shown.length).toBeLessThan(names.length);
      expect(shown).toEqual(allRows.slice(0, shown.length));
      expect(partial).toContain(`${names.length - shown.length} more reviews omitted.`);
      for (const line of partial.split("\n").filter((line) => line.startsWith("#"))) expect(line).toBe(AWAITING_REVIEW_HEADING);

      expect(rows(start(size(full) - 1))).toEqual(allRows);
      expect(start(size(full) + 1)).toBe(full);
    }
  }, 60_000);

  test("when the role cannot fit, keeps the opening and unattended section whole within the budget", () => {
    withStore((store) => store.createIssue({ kind: "human" }, { title: "Resume me" }));
    const opening = "Local planner instruction that must never be dropped.";
    const budget = 5_000;
    const text = handleEvent({
      type: "session-start",
      projectDir: project,
      unattended: true,
      texts: { withRole: true, budget, budgetUnit: "bytes", opening },
    }).context;
    expect(text).toStartWith(`${opening}\n\n## Unattended run`);
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(budget);
    expect(text).not.toContain(namingProgram(plannerRole));
  });

  test("when the role leaves little room, fits a compact open work omission", () => {
    withStore((store) => store.createIssue({ kind: "human" }, { title: "Resume me" }));
    const roleBytes = Buffer.byteLength(namingProgram(plannerRole), "utf8");
    const budget = roleBytes + 50;
    const text = handleEvent({
      type: "session-start",
      projectDir: project,
      unattended: false,
      texts: { withRole: true, budget, budgetUnit: "bytes" },
    }).context;
    expect(text).toContain(namingProgram(plannerRole));
    expect(text).toContain("Open work omitted.");
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(budget);
  });

  // trustmybot/tmb#268: the doctor heading names the program that runs, as the line under it does.
  test("names the running program in the doctor heading", () => {
    expect(namingProgram(DOCTOR_HEADING, "tmb-dev")).toBe("## What `tmb-dev doctor` finds");
    withStore((store) => store.createIssue({ kind: "human" }, { title: "Resume me" }));
    const text = handleEvent({ type: "session-start", projectDir: project, unattended: false, doctor: () => "1 thing needs a look" }).context;
    expect(text).toContain(`${namingProgram(DOCTOR_HEADING)}\n\n1 thing needs a look`);
  });

  // trustmybot/tmb#644: doctor leaves the session that is starting out of unfinished work, so it is asked with that session's id.
  test("asks for the doctor line with the id of the session it opened, and shows no doctor section when there is no line", () => {
    withStore(onboarded);
    let asked: string | null = null;
    const text = handleEvent({ type: "session-start", projectDir: project, unattended: false, host: "claude-code", hostSessionId: "starting", doctor: (_dir, session) => ((asked = session), null) }).context;
    let opened = "";
    withStore((store) => {
      opened = store.sessionOf("claude-code", "starting")!.id;
    });
    expect(asked as string | null).toBe(opened);
    expect(text).not.toContain(DOCTOR_HEADING);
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
      store.appendComment({ kind: "human" }, { issueId: older, kind: "decision", body: "First call" });
      store.appendComment({ kind: "human" }, { issueId: older, kind: "decision", body: "Second call" });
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
      older = store.appendTask(human, { issueId: issue, title: "Older task", state: "in_progress", worktree: "/w/older", featureId: feature });
      store.appendTask(human, { issueId: issue, title: "Closed task", state: "done", featureId: feature });
      newer = store.appendTask(human, { issueId: issue, title: "Newer task", state: "in_progress", worktree: "/w/newer" });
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

describe("the session start's area line", () => {
  const UPDATE_YOURSELF = "Update the marked ones of your own area yourself, with the tmb-code-graph-knowledge skill; you may do so without asking the user.";
  const PLANNER = { kind: "agent", role: "planner", host: "claude-code" } as Actor;

  function write(files: Record<string, string>): void {
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(project, file)), { recursive: true });
      writeFileSync(path.join(project, file), text);
    }
    git(project, "add", "-A");
    git(project, "commit", "-q", "-m", "change");
  }

  /** The line on areas, or null when the session start has none. */
  function areaLineOf(text: string): string | null {
    return text.split("\n").find((line) => line.startsWith("Areas: ")) ?? null;
  }

  async function withGraph(use: (store: Store) => Promise<void>): Promise<void> {
    const opened = openCopiedProjectStore(project);
    if (!opened.ok) throw opened.error;
    try {
      await use(opened.store);
    } finally {
      opened.store.close();
    }
  }

  beforeEach(async () => {
    project = realpathSync(project);
    git(project, "init", "-q", "-b", "main");
    write({ ".gitignore": ".tmb/\n", "src/billing/invoice.ts": "export const a = 1;\n", "src/login/session.ts": "export const b = 1;\n", "src/login/reset.ts": "export const c = 1;\n" });
    await withGraph(async (store) => {
      onboarded(store);
      await indexProject(project, store, { rebuild: false });
    });
  });

  test("names the count of files in no area and the tools to place them", () => {
    const line = areaLineOf(context());
    expect(line).toContain("4 files are in no area");
    expect(line).toContain("code_graph_area_set");
    expect(line).not.toContain("broken");
    expect(line).not.toContain("tmb-code-graph-knowledge");
  });

  test("names an area that matches no file as broken and one whose size moved by more than a quarter as for review", async () => {
    const context_ = { projectDir: project };
    await withGraph(async (store) => {
      await graphAreaUpsert(store, PLANNER, { name: "billing", purpose: "Invoices.", include: ["src/billing"] }, context_);
      await graphAreaUpsert(store, PLANNER, { name: "login", purpose: "Sign-in.", include: ["src/login"] }, context_);
      await graphAreaUpsert(store, PLANNER, { name: "rest", purpose: "The rest.", include: [".gitignore"] }, context_);
    });
    rmSync(path.join(project, "src/billing"), { recursive: true });
    write({ "src/login/mfa.ts": "export const d = 1;\n" });
    await withGraph(async (store) => {
      await indexProject(project, store, { rebuild: true });
    });
    const line = areaLineOf(context());
    expect(line).not.toBeNull();
    expect(line).not.toContain("in no area");
    expect(line).toContain("broken, matching no file: billing");
    expect(line).toContain("for review, their size moved by more than a quarter: login");
    expect(line).toEndWith(UPDATE_YOURSELF);
    expect(line).not.toContain("code_graph_area_");
  });

  test("has no area line once every file is placed and no area is marked; writing an area again resets its baseline and clears its mark", async () => {
    const context_ = { projectDir: project };
    await withGraph(async (store) => {
      await graphAreaUpsert(store, PLANNER, { name: "login", purpose: "Sign-in.", include: ["src/login"] }, context_);
      await graphAreaUpsert(store, PLANNER, { name: "rest", purpose: "The rest.", include: [".gitignore", "src/billing"] }, context_);
    });
    expect(areaLineOf(context())).toBeNull();
    write({ "src/login/mfa.ts": "export const d = 1;\n" });
    await withGraph(async (store) => {
      await indexProject(project, store, { rebuild: true });
    });
    expect(areaLineOf(context())).toContain("for review, their size moved by more than a quarter: login");
    await withGraph(async (store) => {
      const { area } = await graphAreaUpsert(store, PLANNER, { name: "login", purpose: "Sign-in.", include: ["src/login"] }, context_);
      expect(area).toMatchObject({ status: "ok", files: 3, filesWhenWritten: 3 });
    });
    expect(areaLineOf(context())).toBeNull();
  });

  /** The one line on areas or concepts, or null when the session start has none. */
  function flagLineOf(text: string): string | null {
    return text.split("\n").find((line) => line.startsWith("Areas: ") || line.startsWith("Concepts broken for review: ")) ?? null;
  }

  async function placeEveryFile(): Promise<void> {
    const context_ = { projectDir: project };
    await withGraph(async (store) => {
      await graphAreaUpsert(store, PLANNER, { name: "login", purpose: "Sign-in.", include: ["src/login"] }, context_);
      await graphAreaUpsert(store, PLANNER, { name: "rest", purpose: "The rest.", include: [".gitignore", "src/billing"] }, context_);
    });
  }

  /** Records a concept anchored to invoice.ts's `a`, then renames `a` so the next index marks the concept broken. */
  async function breakConcept(name: string): Promise<void> {
    await withGraph(async (store) => {
      await graphConceptUpsert(store, PLANNER, { name, kind: "rule", body: "Invoices carry a.", anchors: ["src/billing/invoice.ts#a"] }, { projectDir: project });
    });
    write({ "src/billing/invoice.ts": "export const renamed = 1;\n" });
    await withGraph(async (store) => {
      await indexProject(project, store, { rebuild: true });
    });
  }

  test("names a concept marked broken for review, on the same one line, for the planner to update itself (trustmybot/tmb#310)", async () => {
    await placeEveryFile();
    await breakConcept("invoice\nrule");
    const text = context();
    const line = flagLineOf(text);
    expect(line).toContain("Concepts broken for review: invoice rule.");
    expect(line).toEndWith(UPDATE_YOURSELF);
    expect(line).not.toContain("Areas: ");
    expect(text.split("\n").filter((l) => l.includes("broken for review"))).toHaveLength(1);
  });

  test("names flagged areas and broken concepts together on one line, each with what to do", async () => {
    await breakConcept("invoice rule");
    const lines = context()
      .split("\n")
      .filter((l) => l.includes("in no area") || l.includes("Concepts broken for review"));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toStartWith("Areas: 4 files are in no area. Place the files yourself with code_graph_area_set; code_graph_area_list lists them. ");
    expect(lines[0]).toEndWith(`Concepts broken for review: invoice rule. ${UPDATE_YOURSELF}`);
  });

  test(`names at most ${BROKEN_CONCEPTS_MAX} broken concepts and counts the rest`, () => {
    const names = Array.from({ length: BROKEN_CONCEPTS_MAX + 2 }, (_, i) => `rule ${i + 1}`);
    const line = (count: number) => areaLine({ unplaced: 0, broken: [], review: [] }, names.slice(0, count));
    const ten = names.slice(0, BROKEN_CONCEPTS_MAX).join(", ");
    expect(BROKEN_CONCEPTS_MAX).toBe(10);
    expect(line(BROKEN_CONCEPTS_MAX)).toStartWith(`Concepts broken for review: ${ten}. ${UPDATE_YOURSELF}`);
    expect(line(BROKEN_CONCEPTS_MAX + 2)).toStartWith(`Concepts broken for review: ${ten}, and 2 more, which code_graph_concept_list has. ${UPDATE_YOURSELF}`);
  });

  test("has no line when no area is flagged and every concept is verified", async () => {
    await placeEveryFile();
    await withGraph(async (store) => {
      await graphConceptUpsert(store, PLANNER, { name: "invoice rule", kind: "rule", body: "Invoices carry a.", anchors: ["src/billing/invoice.ts#a"] }, { projectDir: project });
    });
    expect(flagLineOf(context())).toBeNull();
  });
});

describe("the session start in a repo with no commit (trustmybot/tmb#464)", () => {
  const NO_COMMIT = "no commit yet; work starts after its first commit";

  test("a single-repo project's map says it has no commit yet", () => {
    git(project, "init", "-q", "-b", "main");
    writeFileSync(path.join(project, "a.ts"), "export const a = 1;\n");
    withStore(onboarded);
    expect(context()).toContain(`The project's repo has ${NO_COMMIT}`);
  });

  test("in a workspace only that repo's line changes; the other keeps its graph line", () => {
    for (const name of ["api", "web"]) {
      mkdirSync(path.join(project, name));
      git(path.join(project, name), "init", "-q", "-b", "main");
      writeFileSync(path.join(project, name, "a.ts"), "export const a = 1;\n");
    }
    git(path.join(project, "api"), "add", ".");
    git(path.join(project, "api"), "commit", "-q", "-m", "first");
    withStore((store) => {
      onboarded(store);
      writeSetting(store, { kind: "human" }, "repos", { api: { base_branch: "main", checks: [] }, web: { base_branch: "main", checks: [] } });
    });
    const lines = context().split("\n");
    expect(lines.find((line) => line.startsWith("- api "))).toEndWith(": not indexed yet");
    expect(lines.find((line) => line.startsWith("- web "))).toContain(`: ${NO_COMMIT}`);
  });
});

describe("the session start's tidy of done tasks' kept worktrees", () => {
  /** A repo with a closed agile task whose worktree and branch tmb kept; returns that worktree. */
  function keptWorktree(): string {
    gitRepo(project, { ".gitignore": RECORD_IGNORE, "a.txt": "a\n" });
    const worktree = path.join(project, ".tmb", "worktrees", "old");
    git(project, "worktree", "add", "-q", "-b", "tmb/old", worktree);
    withStore((store) => {
      const issueId = store.createIssue({ kind: "human" }, { title: "done" });
      const id = store.appendTask({ kind: "human" }, { issueId, title: "old", state: "in_progress", worktree, branch: "tmb/old" });
      // A done task records the commit it folded; its branch holds nothing past it, so the tidy removes both.
      store.updateTask({ kind: "human" }, id, { state: "done", move: { cause: "folded", causeRef: null }, commitSha: git(worktree, "rev-parse", "HEAD") });
    });
    return worktree;
  }

  /** Another task on its own issue, in `state`, truest with its pull request open when `prUrl` is given. */
  function otherTask(state: "in_progress" | "in_review", prUrl: string | null): void {
    withStore((store) => {
      const issueId = store.createIssue({ kind: "human" }, { title: "other" });
      const id = store.appendTask({ kind: "human" }, { issueId, title: "other", state });
      store.updateTask({ kind: "human" }, id, { reviewMode: "truest" });
      if (prUrl !== null) store.updateTask({ kind: "human" }, id, { prUrl });
    });
  }

  test("a truest task in review waiting on its open pull request does not hold the tidy back", () => {
    const worktree = keptWorktree();
    otherTask("in_review", "https://github.com/o/r/pull/3");
    context();
    expect(existsSync(worktree)).toBe(false);
    expect(git(project, "branch", "--list", "tmb/old")).toBe("");
  });

  for (const [what, state, prUrl] of [
    ["a task in progress", "in_progress", null],
    ["a task in review with no pull request yet", "in_review", null],
  ] as const) {
    test(`with ${what}, the tidy still waits`, () => {
      const worktree = keptWorktree();
      otherTask(state, prUrl);
      context();
      expect(existsSync(worktree)).toBe(true);
      expect(git(project, "branch", "--list", "tmb/old")).toContain("tmb/old");
    });
  }
});
