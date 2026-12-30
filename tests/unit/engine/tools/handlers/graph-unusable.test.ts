// A repo whose code graph cannot be built: its lookups, task_start and review briefs are refused with
// one line, nothing is written, and issues and the work under way carry on.
import { describe, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { chmodSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import * as graph from "../../../../../src/engine/graph/index.ts";
import { indexProject, writeSetting } from "../../../../../src/engine/index.ts";
import { issueCreate, issueGet, issueUpdate, OPERATIONS, runTool, taskClose, taskStart } from "../../../../../src/engine/tools/handlers/index.ts";
import { graphFault } from "../../../../../src/engine/workspace/index.ts";
import { recordFirstBuild } from "../../../../../src/engine/workspace/graph-tools-state.ts";
import { resolveRepo } from "../../../../../src/engine/workspace/repos.ts";
import { chooseCodeGraph } from "../../../../lib/code-graph-release.ts";
import { git } from "../../../../lib/git.ts";
import { asyncRefusal, commitWork, context, expectNothingWritten, FEATURE, HUMAN, issueId, PLANNER, project, REVIEWER, spec, store, useTaskProject, WORKER } from "../../../../lib/tasks-fixtures.ts";
import { allDone } from "../../../../lib/checklist.ts";

setDefaultTimeout(30_000);
useTaskProject();

const graphFile = () => graph.graphDbPath(project);

function damage(): void {
  rmSync(`${graphFile()}-wal`, { force: true });
  rmSync(`${graphFile()}-shm`, { force: true });
  writeFileSync(graphFile(), "not a database at all ".repeat(200));
}

function newerSchema(): void {
  const db = graph.openGraphDb(project);
  db.exec("PRAGMA user_version = 999");
  db.close();
}

const BROKEN = [
  { kind: "damaged", make: damage, undo: () => {}, reason: /its graph file .*graph\.db is damaged/, fix: /delete .*graph\.db, .*graph\.db-wal, .*graph\.db-shm .*areas, concepts and databases written into it are lost/ },
  { kind: "of a newer schema", make: newerSchema, undo: () => {}, reason: /graph\.db \(schema 999\) was written by a code-graph newer than the one in use/, fix: /run `tmb code-graph install`; if the one it installs is still older, name the version that wrote the graph: `tmb code-graph install <version>`/ },
  { kind: "not writable", make: () => chmodSync(graphFile(), 0o444), undo: () => chmodSync(graphFile(), 0o644), reason: /graph\.db is not writable/, fix: /chmod u\+w .*graph\.db/ },
];

const taskStartTool = (input: Record<string, unknown> = spec()) => async () => OPERATIONS.task_start.run(store, PLANNER, input, context());
const brief = (actor = PLANNER) => OPERATIONS.feature_brief.run(store, actor, { feature: FEATURE }, context()) as Promise<{ blockedBy?: string; worktree?: string | null; tip: string }>;
const lookup = () => runTool("code_graph_find", store, PLANNER, { query: "hello" }, context());

describe.each(BROKEN)("with the graph file $kind", ({ make, undo, reason, fix }) => {
  const expectLine = (message: string) => {
    expect(message).not.toContain("\n");
    expect(message).toStartWith("The code graph of this project cannot be built: ");
    expect(message).toMatch(reason);
    expect(message).toMatch(fix);
    expect(message).toContain("issues, notes and other repos keep working");
  };

  test("lookups, task_start and the reviewer's brief are refused with one line, the planner's brief shows it, and nothing is written", async () => {
    await indexProject(project, store, { rebuild: false });
    make();
    try {
      for (const call of [lookup, () => runTool("code_graph_area_list", store, PLANNER, {}, context()), () => runTool("code_graph_feedback", store, PLANNER, { lookup: "code_graph_find", query: "q", detail: "d" }, context()), taskStartTool(), () => brief(REVIEWER)]) {
        const refused = await asyncRefusal(call);
        expect(refused.code).toBe("refused");
        expectLine(refused.message);
      }
      expectNothingWritten();
      const shown = await brief();
      expectLine(shown.blockedBy!);
      expect(shown.worktree).toBeNull();
      expect(shown.tip).toBe(git(project, "rev-parse", FEATURE));

      // Issues keep working.
      const other = issueCreate(store, HUMAN, { title: "Another" });
      issueUpdate(store, HUMAN, { id: other.id, title: "Another one" }, context());
      expect(issueGet(store, PLANNER, { id: issueId }).issue.id).toBe(issueId);
    } finally {
      undo();
    }
  });

  test("task_close of a task already in progress still works, and a reopen is refused", async () => {
    await indexProject(project, store, { rebuild: false });
    const started = taskStart(store, PLANNER, spec(), context());
    commitWork(started.worktree);
    make();
    try {
      expectLine((await asyncRefusal(taskStartTool({ reopen: started.id, note: "again" }))).message);
      await taskClose(store, WORKER, allDone(store, started.id), context());
      expect(store.getTask(started.id)!.state).toBe("done");
    } finally {
      undo();
    }
  });
});

test("a graph file of a newer schema is refused and not changed by a byte", async () => {
  await indexProject(project, store, { rebuild: false });
  newerSchema();
  const before = readFileSync(graphFile());
  expect((await asyncRefusal(lookup)).message).toContain("code-graph install");
  await asyncRefusal(() => indexProject(project, store, { rebuild: true }));
  expect(readFileSync(graphFile()).equals(before)).toBe(true);
});

test("a graph file of a newer schema, with the code-graph in use chosen by name: the refusal says so, and that a later one reads it", async () => {
  await indexProject(project, store, { rebuild: false });
  newerSchema();
  const undo = chooseCodeGraph("0.1.0-dev.30.gh101");
  try {
    expect((await asyncRefusal(lookup)).message).toContain(
      `${graphFile()} (schema 999) was written by a code-graph newer than 0.1.0-dev.30.gh101, which was chosen by name and cannot read it. To fix it, use a later one: \`tmb code-graph install\` returns to the newest, or name a release after 0.1.0-dev.30.gh101: \`tmb code-graph install <version>\`. Until then`,
    );
  } finally {
    undo();
  }
});

describe("what refuses nothing", () => {
  test("a missing graph whose first build failed: task_start and the review brief go on", async () => {
    recordFirstBuild(project, null, "the disk is full");
    expect((await asyncRefusal(lookup)).message).toContain("the disk is full");
    const started = (await taskStartTool()()) as { id: string };
    expect(store.getTask(started.id)!.state).toBe("in_progress");
    expect((await brief(REVIEWER)).blockedBy).toBeUndefined();
  });

  test("a graph resolved by name, and a layer a newer reader wrote", async () => {
    await indexProject(project, store, { rebuild: false });
    writeSetting(store, HUMAN, "graph_resolution", "name-based");
    await lookup();
    const db = graph.openGraphDb(project);
    db.query("UPDATE layers SET extractor = ?").run(graph.EXTRACTOR_VERSION + 1);
    db.close();
    git(project, "commit", "-q", "--allow-empty", "-m", "base moves");
    await lookup();
    expect((await brief(REVIEWER)).blockedBy).toBeUndefined();
    const started = (await taskStartTool()()) as { id: string };
    expect(store.getTask(started.id)!.state).toBe("in_progress");
  });

  test("a repo with no commit is left to its own rule", async () => {
    rmSync(path.join(project, ".git"), { recursive: true, force: true });
    git(project, "init", "-q", "-b", "main");
    expect(await graphFault(project, store, resolveRepo(store, project, undefined))).toBeNull();
  });
});

describe("a graph behind its base branch", () => {
  test("is brought forward by task_start, which a current one is not", async () => {
    await indexProject(project, store, { rebuild: false });
    const spy = spyOn(graph, "buildLayer");
    try {
      await taskStartTool()();
      expect(spy).not.toHaveBeenCalled();
      // The feature branch's tip is where the next task is cut; the graph follows the base branch.
      writeFileSync(path.join(project, "new.ts"), "export const added = 1;\n");
      git(project, "add", "new.ts");
      git(project, "commit", "-q", "-m", "base moves");
      await taskStartTool(spec({ files: ["src/b"] }))();
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
  });

  test("whose build fails refuses with the reason and the fix", async () => {
    await indexProject(project, store, { rebuild: false });
    git(project, "commit", "-q", "--allow-empty", "-m", "base moves");
    const spy = spyOn(graph, "buildLayer").mockImplementation(async () => {
      throw new Error("ENOSPC: no space left on device, write");
    });
    try {
      const full = await asyncRefusal(taskStartTool());
      expect(full.message).toContain("the disk refused a write (ENOSPC: no space left on device, write). To fix it, free disk space and try again.");
      spy.mockImplementation(async () => {
        throw new Error("the parser panicked\n  at parse");
      });
      const other = await asyncRefusal(lookup);
      expect(other.message).toContain("the build failed (the parser panicked at parse). To fix it, fix what the failure names, then run `tmb init` again, which builds the graph in the background");
      expectNothingWritten();
    } finally {
      spy.mockRestore();
    }
  });
});

describe("damage a lookup finds past the open", () => {
  test("is the same refusal", async () => {
    await indexProject(project, store, { rebuild: false });
    const spy = spyOn(graph.GraphSession.prototype, "call").mockImplementation(async () => ({ isError: true, content: [{ type: "text", text: "database disk image is malformed" }] }));
    try {
      expect((await asyncRefusal(lookup)).message).toContain("is damaged (database disk image is malformed)");
    } finally {
      spy.mockRestore();
    }
  });
});
