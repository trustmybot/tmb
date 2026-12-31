// code-graph's builds come from its GitHub releases and are checked against the release's
// SHA256SUMS and bun.lock (scripts/code-graph-release.ts). Every download goes through an
// injected fetch, so no test touches the network.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  type Fetch,
  lockedCodeGraphPackages,
  main,
  MAIN_PACKAGE,
  newestRelease,
  parseChecksums,
  pinnedVersion,
  pinPackageJson,
  releaseUrls,
  verify,
} from "../../../scripts/code-graph-release.ts";
import { programOf, takesCodeGraph } from "../../../src/engine/index.ts";
import { CodeGraphReleases } from "../../lib/code-graph-release.ts";
import { REPO_ROOT } from "../../lib/paths.ts";

setDefaultTimeout(30_000);

const scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-code-graph-release-")));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const VERSION = "0.2.0";
const BASE = `https://github.com/trustmybot/code-graph/releases/download/v${VERSION}`;
const PLATFORM_NAMES = ["darwin-arm64", "darwin-x64", "linux-x64-gnu", "linux-x64-musl", "linux-arm64-gnu", "win32-x64-msvc"].map((t) => `@trustmybot/code-graph-${t}`);

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const sha512 = (bytes: Uint8Array) => `sha512-${createHash("sha512").update(bytes).digest("base64")}`;

/** A release with one tarball per pinned package, its SHA256SUMS, and a bun.lock that records each. */
function fixture() {
  const pkg = pinPackageJson({ name: "tmb", dependencies: { react: "19.3.1" } }, VERSION);
  const urls = [MAIN_PACKAGE, ...PLATFORM_NAMES].map((name) => [name, pkg.dependencies![name]!] as const);
  const tarballs = new Map<string, Uint8Array>(urls.map(([, url]) => [url, new TextEncoder().encode(`tarball ${url}`)]));
  const file = (url: string) => url.slice(url.lastIndexOf("/") + 1);
  const sums = new Map(urls.map(([, url]) => [file(url), sha256(tarballs.get(url)!)]));
  const lockEntries = new Map(urls.map(([name, url]) => [name, { url, integrity: sha512(tarballs.get(url)!) }]));
  const render = () => ({
    checksums: [...sums].map(([name, hex]) => `${hex}  ${name}`).join("\n") + "\n",
    lock: `{\n  "lockfileVersion": 1,\n  "packages": {\n${[...lockEntries]
      .map(([name, { url, integrity }]) => `    "${name}": ["${name}@${url}", { "dependencies": {} }, "${integrity}"],`)
      .join("\n")}\n  },\n}\n`,
  });
  const fetchFn: Fetch = async (url) => {
    if (url === `${BASE}/SHA256SUMS`) return new Response(render().checksums);
    const bytes = tarballs.get(url);
    return bytes ? new Response(bytes) : new Response("not found", { status: 404 });
  };
  return { pkg, tarballs, sums, lockEntries, fetchFn, file, lock: () => render().lock };
}

describe("releaseUrls", () => {
  test("names the main package, the six platform packages code-graph lists, musl included, and SHA256SUMS", () => {
    const urls = releaseUrls(VERSION);
    expect(urls.main).toBe(`${BASE}/trustmybot-code-graph-${VERSION}.tgz`);
    expect(urls.checksums).toBe(`${BASE}/SHA256SUMS`);
    expect(urls.platforms).toEqual(Object.fromEntries(PLATFORM_NAMES.map((name) => [name, `${BASE}/trustmybot-code-graph-${name.slice("@trustmybot/code-graph-".length)}-${VERSION}.tgz`])));
    expect(Object.keys(urls.platforms)).toContain("@trustmybot/code-graph-linux-x64-musl");
  });

  test("refuses a version that is no X.Y.Z", () => {
    expect(() => releaseUrls("latest")).toThrow(/X\.Y\.Z/);
  });
});

