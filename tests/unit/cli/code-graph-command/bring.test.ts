// Which code-graph a tmb program brings, and when it switches: the newest its channel takes, whole by
// its checksums, and passed by the check. Releases are served locally; the check is given, but where
// a test says that it runs.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { type CodeGraphPorts, codeGraphStanding, type Install, newerCodeGraph, recentFailure, standingLines } from "../../../../src/cli/code-graph-command/bring.ts";
import { checkInOwnProcess } from "../../../../src/cli/code-graph-command/check.ts";
import { codeGraphState, installCodeGraph, placeCodeGraph } from "../../../../src/cli/code-graph-command/command.ts";
import { codeGraphCommandCheck } from "../../../../src/cli/commands/doctor/code-graph-command-check.ts";
import type { DoctorEnv } from "../../../../src/cli/commands/doctor/types.ts";
import { codeGraphInUse, CodeGraphReleases, installedCodeGraph, installedCodeGraphVersion, layOutCodeGraphOffering, layOutInstalledCodeGraph, madeUpCodeGraph } from "../../../lib/code-graph-release.ts";
import { FORMER_FIELD_NAMES } from "../../../lib/former-field-names.ts";
import { NO_CODE_GRAPH_RELEASES } from "../../../lib/no-code-graph-releases.ts";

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
  const VERSIONS = ["0.1.0-rc.2", "0.1.0-rc.10", "0.1.0-dev.100.gh2", "0.1.0-rc.1", "0.2.0-dev.1.gh4", "0.2.0"];

  test.each([
    ["tmb-dev", "0.2.0"],
    ["tmb-rc", "0.1.0-rc.10"],
    ["tmb", "0.1.0-rc.10"],
    ["tmb-1.0.0", "0.1.0-rc.10"],
  ])("%s takes %s, the newest it may", async (name, expected) => {
    releases.versions = VERSIONS;
    await placeCodeGraph(install(name), ports());
    expect(inUse(name)).toBe(expected);
    expect(releases.downloaded).toEqual([expected]);
  });

  test.each(["tmb-rc", "tmb"])("%s takes no older release than the range, though it has no other", async (name) => {
    releases.versions = ["0.1.0-dev.100.gh2", "0.1.0-rc.1"];
    await expect(placeCodeGraph(install(name), ports())).rejects.toThrow("no code-graph release in >=0.1.0-rc.2 <0.2.0 (development builds left out) with files for this machine");
    expect(releases.downloaded).toEqual([]);
  });

  test.each([
    ["0.2.0", "0.1.1"],
    ["0.1.0-dev.60.gh217", "0.1.0-rc.2"],
  ])("%s in use, outside the range, is replaced by %s", async (outside, inside) => {
    releases.versions = [outside];
    await placeCodeGraph(install("tmb-dev"), ports());
    releases.versions = [outside, inside];
    // The same state folder, for a program that takes a range.
    const tmb: Install = { ...install("tmb-dev"), program: { name: "tmb", channel: "stable" } };
    expect(codeGraphState(tmb, ports())).toMatchObject({ state: "unusable", version: outside });
    await placeCodeGraph(tmb, ports());
    expect(inUse()).toBe(inside);
  });

  describe("with a development build numbered after the candidate", () => {
    const CANDIDATE = "0.1.0-rc.2";
    const BUILD = "0.1.0-rc.2.dev.60.gh217";
    beforeEach(() => {
      releases.versions = [CANDIDATE, BUILD];
    });

    test.each([["tmb-dev", BUILD], ["tmb", CANDIDATE]])("%s takes %s", async (name, expected) => {
      await placeCodeGraph(install(name), ports());
      expect(inUse(name)).toBe(expected);
      expect(await newerCodeGraph(install(name), ports())).toBeNull();
    });

    test("tmb replaces the build in use, and says why", async () => {
      await placeCodeGraph(install("tmb-dev"), ports());
      const tmb: Install = { ...install("tmb-dev"), program: { name: "tmb", channel: "stable" } };
      expect(codeGraphStanding(tmb, ports()).flaw).toBe("it is not among the versions tmb takes: >=0.1.0-rc.2 <0.2.0 (development builds left out)");
      await placeCodeGraph(tmb, ports());
      expect(inUse()).toBe(CANDIDATE);
    });

    test("tmb keeps the build when it was chosen by name, until a later candidate", async () => {
      const tmb = install("tmb");
      await installCodeGraph(tmb, ports(), BUILD);
      await placeCodeGraph(tmb, ports(), { newest: true });
      expect(codeGraphStanding(tmb, ports())).toMatchObject({ inUse: BUILD, flaw: null });
      releases.versions.push("0.1.0-rc.3");
      await placeCodeGraph(tmb, ports(), { newest: true });
      expect(inUse("tmb")).toBe("0.1.0-rc.3");
    });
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

  test("of a newer one holds up no call that needs one, once the copy in use is checked", async () => {
    releases.versions = ["0.1.1"];
    await placeCodeGraph(install(), ports());
    releases.versions = ["0.1.1", "0.1.2"];
    const updated = install("tmb-dev", "2.0.0");
    const release = releases.hold();
    const checked = Promise.withResolvers<null>();
    const newest = placeCodeGraph(updated, { ...ports(), check: (dir) => (path.basename(dir) === "0.1.1" ? checked.promise : Promise.resolve(null)) }, { newest: true });
    try {
      let answered = false;
      const needed = placeCodeGraph(updated, ports()).finally(() => (answered = true));
      await Bun.sleep(500);
      expect(answered).toBe(false);
      checked.resolve(null);
      expect(await Promise.race([needed, Bun.sleep(5_000)])).toEqual({ done: null, problem: null });
      expect(inUse()).toBe("0.1.1");
    } finally {
      checked.resolve(null);
      release();
      await newest;
    }
    expect(inUse()).toBe("0.1.2");
  });

  test("the lock of a process that ended, and what it left, are cleared", async () => {
    releases.versions = ["0.1.1"];
    const ended = spawnSync(process.execPath, ["--version"]).pid;
    mkdirSync(path.join(copies(), `.0.1.0.${ended}.tmp`), { recursive: true });
    writeFileSync(path.join(copies(), "bring.lock"), String(ended));
    await placeCodeGraph(install(), ports());
    expect(kept()).toEqual(["0.1.1"]);
  });

});

