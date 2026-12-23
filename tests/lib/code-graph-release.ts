// A local stand-in for code-graph's releases: the tags `git ls-remote` reads and each version's
// tarballs and SHA256SUMS, on 127.0.0.1. Hand its `env` to a tmb and nothing reaches the network. A version
// holds made-up files, whose command prints the version and its arguments, unless `files` gives others.
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { CODE_GRAPH_MCP_NAMES, CODE_GRAPH_NAMES } from "../../src/engine/graph/names.ts";
import { codeGraphAddonFile, codeGraphInUse, codeGraphTarget } from "../../src/engine/index.ts";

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
const ownPackage = (): string => path.join(packages, `code-graph-${codeGraphTarget()}`);

/** The version of the real code-graph in node_modules. */
export const installedCodeGraphVersion = (): string => (JSON.parse(readFileSync(path.join(mainPackage, "package.json"), "utf8")) as { version: string }).version;

/** The real code-graph in node_modules, for this machine, as a release's files. */
export function installedCodeGraph(): CodeGraphFiles {
  const read = (dir: string, names: string[]): Contents => Object.fromEntries(names.map((name) => [name, readFileSync(path.join(dir, name))]));
  return { main: read(mainPackage, ["package.json", "dist/index.js", "dist/mcp/index.js"]), own: read(ownPackage(), readdirSync(ownPackage()).filter((name) => !name.startsWith("."))) };
}

/** Lays the real code-graph in node_modules out in `dir` as a download is: one flat folder. */
export function layOutInstalledCodeGraph(dir: string): void {
  mkdirSync(dir, { recursive: true });
  cpSync(ownPackage(), dir, { recursive: true });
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
  private readonly server: ReturnType<typeof Bun.serve>;

  constructor(...versions: string[]) {
    this.versions = versions;
    this.server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (request) => this.answer(new URL(request.url).pathname) });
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

  stop(): void {
    void this.server.stop(true);
  }

  private async answer(pathname: string): Promise<Response> {
    this.requests.push(pathname);
    const only = /^\/only\/([^/]+)\//.exec(pathname)?.[1];
    // git's dumb HTTP protocol: the refs as plain text.
    if (pathname.endsWith("/info/refs")) return new Response((only === undefined ? this.versions : [only]).map((version) => `${"a".repeat(40)}\trefs/tags/v${version}\n`).join(""));
    const [, version, asset] = /\/releases\/download\/v([^/]+)\/([^/]+)$/.exec(pathname) ?? [];
    if (version === undefined || asset === undefined || this.bare.has(version)) return new Response("not found", { status: 404 });
    if (asset === "SHA256SUMS") return new Response(await this.sums(version));
    const target = /^trustmybot-code-graph-(?:([a-z].*?)-)?\d/.exec(asset)?.[1];
    return new Response(await this.tarball(version, target));
  }

  private async sums(version: string): Promise<string> {
    const lines = [`${sha256(await this.tarball(version))}  trustmybot-code-graph-${version}.tgz`];
    for (const target of new Set([codeGraphTarget(), codeGraphTarget("win32"), codeGraphTarget("linux")])) {
      lines.push(`${this.wrongSums.has(version) ? "0".repeat(64) : sha256(await this.tarball(version, target))}  trustmybot-code-graph-${target}-${version}.tgz`);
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
    const entries = Object.entries(target === undefined ? files.main : files.own);
    // A name that leaves the folder stays as it is given.
    return new Bun.Archive(Object.fromEntries(entries.map(([name, content]) => [name.startsWith("../") ? name : `package/${name}`, content])), { compress: "gzip" }).bytes();
  }
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}
