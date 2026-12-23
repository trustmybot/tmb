// The `code-graph` command that comes with tmb: put on disk in the program's state folder, linked
// beside the program, read for doctor, and let go at uninstall. Each tmb program keeps its own copy;
// the one link beside them leads to the newest. A code-graph that is not tmb's is never touched.
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, type Stats, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { runningProgramOf } from "../../engine/index.ts";
import { BUILDS_DIR, compareVersions, type UpdaterOptions } from "../updates/index.ts";
import embeddedFiles, { type EmbeddedCodeGraph } from "./embedded-files.ts";
import { binaryName, copiesDir, discard, type Link, linkFile, LOCAL_PROGRAM, namesIn, newestOther, partsBelow, readLink, type Site, siteOf, writeLink } from "./link.ts";

/** Which install, as `updaterOptions` answers it. */
export type Install = Pick<UpdaterOptions, "version" | "target" | "stateDir" | "program" | "handedOver">;

/** What differs in a test. */
export type CodeGraphPorts = { env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform; embedded?: EmbeddedCodeGraph | null };

export type CodeGraphState =
  /** This tmb installs no code-graph: it runs from source, or is tmb-local. */
  | { state: "not-installed-by-this-tmb"; reason: string }
  | { state: "whole"; link: string; version: string }
  /** `placeCodeGraph` puts both right; `detail` says what is wrong. */
  | { state: "missing" | "damaged"; link: string; version: string; detail: string }
  /** The link leads to another program's code-graph, no older than this one's; null when it is not known whose. */
  | { state: "another-tmbs"; link: string; version: string; program: string | null }
  /** `carried` is the version this tmb would install. */
  | { state: "users"; link: string; leadsTo: string; version: string | null; carried: string };

const FROM_SOURCE = "this tmb runs from source and carries no code-graph command";

type Look = {
  site: Site;
  embedded: EmbeddedCodeGraph;
  dir: string;
  copy: "whole" | "missing" | "damaged";
  /** The files to write. */
  bad: EmbeddedCodeGraph["files"];
  link: Link;
};

/** What is on disk, from file sizes and modes alone: cheap enough for every session start. A string says why this tmb installs none. */
function look(install: Install, ports: CodeGraphPorts): Look | string {
  const embedded = ports.embedded === undefined ? embeddedFiles : ports.embedded;
  if (isLocal(install)) return `${LOCAL_PROGRAM} leaves the code-graph command to the installed tmb programs`;
  if (install.handedOver || isKeptBuild(install)) return "a kept build leaves the code-graph command to the installed tmb";
  if (embedded === null || install.target === null) return FROM_SOURCE;
  const platform = ports.platform ?? process.platform;
  const site = siteOf(install.target, install.stateDir, ports.env ?? process.env, platform);
  const dir = path.join(copiesDir(site.stateDir), embedded.version);
  const bad = embedded.files.filter((file) => !isWhole(path.join(dir, file.name), file.size));
  const copy = bad.length === 0 ? "whole" : statOf(dir) ? "damaged" : "missing";
  return { site, embedded, dir, copy, bad, link: readLink(site) };
}

function isLocal(install: Install): boolean {
  return (install.program ?? runningProgramOf(install.target, install.version)).name === LOCAL_PROGRAM;
}

/** Whether the program is one of the builds an update kept for running sessions, started by hand. */
function isKeptBuild(install: Install): boolean {
  return install.target !== null && partsBelow(install.stateDir, install.target)[0] === BUILDS_DIR;
}

/** Null when nothing can be read there; writing then says why. */
function statOf(file: string): Stats | null {
  try {
    return statSync(file);
  } catch {
    return null;
  }
}

function isWhole(file: string, size: number): boolean {
  const stat = statOf(file);
  return stat !== null && stat.isFile() && stat.size === size && (process.platform === "win32" || (stat.mode & 0o111) !== 0);
}

/** Whether this program takes the link: there is none, its own leads to another version, or another tmb's is broken or older. */
function takesLink(link: Link, version: string): boolean {
  if (link.kind === "none") return true;
  if (link.kind === "users") return false;
  return link.own ? link.version !== version : link.broken || compareVersions(link.version, version) < 0;
}

/**
 * Puts the code-graph command this tmb carries on disk and links it beside the program. Returns what it
 * did in one line, or null when all was in place or the command there is the user's. Throws, saying
 * what failed, when it cannot write.
 */
