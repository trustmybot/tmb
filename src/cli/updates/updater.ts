// Pushed updates: a program follows its own channel (program.ts), looks for a newer build
// there while a session is open, keeps a verified copy next to it, and swaps it in at once
// (trustmybot/tmb#159). A running session keeps its tool server on the build it started with only
// until its next tool call, when it moves to the installed one whatever tasks are open; the
// replaced build is kept under its version until an install finds no session on it.
// This file is over 300 lines because of one class alone, Updater, whose methods share its
// state folder and lock; the rest of updating lives beside it in updates/.

import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { deletableBuilds, type KeptBuild, keptBuilds, lateFront, OLDER_FRONT_STAYS } from "./builds.ts";
import { assetName, checksumOf, compareVersions, fetchBuild, fetchText, isLookIntervalOver, type OnUpdateProgress, parseVersion, RC_TAG, type Release, streamToFile } from "./release-channel.ts";
import { type HostSession, IS_WINDOWS, isRunning, type Lease, type ProjectConnections, readdirSafe, readJson, sha256Of, type Staged, writeJson } from "./update-state.ts";
import { readUpdateMode } from "./update-mode.ts";
import { stampOf, type UpdaterOptions } from "./updater-options.ts";
import { LISTENER_LEASE_MS } from "../../adapters/index.ts";
import { type ActivityProbe, type Channel, channelOf, cleanMessageOf, DAY_MS, isLocked, type Program, runningProgramOf, takeLock } from "../../engine/index.ts";

/** What ends the name of a hand-over's file, beside the session's entry. */
const HAND_OVER_SUFFIX = ".hand-over";
/** Longer than any look takes: a lock older than this was left by an ended process, whoever has its process id now. */
const LOOK_LIMIT_MS = 60 * 60 * 1000;

/** What a look for an update came to. `codeGraphError` says why no newer code-graph was brought beside it. */
export type LookOutcome = { outcome: "off" | "current" | "staged" | "installed" | "failed"; version?: string; error?: string; codeGraphError?: string };
/** The kept outcome; `failingSince` is when the first of the failures in a row was. */
export type LastLook = LookOutcome & { at: string; failingSince?: string };

/** The host sessions a lease names. */
function sessionsOf(lease: Lease): HostSession[] {
  return [...(lease.hostSession === undefined || lease.hostSession === null ? [] : [lease.hostSession]), ...(Array.isArray(lease.hostSessions) ? lease.hostSessions : [])];
}

/** What differs in a test of the swap on Windows. */
export type SwapPorts = { isWindows?: boolean; remove?: (file: string) => void };

export class Updater {
  readonly program: Program;
  /** The kept build this process downloaded and verified itself, which `apply({ trustVerified: true })` need not hash again. */
  private verifiedHere: { file: string; sha256: string } | null = null;
  /** What tells the installed file apart as this process found it: once another tmb installed one, this process replaces nothing. */
  private readonly foundInstalled: string | null;

  constructor(
    readonly options: UpdaterOptions,
    private readonly swapPorts: SwapPorts = {},
  ) {
    this.foundInstalled = options.target === null ? null : stampOf(options.target);
    this.program = options.program ?? runningProgramOf(options.target, options.version);
  }

  /** Whether another tmb installed a build since this process started. */
  get installedByAnother(): boolean {
    return this.options.target !== null && stampOf(this.options.target) !== this.foundInstalled;
  }

  /** The channel this program updates from; a pinned one, or tmb-local, reports its version's, and never updates. */
  get channel(): Channel {
    return this.program.channel ?? channelOf(this.options.version);
  }

  /** True for a program that follows no channel: tmb-<version>, pinned to one version, or tmb-local, built on this machine. */
  get pinned(): boolean {
    return this.program.channel === null;
  }

  private file(name: string): string {
    return path.join(this.options.stateDir, name);
  }

  private get leaseDir(): string {
    return this.file("sessions");
  }

  /** Where the front of process `pid` leaves what the build that takes it over needs; `leases` clears one nobody read. */
  handOverFile(pid: number): string {
    return path.join(this.leaseDir, `${pid}${HAND_OVER_SUFFIX}`);
  }

  /** False when this tmb cannot update itself: run from source, pinned to one version or tmb-local, updates turned off, or a kept build serving a handed-over call. */
  get active(): boolean {
    return this.options.enabled && this.options.target !== null && !this.pinned && this.options.handedOver !== true;
  }

