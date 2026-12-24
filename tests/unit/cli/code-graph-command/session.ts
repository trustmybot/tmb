// A stand-in for `tmb mcp` of an installed tmb, for session-start-code-graph.test.ts: the real command for the
// project in argv[2].
import { McpCommand } from "../../../../src/cli/commands/mcp.ts";
import { type ProcessPorts, Runtime } from "../../../../src/cli/program/index.ts";

const [project] = process.argv.slice(2);
if (project === undefined) throw new Error("usage: session.ts <project folder>");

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
// No language tool is looked for or installed.
const command = new McpCommand(new Runtime(ports), { startDelayMs: 60_000 });
process.exitCode = await command.run(["--host", "test", "--project", project]);
