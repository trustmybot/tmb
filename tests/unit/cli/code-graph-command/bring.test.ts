// Which code-graph a tmb program brings, and when it switches: the newest its channel takes, whole by
// its checksums, and passed by the check. Releases are served locally; the check is given, but where
// a test says that it runs.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { CodeGraphPorts, Install } from "../../../../src/cli/code-graph-command/bring.ts";
import { checkInOwnProcess } from "../../../../src/cli/code-graph-command/check.ts";
import { codeGraphState, placeCodeGraph } from "../../../../src/cli/code-graph-command/command.ts";
import { codeGraphInUse, CodeGraphReleases, installedCodeGraph, installedCodeGraphVersion, layOutCodeGraphOffering, layOutInstalledCodeGraph, madeUpCodeGraph } from "../../../lib/code-graph-release.ts";
import { NO_CODE_GRAPH_RELEASES } from "../../../lib/values.ts";

setDefaultTimeout(30_000);

const ENTRY = path.resolve(import.meta.dir, "..", "..", "..", "..", "src", "cli", "index.ts");
const TMB = [process.execPath, ENTRY];

let root: string;
let releases: CodeGraphReleases;
beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-bring-")));
  mkdirSync(path.join(root, "bin"));
  releases = new CodeGraphReleases();
});
afterEach(() => {
  releases.stop();
  rmSync(root, { recursive: true, force: true });
});

const install = (name = "tmb-dev", version = "1.0.0"): Install => ({ version, target: path.join(root, "bin", name), stateDir: path.join(root, "state", name) });
const copies = (name = "tmb-dev") => path.join(root, "state", name, "code-graph");
const link = () => path.join(root, "bin", process.platform === "win32" ? "code-graph.cmd" : "code-graph");
const inUse = (name = "tmb-dev") => codeGraphInUse(path.join(root, "state", name))?.version;
/** The versions kept on disk. */
const kept = () => readdirSync(copies()).filter((name) => !name.endsWith(".json")).sort();

/** `refuses` names versions the check refuses. */
function ports(refuses: string[] = []): CodeGraphPorts {
  return { env: { HOME: root, ...releases.env() }, check: async (dir) => (refuses.includes(path.basename(dir)) ? "it is broken" : null) };
}

describe("the version", () => {
  const VERSIONS = ["0.1.0-dev.9.gh1", "0.1.0-dev.30.gh101", "0.1.0-dev.100.gh2", "0.1.0-dev.29.gh3", "0.2.0-dev.1.gh4", "0.3.0"];

  test.each([
    ["tmb-dev", "0.3.0"],
    ["tmb-rc", "0.1.0-dev.100.gh2"],
    ["tmb", "0.1.0-dev.100.gh2"],
    ["tmb-1.0.0", "0.1.0-dev.100.gh2"],
  ])("%s takes %s, the newest it may", async (name, expected) => {
    releases.versions = VERSIONS;
    await placeCodeGraph(install(name), ports());
    expect(inUse(name)).toBe(expected);
    expect(releases.downloaded).toEqual([expected]);
  });

  test.each(["tmb-rc", "tmb"])("%s takes none outside the range, though it has no other", async (name) => {
    releases.versions = ["0.1.0-dev.29.gh3", "0.2.0"];
    await expect(placeCodeGraph(install(name), ports())).rejects.toThrow("no code-graph release in >=0.1.0-dev.30.gh101 <0.2.0 with files for this machine");
    expect(releases.downloaded).toEqual([]);
  });

  test("one in use outside the range is replaced", async () => {
    releases.versions = ["0.2.0"];
    await placeCodeGraph(install("tmb-dev"), ports());
    releases.versions = ["0.2.0", "0.1.1"];
    // The same state folder, for a program that takes a range.
    const tmb: Install = { ...install("tmb-dev"), program: { name: "tmb", channel: "stable" } };
    expect(codeGraphState(tmb, ports())).toMatchObject({ state: "unusable", version: "0.2.0" });
    await placeCodeGraph(tmb, ports());
    expect(inUse()).toBe("0.1.1");
  });

  test("a tag whose files are not there yet is passed over for the next older one", async () => {
    releases.versions = ["0.1.1", "0.1.2", "0.1.3"];
    releases.bare.add("0.1.3").add("0.1.2");
    await placeCodeGraph(install(), ports());
    expect(inUse()).toBe("0.1.1");
  });

  test("without `newest` a usable one stays and nothing is asked for; with it, a newer one is brought", async () => {
    releases.versions = ["0.1.1"];
    await placeCodeGraph(install(), ports());
    releases.versions = ["0.1.1", "0.1.2"];
    releases.requests.length = 0;
    expect(await placeCodeGraph(install(), ports())).toEqual({ done: null, problem: null });
    expect(releases.requests).toEqual([]);
    await placeCodeGraph(install(), ports(), { newest: true });
    expect(inUse()).toBe("0.1.2");
  });
});

