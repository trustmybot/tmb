// tmb as an installed program of the name in TMB_STAND_IN_FILE, run from source: the same entry as src/cli/index.ts, except that it
// takes itself for a compiled file. A hook that lets another program take its place needs the whole process, so no test can call it.
import { CommandLine, CommandTable } from "../../src/cli/dispatch/index.ts";
import { Runtime } from "../../src/cli/program/index.ts";

const execPath = process.env.TMB_STAND_IN_FILE!;
delete process.env.TMB_STAND_IN_FILE;
// What a compiled tmb reads of its own file.
process.env.TMB_UPDATE_FILE = execPath;
const runtime = new Runtime({
  env: process.env,
  stdin: process.stdin,
  get stdout() {
    return process.stdout;
  },
  get stderr() {
    return process.stderr;
  },
  execPath,
  pid: process.pid,
  ppid: process.ppid,
  platform: process.platform,
  cwd: () => process.cwd(),
  main: "/$bunfs/root/tmb",
  readStdin: () => Bun.stdin.text(),
  once: (signal, listener) => void process.once(signal, listener),
  exit: (code) => process.exit(code),
});
process.exitCode = await new CommandLine(runtime, new CommandTable(runtime)).run(process.argv.slice(2));