  /** True when this tmb keeps sessions and builds: an install that updates itself, or a kept build serving a handed-over call. */
  get tracksSessions(): boolean {
    return this.options.enabled && this.options.target !== null && !this.pinned;
  }

  /** The newest build on this install's channel. dev and stable are plain downloads; rc's newest tag is read from the public releases API. */
  async latest(): Promise<Release> {
    const { releasesUrl, releasesApi } = this.options;
    if (this.channel === "rc") {
      const releases = JSON.parse(await fetchText(`${releasesApi}/releases?per_page=100`)) as { tag_name: string; draft: boolean }[];
      let newest: string | null = null;
      for (const release of releases) {
        const match = RC_TAG.exec(release.tag_name);
        if (match && !release.draft && (newest === null || compareVersions(match[1]!, newest) > 0)) newest = match[1]!;
      }
      if (newest === null) throw new Error("the rc channel has no release yet");
      return { version: newest, base: `${releasesUrl}/releases/download/v${newest}` };
    }
    const base = this.channel === "dev" ? `${releasesUrl}/releases/download/dev` : `${releasesUrl}/releases/latest/download`;
    const version = (await fetchText(`${base}/VERSION`)).trim();
    if (!parseVersion(version)) throw new Error(`the ${this.channel} channel names no version: ${JSON.stringify(version.slice(0, 80))}`);
    return { version, base };
  }

  /**
   * Whether `version` replaces this tmb. dev is one rolling release, and its count restarts
   * at each stable tag, so any other dev build replaces this one; rc and stable move only up.
   */
  private replaces(version: string): boolean {
    return this.channel === "dev" ? version !== this.options.version : compareVersions(version, this.options.version) > 0;
  }

  /**
   * The verified build kept for the next swap, when this tmb kept it and it replaces this tmb.
   * One kept by another installed version, such as before a reinstall, is never swapped in.
   */
  staged(): Staged | null {
    const staged = readJson<Staged>(this.file("staged.json"));
    if (!staged || !existsSync(staged.file) || staged.channel !== this.channel || staged.from !== this.options.version) return null;
    return this.replaces(staged.version) ? staged : null;
  }

  private discardStaged(): void {
    rmSync(this.file("staged.json"), { force: true });
    rmSync(this.file("staged"), { recursive: true, force: true });
  }

  /**
   * Runs `work` holding the updater's lock, so keeping a build and swapping it in never
   * overlap, across processes. Returns null, without running it, while another live process
   * holds the lock; a lock left by an ended process is taken over.
   */
  private withLock<T>(work: () => T): T | null {
    const release = takeLock(this.file("update.lock"));
    if (release === null) return null;
    try {
      return work();
    } finally {
      release();
    }
  }

  /** Whether an open session may have a look started at `now`: the mode lets tmb look by itself, the last look started an interval ago or more, and none is under way. Reads three small files. */
  lookDue(now: number = Date.now()): boolean {
    if (!this.active || readUpdateMode(this.options.stateDir).mode === "off" || !this.intervalOver(now)) return false;
    const lock = this.file("check.lock");
    return !isLocked(lock) || this.isLeftLook(lock);
  }

  private intervalOver(now: number): boolean {
    return isLookIntervalOver(Date.parse(readJson<{ at: string }>(this.file("check.json"))?.at ?? ""), now, this.channel);
  }

  /** Whether the state folder can be written. Where it cannot, no look claims its interval, so a look would stay due for ever. */
  canClaimLook(): boolean {
    // Named as `writeJson` names the claim's own, so doctor finds one a crash left.
    const trial = this.file(`check.json.${process.pid}.tmp`);
    try {
      mkdirSync(this.options.stateDir, { recursive: true });
      writeFileSync(trial, "{}\n");
      rmSync(trial, { force: true });
      return true;
    } catch {
      return false;
    }
  }

  private isLeftLook(lock: string): boolean {
    const madeAt = statSync(lock, { throwIfNoEntry: false })?.mtimeMs;
    return madeAt !== undefined && Date.now() - madeAt >= LOOK_LIMIT_MS;
  }

  /**
   * Claims the machine's one look of this interval when it is due, for as long as it runs: returns what ends
   * it, or null when the look is not due or is another process's. It counts from its start, so one that fails
   * waits for the next interval.
   */
  claimLook(now: number = Date.now()): (() => void) | null {
    if (!this.lookDue(now)) return null;
    const lock = this.file("check.lock");
    if (this.isLeftLook(lock)) rmSync(lock, { force: true });
    const release = takeLock(lock);
    if (release === null) return null;
    try {
      // Another process may have made its whole look since `lookDue`.
      if (this.intervalOver(now)) {
        writeJson(this.file("check.json"), { at: new Date(now).toISOString(), channel: this.channel });
        return release;
      }
    } catch (error) {
      release();
      throw error;
    }
    release();
    return null;
  }

