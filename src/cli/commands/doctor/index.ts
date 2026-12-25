// `tmb doctor`: checks the machine and the project, prints one line per check with its fix, and
// with `--fix` runs non-destructive fixes without asking and asks at most once for the rest
// (trustmybot/tmb#160, trustmybot/tmb#849). Doctor itself only reads.
import { parseArgs } from "node:util";
import { Database } from "bun:sqlite";
import { cleanMessageOf, keepLastError, projectDbPath, projectRootOf, readSettings, runningName, SCHEMA_VERSION, Store, unnamedRepos } from "../../../engine/index.ts";
import { asksHelp, type Command, listed, type Runtime } from "../../program/index.ts";
import { refusedCodeGraphLine } from "./code-graph-command-check.ts";
import { failingUpdatesLine } from "./update-checks.ts";
export { otherCommandLines } from "./code-graph-command-check.ts";
import { MACHINE_CHECKS } from "./machine.ts";
import { projectFindings, runEach, UNFINISHED_CHECK } from "./project.ts";
import { unfinishedCheck } from "./state-checks.ts";
import { type DoctorEnv, type Finding, type Fix, SLOW_CHECKS, type Status } from "./types.ts";

export { type DoctorEnv, type Finding, SLOW_CHECKS } from "./types.ts";
export { lastSynced } from "./state-checks.ts";

export const DOCTOR_USAGE = `  tmb doctor [--json] [--fix]
                            Check this machine and this project: the program and its old
                            builds, its update, the code-graph command, the state folder, the
                            record, the host files,
                            the settings, unfinished work, done tasks' checkouts, the code
                            graph, gh, work that went around tmb, runs with no cost or duration, old
                            prices, tasks with no repo and unwired worktrees. Prints one line per check with its fix, and exits 1
                            when a check failed. Changes nothing. --json prints the same as
                            data. --fix applies non-destructive fixes without asking, then
                            lists any remaining fixes and asks once; with no terminal it
                            changes nothing when a fix needs confirmation`;

/** Every check's findings, the machine's first; `skip` names checks to leave out. */
export function runChecks(env: DoctorEnv, skip: ReadonlySet<string> = new Set()): Finding[] {
  return [...runEach(MACHINE_CHECKS, "machine", env, skip), ...projectFindings(env, skip)];
}

/** 1 when a check failed; a warning alone leaves 0. */
export function exitCode(findings: readonly Finding[]): number {
  return findings.some((finding) => finding.status === "fail") ? 1 : 0;
}

const MARKS: Record<Status, string> = { ok: "✓", warn: "!", fail: "✗" };

/** The findings as the Human reads them: a heading per scope, one line per finding, its details and its fix under it. `fixing` leaves out the advice to run `--fix`, as it is running. */
export function formatFindings(findings: readonly Finding[], program: string = runningName(), { fixing = false }: { fixing?: boolean } = {}): string {
  const lines: string[] = [];
  for (const scope of ["machine", "project"] as const) {
    const ofScope = findings.filter((finding) => finding.scope === scope);
    if (ofScope.length === 0) continue;
    if (lines.length > 0) lines.push("");
    lines.push(scope === "machine" ? "This machine" : "This project");
    for (const finding of ofScope) {
      lines.push(`  ${MARKS[finding.status]} ${finding.check}: ${finding.summary}`);
      for (const detail of finding.details ?? []) lines.push(`      ${detail}`);
      if (finding.fix !== undefined && finding.status !== "ok") lines.push(`      fix: ${finding.fix.say}`);
    }
  }
  const warnings = findings.filter((finding) => finding.status === "warn").length;
  const failures = findings.filter((finding) => finding.status === "fail").length;
  const advise = !fixing && findings.some((finding) => finding.fix?.apply !== undefined && finding.status !== "ok");
  lines.push("");
  lines.push(
    warnings + failures === 0
      ? "Everything is fine."
      : `${count(failures, "failure")} and ${count(warnings, "warning")}.${advise ? ` Run \`${program} doctor --fix\` to apply the fixes it can do.` : ""}`,
  );
  return lines.join("\n");
}

function count(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? "" : "s"}`;
}

