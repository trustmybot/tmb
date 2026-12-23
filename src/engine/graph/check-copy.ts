// The check of a downloaded code-graph, before it is used: it loads, offers every name tmb takes from it
// (names.ts), and builds and reads a small graph. A broken addon can crash or hang the process, so the
// caller runs this in one of its own (src/cli/code-graph-command/check.ts) and makes the sample first:
// a git that fails is then no fault of code-graph's. No project's graph is opened.
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type * as CodeGraph from "@trustmybot/code-graph";
import type * as CodeGraphMcp from "@trustmybot/code-graph/mcp";
import { gitFailure, runGit, runningName } from "../platform/index.ts";
import { codeGraphAddonFile } from "./copy.ts";
import { CODE_GRAPH_MCP_NAMES, CODE_GRAPH_NAMES } from "./names.ts";

const SAMPLE_SYMBOL = "greeting";

/** Makes, in the empty folder `dir`, the git repo with one commit that `checkCodeGraph` builds a graph of. Throws git's error. */
export function makeCodeGraphSample(dir: string): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "sample.ts"), `export function ${SAMPLE_SYMBOL}(): string {\n  return "hello";\n}\nexport const said = ${SAMPLE_SYMBOL}();\n`);
  // Named, so the variables of a git hook that runs tmb never lead to its repo.
  const env = { GIT_DIR: path.join(dir, ".git"), GIT_WORK_TREE: dir, GIT_INDEX_FILE: path.join(dir, ".git", "index") };
  const settings = ["-c", "user.name=tmb", "-c", "user.email=tmb@localhost", "-c", "commit.gpgsign=false", "-c", `core.hooksPath=${path.join(dir, "no-hooks")}`];
  for (const args of [["init", "-q"], ["add", "sample.ts"], ["commit", "-q", "-m", "sample"]]) {
    const result = runGit(dir, [...settings, ...args], env);
    if (!result.ok) throw new Error(`could not make a sample repo to check code-graph on: ${gitFailure(result)}`);
  }
}

/** Checks the code-graph in the folder `copy` on the sample repo at `sample`, which it changes. Throws, saying what does not work. */
export async function checkCodeGraph(copy: string, sample: string): Promise<void> {
  process.env.CODE_GRAPH_ADDON = path.join(copy, codeGraphAddonFile());
  const load = (...file: string[]): Promise<unknown> => import(pathToFileURL(path.join(copy, "dist", ...file)).href);
  const cg = (await load("index.js")) as typeof CodeGraph;
  const mcp = (await load("mcp", "index.js")) as typeof CodeGraphMcp;
  const missing = [...CODE_GRAPH_NAMES.filter((name) => cg[name] === undefined), ...CODE_GRAPH_MCP_NAMES.filter((name) => mcp[name] === undefined)];
  if (missing.length > 0) throw new Error(`it lacks ${missing.join(", ")}, which tmb uses`);

  const db = cg.openGraphDb(sample, null, { program: runningName() });
  try {
    const stateDir = path.join(sample, ".git", "tmb-state");
    await cg.buildLayer(db, sample, "HEAD", cg.BASE_LAYER, { places: { ...cg.machinePlaces(process.env, runningName()), stateDir } });
    if (cg.lookupSymbol(db, cg.BASE_LAYER, SAMPLE_SYMBOL).cards.length === 0) throw new Error("the graph it built of a small repo lacks the repo's one function");
  } finally {
    db.close();
  }
}