  /** Whether a session open on this machine, in any project, was active in the time the session listener's lease lasts: its front heard from the host, or the host says so, as `probe` answers. */
  inUse(probe: ActivityProbe, now: number = Date.now()): boolean {
    const isRecent = (at: number | undefined) => at !== undefined && now - at < LISTENER_LEASE_MS;
    const toldBy = (lease: Lease) => ({ host, id }: HostSession) => {
      try {
        return isRecent(probe(host, { projectDir: lease.project, hostSessionId: id, hostAgentId: null })?.getTime());
      } catch {
        return false;
      }
    };
    return this.leases(-1).some((lease) => isRecent(statSync(this.leaseFile(lease.pid), { throwIfNoEntry: false })?.mtimeMs) || sessionsOf(lease).some(toldBy(lease)));
  }

  /** Marks that the front of session `pid` heard from its host: the time of its entry's file, whose content stays. */
  heardFromHost(pid: number): void {
    const now = new Date();
    try {
      utimesSync(this.leaseFile(pid), now, now);
    } catch {
      // The entry is gone, so there is no session to mark.
    }
  }

  /** Whether the Human was not told yet that the build of `version` is kept; marks it told. */
  firstNoticeOf(version: string): boolean {
    return (
      this.withLock(() => {
        if (readJson<{ version: string }>(this.file("notified.json"))?.version === version) return false;
        writeJson(this.file("notified.json"), { version });
        return true;
      }) ?? false
    );
  }

  /**
   * Looks for a newer build on the channel and, when there is one, downloads it, checks it
   * against the release's checksums and keeps it for the next swap. Never throws: with no network,
   * tmb runs the version it has. `onProgress` hears each stage as it starts and the bytes as
   * they arrive.
   */
  async check(options: { onProgress?: OnUpdateProgress } = {}): Promise<LookOutcome> {
    if (!this.active) return { outcome: "off" };
    return this.look(options.onProgress);
  }

  /**
   * Keeps what the last look came to, its install included, for `tmb doctor`. A failure joins the one before it
   * unless a day passed between them, as when no session was in use. Null, when another tmb did the install, keeps that one's.
   */
  keepOutcome(result: LookOutcome | null, now: number = Date.now()): void {
    if (result === null) return;
    try {
      const at = new Date(now).toISOString();
      const last = readJson<LastLook>(this.file("last-check.json"));
      const goesOn = last?.outcome === "failed" && now - Date.parse(last.at) < DAY_MS;
      writeJson(this.file("last-check.json"), { at, version: this.options.version, ...result, ...(result.outcome === "failed" ? { failingSince: (goesOn ? last.failingSince : undefined) ?? at } : {}) });
    } catch {
      // Best effort: a state folder that cannot be written fails the next step anyway.
    }
  }

  private async look(onProgress?: OnUpdateProgress): Promise<LookOutcome> {
    try {
      onProgress?.({ stage: "checking", channel: this.channel });
      const release = await this.latest();
      const kept = this.staged();
      if (!this.replaces(release.version)) {
        // Nothing on the channel replaces this tmb, so no kept build should either.
        this.withLock(() => this.discardStaged());
        return { outcome: "current", version: release.version };
      }
      if (!(kept && kept.version === release.version && this.keptStillMatches(kept, onProgress))) await this.download(release, onProgress);
      return { outcome: "staged", version: release.version };
    } catch (error) {
      return { outcome: "failed", error: cleanMessageOf(error) };
    }
  }

  /** True when the kept build still matches its checksum, said as already downloaded, then verified. */
  private keptStillMatches(kept: Staged, onProgress?: OnUpdateProgress): boolean {
    onProgress?.({ stage: "downloaded", version: kept.version });
    onProgress?.({ stage: "verifying" });
    return sha256Of(kept.file) === kept.sha256;
  }

