// After an update, a project's host files catch up by themselves (trustmybot/tmb#128). The
// project's wiring names its program, and the record keeps the version that last wired it; when a
// session starts under the wired program and another version, newer or older, or another program last wired it, as
// when an init elsewhere changed an entry projects share, tmb redoes init's wiring for each host the
// project is set up for, and git's push hook. That wiring replaces only what tmb wrote and leaves
// the Human's own entries alone, and stays where it is when a host's init would move it; it asks nothing and changes no setting. It never waits for a task or
// a run, leaves a project whose wiring calls another program to the Human's `tmb init`, and never fails the
// session: it says what failed and names `tmb init`. A file of tmb's the Human edited, or one
// without tmb's mark where tmb's goes, is kept as it is, never counted as a change, and named with how to
// take tmb's; an edited one is in the conflict log too, as init does (trustmybot/tmb#461). A pre-push
// hook tmb did not write is no change either; where that leaves the push gate off and no other session
// start line says so, the refresh says it (trustmybot/tmb#945).
import { type HostAdapter, keptFile, writeConflictLog } from "../../adapters/index.ts";
import { cleanMessageOf, pushGateNothingWritten, hostsSetUp, installPushGates, openProjectStore, PUSH_GATE_NOT_WRITTEN, type ProgramTie, readSettings, tiedProgram, tieProgram } from "../../engine/index.ts";
import type { Actor } from "../../engine/index.ts";
import { wiredProgram } from "./wired-program.ts";

/** The refresh is tmb's own step, on the Human's behalf: the update was theirs, as is the tie init records. */
const HUMAN: Actor = { kind: "human" };

export type RefreshOptions = {
  projectDir: string;
  /** The program running this session start. */
  program: { name: string; version: string };
  /** The command that runs this tmb, which the wiring calls, as init's. */
  tmbCommand: readonly string[];
  /** The hosts tmb knows; the project's own come from its settings. */
  adapters: readonly HostAdapter[];
};

/** A wiring line that says nothing changed. The adapters and the push gate end those this way. */
const UNCHANGED = /(?:nothing to (?:add|change|remove)\.|already holds the record; kept it\.|already runs the push gate\.)$/;
/** From more kept files than this, the line counts the rest and points to doctor. */
const KEPT_NAMED = 3;

/** What a refresh found to do, read from the record before anything is written. */
type Plan = { kind: "none" } | { kind: "refresh"; from: ProgramTie; hosts: HostAdapter[] };

function planOf(options: RefreshOptions): Plan {
  const opened = openProjectStore(options.projectDir, { create: false });
  // No record, or one this tmb cannot open: there is nothing to refresh, and session start names a bad record itself.
  if (!opened.ok) return { kind: "none" };
  try {
    // The record keeps what last wired the project; the wiring says which program it runs.
    const from = tiedProgram(opened.store);
    if (from === null || (from.program === options.program.name && from.version === options.program.version)) return { kind: "none" };
    const settings = readSettings(opened.store);
    if (wiredProgram(options.projectDir, options.adapters, settings)?.program !== options.program.name) return { kind: "none" };
    const ids = new Set(hostsSetUp(settings));
    // Settings that name no host, as wiredProgram's fallback: the hosts whose wiring reads a command.
    const hosts = ids.size === 0 ? options.adapters.filter((adapter) => (adapter.wiredCommand?.(options.projectDir)?.length ?? 0) > 0) : options.adapters.filter((adapter) => ids.has(adapter.id));
    return { kind: "refresh", from, hosts };
  } finally {
    opened.store.close();
  }
}

function oneLine(error: unknown): string {
  return cleanMessageOf(error).replace(/\s+/g, " ").trim();
}

