// A tiny program compiled with tmb's own compile options (scripts/build.ts), then started in a folder
// that holds a bunfig.toml preload and a .env: it takes nothing from either.
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { compileOptions } from "../../../scripts/build.ts";
import { withoutCompileLeftovers } from "../../../scripts/compile-leftovers.ts";

setDefaultTimeout(30_000);

// A real compile can take longer than the default on a busy machine.
const COMPILE_TIMEOUT = 60_000;

let folder: string;
let program: string;
let marker: string;

beforeAll(async () => {
  folder = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-runtime-config-")));
  marker = path.join(folder, "preload-ran");
  program = path.join(folder, process.platform === "win32" ? "tiny.exe" : "tiny");
  const entry = path.join(folder, "entry.ts");
  writeFileSync(entry, 'console.log(`probe=${process.env.TMB_PROBE ?? "unset"}`);\n');
  writeFileSync(path.join(folder, "preload.js"), `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "");\n`);
  writeFileSync(path.join(folder, "bunfig.toml"), 'preload = ["./preload.js"]\n');
  writeFileSync(path.join(folder, ".env"), "TMB_PROBE=from-dotenv\n");
  const { compile } = compileOptions({ outfile: program, gitSha: "test" });
  const cwd = process.cwd();
  // Bun leaves its temp file in the current folder.
  process.chdir(folder);
  try {
    const result = await withoutCompileLeftovers(folder, () => Bun.build({ entrypoints: [entry], compile, throw: false }));
    expect(result.logs.map(String)).toEqual([]);
  } finally {
    process.chdir(cwd);
  }
}, COMPILE_TIMEOUT);

afterAll(() => rmSync(folder, { recursive: true, force: true }));

test("a program compiled with tmb's options runs no preload and takes no .env variable from its folder", () => {
  const env = { ...process.env };
  delete env.TMB_PROBE;
  const run = spawnSync(program, [], { cwd: folder, env, encoding: "utf8", timeout: 20_000 });
  expect(run.stdout.trim()).toBe("probe=unset");
  expect(existsSync(marker)).toBe(false);
});
