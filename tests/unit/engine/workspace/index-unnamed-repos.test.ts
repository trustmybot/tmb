// trustmybot/tmb#258: `tmb index` in a folder that is no git repo and holds repos the record does not name.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { HandlerError } from "../../../../src/engine/tools/handlers/index.ts";
import { indexProject } from "../../../../src/engine/workspace/fresh.ts";
import { git } from "../../../lib/git.ts";
import { openRecord, type TestRecord } from "../../../lib/record.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

let record: TestRecord;
afterEach(() => record.close());

test("it is refused, naming the repos and init run again", async () => {
  record = openRecord({ base_branch: "dev" });
  for (const name of ["plugin", "tmb"]) {
    mkdirSync(path.join(record.dir, name));
    git(path.join(record.dir, name), "init", "-q", "-b", "dev");
  }
  const error = await indexProject(record.dir, record.store, { rebuild: false }).catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(HandlerError);
  expect((error as HandlerError).message).toContain("holds the repos plugin, tmb, which the record does not name. Run `tmb init` there again");
});
