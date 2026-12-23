// A stand-in for `tmb mcp` of an installed tmb, for session-start-code-graph.test.ts: the real command for the
// project in argv[2]. With argv[4] "carries" it carries code-graph 0.2.0, whose files are kept under argv[3].
import { McpCommand } from "../../../../src/cli/commands/mcp.ts";
import { type ProcessPorts, Runtime } from "../../../../src/cli/program/index.ts";
import { embeddedCodeGraph } from "./embedded.ts";

const [project, root, carries] = process.argv.slice(2);
if (project === undefined || root === undefined) throw new Error("usage: session.ts <project folder> <scratch folder> <carries|none>");

const { env, stdin, stdout, stderr, execPath, pid, ppid, platform } = process;
const ports: ProcessPorts = {
  env,
  stdin,
  stdout,
  stderr,
  execPath,
  pid,
  ppid,
  platform,
  cwd: () => project,
  main: Bun.main,
  readStdin: () => Bun.stdin.text(),
  once: (signal, listener) => void process.once(signal, listener),
  exit: (code) => process.exit(code),
};
const embedded = carries === "carries" ? embeddedCodeGraph(root, "0.2.0", platform) : null;
// No language tool is looked for or installed.
const command = new McpCommand(new Runtime(ports), { startDelayMs: 60_000 }, { embedded });
process.exitCode = await command.run(["--host", "test", "--project", project]);
