// Pushed updates: a program follows its own channel (program.ts), looks for a newer build
// there when a session starts, keeps a verified copy next to it, and swaps it in at once
// (trustmybot/tmb#159). A running session keeps the build it started with: the replaced build
// is kept under its version, and while a live run holds that session's project every tmb call
// there is handed over to it, until the session moves to the new build or ends.
// This file is over 300 lines because of one class alone, Updater, whose methods share its
// state folder and lock; the rest of updating lives beside it in updates/.

import { createHash } from "node:crypto";
import { chmodSync, closeSync, copyFileSync, existsSync, mkdirSync, openSync, readdirSync, renameSync, rmSync, statSync, writeSync } from "node:fs";
import path from "node:path";
import { type KeptBuild, keptBuilds } from "./builds.ts";
import { assetName, CHECK_INTERVAL_MS, checksumOf, compareVersions, fetchBuild, fetchText, type OnUpdateProgress, parseVersion, RC_TAG, type Release, streamToFile } from "./release-channel.ts";
import { IS_WINDOWS, isRunning, type Lease, readdirSafe, readFileSafe, readJson, sha256Of, type Staged, writeJson } from "./update-state.ts";
import { type HostSession, liveTasksOf, moveWait, projectTasks, recordSchemaOf } from "./move-rule.ts";
import type { PinHold } from "./pin-hold.ts";
import { installedSchemaOf, type UpdaterOptions } from "./updater-options.ts";
import { type Channel, channelOf, type Program, projectHasOpenTask, runningProgramOf } from "../../engine/index.ts";

export class Updater {
  readonly program: Program;
  /** The kept build this process downloaded and verified itself, which `apply({ trustVerified: true })` need not hash again. */
  private verifiedHere: { file: string; sha256: string } | null = null;