  private async download(release: Release, onProgress?: OnUpdateProgress): Promise<void> {
    const asset = assetName();
    const sums = await fetchText(`${release.base}/SHA256SUMS`);
    // The raw build's line is the trust anchor, also for the decompressed .gz copy.
    const expected = checksumOf(sums, asset);
    if (!expected) throw new Error(`no checksum for ${asset} in ${release.base}/SHA256SUMS`);
    const { response, gzip } = await fetchBuild(release.base, asset, checksumOf(sums, `${asset}.gz`) !== null);
    // With the .gz copy, the bar counts its compressed bytes against its own length.
    const length = Number.parseInt(response.headers.get("content-length") ?? "", 10);
    const totalBytes = Number.isInteger(length) && length >= 0 ? length : null;
    onProgress?.({ stage: "downloading", version: release.version, totalBytes });
    mkdirSync(this.options.stateDir, { recursive: true });
    // Streamed under a name of this process's own and renamed, so a cut-short write is never taken
    // for the build. `.<pid>.tmp`, which doctor leaves alone while the pid runs: a download takes minutes.
    const part = this.file(`${asset}.${process.pid}.tmp`);
    const actual = await streamToFile(response.body, part, (receivedBytes) => onProgress?.({ stage: "bytes", receivedBytes, totalBytes }), { gunzip: gzip });
    onProgress?.({ stage: "verifying" });
    if (actual !== expected) {
      rmSync(part, { force: true });
      throw new Error(`checksum mismatch for ${asset} ${release.version}: expected ${expected}, got ${actual}`);
    }
    const kept = this.withLock(() => {
      this.discardStaged();
      const dir = this.file("staged");
      mkdirSync(dir, { recursive: true });
      const file = path.join(dir, asset);
      if (!IS_WINDOWS) chmodSync(part, 0o755);
      renameSync(part, file);
      writeJson(this.file("staged.json"), { version: release.version, channel: this.channel, from: this.options.version, file, sha256: actual } satisfies Staged);
      return file;
    });
    if (kept === null) {
      rmSync(part, { force: true });
      throw new Error("another tmb is updating; trying again later");
    }
    this.verifiedHere = { file: kept, sha256: actual };
  }

  // --- sessions, projects and kept builds ---------------------------------------------

  private leaseFile(pid: number): string {
    return path.join(this.leaseDir, `${pid}.json`);
  }

  /** Marks a session as running in `projectDir` on build `version` (this tmb's unless given) until `endSession`, and remembers the project. */
  startSession(projectDir: string, pid: number = process.pid, info: { build?: string; ancestors?: number[]; codeGraphs?: string[]; hostSession?: HostSession } = {}): void {
    const lease: Lease = { pid, project: projectDir, startedAt: new Date().toISOString(), build: info.build ?? this.options.version, front: info.build ?? this.options.version, codeGraph: null, codeGraphs: info.codeGraphs ?? [], title: null, ancestors: info.ancestors ?? [], moveError: null, waitReason: null, frontError: null, ...(info.hostSession === undefined ? {} : { hostSession: info.hostSession }) };
    writeJson(this.leaseFile(pid), lease);
    // One file per project, so sessions starting together never lose one another's project.
    const name = createHash("sha256").update(projectDir).digest("hex").slice(0, 32);
    writeJson(path.join(this.file("projects"), `${name}.json`), { project: projectDir });
  }

  /** Changes a running session's lease: the build it moved to, its front's, its title, why a move failed. */
  updateSession(pid: number, change: Partial<Omit<Lease, "pid" | "project" | "startedAt">>): void {
    const file = this.leaseFile(pid);
    const lease = readJson<Lease>(file);
    if (lease) writeJson(file, { ...lease, ...change });
  }

  /** Adds a host session named by a tool call to a running server's lease, once, keeping every other field and any sessions already on disk. Returns whether the lease now holds the session. */
  addHostSession(pid: number, session: HostSession): boolean {
    const file = this.leaseFile(pid);
    const lease = readJson<Lease>(file);
    if (!lease) return false;
    if (lease.hostSession?.host === session.host && lease.hostSession.id === session.id) return true;
    const existing = Array.isArray(lease.hostSessions) ? lease.hostSessions : [];
    if (existing.some((held) => held.host === session.host && held.id === session.id)) return true;
    writeJson(file, { ...lease, hostSessions: [...existing, session] });
    return true;
  }

  endSession(pid: number = process.pid): void {
    rmSync(this.leaseFile(pid), { force: true });
  }