/** The findings as data: everything but the fix's function. */
export function findingsJson(findings: readonly Finding[]): string {
  return JSON.stringify(
    findings.map(({ fix, ...rest }) => ({ ...rest, ...(fix === undefined ? {} : { fix: fix.say, fixable: fix.apply !== undefined }) })),
    null,
    2,
  );
}

export type Ask = (prompt: string) => Promise<string | null>;

async function runFix(fix: Fix, out: (text: string) => void): Promise<boolean> {
  try {
    out(`  ${await fix.apply!()}`);
    return true;
  } catch (error) {
    out(`  The fix failed: ${cleanMessageOf(error)}`);
    return false;
  }
}

function fixDescription(finding: Finding, fix: Fix): string {
  return fix.ask !== undefined ? fix.ask.replace(/\?$/, "") : `${finding.check}: ${fix.say}`;
}

/**
 * Applies non-destructive fixes (`confirm: false`) without asking, then asks at most once for the
 * remaining fixes, listing them first when two or more remain. Returns how many it did.
 */
export async function applyFixes(findings: readonly Finding[], ask: Ask | null, out: (text: string) => void): Promise<number> {
  const actionable = findings.filter((finding): finding is Finding & { fix: Fix } => finding.status !== "ok" && finding.fix?.apply !== undefined);
  let done = 0;
  for (const { fix } of actionable.filter((finding) => finding.fix.confirm === false)) {
    if (await runFix(fix, out)) done++;
  }
  const toAsk = actionable.filter((finding) => finding.fix.confirm !== false);
  if (toAsk.length === 0) return done;
  let prompt: string;
  if (toAsk.length === 1) {
    const [only] = toAsk;
    prompt = `${only!.fix.ask ?? `Fix ${only!.check}: ${only!.fix.say}?`} [y/N] `;
  } else {
    out("Fixes to apply:");
    for (const finding of toAsk) out(`  - ${fixDescription(finding, finding.fix)}`);
    prompt = `Apply all ${toAsk.length} fixes? [y/N] `;
  }
  const answer = ask === null ? null : await ask(prompt);
  if (answer === null) {
    out("No answer: stopped asking. Nothing more was changed.");
    return done;
  }
  if (!/^y(es)?$/i.test(answer.trim())) {
    out("  Left as it is.");
    return done;
  }
  for (const { fix } of toAsk) {
    if (await runFix(fix, out)) done++;
  }
  return done;
}

export type DoctorIo = {
  out: (text: string) => void;
  err: (text: string) => void;
  /** Null when no one can answer: `--fix` then changes nothing if any fix needs confirmation, while still running fixes with `confirm: false` when no other fix needs confirmation. */
  ask: Ask | null;
  /** Called once for each finding that looks like tmb's own bug, to keep it for `tmb feedback`. */
  keepBug?: (finding: Finding) => void;
};

export async function runDoctorCommand(args: string[], env: DoctorEnv, io: DoctorIo): Promise<number> {
  const { values } = parseArgs({ args, options: { json: { type: "boolean" }, fix: { type: "boolean" } }, allowPositionals: false, strict: true });
  const findings = runChecks(env);
  for (const finding of findings.filter((candidate) => candidate.bug === true)) io.keepBug?.(finding);
  io.out(values.json === true ? findingsJson(findings) : formatFindings(findings, env.program.name, { fixing: values.fix === true }));
  if (values.fix !== true) return exitCode(findings);
  const fixable = findings.filter((finding) => finding.status !== "ok" && finding.fix?.apply !== undefined);
  if (fixable.length === 0) {
    io.err("Nothing here doctor can fix by itself.");
    return exitCode(findings);
  }
  const needsConfirmation = fixable.some((finding) => finding.fix?.confirm !== false);
  if (io.ask === null && needsConfirmation) {
    io.err(`No terminal to ask on: nothing was changed. Run \`${env.program.name} doctor --fix\` in a terminal to review and apply fixes.`);
    return exitCode(findings);
  }
  io.err("");
  const done = await applyFixes(fixable, io.ask, io.err);
  io.err(`${done === 1 ? "1 fix" : `${done} fixes`} done. Run \`${env.program.name} doctor\` again to see where things stand.`);
  return exitCode(runChecks(env));
}

