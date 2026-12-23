#!/usr/bin/env bun
// tmb's entry: builds the running tmb from this process, and runs the call by the command table.
import { codeGraphLoadFailure, keepLastError, runningName } from "../engine/index.ts";
import { CommandLine, CommandTable } from "./dispatch/index.ts";
import { type ProcessPorts, Runtime } from "./program/index.ts";

/** The command a failure came from, for a report: its name and, when it is a plain word, its action; never its values. */
function failedCommand(argv: readonly string[]): string {
  const [command, action] = argv;
  return [command, action !== undefined && /^[a-z][a-z-]*$/.test(action) ? action : undefined].filter((word) => word !== undefined).join(" ");
}

/** The words that name a call that never reads the graph, so it runs when code-graph did not load: it is how a broken install gets mended. */
const RUNS_WITHOUT_CODE_GRAPH: ReadonlySet<string> = new Set(["graph", "index", "update", "place-code-graph", "uninstall", "help", "--help", "-h", "version", "--version", "-v"]);

/**
 * The one report of a code-graph that did not load, for a call that needs it; null when it loaded or
 * the call does not. A hook never blocks its host: it exits 0 with the note, as for any failure of its own.
 */
function codeGraphFailureReport(argv: readonly string[]): { message: string; exitCode: number } | null {
  const [command] = argv;
  if (codeGraphLoadFailure === null || command === undefined || RUNS_WITHOUT_CODE_GRAPH.has(command)) return null;
  const program = runningName();
  const message = `${program}: code-graph did not load: ${codeGraphLoadFailure.message}. If the disk is full, free some space; then run \`${program} update\` to reinstall ${program}.\n`;
  return { message, exitCode: command === "hook" ? 0 : 1 };
}

const ports: ProcessPorts = {
  env: process.env,
  stdin: process.stdin,
  stdout: process.stdout,
  stderr: process.stderr,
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
const argv = process.argv.slice(2);

const report = codeGraphFailureReport(argv);
try {
  if (report !== null) {
    process.stderr.write(report.message);
    process.exitCode = report.exitCode;
  } else process.exitCode = await new CommandLine(runtime, new CommandTable(runtime)).run(argv);
} catch (error) {
  process.stderr.write(`tmb: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
  // Kept for `tmb feedback`, which may put it in a report the Human reads first.
  try {
    keepLastError(runtime.updaterOptions().stateDir, {
      at: new Date().toISOString(),
      command: failedCommand(argv),
      message: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? (error.stack ?? null) : null,
    });
  } catch {
    // The error above is what matters.
  }
}