  constructor(readonly options: UpdaterOptions) {
    this.program = options.program ?? runningProgramOf(options.target, options.version);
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

  /** False when this tmb cannot update itself: run from source, pinned to one version or tmb-local, updates turned off, or a kept build serving a handed-over call. */
  get active(): boolean {
    return this.options.enabled && this.options.target !== null && !this.pinned && this.options.handedOver !== true;
  }

  /** True when this tmb keeps sessions and builds: an install that updates itself, or a kept build serving a handed-over call. */
  get tracksSessions(): boolean {
    return this.options.enabled && this.options.target !== null && !this.pinned;
  }

  /** The newest build on this install's channel. dev and stable are plain downloads; rc's newest tag is read from the public releases API. */
  async latest(signal?: AbortSignal): Promise<Release> {
    const { releasesUrl, releasesApi } = this.options;
    if (this.channel === "rc") {
      const releases = JSON.parse(await fetchText(`${releasesApi}/releases?per_page=100`, signal)) as { tag_name: string; draft: boolean }[];
      let newest: string | null = null;
      for (const release of releases) {
        const match = RC_TAG.exec(release.tag_name);
        if (match && !release.draft && (newest === null || compareVersions(match[1]!, newest) > 0)) newest = match[1]!;
      }
      if (newest === null) throw new Error("the rc channel has no release yet");
      return { version: newest, base: `${releasesUrl}/releases/download/v${newest}` };
    }
    const base = this.channel === "dev" ? `${releasesUrl}/releases/download/dev` : `${releasesUrl}/releases/latest/download`;
    const version = (await fetchText(`${base}/VERSION`, signal)).trim();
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
    const lock = this.file("update.lock");
    mkdirSync(this.options.stateDir, { recursive: true });
    for (let attempt = 0; attempt < 2; attempt++) {
      let fd: number;
      try {
        fd = openSync(lock, "wx");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        const holder = Number.parseInt(readFileSafe(lock), 10);
        if (Number.isInteger(holder) && isRunning(holder)) return null;
        rmSync(lock, { force: true });
        continue;
      }
      try {
        writeSync(fd, String(process.pid));
      } finally {
        closeSync(fd);
      }
      try {
        return work();
      } finally {
        rmSync(lock, { force: true });
      }
    }
    return null;
  }

  /**
   * Looks for a newer build on the channel and, when there is one, downloads it, checks it
   * against the release's checksums and keeps it for the next swap. Unless `force`, does
   * nothing when the last look was less than an hour ago. Never throws: with no network,
   * tmb runs the version it has. `onProgress` hears each stage as it starts and the bytes as
   * they arrive.
   */
  async check(options: { force?: boolean; signal?: AbortSignal; onProgress?: OnUpdateProgress } = {}): Promise<{ outcome: "off" | "skipped" | "current" | "staged" | "failed"; version?: string; error?: string }> {
    if (!this.active) return { outcome: "off" };
    const last = readJson<{ at: string }>(this.file("check.json"));
    if (!options.force && last && Date.now() - Date.parse(last.at) < CHECK_INTERVAL_MS) return { outcome: "skipped" };
    const result = await this.look(options.signal, options.onProgress);
    // The outcome of the last look, for `tmb update` and for anyone finding out why nothing was kept.
    try {
      writeJson(this.file("last-check.json"), { at: new Date().toISOString(), version: this.options.version, ...result });
    } catch {
      // Best effort: a state folder that cannot be written fails the next step anyway.
    }
    return result;
  }

  private async look(signal?: AbortSignal, onProgress?: OnUpdateProgress): Promise<{ outcome: "current" | "staged" | "failed"; version?: string; error?: string }> {
    try {
      onProgress?.({ stage: "checking", channel: this.channel });
      const release = await this.latest(signal);
      const kept = this.staged();
      let outcome: { outcome: "current" | "staged"; version: string };
      if (!this.replaces(release.version)) {
        // Nothing on the channel replaces this tmb, so no kept build should either.
        this.withLock(() => this.discardStaged());
        outcome = { outcome: "current", version: release.version };
      } else if (kept && kept.version === release.version && this.keptStillMatches(kept, onProgress)) {
        outcome = { outcome: "staged", version: kept.version };
      } else {
        await this.download(release, signal, onProgress);
        outcome = { outcome: "staged", version: release.version };
      }
      // Only a finished look counts toward the hour: one cut short by a session's end is tried again.
      writeJson(this.file("check.json"), { at: new Date().toISOString(), channel: this.channel });
      return outcome;
    } catch (error) {
      return { outcome: "failed", error: error instanceof Error ? error.message : String(error) };
    }
  }

  /** True when the kept build still matches its checksum, said as already downloaded, then verified. */
  private keptStillMatches(kept: Staged, onProgress?: OnUpdateProgress): boolean {
    onProgress?.({ stage: "downloaded", version: kept.version });
    onProgress?.({ stage: "verifying" });
    return sha256Of(kept.file) === kept.sha256;
  }

  private async download(release: Release, signal?: AbortSignal, onProgress?: OnUpdateProgress): Promise<void> {
    const asset = assetName();
    const sums = await fetchText(`${release.base}/SHA256SUMS`, signal);
    // The raw build's line is the trust anchor, also for the decompressed .gz copy.
    const expected = checksumOf(sums, asset);
    if (!expected) throw new Error(`no checksum for ${asset} in ${release.base}/SHA256SUMS`);
    const { response, gzip } = await fetchBuild(release.base, asset, checksumOf(sums, `${asset}.gz`) !== null, signal);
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

  /** Marks a session as running in `projectDir` on build `version` (this tmb's unless given) until `endSession`, and remembers the project. */
  startSession(projectDir: string, pid: number = process.pid, info: { build?: string; ancestors?: number[]; hostSession?: Lease["hostSession"] } = {}): void {
    const lease: Lease = { pid, project: projectDir, startedAt: new Date().toISOString(), build: info.build ?? this.options.version, title: null, ancestors: info.ancestors ?? [], hostSession: info.hostSession ?? null, moveError: null, waitReason: null };
    writeJson(path.join(this.leaseDir, `${pid}.json`), lease);
    // One file per project, so sessions starting together never lose one another's project.
    const name = createHash("sha256").update(projectDir).digest("hex").slice(0, 32);
    writeJson(path.join(this.file("projects"), `${name}.json`), { project: projectDir });
  }

  /** Changes a running session's lease: the build it moved to, its title, why a move failed. */
  updateSession(pid: number, change: Partial<Omit<Lease, "pid" | "project" | "startedAt">>): void {
    const file = path.join(this.leaseDir, `${pid}.json`);
    const lease = readJson<Lease>(file);
    if (lease) writeJson(file, { ...lease, ...change });
  }

  endSession(pid: number = process.pid): void {
    rmSync(path.join(this.leaseDir, `${pid}.json`), { force: true });
  }

  /** The tmb sessions still running, other than the one of process `except`. Leases of ended processes are cleared. */
  leases(except: number = process.pid): Lease[] {
    if (!existsSync(this.leaseDir)) return [];
    const live: Lease[] = [];
    for (const name of readdirSync(this.leaseDir)) {
      const lease = readJson<Lease>(path.join(this.leaseDir, name));
      if (!lease || typeof lease.pid !== "number") continue;
      if (lease.pid === except) continue;
      if (isRunning(lease.pid)) live.push(lease);
      else rmSync(path.join(this.leaseDir, name), { force: true });
    }
    return live;
  }

  /** The host sessions of every tmb session still running, this one included: the sessions whose runs are live (move-rule.ts). */
  liveHostSessions(): HostSession[] {
    return this.leases(-1).flatMap((lease) => lease.hostSession ?? []);
  }

  /** True when a tmb session of `projectDir` still runs whose host session id is unknown (Codex's tool server names none), so its runs cannot be told from the dead ones' (move-rule.ts). */
  unknownSessionIn(projectDir: string): boolean {
    const project = path.resolve(projectDir);
    return this.leases(-1).some((lease) => lease.hostSession == null && path.resolve(lease.project) === project);
  }

  /** Projects of the tmb sessions still running, other than the one of process `except`. */
  liveSessions(except: number = process.pid): string[] {
    return this.leases(except).map((lease) => lease.project);
  }

  /**
   * The build a running session pins `projectDir` to, when it is not this tmb's: while a session
   * there cannot move yet, every tmb call there runs that build until the session moves or ends.
   * Null when nothing pins it, when another session there already runs this tmb, or when every
   * lagging session may move by the move rule (move-rule.ts): no task has a live run, or only
   * other sessions' do and the installed build has the record's schema. The pin protects work
   * under way, so a task in progress with no live run never holds a project back, and with no
   * session of the project running nothing does. Null too when the record's schema is newer
   * than the kept build reads: that build would refuse every call. When either schema version
   * cannot be read, the pin stays.
   */
  pinOf(projectDir: string): string | null {
    return this.holdOf(projectDir)?.build ?? null;
  }

  /** What holds `projectDir` on a build other than this tmb's (`pinOf`), for telling a person how to free it; null when nothing does. */
  holdOf(projectDir: string): PinHold | null {
    const project = path.resolve(projectDir);
    const lagging = this.leases().filter((candidate) => path.resolve(candidate.project) === project);
    // A session already on this build may have moved the record on, which an older build cannot
    // read: the project then runs this build, and its other sessions move at their next tool call.
    if (lagging.length === 0 || lagging.some((lease) => (lease.build ?? this.options.version) === this.options.version)) return null;
    // Asked only once a session lags, and without upgrading the record the lagging build still
    // serves. A record that cannot say keeps the pin.
    const waits = lagging.flatMap((lease) => {
      const reason = this.waitOf(lease);
      return reason === null ? [] : [{ lease, reason }];
    });
    if (waits.length === 0) return null;
    // Only a session with a live run of its own holds; the others wait on it, and are named only when none does (a record that cannot be read).
    const holders = waits.filter(({ lease }) => (projectTasks(path.resolve(lease.project), lease.hostSession ?? null, null, this.liveHostSessions(), this.unknownSessionIn(lease.project))?.own ?? 0) > 0);
    const sessions = holders.length > 0 ? holders : waits;
    const build = sessions[0]!.lease.build ?? this.options.version;
    const record = recordSchemaOf(project);
    const kept = record === null ? null : installedSchemaOf(this.keptFile(build));
    if (record !== null && kept !== null && record > kept) return null;
    return { build, project, sessions, tasks: liveTasksOf(project, this.liveHostSessions(), this.unknownSessionIn(project)) };
  }

  /** Why the session of `lease` may not move to the installed build now (move-rule.ts); null when it may. */
  private waitOf(lease: Lease): string | null {
    const project = path.resolve(lease.project);
    // A record this tmb cannot open, as one a newer tmb made, cannot say what is open: the pin stays.
    const open = projectHasOpenTask(project);
    if (open === false) return null;
    if (open === null) return "the record cannot be read";
    const target = this.options.target;
    return moveWait(projectTasks(project, lease.hostSession ?? null, null, this.liveHostSessions(), this.unknownSessionIn(project)), () => (target ? installedSchemaOf(target) : null), null);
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
   * failed, the reason its tool server recorded for waiting, or, for a session from a build that
   * records none, the move rule's answer now (move-rule.ts). With no live run holding it its
   * project is not pinned (`pinOf`), which the reason says.
   */
  waiting(version: string): { lease: Lease; reason: string }[] {
    return this.leases(-1)
      .filter((lease) => lease.build !== undefined && lease.build !== version)
      .map((lease) => {
        if (lease.moveError) return { lease, reason: `it could not move: ${lease.moveError}` };
        if (lease.waitReason) return { lease, reason: lease.waitReason };
        const wait = this.waitOf(lease);
        return { lease, reason: wait === null ? `it moves at its next tool call; no run of its own holds it there, so commands typed there already run ${version}` : `it waits: ${wait}` };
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
   * it: only `tmb update`, which checks and installs in one go, passes it. A session checks at its
   * start and installs at its end, hours later, so its copy is always hashed again.
   */
  apply(options: { except?: number; onProgress?: OnUpdateProgress; trustVerified?: boolean } = {}): { outcome: "off" | "none" | "waiting" | "applied" | "failed"; version?: string; reason?: string } {
    if (!this.active) return { outcome: "off" };
    const staged = this.staged();
    if (!staged) return { outcome: "none" };
    const target = this.options.target!;
    const except = options.except ?? process.pid;
    const verified = options.trustVerified === true && this.verifiedHere !== null && this.verifiedHere.file === staged.file && this.verifiedHere.sha256 === staged.sha256;
    const swapped = this.withLock(() => {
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
        if (this.leases(except).some((lease) => (lease.build ?? this.options.version) === this.options.version)) this.keepInstalled(this.options.version);
        const old = `${target}.old`;
        const movedAside = IS_WINDOWS && existsSync(target);
        if (movedAside) {
          // A running .exe cannot be replaced on Windows, but it can be renamed out of the way.
          rmSync(old, { force: true });
          renameSync(target, old);
        }
        try {
          renameSync(next, target);
        } catch (error) {
          if (movedAside) renameSync(old, target);
          throw error;
        }
        this.discardStaged();
        this.verifiedHere = null;
        return { outcome: "applied" as const, version: staged.version };
      } catch (error) {
        return { outcome: "failed" as const, version: staged.version, reason: error instanceof Error ? error.message : String(error) };
      } finally {
        rmSync(next, { force: true });
      }
    });
    return swapped ?? { outcome: "waiting", version: staged.version, reason: "another tmb is updating" };
  }

  /** Removes what an earlier swap left: the old Windows executable once it no longer runs, and copies of ended swaps. */
  tidy(): void {
    const target = this.options.target;
    if (!target) return;
    const base = path.basename(target);
    const copies = (readdirSafe(path.dirname(target)))
      .map((entry) => ({ entry, pid: entry.startsWith(`${base}.`) && entry.endsWith(".new") ? Number(entry.slice(base.length + 1, -4)) : NaN }))
      .filter(({ pid }) => Number.isInteger(pid) && pid !== process.pid && !isRunning(pid))
      .map(({ entry }) => path.join(path.dirname(target), entry));
    for (const leftover of [`${target}.old`, ...copies]) {
      try {
        if (statSync(leftover, { throwIfNoEntry: false })) rmSync(leftover, { force: true });
      } catch {
        // Still running on Windows: removed after a later start.
      }
    }
  }
}