function listed(items: readonly string[]): string {
  return items.length <= 1 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

/** What the line says of the files the refresh kept as they are where this version has its own, and how to take tmb's; empty with none. */
function keptText(program: string, wired: readonly { id: string; lines: readonly string[] }[]): string {
  const files = new Set<string>();
  const inits: string[] = [];
  for (const { id, lines } of wired) {
    const kept = lines.map(keptFile).filter((found) => found?.shipped === true);
    if (kept.length > 0) inits.push(`\`${program} init --host ${id}\``);
    for (const found of kept) files.add(found!.file);
  }
  if (files.size === 0) return "";
  const more = files.size - KEPT_NAMED;
  const named = more > 0 ? `${[...files].slice(0, KEPT_NAMED).join(", ")} and ${more} more: \`${program} doctor\`` : listed([...files]);
  const [one, them] = files.size === 1 ? ["the file", "it is"] : ["each file", "they are"];
  return ` Not updated, as ${them} edited or not tmb's: ${named}. To take tmb's version, move or delete ${one} (for a skill, its whole folder), then run ${listed(inits)}.`;
}

/**
 * Brings the project's host files to the running program when another version of it, or another
 * program, wired them. Returns the one line the session start says, or null when there was nothing to do.
 * Never throws.
 */
export function refreshProject(options: RefreshOptions): string | null {
  const { projectDir, program, tmbCommand } = options;
  let plan: Plan;
  try {
    plan = planOf(options);
  } catch (error) {
    return `tmb could not check whether this project's host files match ${program.name} ${program.version}: ${oneLine(error)}. Run \`${program.name} init\` to wire it again.`;
  }
  if (plan.kind === "none") return null;
  const { from } = plan;
  const span = `from ${from.program} ${from.version} to ${from.program === program.name ? "" : `${program.name} `}${program.version}`;
  try {
    const wired = plan.hosts.map((adapter) => ({ id: adapter.id, lines: adapter.refresh?.(projectDir, tmbCommand) ?? adapter.setup(projectDir, tmbCommand) }));
    writeConflictLog(projectDir, plan.hosts.flatMap((adapter) => (adapter.conflicts?.(projectDir) ?? []).map((conflict) => ({ ...conflict, host: adapter.id }))));
    const opened = openProjectStore(projectDir, { create: false });
    if (!opened.ok) throw new Error(opened.error.message);
    let changed: string[];
    let gateOff: string[];
    try {
      const gates = installPushGates(projectDir, readSettings(opened.store).repos, tmbCommand);
      // A hook not written leaves the version untied, so the next session start tries again (trustmybot/tmb#710).
      const notWritten = gates.filter((line) => PUSH_GATE_NOT_WRITTEN.parse(line) !== null);
      if (notWritten.length > 0) return `tmb could not finish refreshing this project's host files ${span}: ${notWritten.join(" ")} Run \`${program.name} init\` to wire it again.`;
      // The session start says by itself that the gate is off where the hook is another tool's (pushGateOffLine), so only the others are said here.
      gateOff = gates.filter((line) => {
        const nothing = pushGateNothingWritten(line);
        return nothing !== null && !nothing.gateOn && !nothing.anotherTools;
      });
      changed = [...wired.flatMap(({ lines }) => lines), ...gates.filter((line) => pushGateNothingWritten(line) === null)].filter((line) => !UNCHANGED.test(line) && keptFile(line) === null);
      // The refresh ties the project to the version it wired, and the row keeps what it changed (trustmybot/tmb#408).
      tieProgram(
        opened.store,
        HUMAN,
        { program: program.name, version: program.version, command: [...tmbCommand] },
        { refresh: { program: program.name, from: from.version, to: program.version, hosts: plan.hosts.map((adapter) => adapter.id), changed } },
      );
    } finally {
      opened.store.close();
    }
    const kept = keptText(program.name, wired);
    const what = changed.length === 0 ? `nothing ${kept === "" ? "" : "else "}in them needed to change` : `${changed.length} change${changed.length === 1 ? "" : "s"}, kept in the record`;
    const hosts = plan.hosts.length === 0 ? "The host reads" : `${listed(plan.hosts.map((adapter) => adapter.name))} ${plan.hosts.length === 1 ? "reads" : "read"}`;
    return `tmb refreshed this project's host files ${span}: ${what}. ${hosts} them when a session starts, so the refresh takes effect from the next session.${kept}${gateOff.map((line) => ` ${line}`).join("")}`;
  } catch (error) {
    return `tmb could not refresh this project's host files ${span}: ${oneLine(error)}. Run \`${program.name} init\` to wire it again.`;
  }
}