  /** The tmb sessions still running, other than the one of process `except`. Leases of ended processes are cleared. */
  leases(except: number = process.pid): Lease[] {
    if (!existsSync(this.leaseDir)) return [];
    const live: Lease[] = [];
    for (const name of readdirSync(this.leaseDir)) {
      if (name.endsWith(HAND_OVER_SUFFIX)) {
        if (!isRunning(Number.parseInt(name, 10))) rmSync(path.join(this.leaseDir, name), { force: true });
        continue;
      }
      const lease = readJson<Lease>(path.join(this.leaseDir, name));
      if (!lease || typeof lease.pid !== "number") continue;
      if (lease.pid === except) continue;
      if (isRunning(lease.pid)) live.push(lease);
      else rmSync(path.join(this.leaseDir, name), { force: true });
    }
    return live;
  }

  /**
   * What the running tool servers of `projectDir` say of its sessions, this process's own included, and which sessions only
   * those of other projects name; null when this tmb keeps no lease for a session, so nothing can be told from one.
   */
  connections(projectDir: string): ProjectConnections | null {
    if (!this.tracksSessions) return null;
    const { here = [], others = [] } = Object.groupBy(this.leases(-1), (lease) => (path.resolve(lease.project) === path.resolve(projectDir) ? "here" : "others"));
    const keyOf = ({ host, id }: HostSession) => `${host}\0${id}`;
    const namedBy = (leases: readonly Lease[]) => new Map(leases.flatMap(sessionsOf).map((session) => [keyOf(session), session]));
    const sessions = namedBy(here);
    const elsewhere = [...namedBy(others)].flatMap(([key, session]) => (sessions.has(key) ? [] : [session]));
    return { sessions: [...sessions.values()], unnamed: here.some((lease) => sessionsOf(lease).length === 0), ...(elsewhere.length > 0 && { elsewhere }) };
  }

  /** The project folders a session of this program ran in, some of which may be gone; none when this tmb keeps no lease for a session, as `connections` then has none. Reads this program's own state folder only, so a project that only another release channel's program served is not among them. */
  rememberedProjects(): string[] {
    if (!this.tracksSessions) return [];
    const folder = this.file("projects");
    return readdirSafe(folder).flatMap((name) => {
      const project = name.endsWith(".json") ? readJson<{ project?: unknown }>(path.join(folder, name))?.project : undefined;
      return typeof project === "string" ? [project] : [];
    });
  }

  /** Where the build of `version` is kept while sessions run it, under the program's own name. */
  keptFile(version: string): string {
    return path.join(this.file("builds"), version, `${this.program.name}${IS_WINDOWS ? ".exe" : ""}`);
  }

  /** The builds kept on disk, with their size and the running sessions that use each (src/cli/updates/builds.ts). */
  keptBuilds(): KeptBuild[] {
    return keptBuilds(this.options.stateDir, isRunning);
  }

  /**
   * The sessions still on a build other than the installed `version`, each with why: a move
   * failed, the reason its tool server recorded for waiting (the installed build did not say its version), or
   * that it has not made its next tool call yet, when it moves. Nothing else holds a session:
   * open tasks and their runs never do. A session whose engine runs `version` and whose front does
   * not is among them, with what its front runs in `front`.
   */
  waiting(version: string): { lease: Lease; reason: string; front?: string }[] {
    return this.leases(-1)
      .filter((lease) => lease.build !== undefined && (lease.build !== version || lease.front !== version))
      .map((lease) => {
        if (lease.build === version) return { lease, ...lateFront(lease) };
        if (lease.moveError) return { lease, reason: `it could not move: ${lease.moveError}` };
        const reason = lease.waitReason ? lease.waitReason : "it moves at its next tool call";
        return { lease, reason: lease.front === undefined ? `${reason}${OLDER_FRONT_STAYS}` : reason };
      });
  }

  /** Copies the installed file aside as the build of `version`, for sessions still running it. */
  private keepInstalled(version: string): void {
    const kept = this.keptFile(version);
    if (existsSync(kept)) return;
    mkdirSync(path.dirname(kept), { recursive: true });
    const part = `${kept}.${process.pid}.part`;
    copyFileSync(this.options.target!, part);
    if (!IS_WINDOWS) chmodSync(part, 0o755);
    renameSync(part, kept);
  }

