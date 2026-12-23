// Embeds the `code-graph` command in a compiled tmb: a Bun plugin that replaces
// src/cli/code-graph-command/embedded-files.ts, which holds none, with a module that embeds the platform
// package's binary, compressed, and the files it reads beside itself. Those are the files
// typescript-script-plugin.ts embeds, from the same paths, so Bun keeps one copy of each.
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { thisMachine } from "./typescript-script-plugin.ts";

const root = path.resolve(import.meta.dir, "..");

/** The module the plugin replaces. */
const FILES_MODULE = path.join(root, "src", "cli", "code-graph-command", "embedded-files.ts");

/** Names, in an import, the compressed copy of the file whose path follows. */
const GZIP = "tmb-gzip:";

/** The source of the module that embeds the command in `packageFolder`: each file by its name and size on disk, the binary last. */
export function codeGraphModuleSource(packageFolder: string, version: string): string {
  const names = readdirSync(packageFolder);
  const binary = names.find((name) => name === "code-graph" || name === "code-graph.exe");
  const beside = names.filter((name) => name === "typescript-process.js" || name.endsWith(".wasm"));
  if (!binary || !beside.includes("typescript-process.js")) throw new Error(`${packageFolder} holds no code-graph command to embed; install code-graph's platform package (bun install)`);
  const files = [...beside, binary].map((name) => ({ name, file: path.join(packageFolder, name), gzip: name === binary }));
  const imports = files.map(({ file, gzip }, index) => `import file${index} from ${JSON.stringify(gzip ? GZIP + file : file)} with { type: "file" };`);
  const entries = files.map(({ name, file, gzip }, index) => `{ name: ${JSON.stringify(name)}, size: ${statSync(file).size}, source: file${index}, gzip: ${gzip} }`);
  return `${imports.join("\n")}\nexport default { version: ${JSON.stringify(version)}, files: [${entries.join(", ")}] };\n`;
}

/** A Bun plugin that replaces FILES_MODULE with the embedded command of the code-graph platform package `platform` names (this machine's when omitted). */
export function codeGraphCommandPlugin(platform: string = thisMachine()): Bun.BunPlugin {
  return {
    name: "tmb-code-graph-command",
    setup(build) {
      build.onLoad({ filter: /embedded-files\.ts$/ }, (args) => {
        if (path.resolve(args.path) !== FILES_MODULE) return undefined;
        const packageFolder = path.dirname(Bun.resolveSync(`@trustmybot/code-graph-${platform}/package.json`, root));
        const { version } = JSON.parse(readFileSync(path.join(packageFolder, "..", "code-graph", "package.json"), "utf8")) as { version: string };
        return { contents: codeGraphModuleSource(packageFolder, version), loader: "js" };
      });
      build.onResolve({ filter: /^tmb-gzip:/ }, (args) => ({ path: args.path.slice(GZIP.length), namespace: "tmb-gzip" }));
      build.onLoad({ filter: /.*/, namespace: "tmb-gzip" }, (args) => ({ contents: gzipSync(readFileSync(args.path), { level: 9 }), loader: "file" }));
    },
  };
}
