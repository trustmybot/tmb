// `tmb doctor`'s "files not parsed" warning counts only files a re-index could parse: a file over
// the parse size limit is skipped on purpose, like a minified bundle, so it is not counted.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { runChecks } from "../../../src/cli/commands/doctor/index.ts";
import { buildLayer } from "../../../src/engine/graph/index.ts";
import { BASE_LAYER, openGraphDb } from "../../../src/engine/graph/index.ts";
import { baseCommit } from "../../../src/engine/platform/index.ts";
import { git } from "../../lib/git.ts";
import { env, of, project, setUpEachTest } from "./doctor-fixtures.ts";

setDefaultTimeout(30_000);

setUpEachTest();

/** Commits `files` and rebuilds the base layer at the new commit. */
async function commitAndIndex(files: Record<string, string>): Promise<void> {
  for (const [file, text] of Object.entries(files)) writeFileSync(path.join(project, file), text);
  git(project, "add", "-A");
  git(project, "commit", "-q", "-m", "more");
  const graph = openGraphDb(project);
  try {
    await buildLayer(graph, project, baseCommit(project, "main")!, BASE_LAYER);
  } finally {
    graph.close();
  }
}

/** The code graph's parse limit in bytes: a file over it is not parsed (the package's MAX_PARSE_BYTES, which it does not export). */
const MAX_PARSE_BYTES = 1_000_000;

/** A file of `lines` over the parse limit in one language's syntax. */
const tooLarge = (line: string) => line.repeat(Math.ceil((MAX_PARSE_BYTES + 1) / line.length));

describe("the code graph's files not parsed", () => {
  test("a file over the size limit, in any language, is not counted; the graph is reported current", async () => {
    await commitAndIndex({ "big.ts": tooLarge("export const x = 1;\n"), "big.py": tooLarge("x = 1\n") });
    const graph = openGraphDb(project);
    try {
      const skipped = graph.query("SELECT count(*) AS n FROM files WHERE layer = ? AND parse_error LIKE 'larger than%'").get(BASE_LAYER) as { n: number };
      expect(skipped.n).toBe(2);
    } finally {
      graph.close();
    }
    const [finding] = of(runChecks(env()), "code graph");
    expect(finding!.status).toBe("ok");
    expect(finding!.summary).not.toContain("not parsed");
  });

  test("a file with a real parse error is still counted beside a size skip", async () => {
    await commitAndIndex({ "big.ts": tooLarge("export const x = 1;\n") });
    const graph = openGraphDb(project);
    try {
      graph.run("UPDATE files SET parse_error = ? WHERE layer = ? AND path = ?", ["Unexpected token", BASE_LAYER, "a.ts"]);
    } finally {
      graph.close();
    }
    const [finding] = of(runChecks(env()), "code graph");
    expect(finding!.status).toBe("warn");
    expect(finding!.summary).toContain("1 file not parsed");
    expect(finding!.details).toEqual(["a.ts"]);
  });
});
