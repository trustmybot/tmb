// A running dashboard moves to the installed build as a session's front does (hand-over.ts): its
// process is replaced by the installed file and serves on, on the same port. It carries nothing over but
// its port and its project, so the hand-over is the command line. Where it cannot move, it serves on and
// says why (docs/flows/1_INSTALL.md, "Hot update").
import { setTimeout as wait } from "node:timers/promises";
import { cleanMessageOf, SCHEMA_VERSION } from "../../engine/index.ts";
import { ask, askTakesOver, CANNOT_REPLACE, type Execve, ownExecve, replaceProcess, TAKE_OVER_FLAG } from "./hand-over.ts";
import { clearEndedDashboards, removeDashboardEntry, writeDashboardEntry } from "./running-dashboards.ts";
import { stampOf } from "./updater-options.ts";

/** What a dashboard is started with in place of another. A change to it takes the next number. */
export const DASHBOARD_TAKE_OVER_FORMAT = 1;
/** How long between two looks at the installed file. */
const LOOK_MS = 3_000;
/** How long an installed build may leave a question unanswered before the dashboard says that it stays: it is often still getting its code-graph. It is asked at each look until then, and once in this time after that. */
const READY_MS = 30_000;

/** Why a dashboard stays on its build, and the installed version where it is known. */
export type DashboardStays = { installed: string | null; reason: string };

type Served = { readonly port: number; readonly url: string; isBusy(): boolean; stop(): Promise<void> };

export type ServedDashboard = {
  /** The installed file; null for a run from source, which never moves and keeps no entry. */
  file: string | null;
  /** The program's state folder. */
  stateDir: string;
  /** The version of the build that runs. */
  version: string;
  projectDir: string;
  pid: number;
  env: NodeJS.ProcessEnv;
  /** Serves the dashboard on `port`; `stays` says at any time why it stays on its build, null while it does not. */
  start: (port: number, stays: () => DashboardStays | null) => Served;
  port: number;
  /** Told once, with the address, that the dashboard is served. */
  onServing: (url: string) => void;
  /** Resolves when the user stops the dashboard. */
  untilStopped: () => Promise<void>;
  onStays: (stays: DashboardStays, port: number) => void;
  /** Told why `tmb doctor` cannot see this dashboard, when its entry cannot be written or removed. */
  onNoEntry: (problem: string) => void;
  /** The process's own unless given; null when it has none. */
  execve?: Execve | null;
  /** LOOK_MS unless given. */
  lookMs?: number;
  /** READY_MS unless given. */
  readyMs?: number;
};

/** What the installed file came to: whether its build takes the dashboard over, or why the dashboard stays. One that is not settled is asked again. */
type Judgement = { takesOver: boolean; stays: DashboardStays | null; isSettled: boolean };

const staysFor = (installed: string, reason: string): Judgement => ({ takesOver: false, stays: { installed, reason }, isSettled: true });

/** Follows the installed file. The one found first is asked as any other: it may have replaced this build's own while the dashboard started. */
class InstalledBuild {
  stays: DashboardStays | null = null;
  private judged: { stamp: string | null; takesOver: boolean; since: number; askAgainAt: number } = { stamp: null, takesOver: false, since: 0, askAgainAt: Infinity };

  constructor(
    private readonly file: string,
    private readonly version: string,
    private readonly execve: Execve | null,
    private readonly readyMs: number,
  ) {}

  /** Whether the file now installed takes the dashboard over. Each file is asked once; one that left a question unanswered, again later. */
  async takesOver(signal: AbortSignal, onStays: (stays: DashboardStays) => void): Promise<boolean> {
    const stamp = stampOf(this.file);
    if (stamp === null) return false;
    const isNew = stamp !== this.judged.stamp;
    if (!isNew && Date.now() < this.judged.askAgainAt) return this.judged.takesOver;
    const since = isNew ? Date.now() : this.judged.since;
    const { takesOver, stays, isSettled } = await this.judge(since, signal);
    // Replaced while it was asked: the next look asks the newer one.
    if (signal.aborted || stampOf(this.file) !== stamp) return false;
    this.judged = { stamp, takesOver, since, askAgainAt: isSettled ? Infinity : stays === null ? 0 : Date.now() + this.readyMs };
    const isSaid = !isNew && stays?.reason === this.stays?.reason;
    this.stays = stays;
    if (stays !== null && !isSaid) onStays(stays);
    return takesOver;
  }

