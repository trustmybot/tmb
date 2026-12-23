// The code-graph command that comes with tmb (trustmybot/tmb#922): put on disk, linked beside the
// program, shared by the tmb programs on a machine, and never mistaken for one the user installed.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { type CodeGraphPorts, codeGraphState, type Install, placeCodeGraph, releaseCodeGraph } from "../../../../src/cli/code-graph-command/command.ts";
import { embeddedCodeGraph } from "./embedded.ts";

setDefaultTimeout(30_000);

let root: string;
let bin: string;
let env: NodeJS.ProcessEnv;

beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-code-graph-")));
  bin = path.join(root, "bin");
  mkdirSync(bin);
  env = { HOME: root, XDG_STATE_HOME: path.join(root, "state"), LOCALAPPDATA: path.join(root, "state") };
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const install = (name: string): Install => ({ version: "1.0.0", target: path.join(bin, name), stateDir: path.join(root, "state", name) });

/** A tmb built with code-graph `version`. */
function built(version: string, platform: NodeJS.Platform = "linux"): CodeGraphPorts {
  return { env, platform, embedded: embeddedCodeGraph(root, version, platform) };
}

const link = () => path.join(bin, "code-graph");
const copy = (name: string, version: string) => path.join(root, "state", name, "code-graph", version);

/** Every path under the scratch folder with its inode and times: the same before and after when nothing was written. */
function snapshot(): string[] {
  return readdirSync(root, { recursive: true, encoding: "utf8" }).sort().map((name) => {
    const stat = lstatSync(path.join(root, name));
    return `${name} ${stat.ino} ${stat.mtimeMs} ${stat.ctimeMs}`;
  });
}

