// The project's wiring checks: the host files and git's push gate, and the program the project
// is tied to, which its wiring names (trustmybot/tmb#160). Each reads only; a fix runs only after the Human's yes.
import path from "node:path";
import { lateFront, OLDER_FRONT_STAYS, sessionEntries, wiredProgram } from "../../updates/index.ts";
import { type HostAdapter, isKeptGap } from "../../../adapters/index.ts";
import { addToForeignHook, FOREIGN_GAP, foreignHooks, handCallLine, hostsSetUp, programOfCommand, pushGateGaps, type ProgramTie, type Settings, sharedFoldersOf, type Store, tiedProgram, unnamedRepos, unnamedReposFix } from "../../../engine/index.ts";
import { withGroupPostsGap } from "./group-posts-check.ts";
import { finding } from "./record-check.ts";
import type { DoctorEnv, Finding } from "./types.ts";

/** The command the project's wiring should run: the wired program's when another program is wired, else this one's. */
export function wiredCommand(env: DoctorEnv, projectDir: string, settings: Settings): readonly string[] {
  const wired = wiredProgram(projectDir, env.adapters, settings);
  return wired !== null && wired.program !== env.program.name ? wired.command : env.tmbCommand;
}

/** The hosts set up here that run another program than `tied`, the one the project is tied to. */
function hostsOnAnother(env: DoctorEnv, projectDir: string, settings: Settings, tied: string): { adapter: HostAdapter; program: string }[] {
  return hostsSetUp(settings).flatMap((id) => {
    const adapter = env.adapters.find((candidate) => candidate.id === id);
    const command = adapter?.wiredCommand?.(projectDir) ?? null;
    if (adapter === undefined || command === null || command.length === 0) return [];
    const program = programOfCommand(command);
    return program === tied ? [] : [{ adapter, program }];
  });
}

/** One finding for each host here that runs another program than the project is tied to, as after an init elsewhere changed an entry projects share. */
function otherProgramFindings(env: DoctorEnv, projectDir: string, settings: Settings): Finding[] {
  const tied = wiredProgram(projectDir, env.adapters, settings)?.program;
  if (tied === undefined) return [];
  return hostsOnAnother(env, projectDir, settings, tied).map(({ adapter, program }) => {
    const shared = adapter.sharesWiring?.(projectDir) === true;
    return finding("host files", {
      status: "warn",
      summary: `${adapter.name} runs ${program} in this project, not ${tied}, the program the project is tied to`,
      ...(shared ? { details: [`projects share ${adapter.name}'s entry, so the last init in any of them sets its program for all`] } : {}),
      fix: { say: `\`${tied} init\` to run ${tied} in ${adapter.name}${shared ? " for every project on that entry" : ""}, or \`${program} init\` to move this project to ${program}` },
    });
  });
}

/** A finding's summary for a project folder that is no repo and holds repos the record does not name. */
export function unnamedSummary(what: string, repos: readonly string[]): string {
  return `${what}: this folder is not a git repo, and the record names none of the ${repos.length === 1 ? "repo" : `${repos.length} repos`} in it`;
}

export function unnamedFix(env: DoctorEnv): Finding["fix"] {
  return { say: unnamedReposFix(env.program.name) };
}

/** What settles a host's gaps: init mends them, but it leaves alone each file that is not tmb's or was edited, which only the Human can settle. */
function hostFilesFix(init: string, gaps: readonly string[]): string {
  const kept = gaps.filter(isKeptGap).length;
  if (kept === 0) return `\`${init}\``;
  if (kept === gaps.length) return `to use tmb's version, move or delete the file, or for a skill its whole folder, then run \`${init}\`; to keep yours, nothing to do`;
  return `\`${init}\`, which changes no file a line says tmb leaves alone; to use tmb's version of such a file, move or delete it, or for a skill its whole folder, before you run that; to keep yours, nothing more to do`;
}

