// A stand-in tmb of the version in argv[2], for front-replacement.test.ts: tmb's own `mcp` command
// from this source, whose engine is stall-engine.ts. It lets two builds of one source run as two
// programs. STALL_ENGINE_PROTOCOL is the protocol version its engine offers besides `initialize`.
// With SESSION_REAL_ENGINE its engine is tmb's own. An engine appends its process id to the file
// SESSION_ENGINES names as it starts, before it loads anything more; a look for an update appends its version to SESSION_LOOKS.
// Only what runs tmb's `mcp` loads tmb's source, which takes most of a start's time.
import { appendFileSync } from "node:fs";
import path from "node:path";
import type { ProcessPorts } from "../../../../src/cli/program/runtime.ts";

const [, , version, ...args] = process.argv;
if (version === undefined) throw new Error("usage: session-program.ts <version> [arguments of tmb]");

const isEngine = args.includes("--engine");
if (isEngine && process.env.SESSION_ENGINES) appendFileSync(process.env.SESSION_ENGINES, `${process.pid}\n`);

if (args[0] === "look-for-update") appendFileSync(process.env.SESSION_LOOKS!, `${version}\n`);
else if (args.includes("--version")) console.log(`tmb ${version}`);
else if (isEngine && !process.env.SESSION_REAL_ENGINE) {
  process.argv = [process.execPath, "stall-engine.ts", version, ...(process.env.STALL_ENGINE_PROTOCOL ? [process.env.STALL_ENGINE_PROTOCOL] : [])];
  await import(path.join(import.meta.dir, "stall-engine.ts"));
} else {
  const { McpCommand } = await import("../../../../src/cli/commands/mcp.ts");
  const { Runtime } = await import("../../../../src/cli/program/runtime.ts");
  class StandIn extends Runtime {
    override readonly version = version!;
    override updaterOptions() {
      return { ...super.updaterOptions(), version: version! };
    }
    override ownCommand() {
      return [process.execPath, import.meta.path, version!];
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
  try {
    process.exitCode = await new McpCommand(new StandIn(ports)).run(args.slice(1));
  } catch (error) {
    // As src/cli/index.ts ends a failed command.
    process.stderr.write(`tmb: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
