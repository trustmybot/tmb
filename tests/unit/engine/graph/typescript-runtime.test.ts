// A compiled tmb's own `bun` for code-graph's TypeScript compiler: written into the state folder and
// named last on the search path of a build, never on tmb's own PATH. "Compiled" is a seam, and the
// binary the script runs is a stand-in that prints how it was started.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { hasJsRuntime, withBuiltinRuntime } from "../../../../src/engine/graph/typescript-runtime.ts";
import { withoutHandOverVariables } from "../../../../src/engine/platform/index.ts";

setDefaultTimeout(30_000);

let scratch: string;
let binary: string;
let userBin: string;

beforeEach(() => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-ts-runtime-")));
  userBin = path.join(scratch, "user-bin");
  mkdirSync(userBin);
  // A quote in its folder's name: the script must still name it.
  mkdirSync(path.join(scratch, "it's"));
  binary = path.join(scratch, "it's", "tmb");
  writeFileSync(binary, '#!/bin/sh\necho "$BUN_BE_BUN $PWD $*"\n', { mode: 0o755 });
});
afterEach(() => rmSync(scratch, { recursive: true, force: true }));

const places = (searchPath = userBin) => ({ searchPath, stateDir: path.join(scratch, "state"), program: "tmb" });
const compiled = () => ({ compiled: true, platform: "darwin" as const, execPath: binary });
const shimDir = (searchPath: string) => searchPath.split(path.delimiter).at(-1)!;

describe.skipIf(process.platform === "win32")("withBuiltinRuntime", () => {
  test("puts the folder of its own bun last, and the script runs the binary as Bun from that folder", () => {
    const given = places();
    const { searchPath } = withBuiltinRuntime(given, compiled());
    expect(searchPath.split(path.delimiter)).toEqual([userBin, shimDir(searchPath)]);
    const run = spawnSync(path.join(shimDir(searchPath), "bun"), ["script.js", "two words"], { cwd: userBin, encoding: "utf8" });
    expect(run.stdout.trim()).toBe(`1 ${shimDir(searchPath)} script.js two words`);
    expect(given.searchPath).toBe(userBin);
  });

  test("with an empty search path, the folder is the whole of it", () => {
    const { searchPath } = withBuiltinRuntime(places(""), compiled());
    expect(existsSync(path.join(searchPath, "bun"))).toBe(true);
  });

  test("the script is rewritten when the binary's path changes, and left alone when it does not", () => {
    const file = path.join(shimDir(withBuiltinRuntime(places(), compiled()).searchPath), "bun");
    const first = statSync(file).ino;
    withBuiltinRuntime(places(), compiled());
    expect(statSync(file).ino).toBe(first);
    withBuiltinRuntime(places(), { ...compiled(), execPath: "/moved/tmb" });
    expect(readFileSync(file, "utf8")).toContain("'/moved/tmb'");
  });

  test("gives nothing from source, on Windows, or when the script cannot be written", () => {
    expect(withBuiltinRuntime(places(), { ...compiled(), compiled: false }).searchPath).toBe(userBin);
    expect(withBuiltinRuntime(places(), { ...compiled(), platform: "win32" }).searchPath).toBe(userBin);
    writeFileSync(path.join(scratch, "state"), "a file, so no folder can be made under it");
    expect(withBuiltinRuntime(places(), compiled()).searchPath).toBe(userBin);
  });

  test("a program tmb starts does not see the built-in bun", () => {
    const before = process.env.PATH;
    const { searchPath } = withBuiltinRuntime(places(before ?? ""), compiled());
    expect(process.env.PATH).toBe(before);
    const found = spawnSync("/bin/sh", ["-c", 'echo "$PATH"'], { encoding: "utf8", env: withoutHandOverVariables(process.env) }).stdout;
    expect(found).not.toContain(shimDir(searchPath));
  });
});

describe.skipIf(process.platform === "win32")("hasJsRuntime", () => {
  test("is the user's node or bun, else the built-in one, else none", () => {
    expect(hasJsRuntime(places(), { compiled: false })).toBe(false);
    expect(hasJsRuntime(places(), compiled())).toBe(true);
    writeFileSync(path.join(userBin, "node"), "not executable", { mode: 0o644 });
    expect(hasJsRuntime(places(), { compiled: false })).toBe(false);
    writeFileSync(path.join(userBin, "bun"), "#!/bin/sh\n", { mode: 0o755 });
    expect(hasJsRuntime(places(), { compiled: false })).toBe(true);
  });
});
