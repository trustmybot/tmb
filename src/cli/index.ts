#!/usr/bin/env bun
// tmb's entry: builds the running tmb from this process, and runs the call by the command table.
import { cleanMessageOf, codeGraphLoadFailure, keepLastError, messageOf, stackOf } from "../engine/index.ts";
import { HOST_ADAPTERS, takeApiKeys } from "../adapters/index.ts";
import { answerWithoutCodeGraph, takeRunAgainMark } from "./code-graph-command/index.ts";
import { CommandLine, CommandTable } from "./dispatch/index.ts";
import { type ProcessPorts, Runtime } from "./program/index.ts";

/** The command a failure came from, for a report: its name and, when it is a plain word, its action; never its values. */
function failedCommand(argv: readonly string[]): string {
  const [command, action] = argv;
  return [command, action !== undefined && /^[a-z][a-z-]*$/.test(action) ? action : undefined].filter((word) => word !== undefined).join(" ");
}

const argv = process.argv.slice(2);
const ranAgain = takeRunAgainMark();
if (codeGraphLoadFailure !== null) {
  // Before anything touches stdin: a call that runs again reads it from the start.
  const exitCode = await answerWithoutCodeGraph(argv, codeGraphLoadFailure, ranAgain).catch((error: unknown) => {
    process.stderr.write(`tmb: ${cleanMessageOf(error)}\n`);
    return 1;
  });
  if (exitCode !== null) process.exit(exitCode);
}

// After a call that runs again, which reads them itself, and before anything else can start a program.
const apiKeys = takeApiKeys(process.env, HOST_ADAPTERS);
const ports: ProcessPorts = {
  env: process.env,
  apiKeys,
  stdin: process.stdin,
  // Read only to write: Bun makes a pipe or socket non-blocking at the first use, also for a program that later takes this process's place.
  get stdout() {
    return process.stdout;
  },
  get stderr() {
    return process.stderr;
  },
  execPath: process.execPath,
  pid: process.pid,
  ppid: process.ppid,
  platform: process.platform,
  cwd: () => process.cwd(),
  main: Bun.main,
  readStdin: () => Bun.stdin.text(),
  once: (signal, listener) => void process.once(signal, listener),
  exit: (code) => process.exit(code),
};
const runtime = new Runtime(ports);

try {
  process.exitCode = await new CommandLine(runtime, new CommandTable(runtime)).run(argv);
} catch (error) {
  process.stderr.write(`tmb: ${cleanMessageOf(error)}\n`);
  process.exitCode = 1;
  // Kept for `tmb feedback`, which may put it in a report the Human reads first.
  try {
    keepLastError(runtime.updaterOptions().stateDir, {
      at: new Date().toISOString(),
      command: failedCommand(argv),
      message: messageOf(error),
      stack: stackOf(error),
    });
  } catch {
    // The error above is what matters.
  }
}