describe.skipIf(process.platform === "win32")("on macOS and Linux", () => {
  const run = () => spawnSync(link(), ["x"], { encoding: "utf8" }).stdout.trim();

  describe("one program", () => {
    test("puts the command on disk and links it, then writes nothing when all is in place", () => {
      const ports = built("0.2.0");
      expect(codeGraphState(install("tmb"), ports)).toMatchObject({ state: "missing", version: "0.2.0" });
      expect(placeCodeGraph(install("tmb"), ports)).toBe(`installed code-graph 0.2.0 in ${copy("tmb", "0.2.0")}; ${link()} now runs code-graph 0.2.0`);
      expect(run()).toBe("0.2.0 x");
      expect(statSync(link()).mode & 0o777).toBe(0o755);
      const before = snapshot();
      expect(codeGraphState(install("tmb"), ports)).toEqual({ state: "whole", link: link(), version: "0.2.0" });
      expect(placeCodeGraph(install("tmb"), ports)).toBeNull();
      expect(snapshot()).toEqual(before);
    });

    test.each([["0.1.0", "0.2.0"], ["0.2.0", "0.1.0"]])("moves its own link from %s to %s and removes the old copy", (from, to) => {
      placeCodeGraph(install("tmb"), built(from));
      placeCodeGraph(install("tmb"), built(to));
      expect(run()).toBe(`${to} x`);
      expect(readdirSync(path.join(root, "state", "tmb", "code-graph"))).toEqual([to]);
      expect(readdirSync(bin)).toEqual(["code-graph"]);
    });

    test.each<[string, (dir: string) => void]>([
      ["cut short", (dir) => truncateSync(path.join(dir, "code-graph"), 3)],
      ["not executable", (dir) => chmodSync(path.join(dir, "code-graph"), 0o644)],
      ["without a file it reads", (dir) => rmSync(path.join(dir, "typescript-process.js"))],
      ["left half written", (dir) => {
        rmSync(path.join(dir, "code-graph"));
        writeFileSync(path.join(dir, "code-graph.1.tmp"), "#!");
      }],
    ])("a copy %s is damaged, and is put back", (_, damage) => {
      const ports = built("0.2.0");
      placeCodeGraph(install("tmb"), ports);
      damage(copy("tmb", "0.2.0"));
      expect(codeGraphState(install("tmb"), ports)).toMatchObject({ state: "damaged", version: "0.2.0" });
      expect(placeCodeGraph(install("tmb"), ports)).toBe(`repaired code-graph 0.2.0 in ${copy("tmb", "0.2.0")}`);
      expect(run()).toBe("0.2.0 x");
      expect(readdirSync(copy("tmb", "0.2.0")).sort()).toEqual(["code-graph", "typescript-process.js"]);
    });

    test("a deleted link is missing, and is put back", () => {
      placeCodeGraph(install("tmb"), built("0.2.0"));
      rmSync(link());
      expect(codeGraphState(install("tmb"), built("0.2.0"))).toMatchObject({ state: "missing", detail: `${link()} is not there` });
      expect(placeCodeGraph(install("tmb"), built("0.2.0"))).toBe(`${link()} now runs code-graph 0.2.0`);
    });

    test("a folder that cannot be written is an error that names the file", () => {
      writeFileSync(path.join(root, "state"), "");
      expect(() => placeCodeGraph(install("tmb"), built("0.2.0"))).toThrow(/could not write .*typescript-process\.js/);
    });

    test("a build kept for running sessions, started by hand, puts none in place", () => {
      placeCodeGraph(install("tmb"), built("0.2.0"));
      const before = snapshot();
      const kept = { ...install("tmb"), target: path.join(root, "state", "tmb", "builds", "0.9.0", "tmb") };
      expect(placeCodeGraph(kept, built("0.1.0"))).toBeNull();
      expect(codeGraphState(kept, built("0.1.0")).state).toBe("not-installed-by-this-tmb");
      expect(snapshot().filter((line) => !line.startsWith("embedded"))).toEqual(before.filter((line) => !line.startsWith("embedded")));
    });

    test("a TMB_STATE_DIR of its own holds the copy", () => {
      const ports = built("0.2.0");
      const own = { ...install("tmb"), stateDir: path.join(root, "elsewhere") };
      placeCodeGraph(own, { ...ports, env: { ...env, TMB_STATE_DIR: own.stateDir } });
      expect(readlinkSync(link())).toBe(path.join(own.stateDir, "code-graph", "0.2.0", "code-graph"));
      expect(releaseCodeGraph(own, ports)).toBe(`Deleted ${link()}.`);
    });
  });

  describe("a state folder that is a symlink", () => {
    /** Makes `folder` a symlink to a folder elsewhere, as on another disk. */
    function onAnotherDisk(folder: string): void {
      const real = path.join(root, "disk", path.basename(folder));
      mkdirSync(real, { recursive: true });
      mkdirSync(path.dirname(folder), { recursive: true });
      symlinkSync(real, folder);
    }
    const elsewhere = (): Install => ({ ...install("tmb"), stateDir: path.join(root, "elsewhere") });

    test.each<[string, () => Install]>([["the program's own", () => install("tmb")], ["one TMB_STATE_DIR names", elsewhere]])("%s: the link stays tmb's, moves with an update and goes at uninstall", (_, make) => {
      const tmb = make();
      onAnotherDisk(tmb.stateDir);
      placeCodeGraph(tmb, built("0.1.0"));
      expect(codeGraphState(tmb, built("0.1.0"))).toEqual({ state: "whole", link: link(), version: "0.1.0" });
      placeCodeGraph(tmb, built("0.2.0"));
      expect(run()).toBe("0.2.0 x");
      truncateSync(path.join(tmb.stateDir, "code-graph", "0.2.0", "code-graph"), 3);
      expect(codeGraphState(tmb, built("0.2.0")).state).toBe("damaged");
      expect(releaseCodeGraph(tmb, built("0.2.0"))).toBe(`Deleted ${link()}.`);
      expect(readdirSync(bin)).toEqual([]);
    });

    test("another tmb program knows the link as a tmb program's, and each hands it to the other", () => {
      onAnotherDisk(install("tmb-dev").stateDir);
      placeCodeGraph(install("tmb-dev"), built("0.2.0"));
      placeCodeGraph(install("tmb"), built("0.1.0"));
      expect(codeGraphState(install("tmb"), built("0.1.0"))).toEqual({ state: "another-tmbs", link: link(), version: "0.2.0", program: "tmb-dev" });
      expect(releaseCodeGraph(install("tmb-dev"), built("0.2.0"))).toBe(`${link()} now runs code-graph 0.1.0 of tmb.`);
      expect(run()).toBe("0.1.0 x");
      expect(releaseCodeGraph(install("tmb"), built("0.1.0"))).toBe(`${link()} now runs code-graph 0.2.0 of tmb-dev.`);
      expect(run()).toBe("0.2.0 x");
    });

    test("with its disk away, the link is a broken one of tmb's, which another program takes", () => {
      onAnotherDisk(install("tmb-dev").stateDir);
      placeCodeGraph(install("tmb-dev"), built("0.2.0"));
      rmSync(path.join(root, "disk"), { recursive: true });
      expect(codeGraphState(install("tmb-dev"), built("0.2.0")).state).toBe("missing");
      placeCodeGraph(install("tmb"), built("0.1.0"));
      expect(run()).toBe("0.1.0 x");
    });

    test.each(["state", "disk"])("a kept build in it, started from its %s path, puts none in place", (from) => {
      onAnotherDisk(install("tmb").stateDir);
      const kept = { ...install("tmb"), target: path.join(root, from, "tmb", "builds", "0.9.0", "tmb") };
      expect(placeCodeGraph(kept, built("0.1.0"))).toBeNull();
      expect(codeGraphState(kept, built("0.1.0")).state).toBe("not-installed-by-this-tmb");
      expect(readdirSync(path.join(root, "disk", "tmb"))).toEqual([]);
    });
  });

  describe("a code-graph that is not tmb's", () => {
    const users: [string, () => void][] = [
      ["a file", () => writeFileSync(link(), "theirs")],
      ["a symlink to their own version", () => {
        const theirs = path.join(root, "share", "code-graph", "0.0.9");
        mkdirSync(theirs, { recursive: true });
        writeFileSync(path.join(theirs, "code-graph"), "theirs");
        symlinkSync(path.join(theirs, "code-graph"), link());
      }],
      ["a broken symlink", () => symlinkSync(path.join(root, "gone", "code-graph"), link())],
      ["a symlink into a folder that only looks like a program's", () => symlinkSync(path.join(root, "state", "tmbx", "code-graph", "0.0.1", "code-graph"), link())],
    ];
    test.each(users)("%s is never changed or removed", (_, make) => {
      make();
      const ports = built("0.2.0");
      const made = snapshot();
      expect(placeCodeGraph(install("tmb"), ports)).toBeNull();
      expect(releaseCodeGraph(install("tmb"), ports)).toBeNull();
      expect(codeGraphState(install("tmb"), ports).state).toBe("users");
      expect(snapshot()).toEqual(made);
    });

    test("is named with its path and the version its path names", () => {
      users[1]![1]();
      expect(codeGraphState(install("tmb"), built("0.2.0"))).toEqual({ state: "users", link: link(), leadsTo: path.join(root, "share", "code-graph", "0.0.9", "code-graph"), version: "0.0.9", carried: "0.2.0" });
    });
  });

  describe("two programs", () => {
    test.each([["tmb", "tmb-dev"], ["tmb-dev", "tmb"], ["tmb-1.2.3", "tmb-rc"]])("the newest has the link, whichever starts last (%s older than %s)", (older, newer) => {
      placeCodeGraph(install(newer), built("0.2.0-dev.10"));
      expect(placeCodeGraph(install(older), built("0.2.0-dev.9"))).toBe(`installed code-graph 0.2.0-dev.9 in ${copy(older, "0.2.0-dev.9")}`);
      expect(run()).toBe("0.2.0-dev.10 x");
      expect(codeGraphState(install(older), built("0.2.0-dev.9"))).toEqual({ state: "another-tmbs", link: link(), version: "0.2.0-dev.10", program: newer });
      rmSync(link());
      placeCodeGraph(install(older), built("0.2.0-dev.9"));
      expect(run()).toBe("0.2.0-dev.9 x");
      placeCodeGraph(install(newer), built("0.2.0-dev.10"));
      expect(run()).toBe("0.2.0-dev.10 x");
    });

    test("equal versions leave the link, and a broken one of another program's is taken", () => {
      placeCodeGraph(install("tmb"), built("0.2.0"));
      placeCodeGraph(install("tmb-dev"), built("0.2.0"));
      expect(readlinkSync(link())).toContain(path.join("state", "tmb", "code-graph"));
      rmSync(path.join(root, "state", "tmb"), { recursive: true });
      expect(placeCodeGraph(install("tmb-dev"), built("0.2.0"))).toBe(`${link()} now runs code-graph 0.2.0`);
      expect(run()).toBe("0.2.0 x");
    });

    test.each(["tmb", "tmb-dev"])("removing %s leaves the other's command working", (removed) => {
      placeCodeGraph(install("tmb"), built("0.1.0"));
      placeCodeGraph(install("tmb-dev"), built("0.2.0"));
      const said = releaseCodeGraph(install(removed), built("0.1.0"));
      rmSync(path.join(root, "state", removed), { recursive: true });
      expect(said).toBe(removed === "tmb" ? null : `${link()} now runs code-graph 0.1.0 of tmb.`);
      expect(run()).toBe(removed === "tmb" ? "0.2.0 x" : "0.1.0 x");
    });

    test("the last one removed takes the link with it", () => {
      placeCodeGraph(install("tmb"), built("0.1.0"));
      expect(releaseCodeGraph(install("tmb"), built("0.1.0"))).toBe(`Deleted ${link()}.`);
      expect(readdirSync(bin)).toEqual([]);
    });
  });

  test("tmb-local, a kept build and a source run write nothing; the source run says why", () => {
    const ports = built("0.2.0");
    const before = snapshot();
    expect(placeCodeGraph(install("tmb-local"), ports)).toBeNull();
    expect(placeCodeGraph({ ...install("tmb"), handedOver: true }, ports)).toBeNull();
    // Without `embedded`, the module's own answer: from source, nothing is embedded.
    expect(placeCodeGraph(install("tmb"), { env })).toContain("runs from source");
    expect(codeGraphState(install("tmb"), { env })).toMatchObject({ state: "not-installed-by-this-tmb" });
    expect(snapshot()).toEqual(before);
    placeCodeGraph(install("tmb"), ports);
    expect(releaseCodeGraph(install("tmb-local"), ports)).toBeNull();
    expect(existsSync(link())).toBe(true);
  });
});