describe("a download", () => {
  test("a wrong checksum leaves nothing behind and is an error", async () => {
    releases.versions = ["0.1.1"];
    releases.wrongSums.add("0.1.1");
    await expect(placeCodeGraph(install(), ports())).rejects.toThrow(/checksum mismatch for .*0\.1\.1\.tgz/);
    expect(kept()).toEqual([]);
    expect(existsSync(link())).toBe(false);
  });

  test("an archive with an entry outside its folder is refused whole", async () => {
    releases.versions = ["0.1.1"];
    releases.files.set("0.1.1", madeUpCodeGraph("0.1.1", undefined, { main: { "../evil": "x" } }));
    await expect(placeCodeGraph(install(), ports())).rejects.toThrow(/its entry "\.\.\/evil" is no plain path/);
    expect(kept()).toEqual([]);
  });

  test("a release that lacks a file tmb needs is an error that names it", async () => {
    releases.versions = ["0.1.1"];
    const files = madeUpCodeGraph("0.1.1");
    delete files.own["typescript-process.js"];
    releases.files.set("0.1.1", files);
    await expect(placeCodeGraph(install(), ports())).rejects.toThrow("lacks typescript-process.js");
  });

  test("when only the look for a newer one fails, the one in use stays and the reason is told", async () => {
    releases.versions = ["0.1.1"];
    await placeCodeGraph(install(), ports());
    const away = { ...ports(), env: { HOME: root, TMB_CODE_GRAPH_RELEASES_URL: "http://127.0.0.1:9" } };
    const { done, problem } = await placeCodeGraph(install(), away, { newest: true });
    expect(done).toBeNull();
    expect(problem).toMatch(/^could not bring a newer code-graph, so 0\.1\.1 stays in use: could not read the versions at http:\/\/127\.0\.0\.1:9: /);
    expect(inUse()).toBe("0.1.1");
  });

  test("two at once download it once, and both find it in place", async () => {
    releases.versions = ["0.1.1"];
    await Promise.all([placeCodeGraph(install(), ports()), placeCodeGraph(install(), ports())]);
    expect(releases.downloaded).toEqual(["0.1.1"]);
    expect(kept()).toEqual(["0.1.1"]);
  });

  test("the lock of a process that ended, and what it left, are cleared", async () => {
    releases.versions = ["0.1.1"];
    const ended = spawnSync(process.execPath, ["--version"]).pid;
    mkdirSync(path.join(copies(), `.0.1.0.${ended}.tmp`), { recursive: true });
    writeFileSync(path.join(copies(), "bring.lock"), String(ended));
    await placeCodeGraph(install(), ports());
    expect(kept()).toEqual(["0.1.1"]);
  });

  test("a switch keeps the one in use and the one before it", async () => {
    for (const version of ["0.1.1", "0.1.2", "0.1.3"]) {
      releases.versions = [version];
      await placeCodeGraph(install(), ports(), { newest: true });
    }
    expect(kept()).toEqual(["0.1.2", "0.1.3"]);
  });
});

