// The build embeds the platform package's `code-graph` command, compressed, and the files it reads beside itself.
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { compileOptions } from "../../../scripts/build.ts";
import { codeGraphModuleSource } from "../../../scripts/code-graph-command-plugin.ts";

setDefaultTimeout(30_000);

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "tmb-embed-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

test.each(["code-graph", "code-graph.exe"])("the module names each file %s needs with its size, the binary compressed and last", (binary) => {
  for (const name of [binary, "typescript-process.js", "sql-tables-abc.wasm", "code-graph.linux-x64-gnu.node", "package.json"]) writeFileSync(path.join(dir, name), name);
  const source = codeGraphModuleSource(dir, "1.2.3");
  expect(source).toContain(`version: "1.2.3"`);
  expect(source).toContain(JSON.stringify(`tmb-gzip:${path.join(dir, binary)}`));
  const files = [...source.matchAll(/name: "([^"]+)", size: (\d+), source: file\d, gzip: (\w+)/g)].map((match) => match.slice(1));
  expect(files.slice(0, 2).sort()).toEqual([["sql-tables-abc.wasm", "19", "false"], ["typescript-process.js", "21", "false"]]);
  expect(files.slice(2)).toEqual([[binary, String(binary.length), "true"]]);
});

test("a package folder with no binary is refused, naming the fix", () => {
  writeFileSync(path.join(dir, "typescript-process.js"), "");
  expect(() => codeGraphModuleSource(dir, "1.2.3")).toThrow(/bun install/);
});

test("every compiled tmb embeds the command", () => {
  for (const target of [undefined, "windows-x64"]) {
    expect((compileOptions({ outfile: "/out/tmb", gitSha: "x", target }).plugins ?? []).map((plugin) => plugin.name)).toContain("tmb-code-graph-command");
  }
});
