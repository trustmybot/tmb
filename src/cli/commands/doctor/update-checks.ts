// The machine's checks of updating: the old builds kept on disk, a downloaded update not yet
// applied, session entries of ended processes, and files an update left half-way
// (trustmybot/tmb#160). Each reads only; a fix runs only after the Human's yes.
import { existsSync, readFileSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { botobStateRoot, formatBytes, keptBuilds, type LastLook, lastSharedBotobOutcome, readUpdateMode, sessionEntries, updateModeText } from "../../updates/index.ts";
import { finding, readdirSafe } from "./program-checks.ts";
import { type DoctorEnv, type Finding, OLD_BOTOB_CHECK } from "./types.ts";
import { leftOldBotob, resolveBotobHome } from "../../program/index.ts";
import { cleanMessageOf, DAY_MS, takeLock } from "../../../engine/index.ts";

const UPDATE_LOCK = "update.lock";

function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as T;
  } catch {
    return null;
  }
}

function sessionsNamed(projects: string[]): string {
  const unique = [...new Set(projects)];
  return unique.length === 1 ? `a session in ${unique[0]}` : `${projects.length} sessions, in ${unique.join(", ")}`;
}

export function oldBuildChecks(env: DoctorEnv): Finding[] {
  const builds = keptBuilds(env.stateDir, env.isRunning).filter((build) => build.version !== env.version);
  if (builds.length === 0) return [finding("old builds", { status: "ok", summary: "no old build is kept on disk" })];
  const unused = builds.filter((build) => build.usedBy.length === 0);
  const findings: Finding[] = [];
  for (const build of builds) {
    if (build.usedBy.length > 0) {
      findings.push(finding("old builds", { status: "ok", summary: `${env.program.name} ${build.version} (${formatBytes(build.bytes)}) is kept: ${sessionsNamed(build.usedBy.map((entry) => entry.project))} still uses it` }));
    }
  }
  if (unused.length >= 2) {
    const name = env.program.name;
    const total = formatBytes(unused.reduce((sum, build) => sum + build.bytes, 0));
    const versions = unused.map((build) => build.version).join(", ");
    findings.push(finding("old builds", {
      status: "warn",
      summary: `${unused.length} old builds (${total}) are kept on disk and no session uses them: ${name} ${versions}`,
      fix: {
        say: `delete them with \`${name} doctor --fix\``,
        ask: `Delete ${unused.length} old builds no session uses (${total}): ${name} ${versions}?`,
        about: unused.map((build) => build.version).join(","),
        label: `${unused.length} old builds`,
        detail: `Delete ${name} ${versions} and free ${total}; no running session uses them`,
        where: path.dirname(unused[0]!.dir),
        touches: unused.map((build) => build.dir),
        apply: () => {
          // Checked again at the moment of deleting: a session may have started on one since.
          const now = keptBuilds(env.stateDir, env.isRunning);
          const deleted: string[] = [];
          const kept: string[] = [];
          for (const build of unused) {
            const current = now.find((candidate) => candidate.version === build.version);
            if (current && current.usedBy.length > 0) {
              kept.push(`${build.version} (${sessionsNamed(current.usedBy.map((entry) => entry.project))} started on it meanwhile)`);
              continue;
            }
            rmSync(build.dir, { recursive: true, force: true });
            deleted.push(build.version);
          }
          const didDelete = deleted.length > 0 ? `Deleted ${deleted.length} old build${deleted.length === 1 ? "" : "s"}: ${deleted.join(", ")}.` : "Deleted no old build.";
          const said = kept.length > 0 ? `${didDelete} Kept ${kept.join("; ")}.` : didDelete;
          return deleted.length === 0 ? { kept: said } : said;
        },
      },
    }));
    return findings;
  }
  for (const build of unused) {
    const size = formatBytes(build.bytes);
    findings.push(finding("old builds", {
      status: "warn",
      summary: `${env.program.name} ${build.version} (${size}) is kept on disk and no session uses it`,
      fix: {
        say: `delete it with \`${env.program.name} doctor --fix\``,
        ask: `Delete the old build ${env.program.name} ${build.version} (${size}) at ${build.dir}?`,
        about: build.version,
        label: `Old build ${build.version}`,
        detail: `Delete it and free ${size}; no running session uses it`,
        where: build.dir,
        touches: [build.dir],
        apply: () => {
          // Asked again at the moment of deleting: a session may have started on it since.
          const now = keptBuilds(env.stateDir, env.isRunning).find((kept) => kept.version === build.version);
          if (now && now.usedBy.length > 0) return { kept: `Kept ${build.version}: ${sessionsNamed(now.usedBy.map((entry) => entry.project))} started on it meanwhile.` };
          rmSync(build.dir, { recursive: true, force: true });
          return `Deleted the old build ${build.version} (${size}).`;
        },
      },
    }));
  }
  return findings;
}

