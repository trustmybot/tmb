// A shared constant of src/ is defined once: no top-level UPPER_CASE constant has one name and one
// written-out value in two files (literals, arrays and objects of literals, Sets and Maps of them,
// regular expressions, and arithmetic on them). Frozen upgrade steps are left out, and the page is
// compared only with itself. It compares names, so a copy under another name is missed, and so is
// a value computed by a call, such as `process.platform === "win32"`.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { REPO_ROOT } from "../lib/paths.ts";
import { type Copy, copiedConstants, type Sources } from "./one-definition.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

/** The names that may be defined twice, each with the files that define it and why. Sorted. */
const EXCEPTIONS: (Copy & { reason: string })[] = [
  {
    name: "DAY_MS",
    files: ["src/engine/paper/dates.ts", "src/engine/platform/time.ts"],
    reason: "src/engine/paper/ imports nothing outside its own folder (tests/unit/engine/paper/semantic.test.ts)",
  },
  {
    name: "FETCH_TIMEOUT_MS",
    files: ["src/cli/updates/release-channel.ts", "src/syncer/sync.ts"],
    reason: "two meanings: how long the download of a release may run, and how long the syncer's git fetch may",
  },
  {
    name: "HUMAN",
    files: ["src/cli/updates/refresh.ts", "src/engine/record/actor.ts"],
    reason: "src/cli/updates/ was being changed on another branch when the definition moved: import the engine's",
  },
  {
    name: "PROJECT_FLAG",
    files: ["src/cli/commands/mcp.ts", "src/cli/commands/pre-push.ts"],
    reason: "src/cli/commands/mcp.ts was being changed on another branch when this check came: share one in src/cli/program/",
  },
];

function sources(): Sources {
  const files = [...new Bun.Glob("src/**/*.{ts,tsx}").scanSync(REPO_ROOT)].map((file) => file.split(path.sep).join("/"));
  return new Map(files.map((file) => [file, readFileSync(path.join(REPO_ROOT, file), "utf8")]));
}

const found = (files: Record<string, string>) => copiedConstants(new Map(Object.entries(files)));

describe("shared constants", () => {
  test("each is defined once, but for the exceptions, and each exception is still needed", () => {
    // In a failure, an entry marked + is listed but no longer needed: take it off the list. One
    // marked - is a copy: define it once, in the lowest module that owns its meaning, and import it.
    expect(EXCEPTIONS.map(({ name, files }) => ({ name, files }))).toEqual(copiedConstants(sources()));
  });

  test("a new copy fails, naming the files, however the value is written", () => {
    expect(
      found({
        "src/engine/a.ts": `export const WAIT_MS = 60_000;\nconst WORDS = ["a", "b"] as const;\nconst LABELS = { x: "1", y: "2" };\nconst ROW = /^\\s*\\|/;\nconst KNOWN = new Set(["a"]);`,
        "src/syncer/b.ts": `import { BASE } from "./c.ts";\nconst WAIT_MS = 60 * BASE;\nconst FIRST = "a";\nconst WORDS = [FIRST, "b"];\nconst LABELS = { y: "2", x: "1" };\nconst ROW = /^\\s*\\|/;\nconst KNOWN = new Set(["a"]);`,
        "src/syncer/c.ts": `export { BASE } from "./d.ts";`,
        "src/syncer/d.ts": `export const BASE = 1000;`,
      }),
    ).toEqual(["KNOWN", "LABELS", "ROW", "WAIT_MS", "WORDS"].map((name) => ({ name, files: ["src/engine/a.ts", "src/syncer/b.ts"] })));
  });

  test("another value, another name, another case and a computed value are no copy", () => {
    expect(
      found({
        "src/engine/a.ts": `const WAIT_MS = 1;\nconst ONE = 1;\nconst lower = 2;\nconst FLAG = process.platform === "win32";\nexport const SHARED = [ONE];`,
        "src/engine/b.ts": `const WAIT_MS = 2;\nconst UN = 1;\nconst lower = 2;\nconst FLAG = process.platform === "win32";\nfunction f() { const ONE = 1; return ONE; }`,
      }),
    ).toEqual([]);
  });

  test("a second name for an imported constant is no copy", () => {
    expect(found({ "src/engine/a.ts": `export const WAIT_MS = 1;`, "src/engine/b.ts": `import { WAIT_MS as BASE } from "./a.ts";\nconst WAIT_MS = BASE;` })).toEqual([]);
  });

  test("frozen upgrade steps repeat their values, and the page is compared only with itself", () => {
    const value = `const DAY_MS = 1;`;
    expect(found({ "src/engine/record/actor.ts": value, "src/engine/record/upgrade-docs.ts": value, "src/engine/record/schema-v1.ts": value, "src/dashboard/web/ui/a.ts": value })).toEqual([]);
    expect(found({ "src/dashboard/web/ui/a.ts": value, "src/dashboard/web/views/b.ts": value })).toEqual([{ name: "DAY_MS", files: ["src/dashboard/web/ui/a.ts", "src/dashboard/web/views/b.ts"] }]);
  });
});
