// code-graph loaded at run time: from its one copy in tmb's state folder or the folder
// TMB_CODE_GRAPH_DIR names, with CODE_GRAPH_ADDON set to the copy's addon before the import; a copy
// outside the declared range refused before its import; and with no usable copy, a reason naming the fix.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import * as builtIn from "@trustmybot/code-graph";
import { CODE_GRAPH_RANGE, codeGraphAddonFile, loadCodeGraph } from "../../../../src/engine/graph/load.ts";
import { version as tmbVersion } from "../../../../src/engine/platform/index.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const IN_RANGE = "0.1.0-dev.17.gh50";
const ADDON_FILE = codeGraphAddonFile();
const ENV_KEYS = ["TMB_CODE_GRAPH_DIR", "TMB_STATE_DIR", "CODE_GRAPH_ADDON"] as const;

let scratch: string;
let saved: Record<string, string | undefined>;
beforeEach(() => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-cg-load-")));
  saved = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
  for (const key of ENV_KEYS) delete process.env[key];
  // No copy in the state folder unless a test makes one.
  process.env.TMB_STATE_DIR = path.join(scratch, "state");
});
afterEach(() => {
  for (const key of ENV_KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
  rmSync(scratch, { recursive: true, force: true });
});

/**
 * A stand-in copy at `dir`: its modules export where they came from and the CODE_GRAPH_ADDON they saw
 * when evaluated. `mcpThrows` makes its MCP layer throw that error as it loads, as code-graph's does
 * when its addon is missing.
 */
function fakeCopy(dir: string, options: { version?: string; addon?: boolean; mainThrows?: boolean; mcpThrows?: { code?: string; message: string } } = {}): string {
  mkdirSync(path.join(dir, "dist", "mcp"), { recursive: true });
  writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "@trustmybot/code-graph", version: options.version ?? IN_RANGE }));
  const seen = "export const FROM = import.meta.dir; export const ADDON_SEEN = process.env.CODE_GRAPH_ADDON;\n";
  writeFileSync(path.join(dir, "dist", "index.js"), options.mainThrows ? 'throw new Error("the copy was imported");\n' : seen);
  const thrown = options.mcpThrows;
  writeFileSync(
    path.join(dir, "dist", "mcp", "index.js"),
    thrown ? `const e = new Error(${JSON.stringify(thrown.message)}); e.code = ${JSON.stringify(thrown.code)}; throw e;\n` : `${seen}export const TOOLS = {};\n`,
  );
  if (options.addon ?? true) writeFileSync(path.join(dir, ADDON_FILE), "");
  return dir;
}

/** A real copy at `dir`, unpacked as the release tarballs are: the main package's files with this platform's beside them. */
function realCopy(dir: string): string {
  const packages = path.join(import.meta.dir, "../../../../node_modules/@trustmybot");
  mkdirSync(dir);
  cpSync(path.join(packages, "code-graph", "package.json"), path.join(dir, "package.json"));
  cpSync(path.join(packages, "code-graph", "dist"), path.join(dir, "dist"), { recursive: true });
  // tmb depends on every platform's package; this machine's is the one named for its target, the C library's
  // included on Linux (a glibc host never takes the musl package).
  const platform = ADDON_FILE.replace(/^code-graph\.(.+)\.node$/, "code-graph-$1");
  if (!existsSync(path.join(packages, platform))) throw new Error(`the code-graph platform package for this machine, @trustmybot/${platform}, is not installed`);
  for (const file of readdirSync(path.join(packages, platform))) if (file.endsWith(".node") || file.endsWith(".wasm") || file === "typescript-process.js") cpSync(path.join(packages, platform, file), path.join(dir, file));
  return dir;
}

