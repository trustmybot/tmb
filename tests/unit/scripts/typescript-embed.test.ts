// The build embeds the platform package's TypeScript process script and its wasm files as a virtual module.
import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { typescriptModuleSource } from "../../../scripts/typescript-script-plugin.ts";

setDefaultTimeout(30_000);

test("the module imports the script and each wasm file as embedded files, keyed by their names", () => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-embed-")));
  try {
    for (const file of ["typescript-process.js", "sql-tables-abc.wasm", "code-graph.linux-x64-gnu.node", "package.json"]) writeFileSync(path.join(dir, file), "");
    const source = typescriptModuleSource(dir);
    expect(source).toContain(`with { type: "file" }`);
    expect(source).toContain(`"typescript-process.js"`);
    expect(source).toContain(`"sql-tables-abc.wasm"`);
    expect(source).not.toContain(".node");
    expect(source).not.toContain("package.json");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a package folder with no script is refused, naming the fix", () => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-embed-")));
  try {
    mkdirSync(path.join(dir, "x"));
    expect(() => typescriptModuleSource(dir)).toThrow(/bun install/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
