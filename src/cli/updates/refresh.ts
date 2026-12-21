// After an update, a project's host files catch up by themselves (trustmybot/tmb#128). The
// project's wiring names its program, and the record keeps the version that last wired it; when a
// session starts under the wired program at another version, newer or older, tmb redoes init's wiring for each host the
// project is set up for, and git's push hook. That wiring replaces only what tmb wrote and leaves
// the Human's own entries alone; it asks nothing and changes no setting. It waits while a task has a
// live run, leaves a project tied to another program to the Human's `tmb init`, and never fails the
// session: it says what failed and names `tmb init`. A file of tmb's the Human edited is kept as
// theirs, never counted as a change, and named in the conflict log, as init does (trustmybot/tmb#461).
import { type HostAdapter, writeConflictLog } from "../../adapters/index.ts";
import { hostsSetUp, installPushGates, openProjectStore, PUSH_GATE_NOT_WRITTEN, type ProgramTie, readSettings, tiedProgram, tieProgram } from "../../engine/index.ts";
import type { Actor } from "../../engine/index.ts";
import { type HostSession, liveTasksOf } from "./move-rule.ts";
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
  /** The host sessions whose process runs, which tell a task's live run from a dead one (move-rule.ts); none when omitted. */
  liveSessions?: readonly HostSession[];
  /** A live session of the project has no host session id (move-rule.ts): runs matching no live session count. */
  unknownSessionLive?: boolean;
  /** The leases cannot be read: the refresh waits, as it does for a record that cannot say. */
  leasesUnreadable?: boolean;
};

/** A wiring line that says nothing changed. The adapters and the push gate end those this way. */
const UNCHANGED = /(?:nothing to (?:add|change|remove)\.|already holds the record; kept it\.|already runs the push gate\.)$/;
/** A wiring line that says a file of tmb's the Human edited was kept as theirs: no change, and the conflict log names it. */
const KEPT_AS_YOURS = /, so it was kept as yours; /;

/** What a refresh found to do, read from the record before anything is written. */
type Plan = { kind: "none" } | { kind: "wait"; from: ProgramTie } | { kind: "refresh"; from: ProgramTie; hosts: HostAdapter[] };

function planOf(options: RefreshOptions): Plan {
  const opened = openProjectStore(options.projectDir, { create: false });
  // No record, or one this tmb cannot open: there is nothing to refresh, and session start names a bad record itself.
  if (!opened.ok) return { kind: "none" };
  try {
    // The record keeps only the version that last wired the project; the wiring says which program it runs.
    const from = tiedProgram(opened.store);
    if (from === null || from.version === options.program.version) return { kind: "none" };
    const settings = readSettings(opened.store);
    if (wiredProgram(options.projectDir, options.adapters, settings)?.program !== options.program.name) return { kind: "none" };
    // Only a live run holds the refresh back, as it holds a session on its build (move-rule.ts); a record that cannot say waits.
    if (options.leasesUnreadable || (liveTasksOf(options.projectDir, options.liveSessions ?? [], options.unknownSessionLive)?.length ?? 1) > 0) return { kind: "wait", from };
    const ids = new Set(hostsSetUp(settings));
    // Settings that name no host, as wiredProgram's fallback: the hosts whose wiring reads a command.
    const hosts = ids.size === 0 ? options.adapters.filter((adapter) => (adapter.wiredCommand?.(options.projectDir)?.length ?? 0) > 0) : options.adapters.filter((adapter) => ids.has(adapter.id));
    return { kind: "refresh", from, hosts };
  } finally {
    opened.store.close();
  }
}

function oneLine(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).replace(/\s+/g, " ").trim();
}

function listed(items: readonly string[]): string {
  return items.length <= 1 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

/**
 * Brings the project's host files to the running program when an earlier or later version of it
 * wired them. Returns the one line the session start says, or null when there was nothing to do.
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
  const span = `from ${program.name} ${from.version} to ${program.version}`;
  if (plan.kind === "wait") {
    return `This project's host files are still ${program.name} ${from.version}'s, and ${program.version} runs now: tmb refreshes them at the first session start with no live run in the project.`;
  }
  try {
    const lines = plan.hosts.flatMap((adapter) => adapter.setup(projectDir, tmbCommand));
    writeConflictLog(projectDir, plan.hosts.flatMap((adapter) => adapter.conflicts?.(projectDir) ?? []));
    const opened = openProjectStore(projectDir, { create: false });
    if (!opened.ok) throw new Error(opened.error.message);
    let changed: string[];
    try {
      const gates = installPushGates(projectDir, readSettings(opened.store).repos, tmbCommand);
      // A hook not written leaves the version untied, so the next session start tries again (trustmybot/tmb#710).
      const notWritten = gates.filter((line) => PUSH_GATE_NOT_WRITTEN.parse(line) !== null);
      if (notWritten.length > 0) return `tmb could not finish refreshing this project's host files ${span}: ${notWritten.join(" ")} Run \`${program.name} init\` to wire it again.`;
      lines.push(...gates);
      changed = lines.filter((line) => !UNCHANGED.test(line) && !KEPT_AS_YOURS.test(line));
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
    const what = changed.length === 0 ? "nothing in them needed to change" : `${changed.length} change${changed.length === 1 ? "" : "s"}, kept in the record`;
    const hosts = plan.hosts.length === 0 ? "The host reads" : `${listed(plan.hosts.map((adapter) => adapter.name))} ${plan.hosts.length === 1 ? "reads" : "read"}`;
    return `tmb refreshed this project's host files ${span}: ${what}. ${hosts} them when a session starts, so the refresh takes effect from the next session.`;
  } catch (error) {
    return `tmb could not refresh this project's host files ${span}: ${oneLine(error)}. Run \`${program.name} init\` to wire it again.`;
  }
}