/**
 * The line a planner's session start shows: at most one, "N things need a look", so its context
 * stays small; a push gate that is off, updates that failed for a day, and a newer code-graph this tmb refused, are said in words first. GitHub is not asked: the quick
 * checks use git alone (trustmybot/tmb#257). `startingSession` is the record's id of the session
 * that is starting, which unfinished work leaves out (trustmybot/tmb#644), as it does the slow runs,
 * which are alive. Null when there is
 * nothing to say. Never throws.
 */
export function sessionStartLine(env: DoctorEnv, startingSession: string | null = null): string | null {
  try {
    const { mergedPulls: _asked, ...quick } = env;
    const unfinished = fromRecord<Finding[]>(env, [], (store) => [unfinishedCheck(env, projectRootOf(env.cwd), store, { startingSession, slowRuns: false })]);
    const findings = [...runChecks(quick, new Set([...SLOW_CHECKS, UNFINISHED_CHECK])), ...unfinished].filter((finding) => finding.status !== "ok");
    // The check of the code-graph command is skipped here, as a start puts a missing one back; a refusal stays.
    const refused = refusedCodeGraphLine(env);
    const things = findings.length + (refused === null ? 0 : 1);
    if (things === 0) return null;
    const unnamed = fromRecord(env, 0, (store) => unnamedRepos(projectRootOf(env.cwd), readSettings(store).repos).length);
    // The gate being off is said in words, not only counted: the Human may think the project is guarded (trustmybot/tmb#258).
    const gate = unnamed > 0 ? `the push gate is off: the record names none of the ${unnamed === 1 ? "repo" : `${unnamed} repos`} in this folder; ` : "";
    const failing = failingUpdatesLine(env);
    return `${gate}${failing === null ? "" : `${failing}; `}${refused === null ? "" : `${refused}; `}${things === 1 ? "1 thing needs" : `${things} things need`} a look: \`${env.program.name} doctor\``;
  } catch {
    return null;
  }
}

/** What `read` makes of the project's record, read only; `none` when the record cannot be read at this shape. */
function fromRecord<T>(env: DoctorEnv, none: T, read: (store: Store) => T): T {
  const projectDir = projectRootOf(env.cwd);
  let db: Database;
  try {
    db = new Database(projectDbPath(projectDir), { readonly: true });
  } catch {
    return none;
  }
  try {
    const version = (db.query("PRAGMA user_version").get() as { user_version: number }).user_version;
    if (version !== SCHEMA_VERSION) return none;
    return read(new Store(db));
  } catch {
    return none;
  } finally {
    db.close();
  }
}

/** `tmb doctor`: `--fix` asks only when a person is at both ends. */
export class DoctorCommand implements Command {
  readonly name = "doctor";
  readonly summary = "Check this machine and project, and clean up";
  readonly listing = listed("Program");

  constructor(private readonly runtime: Runtime) {}

  usage(): string {
    return DOCTOR_USAGE;
  }

  asksHelp(args: readonly string[]): boolean {
    return asksHelp([...args]);
  }

  async run(args: readonly string[]): Promise<number> {
    const { runtime } = this;
    const terminal = runtime.terminal();
    const env = runtime.doctorEnvironment(runtime.cwd());
    try {
      return await runDoctorCommand([...args], env, {
        out: runtime.out,
        err: runtime.err,
        ask: terminal?.ask ?? null,
        keepBug: (finding) => keepLastError(env.stateDir, { at: env.now().toISOString(), command: `doctor ${finding.check}`, message: finding.summary, stack: null }),
      });
    } finally {
      terminal?.close();
    }
  }
}