describe("the addon for this machine's target", () => {
  test("on Linux the C library picks gnu or musl, so a glibc host never gets the musl addon", () => {
    expect(codeGraphAddonFile("linux", "x64", () => false)).toBe("code-graph.linux-x64-gnu.node");
    expect(codeGraphAddonFile("linux", "x64", () => true)).toBe("code-graph.linux-x64-musl.node");
    expect(codeGraphAddonFile("linux", "arm64", () => false)).toBe("code-graph.linux-arm64-gnu.node");
  });

  test("macOS has no abi suffix and Windows has msvc, as code-graph's platform packages are named", () => {
    expect(codeGraphAddonFile("darwin", "arm64", () => true)).toBe("code-graph.darwin-arm64.node");
    expect(codeGraphAddonFile("win32", "x64", () => true)).toBe("code-graph.win32-x64-msvc.node");
  });

  test("names an installed platform package's addon on this machine", () => {
    const packages = path.join(import.meta.dir, "../../../../node_modules/@trustmybot");
    const pkg = ADDON_FILE.replace(/^code-graph\.(.+)\.node$/, "code-graph-$1");
    expect(readdirSync(path.join(packages, pkg))).toContain(ADDON_FILE);
  });
});

describe("a copy loads", () => {
  test("from the folder TMB_CODE_GRAPH_DIR names, with CODE_GRAPH_ADDON set to its addon before the import", async () => {
    const dir = fakeCopy(path.join(scratch, "named"));
    process.env.TMB_CODE_GRAPH_DIR = dir;
    const loaded = await loadCodeGraph();
    if (!loaded.ok) throw new Error(loaded.message);
    expect(loaded.modules.from).toBe(dir);
    const main = loaded.modules.main as unknown as { FROM: string; ADDON_SEEN: string };
    const mcp = loaded.modules.mcp as unknown as { FROM: string; ADDON_SEEN: string };
    expect(main.FROM).toBe(path.join(dir, "dist"));
    expect(mcp.FROM).toBe(path.join(dir, "dist", "mcp"));
    expect(main.ADDON_SEEN).toBe(path.join(dir, ADDON_FILE));
    expect(mcp.ADDON_SEEN).toBe(path.join(dir, ADDON_FILE));
  });

  test("from code-graph in tmb's state folder, which wins over the built-in code-graph", async () => {
    const dir = fakeCopy(path.join(process.env.TMB_STATE_DIR!, "code-graph"));
    const loaded = await loadCodeGraph();
    if (!loaded.ok) throw new Error(loaded.message);
    expect(loaded.modules.from).toBe(dir);
    expect((loaded.modules.main as unknown as { FROM: string }).FROM).toBe(path.join(dir, "dist"));
  });

  test("a copy holding both the gnu and the musl addon gives this machine's C library's", async () => {
    const dir = fakeCopy(path.join(scratch, "both-libc"), { addon: false });
    for (const musl of [false, true]) writeFileSync(path.join(dir, codeGraphAddonFile("linux", process.arch, () => musl)), "");
    writeFileSync(path.join(dir, ADDON_FILE), "");
    process.env.TMB_CODE_GRAPH_DIR = dir;
    const loaded = await loadCodeGraph();
    if (!loaded.ok) throw new Error(loaded.message);
    expect((loaded.modules.main as unknown as { ADDON_SEEN: string }).ADDON_SEEN).toBe(path.join(dir, ADDON_FILE));
  });

  test("keeps a CODE_GRAPH_ADDON the environment sets already", async () => {
    const dir = fakeCopy(path.join(scratch, "own-addon"), { addon: false });
    process.env.TMB_CODE_GRAPH_DIR = dir;
    process.env.CODE_GRAPH_ADDON = path.join(scratch, "elsewhere.node");
    const loaded = await loadCodeGraph();
    if (!loaded.ok) throw new Error(loaded.message);
    expect((loaded.modules.main as unknown as { ADDON_SEEN: string }).ADDON_SEEN).toBe(path.join(scratch, "elsewhere.node"));
  });

  test("a real copy, unpacked as the release tarballs are, loads through graph/index.ts in a fresh process", () => {
    const dir = realCopy(path.join(scratch, "real"));
    const entry = path.join(import.meta.dir, "../../../../src/engine/graph/index.ts");
    const script = `const g = await import(${JSON.stringify(entry)}); console.log(JSON.stringify({ from: g.codeGraphFrom, unavailable: g.codeGraphUnavailable, addon: process.env.CODE_GRAPH_ADDON, tools: Object.keys(g.TOOLS).length, schema: g.GRAPH_SCHEMA_VERSION }));`;
    const env: NodeJS.ProcessEnv = { ...process.env, TMB_CODE_GRAPH_DIR: dir };
    delete env.CODE_GRAPH_ADDON;
    const result = spawnSync(process.execPath, ["-e", script], { env, encoding: "utf8", timeout: 30_000 });
    expect(result.stderr).toBe("");
    const seen = JSON.parse(result.stdout) as { from: string; unavailable: string | null; addon: string; tools: number; schema: number };
    expect(seen.unavailable).toBeNull();
    expect(seen.from).toBe(dir);
    expect(path.dirname(seen.addon)).toBe(dir);
    expect(seen.addon.endsWith(".node")).toBe(true);
    expect(seen.tools).toBeGreaterThan(0);
    expect(seen.schema).toBe(builtIn.GRAPH_SCHEMA_VERSION);
  });

  test("a program tmb starts after loading a copy does not inherit the CODE_GRAPH_ADDON the loader set, and one the Human set is kept", () => {
    const dir = realCopy(path.join(scratch, "real-children"));
    const engine = path.join(import.meta.dir, "../../../../src/engine/index.ts");
    const checks = path.join(import.meta.dir, "../../../../src/engine/gates/checks.ts");
    // A git alias is a program git starts with the environment runGit gives it, as git's hooks are.
    const script = [
      `const e = await import(${JSON.stringify(engine)});`,
      `const c = await import(${JSON.stringify(checks)});`,
      `const child = e.runGit(process.cwd(), ["-c", "alias.addon=!printenv CODE_GRAPH_ADDON || echo none", "addon"]);`,
      `console.log(JSON.stringify({ own: process.env.CODE_GRAPH_ADDON ?? null, git: child.stdout, check: c.checkEnvironment([]).CODE_GRAPH_ADDON ?? null, handedOver: e.withoutHandOverVariables(process.env).CODE_GRAPH_ADDON ?? null }));`,
    ].join(" ");
    const run = (addon: string | undefined) => {
      const env: NodeJS.ProcessEnv = { ...process.env, TMB_CODE_GRAPH_DIR: dir };
      if (addon === undefined) delete env.CODE_GRAPH_ADDON;
      else env.CODE_GRAPH_ADDON = addon;
      const result = spawnSync(process.execPath, ["-e", script], { cwd: dir, env, encoding: "utf8", timeout: 30_000 });
      expect(result.stderr).toBe("");
      return JSON.parse(result.stdout) as { own: string | null; git: string; check: string | null; handedOver: string | null };
    };
    const set = run(undefined);
    expect(path.dirname(set.own!)).toBe(dir);
    expect([set.git, set.check, set.handedOver]).toEqual(["none", null, null]);
    const own = path.join(dir, readdirSync(dir).find((file) => file.endsWith(".node"))!);
    expect(run(own)).toEqual({ own, git: own, check: own, handedOver: own });
  });
});

