// `tmb doctor`'s "files not parsed" warning counts only files a rebuild could parse: a file over
// the parse size limit is skipped on purpose, like a minified bundle, so it is not counted.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { runChecks } from "../../../src/cli/commands/doctor/index.ts";
import { env, of, record, setUpEachTest } from "./doctor-fixtures.ts";

setDefaultTimeout(30_000);

setUpEachTest();

/** How the code graph marks a file it skipped for its size. */
const TOO_LARGE = "larger than 1000000 bytes; not parsed";

/** Adds a file that was not parsed to the graph's base layer, for the reason `why`. */
function unparsed(file: string, why: string): void {
  const graph = record.openGraph();
  try {
    graph.run("INSERT INTO files (layer, path, dir, blob, size, lane, parse_error) VALUES ('base', ?, '.', 'blob', 1, 'product', ?)", [file, why]);
  } finally {
    graph.close();
  }
}

describe("the code graph's files not parsed", () => {
  test("a file over the size limit, in any language, is not counted; the graph is reported current", () => {
    unparsed("big.ts", TOO_LARGE);
    unparsed("big.py", TOO_LARGE);
    const [finding] = of(runChecks(env()), "code graph");
    expect(finding!.status).toBe("ok");
    expect(finding!.summary).not.toContain("not parsed");
  });

  test("a file with a real parse error is still counted beside a size skip", () => {
    unparsed("big.ts", TOO_LARGE);
    unparsed("a.ts", "Unexpected token");
    const [finding] = of(runChecks(env()), "code graph");
    expect(finding!.status).toBe("warn");
    expect(finding!.summary).toContain("1 file not parsed");
    expect(finding!.details).toEqual(["a.ts"]);
    // A lookup alone keeps a file's parse, so the fix names what parses it again.
    expect(finding!.fix?.say).toBe("fix the files not parsed and commit, and the next lookup parses them again, or choose Rebuild from scratch on the Code Graph page (`tmb dashboard`)");
  });
});
