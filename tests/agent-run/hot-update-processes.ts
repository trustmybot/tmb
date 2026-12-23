// The processes a hot-update world started, and theirs: found while they run, so one that lost its
// parent is still known, and ended by force when the run is over or stopped.
import { spawnSync } from "node:child_process";

/** How often the processes are looked at: a parent that ends in between hides only what it started since. */
const LOOK_EVERY_MS = 1_000;
/** How long the processes of a session that ended may take to end by themselves. */
const ENDS_WITHIN_MS = 5_000;
/** How long processes ended by force may take to be gone. */
const KILLED_WITHIN_MS = 5_000;

type Process = { pid: number; parent: number; startedAt: string; command: string };

/** Every process that runs now; one that ended and waits for its parent to notice is not among them. */
function processTable(): Process[] {
  const { status, stdout, stderr, error } = spawnSync("ps", ["-axww", "-o", "pid=,ppid=,stat=,lstart=,command="], { encoding: "utf8", env: { ...process.env, LC_ALL: "C" }, maxBuffer: 64 * 1024 * 1024 });
  if (status !== 0) throw new Error(`ps cannot list the processes: ${error?.message ?? stderr.trim()}`);
  return stdout.split("\n").flatMap((line) => {
    // The start is five words, such as `Tue Dec 22 21:59:00 2026`.
    const found = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+((?:\S+\s+){4}\S+)\s+(.*)$/.exec(line);
    if (found === null || found[3]!.startsWith("Z")) return [];
    return [{ pid: Number(found[1]), parent: Number(found[2]), startedAt: found[4]!, command: found[5]! }];
  });
}

const worlds = new Set<WorldProcesses>();
let looking: ReturnType<typeof setInterval> | undefined;

/** The processes of one world. */
export class WorldProcesses {
  /** When each process known to be this world's started, by its id: another process may get the id later. */
  private readonly known = new Map<number, string>();
  /** Processes the run started that no look has seen yet. */
  private readonly unseen = new Set<number>();

  /** `folder` is the world's own: a process whose program is in it is the world's, whoever its parent is. */
  constructor(private readonly folder: string) {
    worlds.add(this);
    looking ??= setInterval(() => {
      const table = processTable();
      for (const world of worlds) world.runningIn(table);
    }, LOOK_EVERY_MS);
    looking.unref();
  }

  /** Names a process the run started in this world. */
  started(pid: number): void {
    this.unseen.add(pid);
  }

  /** The world's processes in `table`, and remembers them. */
  runningIn(table: Process[]): Process[] {
    const running = new Map<number, Process>();
    for (let before = -1; before < running.size; ) {
      before = running.size;
      for (const found of table) {
        if (this.known.get(found.pid) === found.startedAt || this.unseen.has(found.pid) || running.has(found.parent) || found.command.startsWith(`${this.folder}/`)) running.set(found.pid, found);
      }
    }
    this.unseen.clear();
    for (const { pid, startedAt } of running.values()) this.known.set(pid, startedAt);
    return [...running.values()];
  }
}

const described = ({ pid, parent, command }: Process) => `pid ${pid}, parent ${parent}: ${command.slice(0, 200)}`;

/** Whether this system lets the run look at its processes. */
export function canListProcesses(): boolean {
  try {
    return processTable().length > 0;
  } catch {
    return false;
  }
}

/** The processes of `of` that run now. */
function runningOf(of: Iterable<WorldProcesses>): Process[] {
  const table = processTable();
  return [...of].flatMap((world) => world.runningIn(table));
}

/** Waits for the processes of `of`, by default of every world, to end by themselves; returns those that do not, one line each. */
export async function processesLeft(of: Iterable<WorldProcesses> = worlds): Promise<string[]> {
  const limit = Date.now() + ENDS_WITHIN_MS;
  let running = runningOf(of);
  while (running.length > 0 && Date.now() < limit) {
    await Bun.sleep(200);
    running = runningOf(of);
  }
  return running.map(described);
}

/** Ends by force every process of `of`, by default of every world; returns those still there, one line each. It awaits nothing, so a signal's handler can end the run after it. */
export function endProcesses(of: Iterable<WorldProcesses> = worlds): string[] {
  const limit = Date.now() + KILLED_WITHIN_MS;
  for (;;) {
    // Looked at again after each round: one may have started another as it was ended.
    const running = runningOf(of);
    if (running.length === 0 || Date.now() >= limit) return running.map(described);
    for (const { pid } of running) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // It ended by itself.
      }
    }
    Bun.sleepSync(50);
  }
}
