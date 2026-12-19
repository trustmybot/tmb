// The close's doc review: a task of any kind whose commit adds or changes a doc line the rules scan
// finds a mechanical defect on is refused and stays in progress; a defect on a line it did not touch,
// a line that opts out, and a change with no doc page pass. It runs in the close, in process.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { OPERATIONS, taskClose, taskStart } from "../../../../../src/engine/tools/handlers/index.ts";
import { writeSetting } from "../../../../../src/engine/index.ts";
import { asyncRefusal, FEATURE, HUMAN, PLANNER, WORKER, context, project, spec, store, useTaskProject } from "./tasks-fixtures.ts";
import { git } from "../../../../lib/git.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

useTaskProject();

/** A context with no tool catalog, as a caller that skips the operation table gives. */
const bareContext = () => ({ projectDir: project });

const VOCABULARY = "| key | aliases | retired |\n|---|---|---|\n| listener | | watcher |\n";
/** A guide whose line 3 already names a retired name, before any task. */
const GUIDE = "# Guide\n\nThe watcher ran here once.\n";

/** Commits the vocabulary and the guide on main and moves the feature branch to it. */
function seedDocs(): void {
  for (const [file, text] of Object.entries({ "docs/models/vocabulary.md": VOCABULARY, "docs/guide.md": GUIDE })) {
    mkdirSync(path.dirname(path.join(project, file)), { recursive: true });
    writeFileSync(path.join(project, file), text);
  }
  git(project, "add", ".");
  git(project, "commit", "-q", "-m", "docs");
  git(project, "branch", "-f", FEATURE, "main");
}

/** Starts a task of `kind`, commits `change` in its worktree, and returns the task. */
function startWith(change: Record<string, string>, kind = "code") {
  const started = taskStart(store, PLANNER, spec({ kind, files: ["docs", "src"] }), context());
  for (const [file, text] of Object.entries(change)) {
    mkdirSync(path.dirname(path.join(started.worktree, file)), { recursive: true });
    writeFileSync(path.join(started.worktree, file), text);
  }
  git(started.worktree, "add", "-A");
  git(started.worktree, "commit", "-q", "-m", "change");
  return started;
}

const DEFECTS = `${GUIDE}\nThe watcher reads [the plan](plan.md).\nCall MCP tool: \`task_gone\`\n`;