type Staged = { version?: unknown; from?: unknown; file?: unknown };
type LastCheck = { [key in keyof LastLook]?: unknown };

const lastCheckOf = (env: DoctorEnv) => readJson<LastCheck>(path.join(env.stateDir, "last-check.json"));

/** That looks for an update, or their installs, failed for a day in which sessions were in use, and why; else null: one lost network needs nothing done. */
export function failingUpdatesLine(env: DoctorEnv): string | null {
  const last = lastCheckOf(env);
  if (env.installed === null || env.program.channel === null || readUpdateMode(env.stateDir).mode === "off") return null;
  if (last?.outcome !== "failed" || !(Date.parse(String(last.at)) - Date.parse(String(last.failingSince)) >= DAY_MS)) return null;
  return `updates have failed since ${String(last.failingSince)}: ${String(last.error)}`;
}

/** What the last look for an update came to, in a few words; one that failed has a finding of its own. */
function lastLookText(last: LastCheck | null): string {
  if (typeof last?.outcome !== "string") return "no look for an update was made yet";
  const did: Record<string, string> = { current: "found nothing newer", staged: `kept ${String(last.version)}`, installed: `installed ${String(last.version)}`, failed: "failed" };
  const codeGraph = typeof last.codeGraphError === "string" ? `; it brought no newer code-graph: ${last.codeGraphError}` : "";
  return `the last look, at ${String(last.at)}, ${did[last.outcome] ?? last.outcome}${codeGraph}`;
}

/** A build's number on its channel: the N of 0.1.0-dev.N, with the version before it. */
function buildNumber(version: string): { line: string; n: number } | null {
  const found = /^(.*-[0-9A-Za-z]+)\.(\d+)$/.exec(version);
  return found === null ? null : { line: found[1]!, n: Number(found[2]) };
}

/**
 * How far the installed build is behind the newer one, in builds when both are numbered on one
 * line, and in days between the two files' arrival (trustmybot/tmb#257); null when neither is known.
 */
export function howFarBehind(installed: string, newer: string, installedFile: string, newerFile: string): string | null {
  const parts: string[] = [];
  const from = buildNumber(installed);
  const to = buildNumber(newer);
  if (from !== null && to !== null && from.line === to.line && to.n > from.n) parts.push(`${to.n - from.n} build${to.n - from.n === 1 ? "" : "s"}`);
  try {
    const days = Math.floor((statSync(newerFile).mtimeMs - statSync(installedFile).mtimeMs) / DAY_MS);
    if (days >= 1) parts.push(`${days} day${days === 1 ? "" : "s"}`);
  } catch {
    // A file that cannot be read gives no days.
  }
  return parts.length === 0 ? null : `${parts.join(" and ")} behind`;
}

/** What the last install or update of the shared BoToB came to; nothing before the first one. */
function botobFinding(env: DoctorEnv): Finding[] {
  const last = lastSharedBotobOutcome(botobStateRoot(env.stateDir));
  switch (last?.status) {
    case "installed":
      return [finding("BoToB", { status: "ok", summary: `BoToB ${last.version} was installed at ${last.at}` })];
    case "updated":
      return [finding("BoToB", { status: "ok", summary: `BoToB was updated from ${last.from} to ${last.version} at ${last.at}` })];
    case "current":
      return [finding("BoToB", { status: "ok", summary: `BoToB ${last.version} was up to date at ${last.at}` })];
    case "problem": {
      const command = `\`${env.program.name} update\``;
      const { mode } = readUpdateMode(env.stateDir);
      const retry = mode === "auto" ? `TMB tries again at its next look, and ${command} tries now` : `the update mode is ${mode}, so ${command} tries again`;
      return [finding("BoToB", {
        status: "warn",
        summary: `the last install or update of BoToB, at ${last.at}, failed: ${last.reason}`,
        fix: { say: last.passes ? `this can pass by itself: ${retry}` : `this does not pass by itself: do what the reason says, then run ${command}` },
      })];
    }
    default:
      return [];
  }
}

