// The check of a downloaded code-graph, before it is used: it loads, offers every name tmb takes from it
// (names.ts), builds a small graph, and answers each question tmb asks of it with the fields tmb reads
// (answers.ts). A broken addon can crash or hang the process, so the caller runs this in one of its own
// (src/cli/code-graph-command/check.ts) and makes the sample first: a git that fails is then no fault of
// code-graph's. No project's graph is opened.
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { gitFailure, runGit, runningName } from "../platform/index.ts";
import { checkAnswers, SAMPLE_FILES } from "./answers.ts";
import { loadCodeGraphIn } from "./copy.ts";
import { CODE_GRAPH_MCP_NAMES, CODE_GRAPH_NAMES } from "./names.ts";

/** Makes, in the empty folder `dir`, the git repo with one commit that `checkCodeGraph` builds a graph of. Throws git's error. */
export function makeCodeGraphSample(dir: string): void {
  for (const [name, text] of Object.entries(SAMPLE_FILES)) {
    const file = path.join(dir, name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
  // Named, so the variables of a git hook that runs tmb never lead to its repo.
  const env = { GIT_DIR: path.join(dir, ".git"), GIT_WORK_TREE: dir, GIT_INDEX_FILE: path.join(dir, ".git", "index") };
  const settings = ["-c", "user.name=tmb", "-c", "user.email=tmb@localhost", "-c", "commit.gpgsign=false", "-c", `core.hooksPath=${path.join(dir, "no-hooks")}`];
  for (const args of [["init", "-q"], ["add", ...Object.keys(SAMPLE_FILES)], ["commit", "-q", "-m", "sample"]]) {
    const result = runGit(dir, [...settings, ...args], env);
    if (!result.ok) throw new Error(`could not make a sample repo to check code-graph on: ${gitFailure(result)}`);
  }
}

/** Checks the code-graph in the folder `copy` on the sample repo at `sample`, which it changes. Throws, saying what does not work. */
export async function checkCodeGraph(copy: string, sample: string): Promise<void> {
  const { cg, mcp } = await loadCodeGraphIn(copy);
  const missing = [...CODE_GRAPH_NAMES.filter((name) => cg[name] === undefined), ...CODE_GRAPH_MCP_NAMES.filter((name) => mcp[name] === undefined)];
  if (missing.length > 0) throw new Error(`it lacks ${missing.join(", ")}, which tmb uses`);

  const db = cg.openGraphDb(sample, null, { program: runningName() });
  try {
    await checkAnswers({ cg, mcp, db, repoDir: sample, stateDir: path.join(sample, ".git", "tmb-state") });
  } finally {
    db.close();
  }
}