describe("the close's doc review", () => {
  test("refuses a code task whose commit adds doc lines with defects, keeps it in progress, and names each finding and both ways out", async () => {
    seedDocs();
    const started = startWith({ "docs/guide.md": DEFECTS, "src/a.ts": "export const a = 1;\n" });
    const refused = await asyncRefusal(() => taskClose(store, WORKER, { id: started.id }, context()));
    expect(refused.code).toBe("refused");
    expect(refused.message).toContain("stays in progress");
    expect(refused.message).toContain("retired_name: watcher at docs/guide.md:5");
    expect(refused.message).toContain("missing_path: docs/plan.md at docs/guide.md:5");
    // A tool-shaped name on a page that is no prompt or skill is the project's own, not tmb's.
    expect(refused.message).not.toContain("unknown_tool");
    expect(refused.message).not.toContain("docs/guide.md:3");
    expect(refused.message).toContain("Fix each line");
    expect(refused.message).toContain("<!-- doc-review-ignore: <type> -->");
    expect(store.getTask(started.id)!.state).toBe("in_progress");
    // Refused before any check ran: no check run, no agent run.
    expect(store.listCheckRuns(started.id)).toEqual([]);
  });

  test("names a finding's detail, and refuses a docs task the same way", async () => {
    seedDocs();
    const started = startWith({ "docs/guide.md": `${GUIDE}\nThe two steps:\n\n- one\n- two\n- three\n` }, "docs");
    const refused = await asyncRefusal(() => taskClose(store, PLANNER, { id: started.id }, context()));
    expect(refused.message).toContain("count_mismatch: two steps at docs/guide.md:5 (says 2, lists 3)");
    expect(store.getTask(started.id)!.state).toBe("in_progress");
  });

  test("caps the list as the other refusals do", async () => {
    seedDocs();
    const lines = Array.from({ length: 12 }, (_, at) => `See [page ${at}](gone-${at}.md).`).join("\n");
    const started = startWith({ "docs/guide.md": `${GUIDE}\n${lines}\n` });
    const refused = await asyncRefusal(() => taskClose(store, WORKER, { id: started.id }, context()));
    expect(refused.message.match(/^missing_path: /gm)).toHaveLength(10);
    expect(refused.message).toContain("…and 2 more");
  });

  test("a defect on a doc line the task did not add or change does not refuse the close", async () => {
    seedDocs();
    const started = startWith({ "docs/guide.md": `${GUIDE}\nA clean line about the listener.\n` });
    await taskClose(store, WORKER, { id: started.id }, context());
    expect(store.getTask(started.id)!.state).toBe("done");
  });

  test("a changed line carrying the opt-out for the finding's type does not refuse the close", async () => {
    seedDocs();
    const started = startWith({ "docs/guide.md": `${GUIDE}\nThe watcher reads the plan. <!-- doc-review-ignore: retired_name -->\n` });
    await taskClose(store, WORKER, { id: started.id }, context());
    expect(store.getTask(started.id)!.state).toBe("done");
  });

  test("a change with no doc page is not reviewed, even with a defect already in the docs, and needs no tool catalog", async () => {
    seedDocs();
    const started = startWith({ "src/a.ts": "export const a = 1;\n" });
    await taskClose(store, WORKER, { id: started.id }, bareContext());
    expect(store.getTask(started.id)!.state).toBe("done");
  });

  test("with no vocabulary committed the review still runs", async () => {
    seedDocs();
    git(project, "rm", "-q", "docs/models/vocabulary.md");
    git(project, "commit", "-q", "-m", "no vocabulary");
    git(project, "branch", "-f", FEATURE, "main");
    const started = startWith({ "docs/guide.md": DEFECTS });
    const refused = await asyncRefusal(() => taskClose(store, WORKER, { id: started.id }, context()));
    expect(refused.message).toContain("missing_path: docs/plan.md at docs/guide.md:5");
    expect(refused.message).not.toContain("retired_name");
  });

  test("through the operation table, the close gets the tool catalog with no load order: on a skill page a known tool passes, an unknown one refuses", async () => {
    seedDocs();
    const started = startWith({ "docs/skills/x/SKILL.md": "# X\n\nCall MCP tool: `task_close`, then Call MCP tool: `task_gone`\n" });
    const refused = await asyncRefusal(() => Promise.resolve(OPERATIONS.task_close.run(store, WORKER, { id: started.id }, bareContext())));
    expect(refused.message).toContain("unknown_tool: task_gone at docs/skills/x/SKILL.md:3");
    expect(refused.message).not.toContain("task_close at");
  });

  test("called directly with doc lines to review and no tool catalog, the close names the wiring defect", async () => {
    seedDocs();
    const started = startWith({ "docs/guide.md": DEFECTS });
    expect(taskClose(store, WORKER, { id: started.id }, bareContext())).rejects.toThrow("needs the tool catalog in its operation context");
  });

  test("refuses in the branch-per-task flow too", async () => {
    seedDocs();
    writeSetting(store, HUMAN, "branching_strategy", "github-flow");
    const started = startWith({ "docs/guide.md": DEFECTS });
    expect(store.getTask(started.id)!.reviewMode).toBe("truest");
    const refused = await asyncRefusal(() => taskClose(store, WORKER, { id: started.id }, context()));
    expect(refused.message).toContain("retired_name: watcher at docs/guide.md:5");
    expect(store.getTask(started.id)!.state).toBe("in_progress");
  });
});