describe("an old copy", () => {
  const bring = async (version: string, refuses: string[] = []) => {
    releases.versions = [version];
    await placeCodeGraph(install(), ports(refuses), { newest: true });
  };
  /** Makes the switch away from `version` `minutes` old. */
  function switched(version: string, minutes: number): void {
    const file = path.join(copies(), "in-use.json");
    const inUse = JSON.parse(readFileSync(file, "utf8")) as { left: Record<string, string> };
    expect(inUse.left[version]).toBeString();
    inUse.left[version] = new Date(Date.now() - minutes * 60_000).toISOString();
    writeFileSync(file, JSON.stringify(inUse));
  }
  function lease(pid: number, codeGraphs: string[]): void {
    mkdirSync(path.join(root, "state", "tmb-dev", "sessions"), { recursive: true });
    writeFileSync(path.join(root, "state", "tmb-dev", "sessions", `${pid}.json`), JSON.stringify({ pid, project: "/p", codeGraphs }));
  }

  test("stays for an hour after the switch away from it, then goes at the next look, though nothing newer is there", async () => {
    for (const version of ["0.1.1", "0.1.2", "0.1.3"]) await bring(version);
    expect(kept()).toEqual(["0.1.1", "0.1.2", "0.1.3"]);
    switched("0.1.1", 61);
    switched("0.1.2", 59);
    await bring("0.1.3");
    expect(kept()).toEqual(["0.1.2", "0.1.3"]);
    switched("0.1.2", 61);
    await bring("0.1.4");
    expect(kept()).toEqual(["0.1.3", "0.1.4"]);
    expect(Object.keys(codeGraphInUse(path.join(root, "state", "tmb-dev"))!.left)).not.toContain("0.1.1");
  });

  test("that a running session's lease names stays however old, and goes once that session ended", async () => {
    await bring("0.1.1");
    await bring("0.1.2");
    switched("0.1.1", 24 * 60);
    const session = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"]);
    try {
      lease(session.pid!, ["0.1.2", "0.1.1"]);
      await bring("0.1.2");
      expect(kept()).toEqual(["0.1.1", "0.1.2"]);
    } finally {
      const ended = new Promise((resolve) => session.once("exit", resolve));
      session.kill("SIGKILL");
      await ended;
    }
    await bring("0.1.2");
    expect(kept()).toEqual(["0.1.2"]);
  });

  test("a running session uses is not deleted when another tmb version refuses it", async () => {
    await bring("0.1.2");
    lease(process.pid, ["0.1.2"]);
    releases.versions = ["0.1.1", "0.1.2"];
    // 2.0.0 refuses it and falls back; 3.0.0 finds it whole on disk, and refuses it too.
    for (const version of ["2.0.0", "3.0.0"]) await placeCodeGraph(install("tmb-dev", version), ports(["0.1.2"]), { newest: true });
    expect(inUse()).toBe("0.1.1");
    expect(kept()).toEqual(["0.1.1", "0.1.2"]);
  });
});