describe("the version range", () => {
  test("a copy outside the range is refused before its import, naming both versions and the range", async () => {
    const dir = fakeCopy(path.join(scratch, "old"), { version: "0.1.0-dev.15.gh40", mainThrows: true });
    process.env.TMB_CODE_GRAPH_DIR = dir;
    const loaded = await loadCodeGraph();
    expect(loaded).toMatchObject({ ok: false, code: "CODE_GRAPH_OUT_OF_RANGE" });
    const message = loaded.ok ? "" : loaded.message;
    expect(message).toContain("0.1.0-dev.15.gh40");
    expect(message).toContain(tmbVersion);
    expect(message).toContain(CODE_GRAPH_RANGE);
    expect(message).toContain("update` to install a code-graph in range");
    expect(process.env.CODE_GRAPH_ADDON).toBeUndefined();
  });

  test("a newer major is refused, and the range's lowest version and a later prerelease load", async () => {
    process.env.TMB_CODE_GRAPH_DIR = fakeCopy(path.join(scratch, "next"), { version: "0.2.0", mainThrows: true });
    expect(await loadCodeGraph()).toMatchObject({ ok: false, code: "CODE_GRAPH_OUT_OF_RANGE" });
    process.env.TMB_CODE_GRAPH_DIR = fakeCopy(path.join(scratch, "later"), { version: "0.1.0-dev.18.gh51" });
    expect(await loadCodeGraph()).toMatchObject({ ok: true });
  });

  test("a copy whose package.json names no version is refused", async () => {
    const dir = fakeCopy(path.join(scratch, "unversioned"), { mainThrows: true });
    writeFileSync(path.join(dir, "package.json"), "{}");
    process.env.TMB_CODE_GRAPH_DIR = dir;
    expect(await loadCodeGraph()).toMatchObject({ ok: false, code: "CODE_GRAPH_OUT_OF_RANGE", message: expect.stringContaining("no version") });
  });
});