describe("a failed try", () => {
  test("stands for a call that heeds it, for a minute, for that tmb version only", async () => {
    await expect(placeCodeGraph(install(), { ...ports(), env: { HOME: root, TMB_CODE_GRAPH_RELEASES_URL: NO_CODE_GRAPH_RELEASES } })).rejects.toThrow("could not read the versions");
    releases.versions = ["0.1.1"];
    const heed = (tmb: Install) => placeCodeGraph(tmb, ports(), { heedFailure: true });
    await expect(heed(install())).rejects.toThrow("could not read the versions");
    expect(releases.requests).toEqual([]);
    const file = path.join(copies(), "failed.json");
    const failure = JSON.parse(readFileSync(file, "utf8")) as { at: string };
    writeFileSync(file, JSON.stringify({ ...failure, at: new Date(Date.now() - 61_000).toISOString() }));
    await heed(install());
    expect(inUse()).toBe("0.1.1");
    expect(existsSync(file)).toBe(false);
  });

  test("of another tmb version does not stand", async () => {
    await expect(placeCodeGraph(install(), ports())).rejects.toThrow("no code-graph release");
    releases.versions = ["0.1.1"];
    await placeCodeGraph(install("tmb-dev", "1.0.1"), ports(), { heedFailure: true });
    expect(inUse()).toBe("0.1.1");
  });

  test("a check the machine ended refuses nothing: the next try checks the same one again", async () => {
    releases.versions = ["0.1.1"];
    const full = { ...ports(), check: () => Promise.reject(new Error("no space left on device")) };
    await expect(placeCodeGraph(install(), full)).rejects.toThrow("no space left");
    await placeCodeGraph(install(), ports());
    expect(inUse()).toBe("0.1.1");
  });
});

describe("a refused one", () => {
  beforeEach(async () => {
    releases.versions = ["0.1.1"];
    await placeCodeGraph(install(), ports());
    releases.versions = ["0.1.1", "0.1.2"];
    releases.requests.length = 0;
  });

  test("is deleted and told, the one in use and its link stay, and only another tmb version downloads it again", async () => {
    const before = readFileSync(path.join(copies(), "in-use.json"), "utf8");
    const { done, problem } = await placeCodeGraph(install(), ports(["0.1.2"]), { newest: true });
    expect({ done, problem }).toEqual({ done: null, problem: "a newer code-graph does not work with tmb-dev 1.0.0, so 0.1.1 is in use (0.1.2: it is broken)" });
    expect(readFileSync(path.join(copies(), "in-use.json"), "utf8")).toBe(before);
    expect(kept()).toEqual(["0.1.1"]);
    expect(codeGraphState(install(), ports())).toMatchObject({ state: "whole", version: "0.1.1" });

    expect(await placeCodeGraph(install(), ports(), { newest: true })).toEqual({ done: null, problem: null });
    expect(releases.downloaded).toEqual(["0.1.2"]);

    await placeCodeGraph(install("tmb-dev", "1.0.1"), ports(), { newest: true });
    expect(releases.downloaded).toEqual(["0.1.2", "0.1.2"]);
    expect(inUse()).toBe("0.1.2");
  });

  test("in use before an update of tmb gives way to one that works, and with none is an error", async () => {
    const updated = install("tmb-dev", "2.0.0");
    expect(codeGraphState(updated, ports())).toMatchObject({ state: "unusable", detail: "tmb-dev 2.0.0 has not checked it yet" });
    await placeCodeGraph(updated, ports(["0.1.1"]));
    expect(inUse()).toBe("0.1.2");
    await expect(placeCodeGraph(install("tmb-dev", "3.0.0"), ports(["0.1.1", "0.1.2"]))).rejects.toThrow("no code-graph release works with tmb-dev 3.0.0 (0.1.2: it is broken; 0.1.1: it is broken)");
  });

  test("the one in use, checked by an updated tmb, stays with no download", async () => {
    await placeCodeGraph(install("tmb-dev", "2.0.0"), ports());
    expect(releases.requests).toEqual([]);
    expect(codeGraphState(install("tmb-dev", "2.0.0"), ports())).toMatchObject({ state: "whole", version: "0.1.1" });
  });
});