describe("pin", () => {
  test("writes the main package and the six platform packages as regular dependencies by their release URLs", async () => {
    const root = path.join(scratch, "pin");
    await Bun.write(path.join(root, "package.json"), JSON.stringify({ name: "tmb", dependencies: { "@trustmybot/code-graph": "0.1.0-dev.7.gh30", react: "19.3.1" }, devDependencies: { x: "1" } }, null, 2));
    expect(await main(["pin", VERSION], root)).toBe(0);
    const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
    const urls = releaseUrls(VERSION);
    expect(pkg.dependencies).toEqual({ [MAIN_PACKAGE]: urls.main, ...urls.platforms, react: "19.3.1" });
    expect(pkg.optionalDependencies).toBeUndefined();
    expect(pkg.devDependencies).toEqual({ x: "1" });
    expect(pinnedVersion(pkg)).toBe(VERSION);
  });
});

describe("newestRelease", () => {
  /** What GitHub answers when the releases of `versions` have every file but `lacking`. */
  const answering = (versions: string[], lacking: string[] = []): Fetch => {
    const files = versions.flatMap((version) => {
      const { main: own, platforms, checksums } = releaseUrls(version);
      return [own, ...Object.values(platforms), checksums];
    });
    return async (url) => new Response(null, { status: files.includes(url) && !lacking.some((name) => url.endsWith(name)) ? 200 : 404 });
  };
  const [older, old, newest] = ["0.1.0-dev.9.gh1", "0.1.0-dev.30.gh101", "0.1.0-dev.100.gh2"] as const;

  test.each([
    ["is the highest version, by number", [older, old, newest], [], newest],
    ["passes over a tag with no release yet", [older, old], [], old],
    ["passes over a release that lacks one platform's file", [older, old, newest], [`linux-x64-musl-${newest}.tgz`], old],
    ["passes over a release that lacks its checksums", [older, old, newest], [`v${newest}/SHA256SUMS`], old],
  ])("%s", async (_, released, lacking, expected) => {
    const tags = new CodeGraphReleases(old, newest, older);
    try {
      expect(await newestRelease(tags.url, answering(released, lacking))).toBe(expected);
    } finally {
      tags.stop();
    }
  });

  test("throws when none has all its files, and when a look fails, which says nothing of a release", async () => {
    const tags = new CodeGraphReleases(old, newest);
    try {
      await expect(newestRelease(tags.url, answering([]))).rejects.toThrow(/no code-graph release with all its files/);
      await expect(newestRelease(tags.url, async () => new Response(null, { status: 503 }))).rejects.toThrow(/HTTP 503/);
    } finally {
      tags.stop();
    }
  });
});

describe("pinnedVersion", () => {
  test("reads the version back from the main package's release URL", () => {
    expect(pinnedVersion({ dependencies: { [MAIN_PACKAGE]: releaseUrls("1.2.3-rc.1").main } })).toBe("1.2.3-rc.1");
  });

  test("throws, naming the dependency, when it is not a release URL", () => {
    expect(() => pinnedVersion({ dependencies: { [MAIN_PACKAGE]: "0.1.0" } })).toThrow(/'0\.1\.0', not a release URL/);
    expect(() => pinnedVersion({ dependencies: {} })).toThrow(/missing, not a release URL/);
  });
});

describe("parseChecksums", () => {
  test("reads sha256sum's format, text and binary mode", () => {
    const hex = "a".repeat(64);
    expect(parseChecksums(`${hex}  a.tgz\n${"B".repeat(64)} *b.tgz\nnoise\n`)).toEqual(new Map([["a.tgz", hex], ["b.tgz", "b".repeat(64)]]));
  });
});

