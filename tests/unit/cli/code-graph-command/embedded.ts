// What a tmb built with some version of code-graph carries, for the tests of the command it installs:
// a script that names its version stands for the binary.
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { gzipSync } from "node:zlib";
import type { CodeGraphPorts } from "../../../../src/cli/code-graph-command/index.ts";

/** The files of code-graph `version` for `platform`, kept under `root`. */
export function embeddedCodeGraph(root: string, version: string, platform: NodeJS.Platform = "linux"): NonNullable<CodeGraphPorts["embedded"]> {
  const binary = platform === "win32" ? "code-graph.exe" : "code-graph";
  const sources = path.join(root, "embedded", platform, version);
  mkdirSync(sources, { recursive: true });
  const text = `#!/bin/sh\necho ${version} "$@"\n`;
  writeFileSync(path.join(sources, "script.js"), "script");
  writeFileSync(path.join(sources, "binary.gz"), gzipSync(text));
  return {
    version,
    files: [
      { name: "typescript-process.js", size: 6, source: path.join(sources, "script.js"), gzip: false },
      { name: binary, size: text.length, source: path.join(sources, "binary.gz"), gzip: true },
    ],
  };
}
