// The code-graph a tmb program uses, as its `code-graph` command: a download in the program's state
// folder, linked beside the program, read for doctor, and let go at uninstall. Each tmb program keeps
// its own; the one link beside them leads to the newest. A code-graph that is not tmb's is never touched.
import { rmSync } from "node:fs";
import path from "node:path";
import { codeGraphBinaryFile, codeGraphInUse, type CodeGraphInUse } from "../../engine/index.ts";
import { BUILDS_DIR, compareVersions, type PlacedCodeGraph } from "../updates/index.ts";
import { bringCopy, bringNamed, type CodeGraphPorts, type Flaw, flawOf, type Install, keepingFailure, programNameOf, recentFailure, removeOldCopies, whileAlone } from "./bring.ts";
import { type Link, linkFile, LOCAL_PROGRAM, newestOther, partsBelow, readLink, type Site, siteOf, writeLink } from "./link.ts";

export type CodeGraphState =
  /** This tmb puts no command in place: it runs from source, is a kept build, or is tmb-local, whose own copy is whole. */
  | { state: "not-installed-by-this-tmb"; reason: string }
  | { state: "whole"; link: string; version: string }
  /** `placeCodeGraph` puts each right; `detail` says what is wrong. `version` is the one in use, null when there is none; `link` is null for tmb-local, which has no link. */
  | { state: "missing" | "damaged" | "unusable"; link: string | null; version: string | null; detail: string }
  /** The link leads to another program's code-graph, no older than this one's; null when it is not known whose. `inUse` is the version this tmb itself uses. */
  | { state: "another-tmbs"; link: string; version: string; program: string | null; inUse: string }
  | { state: "users"; link: string; leadsTo: string; version: string | null; inUse: string };

const FROM_SOURCE = "this tmb runs from source and installs no code-graph command";

type Look = { site: Site; link: Link } & ({ flaw: Flaw; copy: CodeGraphInUse | null } | { flaw: null; copy: CodeGraphInUse });

/** What is on disk, from file sizes and modes and small files alone: cheap enough for every session start. A string says why this tmb installs none. */
function look(install: Install, ports: CodeGraphPorts): Look | string {
  if (install.handedOver || isKeptBuild(install)) return "a kept build leaves the code-graph command to the installed tmb";
  if (install.target === null) return FROM_SOURCE;
  const platform = ports.platform ?? process.platform;
  const site = siteOf(install.target, install.stateDir, ports.env ?? process.env, platform);
  const copy = codeGraphInUse(install.stateDir);
  return { site, link: readLink(site), copy, flaw: flawOf(install, copy, platform) } as Look;
}

function isLocal(install: Install): boolean {
  return programNameOf(install) === LOCAL_PROGRAM;
}

/** Whether the program is one of the builds an update kept for running sessions, started by hand. */
function isKeptBuild(install: Install): boolean {
  return install.target !== null && partsBelow(install.stateDir, install.target)[0] === BUILDS_DIR;
}

/** Whether this program takes the link: there is none, its own leads to another version, or another tmb's is broken or older. */
function takesLink(link: Link, version: string): boolean {
  if (link.kind === "none") return true;
  if (link.kind === "users") return false;
  return link.own ? link.version !== version : link.broken || compareVersions(link.version, version) < 0;
}

/**
 * Makes sure a usable code-graph is in use, downloading one when it is not, and links its command
 * beside the program, but for tmb-local, which leaves the link to the others. With `newest`, looks for a
 * newer one too, when this program takes one, and deletes the old copies. `done` says what it did in one line,
 * null when all was in place; `problem`, what failed while the one in use stays. Throws, saying what
 * failed, when no usable one is in place or the link cannot be written.
 */