describe("verify", () => {
  test("passes when every tarball matches SHA256SUMS and bun.lock", async () => {
    const { pkg, lock, fetchFn } = fixture();
    const result = await verify(pkg, lock(), fetchFn);
    expect(result.messages.join("\n")).not.toMatch(/differs|missing|no integrity/);
    expect(result.ok).toBe(true);
  });

  test("fails, naming the file, when the musl tarball differs from SHA256SUMS: musl is verified like the others", async () => {
    const f = fixture();
    const file = f.file(f.pkg.dependencies!["@trustmybot/code-graph-linux-x64-musl"]!);
    f.sums.set(file, "2".repeat(64));
    const result = await verify(f.pkg, f.lock(), f.fetchFn);
    expect(result.ok).toBe(false);
    expect(result.messages.find((m) => m.includes("differs"))).toContain(`${file}: SHA-256`);
  });

  test("fails, naming the package, when bun.lock resolves a code-graph package package.json does not pin", async () => {
    const f = fixture();
    const name = "@trustmybot/code-graph-linux-arm64-musl";
    f.lockEntries.set(name, { url: `${BASE}/trustmybot-code-graph-linux-arm64-musl-${VERSION}.tgz`, integrity: sha512(new TextEncoder().encode("x")) });
    expect(lockedCodeGraphPackages(f.lock()).map((entry) => entry.name)).toContain(name);
    const result = await verify(f.pkg, f.lock(), f.fetchFn);
    expect(result.ok).toBe(false);
    expect(result.messages.find((m) => m.startsWith(name))).toContain("is in bun.lock but not pinned and verified");
  });

  test("the repo's bun.lock resolves only the code-graph packages package.json pins", () => {
    const pkg = JSON.parse(readFileSync(path.join(REPO_ROOT, "package.json"), "utf8")) as { dependencies: Record<string, string> };
    const pinned = Object.keys(pkg.dependencies).filter((name) => name === MAIN_PACKAGE || name.startsWith(`${MAIN_PACKAGE}-`)).sort();
    expect(lockedCodeGraphPackages(readFileSync(path.join(REPO_ROOT, "bun.lock"), "utf8")).map(({ name }) => name).sort()).toEqual(pinned);
    expect(pinned).toContain("@trustmybot/code-graph-linux-x64-musl");
  });

  test("the release package.json names is one tmb-rc and tmb take, so tmb is developed against a code-graph its users can get", () => {
    const version = pinnedVersion(JSON.parse(readFileSync(path.join(REPO_ROOT, "package.json"), "utf8")));
    for (const name of ["tmb-rc", "tmb"]) expect(takesCodeGraph(programOf(name, "1.2.3"), version)).toBe(true);
  });

  test("fails, naming the file, when a tarball's SHA-256 differs from SHA256SUMS", async () => {
    const f = fixture();
    const file = f.file(f.pkg.dependencies!["@trustmybot/code-graph-linux-x64-gnu"]!);
    f.sums.set(file, "0".repeat(64));
    const result = await verify(f.pkg, f.lock(), f.fetchFn);
    expect(result.ok).toBe(false);
    expect(result.messages.find((m) => m.includes("differs"))).toContain(`${file}: SHA-256`);
  });

  test("fails, naming the file, when SHA256SUMS lacks a tarball", async () => {
    const f = fixture();
    const file = f.file(f.pkg.dependencies![MAIN_PACKAGE]!);
    f.sums.delete(file);
    const result = await verify(f.pkg, f.lock(), f.fetchFn);
    expect(result.ok).toBe(false);
    expect(result.messages).toContain(`${file} is missing from the release's SHA256SUMS`);
  });

  test("fails, naming the file, when its sha512 differs from bun.lock", async () => {
    const f = fixture();
    const name = "@trustmybot/code-graph-win32-x64-msvc";
    const file = f.file(f.pkg.dependencies![name]!);
    f.lockEntries.get(name)!.integrity = sha512(new TextEncoder().encode("another tarball"));
    const result = await verify(f.pkg, f.lock(), f.fetchFn);
    expect(result.ok).toBe(false);
    const message = result.messages.find((m) => m.includes("bun.lock"))!;
    expect(message.startsWith(`${file}: sha512 `)).toBe(true);
    expect(message).toContain(" differs from ");
    expect(message.endsWith(" in bun.lock")).toBe(true);
  });

  test("fails, naming both packages, when two platform packages name each other's file", async () => {
    const f = fixture();
    const [arm64, x64] = ["@trustmybot/code-graph-darwin-arm64", "@trustmybot/code-graph-darwin-x64"] as const;
    const deps = f.pkg.dependencies!;
    [deps[arm64], deps[x64]] = [deps[x64]!, deps[arm64]!];
    // As `bun install` then writes it: each entry follows package.json, with its tarball's own integrity.
    const [ofArm64, ofX64] = [f.lockEntries.get(arm64)!, f.lockEntries.get(x64)!];
    f.lockEntries.set(arm64, ofX64).set(x64, ofArm64);
    const result = await verify(f.pkg, f.lock(), f.fetchFn);
    expect(result.ok).toBe(false);
    for (const name of [arm64, x64]) expect(result.messages.join("\n")).toContain(`${name} is not pinned to ${releaseUrls(VERSION).platforms[name]}`);
  });

  /** The lock file of `f` with a second entry for the main package, as a dependency's own copy of it is recorded. */
  const withNested = (f: ReturnType<typeof fixture>, spec: string, integrity: string) =>
    f.lock().replace('"packages": {', `"packages": {\n    "other/${MAIN_PACKAGE}": ["${MAIN_PACKAGE}@${spec}", {}, "${integrity}"],`);

  test("fails, naming the package, when a second bun.lock entry resolves it from somewhere else", async () => {
    const f = fixture();
    const result = await verify(f.pkg, withNested(f, "0.1.0", "sha512-x"), f.fetchFn);
    expect(result.ok).toBe(false);
    expect(result.messages.join("\n")).toContain(`${MAIN_PACKAGE} resolves to 0.1.0 in bun.lock, not to ${f.pkg.dependencies![MAIN_PACKAGE]}`);
  });

  test("fails, naming the file, when a second bun.lock entry for its URL has another integrity", async () => {
    const f = fixture();
    const url = f.pkg.dependencies![MAIN_PACKAGE]!;
    // The wrong entry on either side of the right one.
    const nested = withNested(f, url, "sha512-wrong");
    const line = nested.split("\n").find((text) => text.includes("other/"))!;
    for (const lock of [nested, nested.replace(`${line}\n`, "").replace("\n  },\n}", `\n${line}\n  },\n}`)]) {
      const result = await verify(f.pkg, lock, f.fetchFn);
      expect(result.ok).toBe(false);
      expect(result.messages.join("\n")).toMatch(new RegExp(`${f.file(url)}: sha512 .* differs from sha512-wrong in bun.lock`));
    }
  });

  test("the CLI exits nonzero and prints the failing file", async () => {
    const f = fixture();
    const root = path.join(scratch, "cli");
    const file = f.file(f.pkg.dependencies!["@trustmybot/code-graph-darwin-x64"]!);
    f.sums.set(file, "1".repeat(64));
    await Bun.write(path.join(root, "package.json"), JSON.stringify(f.pkg));
    writeFileSync(path.join(root, "bun.lock"), f.lock());
    const errors: string[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => void errors.push(args.join(" "));
    try {
      expect(await main(["verify"], root, f.fetchFn)).toBe(1);
    } finally {
      console.error = original;
    }
    expect(errors.join("\n")).toContain(file);
  });

  for (const [label, spec] of [["a registry version", "0.1.0-dev.7.gh30"], ["no entry", undefined]] as const) {
    test(`fails, downloading nothing, when package.json pins the main package by ${label}`, async () => {
      let fetched = 0;
      const dependencies: Record<string, string> = spec === undefined ? {} : { [MAIN_PACKAGE]: spec };
      const result = await verify({ dependencies }, "{}", async () => {
        fetched++;
        return new Response("");
      });
      expect(result.ok).toBe(false);
      expect(result.messages).toHaveLength(1);
      expect(result.messages[0]).toContain(`${MAIN_PACKAGE} in package.json dependencies is ${spec === undefined ? "missing" : `'${spec}'`}, not a release URL`);
      expect(result.messages[0]).toContain("bun scripts/code-graph-release.ts pin <version>");
      expect(fetched).toBe(0);
    });
  }

  test("the CLI exits 1 on a registry pin", async () => {
    const root = path.join(scratch, "cli-registry");
    await Bun.write(path.join(root, "package.json"), JSON.stringify({ dependencies: { [MAIN_PACKAGE]: "0.1.0-dev.7.gh30" } }));
    writeFileSync(path.join(root, "bun.lock"), "{}");
    const errors: string[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => void errors.push(args.join(" "));
    try {
      expect(await main(["verify"], root, async () => new Response(""))).toBe(1);
    } finally {
      console.error = original;
    }
    expect(errors.join("\n")).toContain("not a release URL");
  });
});

describe("the workflows", () => {
  for (const file of [".github/workflows/ci.yml", ".github/workflows/dev-release.yml", ".github/workflows/release.yml"]) {
    test(`${file} runs verify right after bun install --frozen-lockfile`, () => {
      const text = readFileSync(path.join(REPO_ROOT, file), "utf8");
      expect(text).toMatch(/- run: bun install --frozen-lockfile\n(?: *#.*\n)*\s*- run: bun scripts\/code-graph-release\.ts verify\n/);
    });
  }

  test("the required check runs the lint tests alone on a pull request, and the changed modules' tests, against the commit the group is built on, and the command line's integration tests in the merge queue", () => {
    const { on, jobs } = Bun.YAML.parse(readFileSync(path.join(REPO_ROOT, ".github/workflows/ci.yml"), "utf8")) as {
      on: Record<string, unknown>;
      jobs: { test: { if?: string; steps: { if?: string; env?: Record<string, string>; run?: string }[] } };
    };
    expect(on.merge_group).toEqual({ types: ["checks_requested"] });
    expect(jobs.test.if).toBeUndefined();
    expect(on).toHaveProperty("pull_request");
    // The steps with no condition are the static checks, the same on every event.
    const always = jobs.test.steps.flatMap((step) => (step.run && !step.if ? [step.run] : []));
    expect(always).toEqual([
      "bun install --frozen-lockfile",
      "bun scripts/code-graph-release.ts verify",
      "bun run typecheck",
      "bun run lint:boundaries",
      "bun tests/lint/links.ts",
    ]);
    // test:changed runs tests/lint itself.
    expect(jobs.test.steps.filter((step) => step.if)).toEqual([
      {
        if: "github.event_name == 'merge_group'",
        env: { BASE_SHA: "${{ github.event.merge_group.base_sha }}" },
        run: 'bun run test:changed "$BASE_SHA"',
      },
      {
        if: "github.event_name == 'merge_group'",
        run: "bun test --parallel=4 --timeout 60000 --retry=1 ./tests/integration/cli",
      },
      { if: "github.event_name != 'merge_group'", run: "bun test ./tests/lint" },
    ]);
  });

  test("the newest code-graph's workflow installs, moves to the newest release, installs it, then checks types and tests, with no secret", () => {
    const text = readFileSync(path.join(REPO_ROOT, ".github/workflows/newest-code-graph.yml"), "utf8");
    const { jobs, permissions } = Bun.YAML.parse(text) as { jobs: { test: { steps: { run?: string }[] } }; permissions: unknown };
    const runs = jobs.test.steps.flatMap(({ run }) => run ?? []);
    expect(runs.slice(0, 4)).toEqual(["bun install --frozen-lockfile", "bun scripts/code-graph-release.ts pin newest", "bun install", "bun run typecheck"]);
    expect(runs[4]).toStartWith("bun test ");
    expect(runs).toHaveLength(5);
    expect(permissions).toEqual({ contents: "read" });
    expect(text).not.toContain("secrets.");
  });

  test("each release build job runs verify", () => {
    for (const file of [".github/workflows/dev-release.yml", ".github/workflows/release.yml"]) {
      const text = readFileSync(path.join(REPO_ROOT, file), "utf8");
      const build = text.slice(text.indexOf("\n  build:\n"), text.indexOf("\n  publish:\n"));
      expect(build).toContain("bun scripts/code-graph-release.ts verify");
    }
  });
});
