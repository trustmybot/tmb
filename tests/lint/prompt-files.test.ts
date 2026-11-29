// One loader: every file in roles/, skills/ and rules/ is loaded by src/engine/team/prompt-files.ts,
// and no other file under src/ imports from those folders.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { LOADED_FILES } from "../../src/engine/index.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const ROOT = path.resolve(import.meta.dir, "../..");
const FOLDERS = ["roles", "skills", "rules"];
const LOADER = "src/engine/team/prompt-files.ts";
const IMPORTS_PROMPT_FILE = /from\s+["'](?:\.\.\/)+(?:roles|skills|rules)\//;

function filesUnder(dir: string): string[] {
  return readdirSync(path.join(ROOT, dir), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(ROOT, path.join(entry.parentPath, entry.name)).split(path.sep).join("/"));
}

describe("prompt files have one loader", () => {
  test("every file in roles/, skills/ and rules/ is one the loader loads, and it loads no other", () => {
    expect([...LOADED_FILES].sort()).toEqual(FOLDERS.flatMap(filesUnder).sort());
  });

  test("no file under src/ but the loader imports from roles/, skills/ or rules/", () => {
    const importers = filesUnder("src").filter((file) => /\.tsx?$/.test(file) && IMPORTS_PROMPT_FILE.test(readFileSync(path.join(ROOT, file), "utf8")));
    expect(importers).toEqual([LOADER]);
  });
});
