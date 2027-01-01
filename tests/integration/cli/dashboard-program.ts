// A stand-in tmb of the version in argv[2], for dashboard-update.test.ts: tmb's own `dashboard` command
// from this source, so that two builds of one source run as two programs. A code graph build, which a
// dashboard starts with this file and no version, ends once the file STAND_IN_BUILD_ENDS names exists.
// STAND_IN_LOOK_MS and STAND_IN_READY_MS are how often its dashboard looks at the installed file and how long
// it waits for a build that is not ready.
import { existsSync } from "node:fs";
import { DashboardCommand } from "../../../src/cli/commands/dashboard.ts";
import { type ProcessPorts, Runtime } from "../../../src/cli/program/index.ts";
import { SCHEMA_VERSION } from "../../../src/engine/index.ts";

const [, , version, ...args] = process.argv;
if (version === undefined) throw new Error("usage: dashboard-program.ts <version> [arguments of tmb]");

class StandIn extends Runtime {
  override readonly version = version!;
  override updaterOptions() {
    return { ...super.updaterOptions(), version: version! };
  }
}

const ports = {
  env: process.env,
  stdin: process.stdin,
  stdout: process.stdout,
  stderr: process.stderr,
  execPath: process.execPath,
  pid: process.pid,
  ppid: process.ppid,
  platform: process.platform,
  cwd: () => process.cwd(),
  main: import.meta.path,
  readStdin: () => Bun.stdin.text(),
  once: (signal, listener) => void process.once(signal, listener),
  exit: (code) => process.exit(code),
} satisfies ProcessPorts;

if (version === "dashboard") while (!existsSync(process.env.STAND_IN_BUILD_ENDS!)) await Bun.sleep(50);
else if (args[0] === "--version") console.log(`tmb ${version}`);
else if (args[0] === "mcp") console.log(process.env.STAND_IN_SCHEMA ?? SCHEMA_VERSION);
else process.exitCode = await new DashboardCommand(new StandIn(ports), { lookMs: Number(process.env.STAND_IN_LOOK_MS), readyMs: Number(process.env.STAND_IN_READY_MS) }).run(args.slice(1));
