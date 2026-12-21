// A compiled tmb extracts the TypeScript compiler's process script and points CODE_GRAPH_TYPESCRIPT_SCRIPT
// at it before code-graph is imported; an already-set value wins; a source run does nothing. No download:
// the "embedded" files are scratch files and "compiled" is a seam.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { loadCodeGraph } from "../../../../src/engine/graph/load.ts";
import { CODE_GRAPH_TYPESCRIPT_SCRIPT_ENV, provideTypescriptScript } from "../../../../src/engine/graph/typescript-script.ts";
import { withoutHandOverVariables } from "../../../../src/engine/platform/index.ts";

setDefaultTimeout(30_000);

let scratch: string;
let embedded: Record<string, string>;
beforeEach(() => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-ts-script-")));
  mkdirSync(path.join(scratch, "bunfs"));
  writeFileSync(path.join(scratch, "bunfs", "a1.js"), "// the script\n");
  writeFileSync(path.join(scratch, "bunfs", "b2.wasm"), "wasm");
  embedded = { "typescript-process.js": path.join(scratch, "bunfs", "a1.js"), "sql-tables-x.wasm": path.join(scratch, "bunfs", "b2.wasm") };
});
afterEach(() => rmSync(scratch, { recursive: true, force: true }));

const options = (env: NodeJS.ProcessEnv, extra: Parameters<typeof provideTypescriptScript>[0] = {}) => ({ env, compiled: true, embedded: async () => embedded, dir: path.join(scratch, "out"), ...extra });

describe("provideTypescriptScript", () => {
  test("compiled, it extracts the script and the files beside it under their own names and sets the variable", async () => {
    const env: NodeJS.ProcessEnv = {};
    const script = await provideTypescriptScript(options(env));
    expect(script).toBe(path.join(scratch, "out", "typescript-process.js"));
    expect(env[CODE_GRAPH_TYPESCRIPT_SCRIPT_ENV]).toBe(script as string);
    expect(readFileSync(script as string, "utf8")).toBe("// the script\n");
    expect(readFileSync(path.join(scratch, "out", "sql-tables-x.wasm"), "utf8")).toBe("wasm");
  });

  test("a value already set wins: nothing is extracted and the value stays", async () => {
    const env: NodeJS.ProcessEnv = { [CODE_GRAPH_TYPESCRIPT_SCRIPT_ENV]: "/somewhere/else.js" };
    expect(await provideTypescriptScript(options(env))).toBeNull();
    expect(env[CODE_GRAPH_TYPESCRIPT_SCRIPT_ENV]).toBe("/somewhere/else.js");
    expect(existsSync(path.join(scratch, "out"))).toBe(false);
  });

  test("not compiled, it does nothing, as a checkout finds the script in node_modules", async () => {
    const env: NodeJS.ProcessEnv = {};
    expect(await provideTypescriptScript(options(env, { compiled: false }))).toBeNull();
    expect(env[CODE_GRAPH_TYPESCRIPT_SCRIPT_ENV]).toBeUndefined();
    expect(existsSync(path.join(scratch, "out"))).toBe(false);
  });

  test("a second run reuses the extracted files and replaces one of another size", async () => {
    const env: NodeJS.ProcessEnv = {};
    await provideTypescriptScript(options(env));
    const script = path.join(scratch, "out", "typescript-process.js");
    writeFileSync(script, "x");
    delete env[CODE_GRAPH_TYPESCRIPT_SCRIPT_ENV];
    await provideTypescriptScript(options(env));
    expect(readFileSync(script, "utf8")).toBe("// the script\n");
  });

  test("a script changed to another one of the same size, under the same version, is replaced", async () => {
    const env: NodeJS.ProcessEnv = {};
    await provideTypescriptScript(options(env));
    const script = path.join(scratch, "out", "typescript-process.js");
    writeFileSync(script, "// the scripT\n");
    delete env[CODE_GRAPH_TYPESCRIPT_SCRIPT_ENV];
    await provideTypescriptScript(options(env));
    expect(readFileSync(script, "utf8")).toBe("// the script\n");
  });

  test("with no script among the embedded files, or none embedded at all, it sets nothing and does not throw", async () => {
    const env: NodeJS.ProcessEnv = {};
    expect(await provideTypescriptScript(options(env, { embedded: async () => ({ "sql-tables-x.wasm": embedded["sql-tables-x.wasm"] as string }) }))).toBeNull();
    expect(await provideTypescriptScript(options(env, { embedded: async () => Promise.reject(new Error("not a compiled build")) }))).toBeNull();
    expect(env[CODE_GRAPH_TYPESCRIPT_SCRIPT_ENV]).toBeUndefined();
  });

  test("the value is kept from the programs tmb starts", async () => {
    const env: NodeJS.ProcessEnv = {};
    const script = (await provideTypescriptScript(options(env))) as string;
    expect(withoutHandOverVariables({ [CODE_GRAPH_TYPESCRIPT_SCRIPT_ENV]: script, KEEP: "1" })).toEqual({ KEEP: "1" });
    expect(withoutHandOverVariables({ [CODE_GRAPH_TYPESCRIPT_SCRIPT_ENV]: "/theirs.js" })).toEqual({ [CODE_GRAPH_TYPESCRIPT_SCRIPT_ENV]: "/theirs.js" });
  });
});

describe("loadCodeGraph with the built-in code-graph", () => {
  const fallback = async () => ({}) as never;

  test("compiled, it provides the script before the fallback is imported", async () => {
    const env: NodeJS.ProcessEnv = { TMB_STATE_DIR: path.join(scratch, "state") };
    let seen: string | undefined;
    const loaded = await loadCodeGraph({
      env,
      typescriptScript: { compiled: true, embedded: async () => embedded, dir: path.join(scratch, "out") },
      fallback: async () => {
        seen = env[CODE_GRAPH_TYPESCRIPT_SCRIPT_ENV];
        return fallback();
      },
    });
    expect(loaded.ok).toBe(true);
    expect(seen).toBe(path.join(scratch, "out", "typescript-process.js"));
  });

  test("an already-set value wins over the extracted script", async () => {
    const env: NodeJS.ProcessEnv = { TMB_STATE_DIR: path.join(scratch, "state"), [CODE_GRAPH_TYPESCRIPT_SCRIPT_ENV]: "/mine.js" };
    await loadCodeGraph({ env, fallback, typescriptScript: { compiled: true, embedded: async () => embedded, dir: path.join(scratch, "out") } });
    expect(env[CODE_GRAPH_TYPESCRIPT_SCRIPT_ENV]).toBe("/mine.js");
  });
});