describe("on Windows", () => {
  const cmd = () => path.join(bin, "code-graph.cmd");

  test("a .cmd beside the program runs the .exe with its arguments and exit code, and is known as tmb's", () => {
    const ports = built("0.2.0", "win32");
    placeCodeGraph(install("tmb"), ports);
    const exe = path.join("..", "state", "tmb", "code-graph", "0.2.0", "code-graph.exe");
    // Its folder is read in a called label: outside one, %~dp0 is the current folder when the .cmd is called by its name in quotes.
    expect(readFileSync(cmd(), "utf8").split("\r\n").slice(1)).toEqual([
      "@goto start",
      ":find_folder",
      '@set "tmb_folder=%~dp0"',
      "@exit /b",
      ":start",
      "@setlocal",
      "@call :find_folder",
      `@"%tmb_folder%${exe}" %*`,
      "@exit /b %ERRORLEVEL%",
      "",
    ]);
    expect(existsSync(path.join(bin, exe))).toBe(true);
    expect(codeGraphState(install("tmb"), ports).state).toBe("whole");
    expect(placeCodeGraph(install("tmb"), ports)).toBeNull();
    placeCodeGraph(install("tmb-dev"), built("0.3.0", "win32"));
    expect(codeGraphState(install("tmb"), ports)).toMatchObject({ state: "another-tmbs", version: "0.3.0", program: "tmb-dev" });
    expect(releaseCodeGraph(install("tmb-dev"), ports)).toContain("code-graph 0.2.0 of tmb");
    rmSync(path.join(root, "state", "tmb-dev"), { recursive: true });
    expect(releaseCodeGraph(install("tmb"), ports)).toContain("Deleted");
    expect(readdirSync(bin)).toEqual([]);
  });

  test.each(["code-graph.cmd", "code-graph.exe"])("a %s the user put there stays", (name) => {
    writeFileSync(path.join(bin, name), "theirs");
    const ports = built("0.2.0", "win32");
    expect(placeCodeGraph(install("tmb"), ports)).toBeNull();
    expect(releaseCodeGraph(install("tmb"), ports)).toBeNull();
    expect(codeGraphState(install("tmb"), ports).state).toBe("users");
    expect(readdirSync(bin)).toEqual([name]);
    expect(readFileSync(path.join(bin, name), "utf8")).toBe("theirs");
  });
});
