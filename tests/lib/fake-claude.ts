// The fake Claude Code's `mcp add` and `mcp remove` in local scope, as Claude Code 2.1.353 does them: the entry
// is in the .claude.json of the folder CLAUDE_CONFIG_DIR names, under the main checkout's top folder.
// `add` refuses a name that exists, and `remove` one that does not. FAKE_CLAUDE_FAILS names the
// subcommands that fail instead, as `add,remove`; `add <word>` fails only an add whose words hold <word>.
// It refuses to run without CLAUDE_CONFIG_DIR, so no test reaches the developer's own config.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

type Entry = { type: string; command: string; args: string[]; env: Record<string, string> };
type Config = { projects?: Record<string, { mcpServers?: Record<string, Entry> }> };

function fail(message: string, status = 1): never {
  console.error(message);
  process.exit(status);
}

function projectFolder(): string {
  const found = spawnSync("git", ["rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir", "--show-toplevel"], { encoding: "utf8" });
  if (found.status !== 0) return process.cwd();
  const [gitDir, common, top] = found.stdout.trim().split(/\r?\n/) as [string, string, string];
  if (gitDir === common) return top;
  return path.basename(common) === ".git" ? path.dirname(common) : common;
}

const configDir = process.env.CLAUDE_CONFIG_DIR;
if (!configDir) fail("the fake claude needs CLAUDE_CONFIG_DIR", 9);
const file = path.join(configDir, ".claude.json");
const [group, action, scopeFlag, scope, name, ...rest] = process.argv.slice(2);
if (group !== "mcp" || scopeFlag !== "-s" || scope !== "local" || name === undefined) fail(`the fake claude does not know: ${process.argv.slice(2).join(" ")}`, 9);

const failing = (process.env.FAKE_CLAUDE_FAILS ?? "").split(",").map((each) => /^(\S*)(?: (.*))?$/.exec(each)!.slice(1));
if (failing.some(([failed, word]) => failed === action && (word === undefined || rest.join(" ").includes(word)))) fail(`the fake claude fails mcp ${action}`);

const config: Config = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
const project = ((config.projects ??= {})[projectFolder()] ??= {});
const servers = (project.mcpServers ??= {});

if (action === "add") {
  if (Object.hasOwn(servers, name)) fail(`MCP server ${name} already exists in local config`);
  const dashes = rest.indexOf("--");
  const [command, ...args] = rest.slice(dashes + 1);
  if (dashes === -1 || command === undefined) fail("error: missing required argument 'commandOrUrl'");
  const variables = rest.slice(0, dashes).filter((word) => word !== "-e").map((pair) => [pair.slice(0, pair.indexOf("=")), pair.slice(pair.indexOf("=") + 1)]);
  servers[name] = { type: "stdio", command, args, env: Object.fromEntries(variables) };
} else if (action === "remove") {
  if (!Object.hasOwn(servers, name)) fail(`No MCP server named "${name}" in local scope`);
  delete servers[name];
} else {
  fail(`the fake claude does not know: mcp ${action}`, 9);
}
mkdirSync(configDir, { recursive: true });
writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`);
console.log(`${action === "add" ? "Added" : "Removed"} MCP server ${name}`);