describe("a look for a newer one", () => {
  test.each<[string, Partial<Install>, string]>([
    ["updates off", { enabled: false }, "0.1.1"],
    ["a program pinned to a version", { program: { name: "tmb-1.0.0", channel: null } }, "0.1.1"],
    ["tmb-local", { program: { name: "tmb-local", channel: null } }, "0.1.2"],
  ])("with %s, asked for the newest while it has one, uses %#: %s", async (_, differs, expected) => {
    const tmb = { ...install(), ...differs };
    releases.versions = ["0.1.1"];
    await placeCodeGraph(tmb, ports(), { newest: true });
    releases.versions = ["0.1.1", "0.1.2"];
    await placeCodeGraph(tmb, ports(), { newest: true });
    expect(inUse()).toBe(expected);
  });
});

describe("a failed try", () => {
  test("is told for a minute, of that tmb version only, until one works", async () => {
    await expect(placeCodeGraph(install(), { ...ports(), env: { HOME: root, TMB_CODE_GRAPH_RELEASES_URL: NO_CODE_GRAPH_RELEASES } })).rejects.toThrow("could not read the versions");
    expect(recentFailure(install())).toStartWith("could not read the versions");
    expect(recentFailure(install("tmb-dev", "1.0.1"))).toBeNull();
    const file = path.join(copies(), "failed.json");
    const failure = JSON.parse(readFileSync(file, "utf8")) as { at: string };
    writeFileSync(file, JSON.stringify({ ...failure, at: new Date(Date.now() - 61_000).toISOString() }));
    expect(recentFailure(install())).toBeNull();
    releases.versions = ["0.1.1"];
    await placeCodeGraph(install(), ports());
    expect(existsSync(file)).toBe(false);
  });

  test("stands for a call that waited for it", async () => {
    await expect(placeCodeGraph(install("tmb-dev", "0.9.0"), ports())).rejects.toThrow("no code-graph release");
    const asked = releases.requests.length;
    const both = await Promise.allSettled([placeCodeGraph(install(), ports()), placeCodeGraph(install(), ports())]);
    expect(both.map(({ status }) => status)).toEqual(["rejected", "rejected"]);
    expect(releases.requests).toHaveLength(2 * asked);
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
    expect({ done, problem }).toEqual({ done: null, problem: null });
    const standing = { inUse: "0.1.1", flaw: null, chosen: null, refused: ["code-graph 0.1.2 is newer, but does not work with tmb-dev 1.0.0: it is broken"] };
    expect(codeGraphStanding(install(), ports())).toEqual(standing);
    expect(readFileSync(path.join(copies(), "in-use.json"), "utf8")).toBe(before);
    expect(kept()).toEqual(["0.1.1"]);
    expect(codeGraphState(install(), ports())).toMatchObject({ state: "whole", version: "0.1.1" });

    expect(await placeCodeGraph(install(), ports(), { newest: true })).toEqual({ done: null, problem: null });
    expect(releases.downloaded).toEqual(["0.1.2"]);
    expect(codeGraphStanding(install(), ports())).toEqual(standing);

    await placeCodeGraph(install("tmb-dev", "1.0.1"), ports(), { newest: true });
    expect(releases.downloaded).toEqual(["0.1.2", "0.1.2"]);
    expect(codeGraphStanding(install("tmb-dev", "1.0.1"), ports())).toEqual({ inUse: "0.1.2", flaw: null, chosen: null, refused: [] });
  });

  test("in use before an update of tmb gives way to one that works, and with none is an error", async () => {
    const updated = install("tmb-dev", "2.0.0");
    expect(codeGraphState(updated, ports())).toMatchObject({ state: "unusable", detail: "tmb-dev 2.0.0 has not checked it yet" });
    await placeCodeGraph(updated, ports(["0.1.1"]));
    expect(inUse()).toBe("0.1.2");
    // 2.0.0 refused 0.1.1, which is older than the one in use.
    expect(codeGraphStanding(updated, ports())).toEqual({ inUse: "0.1.2", flaw: null, chosen: null, refused: [] });
    await expect(placeCodeGraph(install("tmb-dev", "3.0.0"), ports(["0.1.1", "0.1.2"]))).rejects.toThrow("no code-graph release works with tmb-dev 3.0.0 (0.1.2: it is broken; 0.1.1: it is broken)");
    // With none on disk either, each refusal is named, and none as newer.
    rmSync(path.join(copies(), "in-use.json"));
    expect(codeGraphStanding(install("tmb-dev", "3.0.0"), ports())).toMatchObject({ inUse: null, refused: ["0.1.2", "0.1.1"].map((version) => `code-graph ${version} does not work with tmb-dev 3.0.0: it is broken`) });
  });

  test("the one in use, checked by an updated tmb, stays with no download", async () => {
    await placeCodeGraph(install("tmb-dev", "2.0.0"), ports());
    expect(releases.requests).toEqual([]);
    expect(codeGraphState(install("tmb-dev", "2.0.0"), ports())).toMatchObject({ state: "whole", version: "0.1.1" });
  });
});