describe("no usable copy", () => {
  test("with no copy, the code-graph tmb is built with loads", async () => {
    const loaded = await loadCodeGraph();
    if (!loaded.ok) throw new Error(loaded.message);
    expect(loaded.modules.from).toBeNull();
    expect(loaded.modules.main).toBe(builtIn);
  });

  test("with no copy and no fallback, the reason names tmb update", async () => {
    const loaded = await loadCodeGraph({ fallback: null });
    expect(loaded).toMatchObject({ ok: false, code: "CODE_GRAPH_NOT_INSTALLED" });
    expect(loaded.ok ? "" : loaded.message).toMatch(/holds no copy .*run `tmb[\w-]* update` to reinstall code-graph$/);
  });

  test("a TMB_CODE_GRAPH_DIR naming no copy wins over the fallback, and the reason names the variable", async () => {
    process.env.TMB_CODE_GRAPH_DIR = path.join(scratch, "nothing-here");
    const loaded = await loadCodeGraph();
    expect(loaded).toMatchObject({ ok: false, code: "CODE_GRAPH_NOT_INSTALLED" });
    expect(loaded.ok ? "" : loaded.message).toContain("point TMB_CODE_GRAPH_DIR at a code-graph copy, or unset it");
  });

  test("a copy with no addon is refused before its import, as CODE_GRAPH_ADDON_MISSING", async () => {
    process.env.TMB_CODE_GRAPH_DIR = fakeCopy(path.join(scratch, "no-addon"), { addon: false, mainThrows: true });
    const loaded = await loadCodeGraph();
    expect(loaded).toMatchObject({ ok: false, code: "CODE_GRAPH_ADDON_MISSING", message: expect.stringContaining("update` to reinstall code-graph") });
  });

  test("a copy holding only another target's addon is refused before its import, naming this machine's addon", async () => {
    const dir = fakeCopy(path.join(scratch, "foreign-addon"), { addon: false, mainThrows: true });
    const foreign = process.platform === "linux" ? codeGraphAddonFile("linux", process.arch, () => ADDON_FILE.endsWith("-gnu.node")) : "code-graph.linux-x64-musl.node";
    writeFileSync(path.join(dir, foreign), "");
    process.env.TMB_CODE_GRAPH_DIR = dir;
    const loaded = await loadCodeGraph();
    expect(loaded).toMatchObject({ ok: false, code: "CODE_GRAPH_ADDON_MISSING", message: expect.stringContaining(`holds no ${ADDON_FILE} for this machine`) });
  });

  test("an AddonMissingError thrown as the copy loads is the reason, with the fix", async () => {
    process.env.TMB_CODE_GRAPH_DIR = fakeCopy(path.join(scratch, "addon-fails"), { mcpThrows: { code: "CODE_GRAPH_ADDON_MISSING", message: "the addon did not load" } });
    const loaded = await loadCodeGraph();
    expect(loaded).toMatchObject({ ok: false, code: "CODE_GRAPH_ADDON_MISSING" });
    expect(loaded.ok ? "" : loaded.message).toMatch(/^the addon did not load; .*update` to reinstall code-graph$/);
  });

  test("any other error as the copy loads is a reason too, never a crash", async () => {
    process.env.TMB_CODE_GRAPH_DIR = fakeCopy(path.join(scratch, "broken"), { mainThrows: true });
    expect(await loadCodeGraph()).toMatchObject({ ok: false, code: "CODE_GRAPH_DID_NOT_LOAD", message: expect.stringContaining("the copy was imported") });
  });
});