/** A BoToB build or pin of tmb's own that an earlier version left. It asks the shared program, so a session start leaves it out. */
export function oldBotobCheck(env: DoctorEnv): Finding[] {
  const variables = env.codeGraph?.env;
  // Without the variables of the run it would ask the program of whoever runs this process.
  if (variables === undefined || env.installed === null || env.program.channel !== "dev" || env.platform !== "darwin") return [];
  const left = leftOldBotob(variables, env.stateDir);
  if (left === null) return [];
  const summary = "an earlier TMB left BoToB files of its own, which this version does not use";
  return [finding(OLD_BOTOB_CHECK, {
    status: "warn",
    summary: left.obstacle === null ? summary : `${summary}, and TMB cannot remove them yet: ${left.obstacle}`,
    details: left.files,
    fix: { say: left.obstacle === null ? `the next \`${env.program.name} update\` removes them` : `once that is solved, the next \`${env.program.name} update\` removes them` },
  })];
}

export function updateCheck(env: DoctorEnv): Finding[] {
  const name = env.program.name;
  if (env.installed === null || env.program.channel === null) {
    return [finding("update", { status: "ok", summary: env.installed === null ? "runs from source and does not update itself" : `${name} is pinned to ${env.version} and never updates itself` })];
  }
  const findings: Finding[] = [];
  const staged = readJson<Staged>(path.join(env.stateDir, "staged.json"));
  const file = typeof staged?.file === "string" ? staged.file : null;
  if (staged && typeof staged.version === "string" && file !== null && existsSync(file) && staged.version !== env.version) {
    if (staged.from !== env.version) {
      findings.push(finding("update", {
        status: "warn",
        summary: `${name} ${staged.version} is downloaded, but ${typeof staged.from === "string" ? staged.from : "another version"} downloaded it, so it never applies to ${env.version}`,
        fix: { say: `\`${name} update\` looks again and keeps the right one` },
      }));
    } else {
      // In the other modes it waits as the Human chose, and was told of.
      const { mode } = readUpdateMode(env.stateDir);
      const why = mode === "auto" ? "an open session's next look, or a session's end, installs it" : `the update mode is ${mode}, so it waits for \`${name} update\``;
      const behind = howFarBehind(env.version, staged.version, env.installed, file);
      findings.push(finding("update", {
        status: "ok",
        summary: `${name} ${staged.version} is downloaded and not applied yet${behind === null ? "" : `; the installed ${env.version} is ${behind}`}: ${why}`,
        fix: { say: `\`${name} update\`` },
      }));
    }
  }
  const last = lastCheckOf(env);
  if (last?.outcome === "failed") {
    findings.push(finding("update", {
      status: failingUpdatesLine(env) === null ? "ok" : "warn",
      summary: `the last look for an update${typeof last.at === "string" ? `, at ${last.at},` : ""} failed: ${typeof last.error === "string" ? last.error : "no reason kept"}${typeof last.failingSince === "string" ? `; failing since ${last.failingSince}` : ""}`,
      fix: { say: `\`${name} update\` looks again now` },
    }));
  }
  if (env.program.channel === "dev") {
    const folder = resolveBotobHome(env.codeGraph?.env ?? process.env, env.stateDir);
    if (env.platform === "darwin" && "reason" in folder) findings.push(finding("BoToB folder", { status: "warn", summary: folder.reason, fix: { say: folder.fix } }));
    findings.push(...botobFinding(env));
  }
  const waiting = findings.length === 0 ? "no downloaded update is waiting; " : "";
  findings.push(finding("update", { status: "ok", summary: `${waiting}the update mode is ${updateModeText(env.stateDir)}; ${lastLookText(last)}` }));
  return findings;
}

