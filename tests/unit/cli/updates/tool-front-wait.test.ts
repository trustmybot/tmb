// `tmb mcp --schema-version`: the probe fronts of earlier builds ask of the installed build before they
// move (trustmybot/tmb#159). This build asks nobody, but answers.
import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { openRecord } from "../../../lib/record.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const ENTRY = path.resolve(import.meta.dir, "../../../../src/cli/index.ts");

let scratch: string;

beforeEach(() => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-front-wait-")));
});

afterEach(() => {
  rmSync(scratch, { recursive: true, force: true });
});

describe("the schema version probe", () => {
  test("this build's probe prints its schema version and leaves the record here untouched", () => {
    // The schema version is what this build writes in a new record; the probe then meets one it could not open.
    const record = openRecord({}, scratch);
    record.close();
    const db = new Database(record.path, { readonly: true });
    const { user_version: schema } = db.query("PRAGMA user_version").get() as { user_version: number };
    db.close();
    writeFileSync(record.path, "a record the probe must not open");
    const env: NodeJS.ProcessEnv = { ...process.env, TMB_HANDED_OVER: "1", TMB_INSTALLED_FILE: path.join(scratch, "tmb"), TMB_NO_UPDATE: "1" };
    delete env.CLAUDE_PROJECT_DIR;
    const result = spawnSync(process.execPath, [ENTRY, "mcp", "--schema-version"], { cwd: scratch, env, encoding: "utf8" });
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    expect(schema).toBeGreaterThan(0);
    expect(result.stdout).toBe(`${schema}\n`);
    expect(readFileSync(record.path, "utf8")).toBe("a record the probe must not open");
  });
});