export function placeCodeGraph(install: Install, ports: CodeGraphPorts = {}): string | null {
  const found = look(install, ports);
  if (typeof found === "string") return found === FROM_SOURCE ? `${FROM_SOURCE}, so it installed none` : null;
  const { site, embedded, dir, copy, bad, link } = found;
  if (link.kind === "users") return null;

  const did: string[] = [];
  if (copy !== "whole") {
    writeFiles(dir, bad);
    did.push(`${copy === "missing" ? "installed" : "repaired"} code-graph ${embedded.version} in ${dir}`);
  }
  if (takesLink(link, embedded.version)) {
    writeLink(site, path.join(dir, binaryName(site.platform)));
    did.push(`${linkFile(site)} now runs code-graph ${embedded.version}`);
  }
  removeLeftovers(dir);
  return did.length === 0 ? null : did.join("; ");
}

/** Writes each file under a temporary name and renames it, so a write cut short is never taken for the file. */
function writeFiles(dir: string, files: EmbeddedCodeGraph["files"]): void {
  for (const { name, size, source, gzip } of files) {
    const file = path.join(dir, name);
    const partial = `${file}.${process.pid}.tmp`;
    try {
      mkdirSync(dir, { recursive: true });
      const bytes = readFileSync(source);
      writeFileSync(partial, gzip ? gunzipSync(bytes) : bytes);
      chmodSync(partial, 0o755);
      renameSync(partial, file);
    } catch (error) {
      discard(partial);
      // Another tmb session may have put the same file there first, and on Windows be running it.
      if (!isWhole(file, size)) throw new Error(`could not write ${file} (${(error as Error).message}); check the disk's free space and the folder's permissions, then try again`);
    }
  }
}

/** Removes the other versions and what a write cut short left. */
function removeLeftovers(dir: string): void {
  const versions = path.dirname(dir);
  const leftovers = [
    ...namesIn(versions).filter((name) => name !== path.basename(dir)).map((name) => path.join(versions, name)),
    ...namesIn(dir).filter((name) => name.endsWith(".tmp")).map((name) => path.join(dir, name)),
  ];
  for (const leftover of leftovers) discard(leftover);
}

/** How the code-graph command stands, changing nothing. "missing" and "damaged" are what `placeCodeGraph` would put right. */
export function codeGraphState(install: Install, ports: CodeGraphPorts = {}): CodeGraphState {
  const found = look(install, ports);
  if (typeof found === "string") return { state: "not-installed-by-this-tmb", reason: found };
  const { site, dir, copy, bad, link } = found;
  const { version } = found.embedded;
  const at = linkFile(site);
  if (link.kind === "users") return { state: "users", link: at, leadsTo: link.leadsTo, version: link.version, carried: version };
  if (copy === "missing") return { state: "missing", link: at, version, detail: `${dir} is not there` };
  if (copy === "damaged") return { state: "damaged", link: at, version, detail: `in ${dir}, ${bad.map((file) => file.name).join(", ")} is missing or damaged` };
  if (link.kind === "none") return { state: "missing", link: at, version, detail: `${at} is not there` };
  if (takesLink(link, version)) return { state: "missing", link: at, version, detail: `${at} leads to ${link.broken ? "a missing file" : `code-graph ${link.version}`}` };
  return link.own ? { state: "whole", link: at, version } : { state: "another-tmbs", link: at, version: link.version, program: link.program };
}

/** What an uninstall does with this program's own link: hands it to the newest code-graph of another tmb program, or deletes it. */
export type CodeGraphRelease = { readonly link: string; readonly handedTo: { readonly program: string; readonly version: string; readonly binary: string } | null };

/** What `releaseCodeGraph` would do, changing nothing; null when the link is not this program's. */
export function codeGraphRelease(install: Install, ports: CodeGraphPorts = {}): CodeGraphRelease | null {
  const found = ownLink(install, ports);
  return found === null ? null : { link: linkFile(found), handedTo: newestOther(found) };
}

/** Where this program's own link is; null when the link there is not its own. */
function ownLink(install: Install, ports: CodeGraphPorts): Site | null {
  if (install.target === null || isLocal(install)) return null;
  const site = siteOf(install.target, install.stateDir, ports.env ?? process.env, ports.platform ?? process.platform);
  const link = readLink(site);
  return link.kind === "tmb" && link.own ? site : null;
}

/**
 * For an uninstall, before the state folder goes: does what `codeGraphRelease` answers. Returns what it
 * did in one line, or null when the link is not this program's. Throws, saying what failed, when it cannot.
 */
export function releaseCodeGraph(install: Install, ports: CodeGraphPorts = {}): string | null {
  const site = ownLink(install, ports);
  if (site === null) return null;
  const other = newestOther(site);
  if (other === null) {
    rmSync(linkFile(site), { force: true });
    return `Deleted ${linkFile(site)}.`;
  }
  writeLink(site, other.binary);
  return `${linkFile(site)} now runs code-graph ${other.version} of ${other.program}.`;
}
