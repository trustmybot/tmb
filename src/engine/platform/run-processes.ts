// The processes one command started, found in the OS's process list and never by a name or a folder: the command itself,
// what a process of the run started, and what is in a group that holds one. The list is read while the command runs, so a
// process that left the command's group, or whose parent ended since, is known when the command ends.
import { execFile } from "node:child_process";
import { setTimeout as after } from "node:timers/promises";
import { type ProcessMark, START_ROUNDING_MS } from "./process-mark.ts";

/** A process as the OS lists it. */
type Listed = ProcessMark & { parent: number; group: number };

/** The longest pause between two looks; the first ones follow faster, since a runner starts its workers early. */
const LOOK_EVERY_MS = 1_000;
const FIRST_PAUSE_MS = 50;
/** How long stopping waits for the processes to end. */
const STOP_WAIT_MS = 5_000;
const STOP_LOOK_MS = 50;
const LIST_TIMEOUT_MS = 5_000;
const LIST_BYTES_MAX = 16 * 1024 * 1024;

/** The live processes of this machine, or null where the OS does not list them so: on Windows, and in a sandbox that refuses `ps`. */
function listProcesses(): Promise<Listed[] | null> {
  if (process.platform === "win32") return Promise.resolve(null);
  return new Promise<string>((resolve, reject) => {
    // Inside the promise, as a sandbox's refusal to start `ps` is thrown at once.
    execFile("ps", ["-axo", "pid=,ppid=,pgid=,stat=,lstart="], { env: { ...process.env, LC_ALL: "C", TZ: "UTC" }, timeout: LIST_TIMEOUT_MS, maxBuffer: LIST_BYTES_MAX }, (error, stdout) => (error === null ? resolve(stdout) : reject(error)));
  }).then(listedIn, () => null);
}

const listedIn = (text: string): Listed[] =>
  text.split("\n").flatMap((line) => {
    const [, pid, parent, group, state, started] = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.+?)\s*$/.exec(line) ?? [];
    const startedAt = Date.parse(`${started} UTC`);
    // A zombie has ended: only its parent still has to read how.
    return state === undefined || state.startsWith("Z") || Number.isNaN(startedAt) ? [] : [{ pid: Number(pid), parent: Number(parent), group: Number(group), startedAt }];
  });

const isSame = (a: ProcessMark, b: ProcessMark): boolean => a.pid === b.pid && a.startedAt !== null && b.startedAt !== null && Math.abs(a.startedAt - b.startedAt) <= START_ROUNDING_MS;

/** The processes of one run, as far as the looks at the process list proved them its own. */
export class RunProcesses {
  private known: readonly ProcessMark[];
  /** The groups that held a process of the run at the last look. */
  private groups: ReadonlySet<number> = new Set();
  private ended = false;
  /** Whether the OS gave its list at least once. */
  private lists = false;
  /** The looks follow one another, so an older list never replaces a newer one. */
  private last: Promise<boolean> = Promise.resolve(true);

  /** Of the command `root`, which this process started in a session of its own, or of the processes `known` from an earlier look. */
  private constructor(private readonly root: number | null, known: readonly ProcessMark[], private readonly onLook?: (processes: readonly ProcessMark[]) => void) {
    this.known = known;
  }

  /** Follows the command `root`, a child of this process that leads its own session; `onLook` gets its processes whenever they changed. */
  static follow(root: number, onLook?: (processes: readonly ProcessMark[]) => void): RunProcesses {
    const processes = new RunProcesses(root, [], onLook);
    void processes.keepLooking();
    return processes;
  }

  /** The processes an ended tmb left, from what it wrote down. */
  static left(known: readonly ProcessMark[]): RunProcesses {
    return new RunProcesses(null, known);
  }

  private async keepLooking(): Promise<void> {
    for (let pause = FIRST_PAUSE_MS; !this.ended; pause = Math.min(pause * 2, LOOK_EVERY_MS)) {
      // One look can fail on a busy machine; where the first does, none will work.
      if (!(await this.look()) && !this.lists) return;
      await after(pause, undefined, { ref: false });
    }
  }

  /** Reads the process list once; false when the OS gives none. */
  private look(): Promise<boolean> {
    this.last = this.last.then(async () => {
      const listed = await listProcesses();
      if (listed === null) return false;
      this.lists = true;
      const before = this.known;
      const members = this.membersIn(listed);
      this.known = members.map(({ pid, startedAt }) => ({ pid, startedAt }));
      this.groups = new Set(members.map(({ group }) => group));
      if (members.length !== before.length || members.some((member) => !before.some((mark) => isSame(mark, member)))) this.onLook?.(this.known);
      return true;
    });
    return this.last;
  }

  private membersIn(listed: readonly Listed[]): Listed[] {
    const byPid = new Map(listed.map((each) => [each.pid, each]));
    const members = new Map<number, Listed>();
    for (const mark of this.known) {
      const now = byPid.get(mark.pid);
      if (now !== undefined && isSame(mark, now)) members.set(now.pid, now);
    }
    const root = this.root === null ? undefined : byPid.get(this.root);
    if (root?.parent === process.pid) members.set(root.pid, root);
    // A run has a session of its own, so it never shares a group with this process; a wrong match here would stop tmb.
    const own = byPid.get(process.pid)?.group;
    // A group's number is free for another only once the group is empty, and its new leader then has that number as its id.
    const groups = new Set([...this.groups].filter((group) => group !== own && (!byPid.has(group) || members.has(group))));
    for (let size = -1; size !== members.size; ) {
      size = members.size;
      for (const member of members.values()) if (member.group !== own) groups.add(member.group);
      for (const each of listed) if (each.pid !== process.pid && (members.has(each.parent) || groups.has(each.group))) members.set(each.pid, each);
    }
    return [...members.values()];
  }

  /** Stops every process of the run and waits until they ended, for a few seconds at most. */
  async stop(): Promise<void> {
    this.ended = true;
    for (const until = Date.now() + STOP_WAIT_MS; ; await after(STOP_LOOK_MS)) {
      // Looked at before any is stopped: a worker whose parent is gone can no longer be told by it.
      const looked = await this.look();
      if (looked && this.known.length === 0) return;
      if (looked) for (const { pid } of this.known) signal(pid);
      else if (this.root !== null) signal(-this.root);
      // Where the OS never gave a list, the command's own group is all there is to stop.
      if (!this.lists || Date.now() > until) return;
    }
  }
}

function signal(target: number): void {
  try {
    process.kill(target, "SIGKILL");
  } catch {
    // It ended already.
  }
}
