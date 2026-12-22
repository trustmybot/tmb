// A stand-in for `tmb mcp --engine` in graph-tools-server.test.ts: the real command for the project in
// argv[2], whose build of the code graph, instead of building, says it started (the file argv[3] with
// ".started") and ends only when the file with ".release" appears, then says it ended (".done").
import { existsSync, writeFileSync } from "node:fs";
import { McpCommand } from "../../../src/cli/commands/mcp.ts";
import { type ProcessPorts, Runtime } from "../../../src/cli/program/index.ts";

const [project, marker] = process.argv.slice(2);
if (project === undefined || marker === undefined) throw new Error("usage: graph-tools-engine.ts <project folder> <marker>");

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

const command = new McpCommand(new Runtime(ports), {
  startDelayMs: 0,
  index: async () => {
    writeFileSync(`${marker}.started`, "");
    while (!existsSync(`${marker}.release`)) await Bun.sleep(20);
    writeFileSync(`${marker}.done`, "");
    return {} as never;
  },
});
process.exitCode = await command.run(["--host", "test", "--engine", "--project", project]);