describe("the check, in a process of its own", () => {
  /** A code-graph that offers every name, but `without`, and runs `body` as it loads. */
  function offering(body: string, without?: string): string {
    const dir = path.join(root, "copy");
    layOutCodeGraphOffering(dir, body, without);
    return dir;
  }

  test("passes the real code-graph of this machine, laid out as a copy", async () => {
    const dir = path.join(root, "copy");
    layOutInstalledCodeGraph(dir);
    expect(await checkInOwnProcess(TMB, dir)).toBeNull();
  });

  test.each<[string, () => string, RegExp]>([
    ["does not load", () => offering(`throw new Error("no addon for this machine");`), /no addon for this machine/],
    ["lacks a name tmb uses", () => offering("", "lookupSymbol"), /^it lacks lookupSymbol, which tmb uses$/],
    ["lacks a name of its MCP layer", () => offering("", "GraphSession"), /^it lacks GraphSession, which tmb uses$/],
    ["builds no graph", () => offering(""), /the graph it built of a small repo lacks/],
    ["ends the process", () => offering("process.kill(process.pid, 'SIGKILL');"), /./],
    ["is empty", () => path.join(root, "nothing"), /nothing/],
  ])("refuses one that %s", async (_, make, reason) => {
    expect(await checkInOwnProcess(TMB, make())).toMatch(reason);
  });

  // What the machine or a person ended says nothing of the code-graph, so it is no refusal.
  test.each<[string, string, RegExp]>([
    ["does not end in time", "while (true) {}", /did not end within 5 seconds/],
    ["finds the disk full", `throw Object.assign(new Error("write failed"), { code: "ENOSPC" });`, /could not check .*write failed/],
    ["finds the disk full in SQLite", `throw new Error("database or disk is full");`, /could not check .*disk is full/],
    ["is stopped from outside", "process.kill(process.pid, 'SIGTERM'); while (true) {}", /could not check .*SIGTERM/],
  ])("a check that %s is an error, not a refusal", async (_, body, reason) => {
    if (process.platform === "win32" && body.includes("SIGTERM")) return;
    await expect(checkInOwnProcess(TMB, offering(body), 5_000)).rejects.toThrow(reason);
  });

  test("a check that cannot be started is an error, not a refusal", async () => {
    await expect(checkInOwnProcess([path.join(root, "no-such-program")], root)).rejects.toThrow();
  });
});

test("tmb place-code-graph downloads the real code-graph, checks it and links it; the next call does nothing", async () => {
  const version = installedCodeGraphVersion();
  releases.versions = [version];
  releases.files.set(version, installedCodeGraph());
  writeFileSync(path.join(root, "bin", "tmb-dev"), "");
  const place = async (...args: string[]) => {
    const child = Bun.spawn([...TMB, "place-code-graph", ...args], { env: { ...process.env, HOME: root, TMB_STATE_DIR: path.join(root, "state"), TMB_UPDATE_FILE: path.join(root, "bin", "tmb-dev"), ...releases.env() }, stdout: "pipe", stderr: "pipe" });
    const [stdout, stderr] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
    return { status: await child.exited, stdout, stderr };
  };
  const dir = path.join(root, "state", "code-graph", version);
  expect(await place()).toEqual({ status: 0, stdout: `installed code-graph ${version} in ${dir}; ${link()} now runs code-graph ${version}\n`, stderr: "" });
  if (process.platform !== "win32") {
    expect(readlinkSync(link())).toBe(path.join(dir, "code-graph"));
    expect(spawnSync(link(), ["--help"], { encoding: "utf8" }).stdout).toContain("Usage: code-graph");
  }
  expect(await place("--newest")).toEqual({ status: 0, stdout: "", stderr: "" });
  expect(releases.downloaded).toEqual([version]);
});