export function staleSessionsCheck(env: DoctorEnv): Finding {
  const stale = sessionEntries(env.stateDir).filter((entry) => !env.isRunning(entry.pid));
  if (stale.length === 0) return finding("session entries", { status: "ok", summary: "every session entry names a running process" });
  return finding("session entries", {
    status: "warn",
    summary: `${stale.length} session entr${stale.length === 1 ? "y names a process" : "ies name processes"} that ended`,
    details: stale.map((entry) => `process ${entry.pid}, in ${entry.project}${entry.startedAt ? `, started ${entry.startedAt}` : ""}`),
    fix: {
      say: `remove them with \`${env.program.name} doctor --fix\``,
      ask: `Remove ${stale.length} session entr${stale.length === 1 ? "y" : "ies"} of ended processes?`,
      about: "ended",
      label: `${stale.length} ended session entr${stale.length === 1 ? "y" : "ies"}`,
      detail: "Remove what sessions whose process ended left; no session is touched",
      where: path.dirname(stale[0]!.file),
      touches: stale.map((entry) => entry.file),
      apply: () => {
        const gone = stale.filter((entry) => !env.isRunning(entry.pid));
        for (const entry of gone) rmSync(entry.file, { force: true });
        return `Removed ${gone.length} session entr${gone.length === 1 ? "y" : "ies"}.`;
      },
    },
  });
}

/** Files an update that stopped half-way left: copies of ended swaps, a lock of an ended process, cut-short downloads and writes. */
export function updateLeftovers(env: DoctorEnv): string[] {
  const left: string[] = [];
  const pidOf = (text: string) => (/^\d+$/.test(text) ? Number(text) : NaN);
  if (env.installed !== null) {
    const dir = path.dirname(env.installed);
    const base = path.basename(env.installed);
    if (existsSync(`${env.installed}.old`)) left.push(`${env.installed}.old`);
    for (const entry of readdirSafe(dir)) {
      if (!entry.startsWith(`${base}.`) || !entry.endsWith(".new")) continue;
      const pid = pidOf(entry.slice(base.length + 1, -4));
      if (Number.isInteger(pid) && !env.isRunning(pid)) left.push(path.join(dir, entry));
    }
  }
  const lock = path.join(env.stateDir, UPDATE_LOCK);
  if (existsSync(lock)) {
    let holder = NaN;
    try {
      holder = pidOf(readFileSync(lock, "utf8").trim());
    } catch {
      // Unreadable: treated as left over.
    }
    if (!Number.isInteger(holder) || !env.isRunning(holder)) left.push(lock);
  }
  for (const dir of [env.stateDir, path.join(env.stateDir, "sessions"), path.join(env.stateDir, "dashboards"), path.join(env.stateDir, "projects"), path.join(env.stateDir, "staged")]) {
    for (const entry of readdirSafe(dir)) {
      const tmp = /\.(\d+)\.tmp$/.exec(entry);
      if (entry.endsWith(".part") || (tmp && !env.isRunning(Number(tmp[1])))) left.push(path.join(dir, entry));
    }
  }
  return left;
}

export function leftoversCheck(env: DoctorEnv): Finding {
  const left = updateLeftovers(env);
  if (left.length === 0) return finding("update leftovers", { status: "ok", summary: "no update stopped half-way" });
  return finding("update leftovers", {
    status: "warn",
    summary: `an update stopped half-way and left ${left.length} file${left.length === 1 ? "" : "s"}`,
    details: left,
    fix: {
      say: `remove them with \`${env.program.name} doctor --fix\``,
      ask: `Remove ${left.length} file${left.length === 1 ? "" : "s"} an update left?`,
      about: "files",
      label: `${left.length} file${left.length === 1 ? "" : "s"} an update left`,
      detail: "Remove what an update that stopped half-way left",
      where: env.stateDir,
      touches: left,
      apply: () => {
        const problems: string[] = [];
        for (const file of left) {
          try {
            // Another tmb may have taken the lock over since: only one still left is taken, and let go.
            if (path.basename(file) === UPDATE_LOCK) takeLock(file)?.();
            else rmSync(file, { force: true });
          } catch (error) {
            // A Windows program still running cannot be removed: a later start does it.
            problems.push(`${file}: ${cleanMessageOf(error)}`);
          }
        }
        if (problems.length === 0) return `Removed ${left.length} file${left.length === 1 ? "" : "s"}.`;
        const said = `Removed ${left.length - problems.length}; kept ${problems.join("; ")}.`;
        return problems.length === left.length ? { kept: said } : said;
      },
    },
  });
}