describe("the record that the one in use replaced a newer one", () => {
  const replacedNewer = () => codeGraphInUse(path.join(root, "state", "tmb-dev"))?.replacedNewer;
  const place = (tmb: string, refuses: string[] = []) => placeCodeGraph(install("tmb-dev", tmb), ports(refuses), { newest: true });

  beforeEach(async () => {
    releases.versions = ["0.1.1", "0.1.2", "0.1.3"];
    await place("1.0.0");
    expect(replacedNewer()).toBeUndefined();
  });

  test("names the newest one replaced over later fallbacks and choices, is no choice, and ends with a newer one", async () => {
    await place("2.0.0", ["0.1.3"]);
    expect([inUse(), replacedNewer()]).toEqual(["0.1.2", "0.1.3"]);
    expect(codeGraphStanding(install("tmb-dev", "2.0.0"), ports())).toMatchObject({ chosen: null, refused: ["code-graph 0.1.3 is newer, but does not work with tmb-dev 2.0.0: it is broken"] });
    await place("3.0.0", ["0.1.3", "0.1.2"]);
    expect([inUse(), replacedNewer()]).toEqual(["0.1.1", "0.1.3"]);
    await installCodeGraph(install("tmb-dev", "3.0.0"), ports(), "0.1.2");
    expect([inUse(), replacedNewer()]).toEqual(["0.1.2", "0.1.3"]);
    releases.versions.push("0.1.4");
    await place("3.0.0");
    expect([inUse(), replacedNewer()]).toEqual(["0.1.4", undefined]);
  });

  test("ends when the replaced one itself is in use again", async () => {
    await place("2.0.0", ["0.1.3"]);
    await place("3.0.0");
    expect([inUse(), replacedNewer()]).toEqual(["0.1.3", undefined]);
  });

  test("is not made when a newer one takes the refused one's place, and is when an older one takes that of a lost one", async () => {
    releases.versions.push("0.1.4");
    await placeCodeGraph(install("tmb-dev", "2.0.0"), ports(["0.1.3"]));
    expect([inUse(), replacedNewer()]).toEqual(["0.1.4", undefined]);
    rmSync(path.join(copies(), "0.1.4"), { recursive: true });
    releases.versions = ["0.1.1"];
    await place("2.0.0");
    expect([inUse(), replacedNewer()]).toEqual(["0.1.1", "0.1.4"]);
  });

  test("is made when an older one inside the program's range takes the place of one outside it", async () => {
    releases.versions.push("0.2.0");
    await place("1.0.0");
    // The same state folder, for a program that takes a range.
    await placeCodeGraph({ ...install(), program: { name: "tmb", channel: "stable" } }, ports());
    expect([inUse(), replacedNewer()]).toEqual(["0.1.3", "0.2.0"]);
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

  describe("whatever the user's git settings are", () => {
    const SET = ["GIT_CONFIG_GLOBAL", "GIT_CONFIG_COUNT", "GIT_CONFIG_KEY_0", "GIT_CONFIG_VALUE_0", "GIT_TEMPLATE_DIR", "GIT_DEFAULT_HASH", "GIT_AUTHOR_NAME", "XDG_CONFIG_HOME"];
    const before = Object.fromEntries(SET.map((name) => [name, process.env[name]]));
    afterEach(() => {
      for (const name of SET) {
        if (before[name] === undefined) delete process.env[name];
        else process.env[name] = before[name];
      }
    });

    /** A file under `root`; a hook of git's when `mode` lets it run. */
    function file(name: string, text: string, mode = 0o644): string {
      const at = path.join(root, name);
      mkdirSync(path.dirname(at), { recursive: true });
      writeFileSync(at, text);
      chmodSync(at, mode);
      return at;
    }
    const FAILS = "#!/bin/sh\necho refused by the hook >&2\nexit 1\n";
    const IGNORES = "*.sql\n*.ts\n*.f90\ndb/\nsrc/\n";

    test.each<[string, () => void]>([
      ["ignore rules, line endings, signing, a failing hook and no name", () => {
        const hooks = path.dirname(file("hooks/pre-commit", FAILS, 0o755));
        const settings = [
          "[user]\n\tuseConfigOnly = true",
          `[core]\n\texcludesFile = ${JSON.stringify(file("ignored", IGNORES))}\n\tautocrlf = true\n\tsafecrlf = true\n\thooksPath = ${JSON.stringify(hooks)}`,
          "[commit]\n\tgpgSign = true\n[gpg]\n\tprogram = no-such-gpg",
          "[init]\n\tdefaultObjectFormat = sha256",
        ];
        process.env.GIT_CONFIG_GLOBAL = file("gitconfig", `${settings.join("\n")}\n`);
      }],
      ["ignore rules and attributes at git's default places", () => {
        file("xdg/git/ignore", IGNORES);
        file("xdg/git/attributes", "*.ts working-tree-encoding=no-such-encoding\n");
        process.env.XDG_CONFIG_HOME = path.join(root, "xdg");
      }],
      ["a template with a failing hook, ignore rules and settings", () => {
        file("template/hooks/pre-commit", FAILS, 0o755);
        file("template/info/exclude", IGNORES);
        file("template/config", "[commit]\n\tgpgSign = true\n");
        process.env.GIT_TEMPLATE_DIR = path.join(root, "template");
      }],
      ["variables that set ignore rules, another hash and an empty name", () => {
        Object.assign(process.env, { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "core.excludesFile", GIT_CONFIG_VALUE_0: file("ignored", IGNORES), GIT_DEFAULT_HASH: "sha256", GIT_AUTHOR_NAME: "" });
      }],
    ])("%s", async (_, set) => {
      const dir = path.join(root, "copy");
      layOutInstalledCodeGraph(dir);
      set();
      expect(await checkInOwnProcess(TMB, dir)).toBeNull();
    });
  });

  test.each<[string, () => string, RegExp]>([
    ["does not load", () => offering(`throw new Error("no addon for this machine");`), /no addon for this machine/],
    ["lacks a name tmb uses", () => offering("", "lookupSymbol"), /^it lacks lookupSymbol, which tmb uses$/],
    ["lacks a name of its MCP layer", () => offering("", "GraphSession"), /^it lacks GraphSession, which tmb uses$/],
    ["answers nothing", () => offering(""), /^its machinePlaces answers lack searchPath, stateDir, which tmb reads$/],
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
  expect(await place("--newest")).toEqual({ status: 0, stdout: `tmb-dev uses code-graph ${version}.\n`, stderr: "" });
  expect(releases.downloaded).toEqual([version]);
});

test("a release whose answers lack a field tmb reads is refused by an install by name and by an update, and doctor says so, each naming the function and the field", async () => {
  const [works, renamed] = ["0.1.1", "0.1.2"];
  const real = installedCodeGraph();
  const dist = {
    "dist/real.js": real.main["dist/index.js"]!,
    "dist/index.js": `export * from "./real.js";\nimport { listAreas as real } from "./real.js";\nexport const listAreas = (db) => real(db).map(({ symbols, ${FORMER_FIELD_NAMES.symbols}: _, ...area }) => ({ ...area, members: symbols }));\n`,
  };
  releases.versions = [works];
  releases.files.set(works, real);
  releases.files.set(renamed, { ...real, main: { ...real.main, ...dist } });
  const checked: CodeGraphPorts = { env: { HOME: root, ...releases.env() }, command: TMB };
  await placeCodeGraph(install(), checked);
  releases.versions = [works, renamed];
  const reason = `code-graph ${renamed} does not work with tmb-dev 1.0.0: its listAreas answers lack symbols, which tmb reads`;

  await expect(installCodeGraph(install(), checked, renamed)).rejects.toThrow(reason);
  expect(inUse()).toBe(works);
  await placeCodeGraph(install(), checked, { newest: true });
  expect(inUse()).toBe(works);
  const refusedLine = reason.replace(renamed, `${renamed} is newer, but`);
  expect(standingLines(install(), checked)).toEqual([`tmb-dev uses code-graph ${works}.`, refusedLine]);
  const { version, target, stateDir } = install();
  const doctor = { program: { name: "tmb-dev", channel: "dev" }, version, installed: target, stateDir, codeGraph: checked, path: path.join(root, "bin"), platform: process.platform, isRunning: () => false } as unknown as DoctorEnv;
  expect(codeGraphCommandCheck(doctor)).toMatchObject({ status: "warn", details: [refusedLine] });
});

describe("one chosen by name", () => {
  const choose = (version: string | null, refuses: string[] = [], tmb = install()) => installCodeGraph(tmb, ports(refuses), version);
  const update = (tmb = install(), refuses: string[] = []) => placeCodeGraph(tmb, ports(refuses), { newest: true });
  const file = () => path.join(copies(), "in-use.json");

  beforeEach(async () => {
    releases.versions = ["0.1.1", "0.1.2", "0.1.3"];
    await placeCodeGraph(install(), ports());
  });

  test("older or newer is put in use and linked", async () => {
    const { done, problem } = await choose("0.1.1");
    expect(problem).toBeNull();
    expect(done).toBe(`installed code-graph 0.1.1 in ${path.join(copies(), "0.1.1")}; ${link()} now runs code-graph 0.1.1`);
    expect(codeGraphState(install(), ports())).toMatchObject({ state: "whole", version: "0.1.1" });
    await choose("0.1.2");
    expect(codeGraphState(install(), ports())).toMatchObject({ state: "whole", version: "0.1.2" });
  });

  test("is not replaced by a version that was out then, in a look with or without `newest`, and is by a later release", async () => {
    await choose("0.1.1");
    for (const newest of [true, false]) expect(await placeCodeGraph(install(), ports(), { newest })).toEqual({ done: null, problem: null });
    expect(await newerCodeGraph(install(), ports())).toBeNull();
    expect(inUse()).toBe("0.1.1");
    expect(codeGraphStanding(install(), ports()).chosen).toBe("code-graph 0.1.1 was chosen by name, so the newer 0.1.3 is passed over; `tmb-dev code-graph install` returns to the newest");
    releases.versions.push("0.1.4");
    expect(await newerCodeGraph(install(), ports())).toBe("0.1.4");
    await update();
    expect(inUse()).toBe("0.1.4");
    expect(codeGraphStanding(install(), ports()).chosen).toBeNull();
  });

  test("a tag whose files came only after the choice counts as a later release", async () => {
    releases.versions.push("0.1.4");
    releases.bare.add("0.1.4");
    await choose("0.1.1");
    await update();
    expect(inUse()).toBe("0.1.1");
    releases.bare.clear();
    await update();
    expect(inUse()).toBe("0.1.4");
  });

  test("with no version, the newest is installed and the choice ends, also when it is the one in use", async () => {
    await choose("0.1.1");
    await choose(null);
    expect(inUse()).toBe("0.1.3");
    await choose("0.1.1");
    releases.versions = ["0.1.1"];
    expect(await choose(null)).toEqual({ done: null, problem: null });
    expect(codeGraphStanding(install(), ports())).toMatchObject({ inUse: "0.1.1", chosen: null });
    releases.versions = ["0.1.1", "0.1.2"];
    await update();
    expect(inUse()).toBe("0.1.2");
  });

  test("with no version and no network, the choice stays", async () => {
    await choose("0.1.1");
    const before = readFileSync(file(), "utf8");
    const { problem } = await installCodeGraph(install(), { ...ports(), env: { HOME: root, TMB_CODE_GRAPH_RELEASES_URL: NO_CODE_GRAPH_RELEASES } }, null);
    expect(problem).toStartWith("could not bring a newer code-graph, so 0.1.1 stays in use: ");
    expect(readFileSync(file(), "utf8")).toBe(before);
  });

  test.each([["tmb-dev", "0.3.0"], ["tmb-rc", "0.1.3"], ["tmb", "0.1.3"], ["tmb-1.0.0", "0.1.3"]])("with no version %s installs %s, also with updates off", async (name, expected) => {
    const tmb = { ...install(name), enabled: false };
    await choose("0.1.1", [], tmb);
    releases.versions.push("0.3.0");
    await choose(null, [], tmb);
    expect(inUse(name)).toBe(expected);
  });

  test("outside the range is used, until a later release inside it or the command with no version", async () => {
    releases.versions.push("0.3.0");
    const tmb = install("tmb");
    await choose("0.3.0", [], tmb);
    expect(codeGraphStanding(tmb, ports())).toEqual({ inUse: "0.3.0", flaw: null, chosen: "code-graph 0.3.0 was chosen by name; `tmb code-graph install` returns to the newest", refused: [] });
    await update(tmb);
    expect(inUse("tmb")).toBe("0.3.0");
    await choose(null, [], tmb);
    expect(inUse("tmb")).toBe("0.1.3");
    await choose("0.3.0", [], tmb);
    releases.versions.push("0.1.4");
    await update(tmb);
    expect(inUse("tmb")).toBe("0.1.4");
  });

  test("the one in use is recorded as chosen with no download: a newer one that was out is passed over, a later one taken", async () => {
    releases.versions.push("0.1.4");
    releases.requests.length = 0;
    for (const _ of ["not chosen yet", "chosen already"]) expect(await choose("0.1.3")).toEqual({ done: "code-graph 0.1.3 is in use already; recorded it as chosen by name", problem: null });
    expect(codeGraphStanding(install(), ports()).chosen).toBe("code-graph 0.1.3 was chosen by name, so the newer 0.1.4 is passed over; `tmb-dev code-graph install` returns to the newest");
    await update();
    expect(inUse()).toBe("0.1.3");
    expect(releases.downloaded).toEqual([]);
    releases.versions.push("0.1.5");
    await update();
    expect(inUse()).toBe("0.1.5");
  });

  test("the one in use, when the releases cannot be read, stays as it was, and the error says why", async () => {
    const before = readFileSync(file(), "utf8");
    await expect(installCodeGraph(install(), { ...ports(), env: { HOME: root, TMB_CODE_GRAPH_RELEASES_URL: NO_CODE_GRAPH_RELEASES } }, "0.1.3")).rejects.toThrow("could not read the versions");
    expect(readFileSync(file(), "utf8")).toBe(before);
  });

  test.each<[string, string, () => string[], string]>([
    ["that has no release", "0.1.9", () => [], "has no code-graph release 0.1.9"],
    ["whose release has no files for this machine", "0.1.2", () => (releases.bare.add("0.1.2"), []), "has no files for this machine"],
    ["with a wrong checksum", "0.1.2", () => (releases.wrongSums.add("0.1.2"), []), "checksum mismatch"],
    ["that fails its check", "0.1.2", () => ["0.1.2"], "code-graph 0.1.2 does not work with tmb-dev 1.0.0: it is broken"],
  ])("one %s leaves the one in use and its link, and says why", async (_, version, arrange, reason) => {
    const refuses = arrange();
    const before = readFileSync(file(), "utf8");
    await expect(choose(version, refuses)).rejects.toThrow(reason);
    expect(readFileSync(file(), "utf8")).toBe(before);
    expect(kept()).toEqual(["0.1.3"]);
    expect(codeGraphState(install(), ports())).toMatchObject({ state: "whole", version: "0.1.3" });
    // It is no failure of the calls that need code-graph.
    expect(recentFailure(install())).toBeNull();
  });

  test("one refused before is tried again, and is usable once it passes", async () => {
    await expect(choose("0.1.2", ["0.1.2"])).rejects.toThrow("it is broken");
    await choose("0.1.2");
    expect(codeGraphState(install(), ports())).toMatchObject({ state: "whole", version: "0.1.2" });
  });

  test("a damaged one is brought again at that version and stays chosen; one another tmb version checked stays too", async () => {
    await choose("0.1.1");
    for (const newest of [false, true]) {
      writeFileSync(path.join(copies(), "0.1.1", "dist", "index.js"), "");
      await placeCodeGraph(install(), ports(), { newest });
      expect(codeGraphStanding(install(), ports())).toMatchObject({ inUse: "0.1.1", flaw: null, chosen: expect.any(String) });
    }
    const updated = install("tmb-dev", "2.0.0");
    await update(updated);
    expect(codeGraphStanding(updated, ports())).toMatchObject({ inUse: "0.1.1", flaw: null, chosen: expect.any(String) });
    // One that the updated tmb refuses gives way.
    const later = install("tmb-dev", "3.0.0");
    await update(later, ["0.1.1"]);
    expect(codeGraphStanding(later, ports())).toMatchObject({ inUse: "0.1.3", flaw: null, chosen: null });
  });

  test("an in-use.json from before a version could be chosen reads as not chosen", async () => {
    const { newestWhenChosen, ...older } = JSON.parse(readFileSync(file(), "utf8")) as Record<string, unknown>;
    expect(newestWhenChosen).toBeUndefined();
    writeFileSync(file(), JSON.stringify(older));
    expect(codeGraphStanding(install(), ports())).toEqual({ inUse: "0.1.3", flaw: null, chosen: null, refused: [] });
    releases.versions.push("0.1.4");
    await update();
    expect(inUse()).toBe("0.1.4");
  });
});