export async function placeCodeGraph(install: Install, ports: CodeGraphPorts = {}, options: { newest?: boolean } = {}): Promise<PlacedCodeGraph> {
  const found = look(install, ports);
  if (typeof found === "string") return { done: found === FROM_SOURCE ? FROM_SOURCE : null, problem: null };
  const newest = options.newest === true;
  const inPlace = (): PlacedCodeGraph | null => {
    const copy = newest ? null : codeGraphInUse(install.stateDir);
    return copy === null || flawOf(install, copy, found.site.platform) !== null ? null : { done: isLocal(install) ? null : linkTo(found.site, copy), problem: null };
  };
  const placed = inPlace();
  if (placed !== null) return placed;
  const started = Date.now();
  // `inPlace` ends the wait: the process at it may have checked the copy in use, and be at the download of a newer one.
  return whileAlone(install, async () => {
    // What failed for the process this one waited for would fail again.
    const failure = recentFailure(install, started);
    if (failure !== null) throw new Error(failure);
    const { done, problem } = await keepingFailure(install, () => bringCopy(install, ports, { newest }));
    return { done: finish(install, found.site, done), problem };
  }, inPlace);
}

/**
 * For the Human who asks for one: puts code-graph `version` in use, or with null the newest this program takes, which
 * ends an earlier choice, and links the command as `placeCodeGraph` does. Throws, saying what failed; the one in use then stays.
 */
export async function installCodeGraph(install: Install, ports: CodeGraphPorts, version: string | null): Promise<PlacedCodeGraph> {
  const found = look(install, ports);
  if (typeof found === "string") throw new Error(found);
  // Its failure is told here alone: no other call asked for this version.
  return whileAlone(install, async () => {
    const { done, problem } = version === null ? await bringCopy(install, ports, { newest: true, endChoice: true }) : { done: await bringNamed(install, ports, version), problem: null };
    return { done: finish(install, found.site, done), problem };
  });
}

/** Once a copy is in use: links it, deletes the old ones, and adds the link to what was `done`. */
function finish(install: Install, site: Site, done: string | null): string | null {
  const linked = isLocal(install) ? null : linkTo(site, codeGraphInUse(install.stateDir)!);
  // Only now does the link lead to no copy that goes.
  removeOldCopies(install);
  return [done, linked].filter((line) => line !== null).join("; ") || null;
}

/** Links the command to `copy` when this program takes the link; what it did, or null. */
function linkTo(site: Site, copy: CodeGraphInUse): string | null {
  if (!takesLink(readLink(site), copy.version)) return null;
  writeLink(site, path.join(copy.dir, codeGraphBinaryFile(site.platform)));
  return `${linkFile(site)} now runs code-graph ${copy.version}`;
}

/** How the code-graph command stands, changing nothing. "missing", "damaged" and "unusable" are what `placeCodeGraph` would put right. */
export function codeGraphState(install: Install, ports: CodeGraphPorts = {}): CodeGraphState {
  const found = look(install, ports);
  if (typeof found === "string") return { state: "not-installed-by-this-tmb", reason: found };
  const { site, link } = found;
  const at = linkFile(site);
  if (found.flaw !== null) return { state: found.flaw.state, link: isLocal(install) ? null : at, version: found.copy?.version ?? null, detail: found.flaw.detail };
  const { version } = found.copy;
  if (isLocal(install)) return { state: "not-installed-by-this-tmb", reason: `${LOCAL_PROGRAM} uses code-graph ${version} and leaves the code-graph command to the installed tmb programs` };
  if (link.kind === "users") return { state: "users", link: at, leadsTo: link.leadsTo, version: link.version, inUse: version };
  if (link.kind === "none") return { state: "missing", link: at, version, detail: `${at} is not there` };
  if (takesLink(link, version)) return { state: "missing", link: at, version, detail: `${at} leads to ${link.broken ? "a missing file" : `code-graph ${link.version}`}` };
  return link.own ? { state: "whole", link: at, version } : { state: "another-tmbs", link: at, version: link.version, program: link.program, inUse: version };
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
