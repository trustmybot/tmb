// The machine's checks of the program itself: where it is installed and whether it is the one on
// the PATH, the other tmb programs beside it, and its state folder (trustmybot/tmb#160). It also
// holds the machine finding and the folder listing the update checks share.
import { accessSync, constants, existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { buildsDir } from "../../updates/index.ts";
import { CHANNELS, programName } from "../../../engine/index.ts";
import type { DoctorEnv, Finding } from "./types.ts";

const INSTALLER = {
  unix: "https://github.com/trustmybot/tmb-releases/releases/download/dev/install.sh",
  windows: "https://github.com/trustmybot/tmb-releases/releases/download/dev/install.ps1",
};

export const finding = (check: string, rest: Omit<Finding, "check" | "scope">): Finding => ({ check, scope: "machine", ...rest });

export function readdirSafe(dir: string): string[] {
  try {
    return readdirSync(dir).sort();
  } catch {
    return [];
  }
}

function real(file: string): string {
  try {
    return realpathSync(file);
  } catch {
    return path.resolve(file);
  }
}

/** Looks a program up on `searchPath`, as a shell would; null when none of its folders holds it. */
export function whichOn(name: string, searchPath: string, platform: NodeJS.Platform): string | null {
  const names = platform === "win32" ? [`${name}.exe`, name] : [name];
  for (const dir of searchPath.split(path.delimiter).filter((part) => part !== "")) {
    for (const candidate of names) {
      const file = path.join(dir, candidate);
      const stat = statSync(file, { throwIfNoEntry: false });
      if (!stat?.isFile()) continue;
      if (platform !== "win32") {
        try {
          accessSync(file, constants.X_OK);
        } catch {
          continue;
        }
      }
      return file;
    }
  }
  return null;
}

/** The step that installs this program again, so the one on the PATH is it. */
export function installStep(env: DoctorEnv): string {
  // tmb-local is built from a checkout; no installer makes it.
  if (env.program.name === programName("local")) return "`bun run install:local` in the tmb checkout it was built from";
  const pinned = env.program.channel === null ? env.version : null;
  const channel = env.program.channel ?? "stable";
  if (env.platform === "win32") {
    const vars = [`$env:TMB_CHANNEL = '${channel}'`, ...(pinned ? [`$env:TMB_INSTALL_VERSION = '${pinned}'`] : [])].join("; ");
    return `${vars}; irm ${INSTALLER.windows} | iex`;
  }
  const vars = [`TMB_CHANNEL=${channel}`, ...(pinned ? [`TMB_INSTALL_VERSION=${pinned}`] : [])].join(" ");
  return `curl -fsSL ${INSTALLER.unix} | ${vars} sh`;
}

export function programCheck(env: DoctorEnv): Finding {
  const name = env.program.name;
  const follows = env.program.channel !== null ? `on the ${env.program.channel} channel` : name === programName("local") ? "built on this machine, on no channel" : "pinned to this version";
  if (env.installed === null) return finding("program", { status: "ok", summary: `${name} ${env.version}, ${follows}, runs from source` });
  const where = `${name} ${env.version}, ${follows}, installed at ${env.installed}`;
  const onPath = whichOn(name, env.path, env.platform);
  if (onPath === null) {
    return finding("program", {
      status: "warn",
      summary: `${where}; no ${name} is on the PATH, so hosts and git cannot run it by name`,
      fix: { say: `add ${path.dirname(env.installed)} to your PATH, or install it again: ${installStep(env)}` },
    });
  }
  // A project whose sessions have not moved yet runs the build kept for them, which the installed
  // file hands over to: that is not a second install.
  const kept = path.relative(real(buildsDir(env.stateDir)), real(env.installed));
  if (!kept.startsWith("..") && !path.isAbsolute(kept)) {
    const newer = env.versionOf(onPath);
    return finding("program", {
      status: "ok",
      summary: `${name} ${env.version}, ${follows}: the build kept for this project's running sessions; the ${name} on the PATH${newer === null ? "" : ` is ${newer}, and`} hands over to it until they move`,
    });
  }
  if (real(onPath) !== real(env.installed)) {
    return finding("program", {
      status: "warn",
      summary: `${where}; the ${name} on the PATH is another file, ${onPath}`,
      fix: { say: `install it again, so one ${name} is on the PATH: ${installStep(env)}` },
    });
  }
  return finding("program", { status: "ok", summary: `${where}; it is the ${name} on the PATH` });
}

const PINNED = /^tmb-\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?(?:\.exe)?$/i;

export function otherProgramsCheck(env: DoctorEnv): Finding {
  // Every channel's program and tmb-local, the program built on this machine, are looked up by name.
  const names = new Set([...CHANNELS.map((channel) => programName(channel)), programName("local")]);
  for (const dir of env.path.split(path.delimiter).filter((part) => part !== "")) {
    for (const entry of readdirSafe(dir)) if (PINNED.test(entry)) names.add(entry.replace(/\.exe$/i, ""));
  }
  names.delete(env.program.name);
  const lines: string[] = [];
  for (const name of [...names].sort()) {
    const file = whichOn(name, env.path, env.platform);
    if (file === null) continue;
    const answer = env.versionOf(file);
    const version = answer?.split(/\s+/)[1];
    lines.push(`${name} ${version ?? "(did not say its version)"} at ${file}`);
  }
  if (lines.length === 0) return finding("other programs", { status: "ok", summary: "no other tmb program is on the PATH" });
  return finding("other programs", { status: "ok", summary: `${lines.length} other tmb program${lines.length === 1 ? " is" : "s are"} installed side by side`, details: lines });
}

export function stateFolderCheck(env: DoctorEnv): Finding {
  const dir = env.stateDir;
  const stat = statSync(dir, { throwIfNoEntry: false });
  const repair = env.platform === "win32" ? `give your user full control of ${dir}` : `chmod u+rwx '${dir}'`;
  if (stat === undefined) {
    let parent = path.dirname(dir);
    while (!existsSync(parent) && path.dirname(parent) !== parent) parent = path.dirname(parent);
    try {
      accessSync(parent, constants.W_OK);
      return finding("state folder", { status: "ok", summary: `${dir} is not made yet; tmb makes it when it first needs it` });
    } catch {
      return finding("state folder", { status: "fail", summary: `${dir} does not exist and ${parent} cannot be written, so tmb cannot keep its state`, fix: { say: `make ${dir} and give your user write access to it` } });
    }
  }
  if (!stat.isDirectory()) return finding("state folder", { status: "fail", summary: `${dir} is a file, not a folder`, fix: { say: `move the file ${dir} away; tmb makes the folder again` } });
  try {
    accessSync(dir, constants.R_OK | constants.W_OK | (env.platform === "win32" ? 0 : constants.X_OK));
    return finding("state folder", { status: "ok", summary: `${dir} can be read and written` });
  } catch (error) {
    // EPERM, not EACCES: the folder's own permissions allow it, and something around this
    // process, such as a sandbox, denies it. chmod would change nothing.
    if ((error as NodeJS.ErrnoException).code === "EPERM") {
      return finding("state folder", {
        status: "fail",
        summary: `${dir} cannot be read and written from here: its permissions allow it, so something around this process, such as a sandbox, denies it`,
        fix: { say: "run tmb outside that sandbox, or allow it to write the folder" },
      });
    }
    return finding("state folder", { status: "fail", summary: `${dir} cannot be read and written by you`, fix: { say: repair } });
  }
}