  /** Replaces this process by the installed file; it returns only by throwing. */
  replace(args: string[], env: NodeJS.ProcessEnv): never {
    return replaceProcess(this.execve!, this.file, args, env);
  }

  /** The installed file could not take this process's place: it is not tried again. */
  failed(installed: string | null, error: unknown): DashboardStays {
    this.judged.takesOver = false;
    return (this.stays = { installed, reason: `replacing its process failed (${cleanMessageOf(error)})` });
  }

  /** The version the installed file says it is. */
  async installedVersion(signal?: AbortSignal): Promise<string | null> {
    return (await ask(this.file, ["--version"], signal))?.trim().split(/\s+/)[1] ?? null;
  }

  /** For a build that has not answered a question since `since`; `silence` says which. */
  private unready(since: number, installed: string | null, silence: string): Judgement {
    const isLate = Date.now() - since >= this.readyMs;
    return { takesOver: false, stays: isLate ? { installed, reason: `the installed build ${silence}; it is asked again every ${this.readyMs / 1000} seconds` } : null, isSettled: false };
  }

  private async judge(since: number, signal: AbortSignal): Promise<Judgement> {
    const installed = await this.installedVersion(signal);
    if (installed === null) return this.unready(since, null, "does not say its version, as while it still lacks its code-graph");
    if (installed === this.version) return { takesOver: false, stays: null, isSettled: true };
    if (this.execve === null) return staysFor(installed, CANNOT_REPLACE);
    if ((await askTakesOver(this.file, "dashboard", DASHBOARD_TAKE_OVER_FORMAT, signal)) === null) return staysFor(installed, "the installed build did not say that it can take a running dashboard over");
    // Once replaced, this process cannot come back, so a build that would refuse the record is found out first.
    const schema = (await ask(this.file, ["mcp", "--schema-version"], signal))?.trim() ?? "";
    if (!/^\d+$/.test(schema)) return this.unready(since, installed, "does not say which record it can read");
    if (Number(schema) < SCHEMA_VERSION) return staysFor(installed, "the installed build is too old to read this project's record");
    return { takesOver: true, stays: null, isSettled: true };
  }
}

/** Serves the dashboard until the user stops it; an installed program's moves to each build installed meanwhile. */
export async function serveFollowing(options: ServedDashboard): Promise<void> {
  const { file, stateDir, version, projectDir, pid, lookMs = LOOK_MS, readyMs = READY_MS } = options;
  if (file === null) {
    const dashboard = options.start(options.port, () => null);
    options.onServing(dashboard.url);
    await options.untilStopped();
    return dashboard.stop();
  }
  const build = new InstalledBuild(file, version, options.execve === undefined ? ownExecve() : options.execve, readyMs);
  const start = (port: number) => options.start(port, () => build.stays);
  const startedAt = new Date().toISOString();
  let dashboard = start(options.port);
  options.onServing(dashboard.url);
  const stopping = new AbortController();
  void options.untilStopped().then(() => stopping.abort());
  const { signal } = stopping;
  const changeEntry = (change: () => void) => {
    try {
      change();
    } catch (error) {
      options.onNoEntry(cleanMessageOf(error));
    }
  };
  const keepEntry = () => changeEntry(() => writeDashboardEntry(stateDir, { pid, project: projectDir, port: dashboard.port, startedAt, build: version, stays: build.stays?.reason ?? null }));
  const onStays = (stays: DashboardStays) => options.onStays(stays, dashboard.port);
  try {
    clearEndedDashboards(stateDir);
    keepEntry();
    while (!signal.aborted) {
      await wait(lookMs, undefined, { signal }).catch(() => undefined);
      if (signal.aborted) break;
      const before = build.stays;
      const takesOver = await build.takesOver(signal, onStays);
      if (build.stays !== before) keepEntry();
      if (signal.aborted || !takesOver || dashboard.isBusy()) continue;
      await dashboard.stop();
      if (signal.aborted) return;
      try {
        build.replace(["dashboard", "--port", String(dashboard.port), "--project", projectDir, `--${TAKE_OVER_FLAG}`], options.env);
      } catch (error) {
        dashboard = start(dashboard.port);
        onStays(build.failed(await build.installedVersion(), error));
        keepEntry();
      }
    }
    await dashboard.stop();
  } finally {
    changeEntry(() => removeDashboardEntry(stateDir, pid));
  }
}