  /**
   * Swaps the kept build in for the installed file at once, whatever is running. A session still
   * running this build keeps it: the installed file is first copied aside under its version, and
   * the swap is a rename, so a process still running the old file keeps it until it ends. The copy
   * is hashed before the swap, unless `trustVerified` and this process just downloaded and verified
   * it: only a run that checks and installs in one go passes it. A session's end installs what was
   * kept earlier, so that copy is always hashed again. Then the old builds no running session uses go.
   */
  apply(options: { except?: number; onProgress?: OnUpdateProgress; trustVerified?: boolean } = {}): { outcome: "off" | "none" | "waiting" | "applied" | "failed"; version?: string; reason?: string } {
    if (!this.active) return { outcome: "off" };
    const staged = this.staged();
    if (!staged) return { outcome: "none" };
    const target = this.options.target!;
    const except = options.except ?? process.pid;
    const verified = options.trustVerified === true && this.verifiedHere !== null && this.verifiedHere.file === staged.file && this.verifiedHere.sha256 === staged.sha256;
    const swapped = this.withLock(() => {
      if (this.installedByAnother) {
        // The installed file is no longer this build's, so what this build kept replaces nothing: it could take the newer one back.
        if (this.staged() !== null) this.discardStaged();
        return { outcome: "waiting" as const, version: staged.version, reason: "another tmb installed a build meanwhile" };
      }
      // Said only once the lock is held, so a tmb that waits for another never says it installs.
      options.onProgress?.({ stage: "installing", version: staged.version });
      // Copied next to the target first, under a name of this process's own, and checked there
      // unless this process just verified it, so the last step is a rename within one folder.
      const next = `${target}.${process.pid}.new`;
      try {
        copyFileSync(staged.file, next);
        if (!verified && sha256Of(next) !== staged.sha256) {
          this.discardStaged();
          throw new Error("the kept build no longer matches its checksum; it is dropped and downloaded again");
        }
        if (!IS_WINDOWS) chmodSync(next, 0o755);
        // A session still on this build keeps running it, from the kept copy.
        if (this.leases(except).some((lease) => lease.build === this.options.version)) this.keepInstalled(this.options.version);
        // A running .exe cannot be replaced on Windows, but it can be renamed out of the way.
        const old = (this.swapPorts.isWindows ?? IS_WINDOWS) && existsSync(target) ? this.freeAsideName(target) : null;
        if (old !== null) renameSync(target, old);
        try {
          renameSync(next, target);
        } catch (error) {
          if (old !== null) renameSync(old, target);
          throw error;
        }
        this.discardStaged();
        this.verifiedHere = null;
        this.deleteOldBuilds();
        return { outcome: "applied" as const, version: staged.version };
      } catch (error) {
        return { outcome: "failed" as const, version: staged.version, reason: cleanMessageOf(error) };
      } finally {
        rmSync(next, { force: true });
      }
    });
    return swapped ?? { outcome: "waiting", version: staged.version, reason: "another tmb is updating" };
  }

  /** Deletes the kept builds no running session uses. Called holding the lock, so none is being kept; the sessions' entries are read here, right before. */
  private deleteOldBuilds(): void {
    for (const { dir } of deletableBuilds(this.options.stateDir, isRunning)) {
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        // One Windows holds open stays, for the next install or `tmb doctor --fix`.
      }
    }
  }

  private removeFile(file: string): void {
    (this.swapPorts.remove ?? ((leftover) => rmSync(leftover, { force: true })))(file);
  }

  /** Where the installed file is moved aside: `<target>.old`, or `<target>.<n>.old` while sessions still run from the ones before. */
  private freeAsideName(target: string): string {
    for (let n = 0; ; n++) {
      const name = n === 0 ? `${target}.old` : `${target}.${n}.old`;
      if (!existsSync(name)) return name;
      try {
        this.removeFile(name);
        return name;
      } catch {
        // A session still runs from it.
      }
    }
  }

  /** Removes what an earlier swap left: each old Windows executable once it no longer runs, and copies of ended swaps. */
  tidy(): void {
    const target = this.options.target;
    if (!target) return;
    const base = path.basename(target);
    const siblings = readdirSafe(path.dirname(target));
    const movedAside = siblings.filter((entry) => entry.startsWith(base) && /^(\.\d+)?\.old$/.test(entry.slice(base.length)));
    const copies = siblings
      .map((entry) => ({ entry, pid: entry.startsWith(`${base}.`) && entry.endsWith(".new") ? Number(entry.slice(base.length + 1, -4)) : NaN }))
      .filter(({ pid }) => Number.isInteger(pid) && pid !== process.pid && !isRunning(pid))
      .map(({ entry }) => entry);
    for (const leftover of [...movedAside, ...copies]) {
      try {
        this.removeFile(path.join(path.dirname(target), leftover));
      } catch {
        // Still running on Windows: removed after a later start.
      }
    }
  }
}
