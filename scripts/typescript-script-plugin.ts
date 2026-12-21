// Embeds the TypeScript compiler's process script in a compiled tmb: a Bun plugin that replaces
// src/engine/graph/typescript-files.ts, which holds no files, with a module that embeds the platform
// package's script. A build without the plugin still works; its tmb just has no script to extract.
import { readdirSync } from "node:fs";
import path from "node:path";
import { codeGraphAddonFile } from "../src/engine/graph/load.ts";

const root = path.resolve(import.meta.dir, "..");

/** The module the plugin replaces. */
const FILES_MODULE = path.join(root, "src", "engine", "graph", "typescript-files.ts");

/** This machine's code-graph platform package suffix (darwin-arm64, linux-x64-gnu, ...), the addon file's name between `code-graph.` and `.node`. */
function thisMachine(): string {
  return codeGraphAddonFile().slice("code-graph.".length, -".node".length);
}

/**
 * The source of the virtual module that embeds the TypeScript compiler's process script: the platform
 * package's typescript-process.js and the *.wasm files beside it, each a `with { type: "file" }` import,
 * exported by the name it must have on disk when a compiled tmb extracts it.
 */
export function typescriptModuleSource(packageFolder: string): string {
  const names = readdirSync(packageFolder).filter((file) => file === "typescript-process.js" || file.endsWith(".wasm"));
  if (!names.includes("typescript-process.js")) throw new Error(`${packageFolder} holds no typescript-process.js to embed; install code-graph's platform package (bun install)`);
  const imports = names.map((name, index) => `import file${index} from ${JSON.stringify(path.join(packageFolder, name))} with { type: "file" };`);
  return `${imports.join("\n")}\nexport default { ${names.map((name, index) => `${JSON.stringify(name)}: file${index}`).join(", ")} };\n`;
}

/** A Bun plugin that replaces FILES_MODULE with the embedded script of the code-graph platform package `platform` names (this machine's when omitted). */
export function typescriptScriptPlugin(platform: string = thisMachine()): Bun.BunPlugin {
  return {
    name: "tmb-code-graph-typescript",
    setup(build) {
      build.onLoad({ filter: /typescript-files\.ts$/ }, (args) => {
        if (path.resolve(args.path) !== FILES_MODULE) return undefined;
        return {
          contents: typescriptModuleSource(path.dirname(Bun.resolveSync(`@trustmybot/code-graph-${platform}/package.json`, root))),
          loader: "js",
        };
      });
    },
  };
}