export function hostFilesChecks(env: DoctorEnv, projectDir: string, state: { store: Store; settings: Settings }): Finding[] {
  const { settings } = state;
  const command = wiredCommand(env, projectDir, settings);
  const init = `${env.program.name} init`;
  const ids = hostsSetUp(settings);
  const findings: Finding[] = [];
  if (ids.length === 0) findings.push(finding("host files", { status: "warn", summary: "no host is set up in this project", fix: { say: `\`${init}\`` } }));
  for (const id of ids) {
    const adapter = env.adapters.find((candidate) => candidate.id === id);
    if (adapter === undefined) {
      findings.push(finding("host files", { status: "warn", summary: `the record names the host ${id}, which this tmb does not know` }));
      continue;
    }
    if (adapter.wiringGaps === undefined) {
      findings.push(finding("host files", { status: "ok", summary: `${adapter.name}: this tmb cannot check its files` }));
      continue;
    }
    const gaps = withGroupPostsGap(env, adapter, projectDir, adapter.wiringGaps(projectDir, command, sharedFoldersOf(settings, null)));
    findings.push(
      gaps.length === 0
        ? finding("host files", { status: "ok", summary: `${adapter.name}'s files match what this tmb wires` })
        : finding("host files", { status: "warn", summary: `${adapter.name}'s files differ from what this tmb wires`, details: gaps, fix: { say: hostFilesFix(`${init} --host ${id}`, gaps) } }),
    );
  }
  findings.push(...otherProgramFindings(env, projectDir, settings));
  // A hook that is another tool's takes tmb's one line, with the Human's yes; any other gap is init's to mend (trustmybot/tmb#184).
  const foreign = foreignHooks(projectDir, settings.repos);
  const gate = pushGateGaps(projectDir, settings.repos, command).filter((gap) => !foreign.some((hook) => gap.startsWith(`${FOREIGN_GAP} ${hook.file} `)));
  if (foreign.length > 0) {
    const program = wiredProgram(projectDir, env.adapters, settings)?.program ?? env.program.name;
    // A hook in another language is left alone: the finding says how to call the gate from it by hand.
    const shell = foreign.filter((hook) => hook.program === null);
    findings.push(
      finding("host files", {
        status: "warn",
        summary: "the push gate is off where git's pre-push hook is another tool's",
        details: foreign.map((hook) => (hook.program === null ? `${hook.dir}: its hook ${hook.file} is not tmb's and does not run the push gate` : handCallLine(hook, program, projectDir))),
        fix:
          shell.length === 0
            ? { say: "calling the push gate from each such hook by hand, as its line says" }
            : {
                say: `\`${env.program.name} init --add-push-gate\`, which adds tmb's one line to each such shell hook`,
                ask: `Add tmb's one line to ${shell.map((hook) => hook.file).join(", ")}, so every push there asks tmb first?`,
                about: "push-gate",
                label: `The push gate in ${shell.length === 1 ? "another tool's hook" : `${shell.length} hooks of other tools`}`,
                detail: "Add tmb's one line first, so every push there asks tmb; the rest of the hook runs as before",
                where: shell.map((hook) => hook.file).join(", "),
                touches: shell.map((hook) => hook.file),
                apply: () => shell.map((hook) => addToForeignHook(hook, program, projectDir)).join(" "),
              },
      }),
    );
  }
  // A folder of repos the record does not name has no hook of its own to check: the gate is off in each repo (trustmybot/tmb#258).
  const unnamed = unnamedRepos(projectDir, settings.repos);
  if (unnamed.length > 0) {
    findings.push(finding("host files", { status: "warn", summary: unnamedSummary("the push gate is off", unnamed), details: unnamed, fix: unnamedFix(env) }));
    return findings;
  }
  findings.push(
    gate.length === 0
      ? finding("host files", { status: "ok", summary: foreign.length === 0 ? "git's pre-push hook runs the push gate" : "every pre-push hook tmb wrote runs the push gate" })
      : finding("host files", { status: "warn", summary: "git's pre-push hook does not run the push gate everywhere it should", details: gate, fix: { say: `\`${init}\`` } }),
  );
  return findings;
}

/** The program the project's wiring calls, with the version that last wired it when the record's history names one for that program. */
function wiredWithVersion(program: string, history: ProgramTie | null): string {
  return history !== null && history.program === program ? `${program} ${history.version}` : program;
}

export function programTieCheck(env: DoctorEnv, projectDir: string, store: Store, settings: Settings): Finding[] {
  // The wiring names the program; the record's history only the version that last wired it.
  const wired = wiredProgram(projectDir, env.adapters, settings);
  const history = tiedProgram(store);
  const findings: Finding[] = [];
  if (wired === null) {
    findings.push(finding("program tie", { status: "warn", summary: "no tmb program is wired in this project", fix: { say: `\`${env.program.name} init\`` } }));
  } else if (wired.program !== env.program.name) {
    const named = wiredWithVersion(wired.program, history);
    const apart = hostsOnAnother(env, projectDir, settings, wired.program).map(({ adapter, program }) => `, except in ${adapter.name}, which runs ${program}`).join("");
    findings.push(finding("program tie", {
      status: "warn",
      summary: `this project is tied to ${named}, not to ${env.program.name}; its hooks and tools run ${wired.program}${apart}`,
      fix: { say: `run \`${wired.program} doctor\` here, or \`${env.program.name} init\` to move the project to ${env.program.name}` },
    }));
  } else {
    findings.push(finding("program tie", { status: "ok", summary: `tied to ${wiredWithVersion(wired.program, history)}` }));
  }
  const root = path.resolve(projectDir);
  const lagging = sessionEntries(env.stateDir).filter((entry) => path.resolve(entry.project) === root && entry.build !== null && (entry.build !== env.version || entry.front !== env.version) && env.isRunning(entry.pid));
  for (const entry of lagging) {
    if (entry.build === env.version) {
      const { front, reason } = lateFront(entry);
      findings.push(finding("program tie", { status: "ok", summary: `a running session (process ${entry.pid}) runs this build, but its front stays on ${entry.front === null ? front : `${env.program.name} ${front}`}: ${reason}` }));
      continue;
    }
    // Why the session cannot move; else the reason it recorded for waiting (the installed build
    // did not say its version); else it has not made its next tool call yet.
    const waits = entry.waitReason === null ? "it moves to this build at its next tool call" : `${entry.waitReason}; it then moves to this build at its next tool call`;
    const until = entry.moveError === null ? `${waits}${entry.front === null ? OLDER_FRONT_STAYS : ""}` : `it could not move: ${entry.moveError}`;
    findings.push(finding("program tie", { status: "ok", summary: `a running session (process ${entry.pid}) is still on ${env.program.name} ${entry.build}: ${until}` }));
  }
  return findings;
}
