// A local stand-in for code-graph's releases: the tags `git ls-remote` reads and each version's
// tarballs and SHA256SUMS, on 127.0.0.1. Hand its `env` to a tmb and nothing reaches the network. A version
// holds made-up files, whose command prints the version and its arguments, unless `files` gives others.
import { spyOn } from "bun:test";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { CODE_GRAPH_MCP_NAMES, CODE_GRAPH_NAMES } from "../../src/engine/graph/names.ts";
import * as copy from "../../src/engine/graph/copy.ts";
import { codeGraphAddonFile, codeGraphInUse, codeGraphTarget, programStateDir, runningName } from "../../src/engine/index.ts";

// For the tests of src/cli, which import nothing of the engine themselves.
export { codeGraphAddonFile, codeGraphInUse, codeGraphTarget };

/** File contents by path below a tarball's `package/`. */
type Contents = Record<string, string | Uint8Array>;
export type CodeGraphFiles = { main: Contents; own: Contents };

/** The smallest code-graph that unpacks: `overrides` replaces or adds files. */
export function madeUpCodeGraph(version: string, target: string = codeGraphTarget(), overrides: Partial<CodeGraphFiles> = {}): CodeGraphFiles {
  return {
    main: { "package.json": JSON.stringify({ version }), "dist/index.js": "export {};\n", "dist/mcp/index.js": "export {};\n", "README.md": "not used", ...overrides.main },
    own: {
      "package.json": JSON.stringify({ name: target }),
      [target.startsWith("win32") ? "code-graph.exe" : "code-graph"]: `#!/bin/sh\necho ${version} "$@"\n`,
      [codeGraphAddonFile(target)]: "addon",
      "typescript-process.js": "script",
      "sql-tables-abc.wasm": "wasm",
      ...overrides.own,
    },
  };
}

const packages = path.resolve(import.meta.dir, "..", "..", "node_modules", "@trustmybot");
const mainPackage = path.join(packages, "code-graph");
const ownPackage = (target: string = codeGraphTarget()): string => path.join(packages, `code-graph-${target}`);

/** The version of the real code-graph in node_modules. */
export const installedCodeGraphVersion = (): string => (JSON.parse(readFileSync(path.join(mainPackage, "package.json"), "utf8")) as { version: string }).version;

/** The real code-graph in node_modules, for this machine or `target`, as a release's files. */
export function installedCodeGraph(target?: string): CodeGraphFiles {
  const read = (dir: string, names: string[]): Contents => Object.fromEntries(names.map((name) => [name, readFileSync(path.join(dir, name))]));
  return { main: read(mainPackage, ["package.json", "dist/index.js", "dist/mcp/index.js"]), own: read(ownPackage(target), readdirSync(ownPackage(target)).filter((name) => !name.startsWith("."))) };
}

/** Lays out in `dir`, for a server of plain files, the releases of the real code-graph in node_modules, for `target`. */
export async function publishInstalledCodeGraph(dir: string, target: string): Promise<void> {
  const version = installedCodeGraphVersion();
  const files = installedCodeGraph(target);
  const release = path.join(dir, "releases", "download", `v${version}`);
  mkdirSync(release, { recursive: true });
  mkdirSync(path.join(dir, "info"), { recursive: true });
  writeFileSync(path.join(dir, "info", "refs"), tagLine(version));
  const sums: string[] = [];
  for (const [name, contents] of [[assetOf(version), files.main], [assetOf(version, target), files.own]] as const) {
    const tarball = await packed(contents);
    writeFileSync(path.join(release, name), tarball);
    sums.push(`${sha256(tarball)}  ${name}\n`);
  }
  writeFileSync(path.join(release, "SHA256SUMS"), sums.join(""));
}

/** Lays the real code-graph in node_modules out in `dir` as a download is: one flat folder. */
export function layOutInstalledCodeGraph(dir: string): void {
  mkdirSync(dir, { recursive: true });
  // A task worktree links each package to the main folder's, and cpSync copies a link as a link.
  cpSync(realpathSync(ownPackage()), dir, { recursive: true });
  cpSync(path.join(mainPackage, "package.json"), path.join(dir, "package.json"));
  cpSync(path.join(mainPackage, "dist"), path.join(dir, "dist"), { recursive: true });
}

/** Lays out in `dir` a code-graph that offers every name tmb takes, but `without`, as functions that do nothing, and runs `body` as it loads. */
export function layOutCodeGraphOffering(dir: string, body: string, without?: string): void {
  const offered = { "index.js": CODE_GRAPH_NAMES, "mcp/index.js": CODE_GRAPH_MCP_NAMES };
  for (const [file, names] of Object.entries(offered)) {
    const module = path.join(dir, "dist", file);
    mkdirSync(path.dirname(module), { recursive: true });
    const kept = (names as readonly string[]).filter((name) => name !== without);
    writeFileSync(module, [body, ...kept.map((name) => `export const ${name} = () => ({ close() {}, cards: [] });`), ""].join("\n"));
  }
}

/**
 * Makes `chosen` the code-graph in use, chosen by name, and has this process run the version `loaded`, as a
 * compiled tmb runs a downloaded one. Returns what undoes both.
 */
export function chooseCodeGraph(chosen: string, loaded: string = chosen): () => void {
  return useCodeGraph({ version: chosen, newestWhenChosen: "0.1.0-dev.33.gh105" }, loaded);
}

