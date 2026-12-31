// What a compiled tmb does when it starts without a code-graph it can load, as after the first update from
// a build that carried one, or an install by a package manager: a call that needs it brings it and
// runs again; the others run as they are.
import { spawn } from "node:child_process";
import { codeGraphInUse, forgetLoadFailure, HANDED_OVER_VARIABLE, runningName, version, withoutHandOverVariables, withoutKeys } from "../../engine/index.ts";
import { isCompiledEntry, startPlacing, startPlacingAlone, Updater, updaterOptions } from "../updates/index.ts";
import { flawOf, isBringing, recentFailure } from "./bring.ts";

/** Marks the call tmb runs again, so it is run again once only. */
const RUN_AGAIN_VARIABLE = "TMB_RUN_AGAIN";

/** The words that name a call that never reads the graph; `update`, `code-graph`, `place-code-graph` and `look-for-update` bring one themselves. */
const RUNS_WITHOUT_CODE_GRAPH: ReadonlySet<string> = new Set(["graph", "update", "code-graph", "botob", "complete-botob-enrollment", "place-code-graph", "look-for-update", "uninstall", "help", "--help", "-h", "version", "--version", "-v"]);

/** Whether this is a call run again; takes the mark away, so no program tmb starts has it. */
export function takeRunAgainMark(): boolean {
  const marked = process.env[RUN_AGAIN_VARIABLE] === "1";
  delete process.env[RUN_AGAIN_VARIABLE];
  return marked;
}

function needsCodeGraph(argv: readonly string[]): boolean {
  const [command, ...args] = argv;
  if (command === undefined || RUNS_WITHOUT_CODE_GRAPH.has(command)) return false;
  if (command !== "mcp" || args.includes("--engine")) return true;
  // An older build's front asks these two, and a session's front serves no tool itself: its engine does.
  if (args[0] === "--schema-version" || args[0] === "--takes-over") return false;
  return !new Updater(updaterOptions(version, isCompiledEntry(Bun.main))).tracksSessions;
}

/**
 * Answers the call `argv` of a tmb whose code-graph did not load, for the reason `failure`; resolves to
 * the exit code, or null for a call that runs without it. It reads nothing of stdin and writes nothing
 * to stdout, which are the call's own. A hook never blocks its host: it exits 0, as for any failure of its own.
 */
export async function answerWithoutCodeGraph(argv: readonly string[], failure: Error, ranAgain: boolean): Promise<number | null> {
  const program = runningName();
  const say = (text: string) => void process.stderr.write(withoutKeys(`${program}: ${text}\n`));
  const failedExit = argv[0] === "hook" ? 0 : 1;
  const compiled = isCompiledEntry(Bun.main);
  if (compiled && argv[0] === "--version" && process.env[HANDED_OVER_VARIABLE] === "1") {
    // A session's front that hears a version moves to this build at once, and gives the move up for good when it fails.
    startBringing();
    say(`not ready for a session yet: it has no code-graph it can use (${failure.message})`);
    return 1;
  }
  if (!needsCodeGraph(argv)) return null;
  if (!compiled || ranAgain) {
    say(`code-graph did not load: ${failure.message.replace(/\.$/, "")}. If the disk is full, free some space; then run \`${program} update\`.`);
    return failedExit;
  }
  const problem = await bring(argv[0] !== "hook" ? say : () => {}, argv[0] === "doctor" && argv.includes("--fix"));
  if (problem === null) return runAgain(argv);
  say(`code-graph, which it needs, could not be installed: ${problem.replace(/\.$/, "")}. Run \`${program} update\` to try again.`);
  return failedExit;
}

/** This program as an install, also in a call another build's front marked as handed over. */
const ownInstall = () => updaterOptions(version, true, withoutHandOverVariables(process.env));

/** Starts bringing a code-graph in the background, unless that is under way or failed within the last minute. */
function startBringing(): void {
  const install = ownInstall();
  if (!isBringing(install) && recentFailure(install) === null) startPlacingAlone(process.execPath, process.env, { newest: false });
}

/** Brings a code-graph, in a process that ends its download also when this one is ended meanwhile; resolves to why there is still none to use, or null. With `anew`, also right after a try that failed. */
async function bring(say: (text: string) => void, anew: boolean): Promise<string | null> {
  const install = ownInstall();
  const failure = anew ? null : recentFailure(install);
  if (failure !== null) return failure;
  say("bringing code-graph, which it needs, first");
  const problem = await new Promise<string | null>((resolve) => startPlacing(process.execPath, process.env, resolve, { waits: true }));
  forgetLoadFailure();
  // A link that cannot be written leaves tmb with a code-graph all the same.
  const flaw = flawOf(install, codeGraphInUse(install.stateDir), process.platform);
  return flaw === null ? null : (problem ?? flaw.detail);
}

/** Runs this call again, with the stdin, stdout and stderr it was given; resolves to its exit code. */
async function runAgain(argv: readonly string[]): Promise<number> {
  const env = { ...process.env, [RUN_AGAIN_VARIABLE]: "1" };
  if (process.platform !== "win32" && typeof process.execve === "function") {
    try {
      // In this very process, so whoever started it can still end it.
      process.execve(process.execPath, [process.execPath, ...argv], env as Record<string, string>);
    } catch {
      // As a child, then.
    }
  }
  const child = spawn(process.execPath, argv, { stdio: "inherit", env });
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) process.on(signal, () => child.kill(signal));
  return new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code) => resolve(code ?? 1));
  });
}