/** As `chooseCodeGraph`, with `version` in the place of a newer one tmb refused instead of chosen. */
export function replaceRefusedCodeGraph(version: string): () => void {
  return useCodeGraph({ version, replacedRefused: "0.1.0-dev.33.gh105" }, version);
}

function useCodeGraph(inUse: Pick<copy.CodeGraphInUse, "version" | "newestWhenChosen" | "replacedRefused">, loaded: string): () => void {
  const stateDir = programStateDir(runningName());
  copy.putCodeGraphInUse(stateDir, { ...inUse, left: {}, checkedBy: "", files: {} });
  const running = spyOn(copy, "loadedCodeGraph").mockReturnValue(loaded);
  return () => {
    running.mockRestore();
    rmSync(path.join(copy.codeGraphDir(stateDir), "in-use.json"));
  };
}

export class CodeGraphReleases {
  /** The tagged versions. */
  versions: string[];
  /** Tagged versions whose release has no files yet. */
  readonly bare = new Set<string>();
  /** Versions whose SHA256SUMS names another checksum for this machine's tarball. */
  readonly wrongSums = new Set<string>();
  /** The files of a version, when not made up; set before it is asked for. */
  readonly files = new Map<string, CodeGraphFiles>();
  /** The path of each request, in order. */
  readonly requests: string[] = [];
  /** Each made once: an archive holds the time it was made, so a second one has another checksum. */
  private readonly tarballs = new Map<string, Promise<Uint8Array>>();
  private held: Promise<void> = Promise.resolve();
  private readonly server: ReturnType<typeof Bun.serve>;

  /** The releases of the real code-graph in node_modules alone, for a compiled tmb, which loads what it downloads. */
  static installed(): CodeGraphReleases {
    const version = installedCodeGraphVersion();
    const releases = new CodeGraphReleases(version);
    releases.files.set(version, installedCodeGraph());
    return releases;
  }

  constructor(...versions: string[]) {
    this.versions = versions;
    this.server = Bun.serve({ port: 0, idleTimeout: 0, hostname: "127.0.0.1", fetch: (request) => this.answer(new URL(request.url).pathname) });
  }

  get url(): string {
    return `http://127.0.0.1:${this.server.port}`;
  }

  /** The variable that points a tmb here; with `only`, at a repo whose one version that is. */
  env(only?: string): { TMB_CODE_GRAPH_RELEASES_URL: string } {
    return { TMB_CODE_GRAPH_RELEASES_URL: only === undefined ? this.url : `${this.url}/only/${only}` };
  }

  /** The versions whose tarballs were asked for, in order. */
  get downloaded(): string[] {
    return this.requests.flatMap((name) => /\/trustmybot-code-graph-(\d[^/]*)\.tgz$/.exec(name)?.[1] ?? []);
  }

  /** Answers no download until the returned function is called; the tags are answered all the same. */
  hold(): () => void {
    const { promise, resolve } = Promise.withResolvers<void>();
    this.held = promise;
    return resolve;
  }

  stop(): void {
    void this.server.stop(true);
  }

  private async answer(pathname: string): Promise<Response> {
    this.requests.push(pathname);
    const only = /^\/only\/([^/]+)\//.exec(pathname)?.[1];
    // git's dumb HTTP protocol: the refs as plain text.
    if (pathname.endsWith("/info/refs")) return new Response((only === undefined ? this.versions : [only]).map(tagLine).join(""));
    const [, version, asset] = /\/releases\/download\/v([^/]+)\/([^/]+)$/.exec(pathname) ?? [];
    if (version === undefined || asset === undefined || this.bare.has(version)) return new Response("not found", { status: 404 });
    await this.held;
    if (asset === "SHA256SUMS") return new Response(await this.sums(version));
    const target = /^trustmybot-code-graph-(?:([a-z].*?)-)?\d/.exec(asset)?.[1];
    return new Response(await this.tarball(version, target));
  }

  private async sums(version: string): Promise<string> {
    const lines = [`${sha256(await this.tarball(version))}  ${assetOf(version)}`];
    // Files given are for this machine, and may be the real ones, which take a while to pack.
    for (const target of new Set(this.files.has(version) ? [codeGraphTarget()] : [codeGraphTarget(), codeGraphTarget("win32"), codeGraphTarget("linux")])) {
      lines.push(`${this.wrongSums.has(version) ? "0".repeat(64) : sha256(await this.tarball(version, target))}  ${assetOf(version, target)}`);
    }
    return `${lines.join("\n")}\n`;
  }

  private tarball(version: string, target = ""): Promise<Uint8Array> {
    const key = `${target} ${version}`;
    const made = this.tarballs.get(key) ?? this.pack(version, target === "" ? undefined : target);
    this.tarballs.set(key, made);
    return made;
  }

  private pack(version: string, target: string | undefined): Promise<Uint8Array> {
    const files = this.files.get(version) ?? madeUpCodeGraph(version, target);
    return packed(target === undefined ? files.main : files.own);
  }
}

/** A release's tarball for `target`, or the main one. */
const assetOf = (version: string, target?: string): string => `trustmybot-code-graph-${target === undefined ? "" : `${target}-`}${version}.tgz`;

/** A tag as git's dumb HTTP protocol lists it. */
const tagLine = (version: string): string => `${"a".repeat(40)}\trefs/tags/v${version}\n`;

/** A name that leaves the folder stays as it is given. */
function packed(contents: Contents): Promise<Uint8Array> {
  return new Bun.Archive(Object.fromEntries(Object.entries(contents).map(([name, content]) => [name.startsWith("../") ? name : `package/${name}`, content])), { compress: "gzip" }).bytes();
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}
