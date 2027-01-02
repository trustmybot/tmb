// The places review test runs take on one machine (src/engine/gates/test-places.ts): their number, their order, over
// processes too, what a dead run leaves, and a call that joins a run which waits.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { takeTestPlace, waitingForPlace } from "../../../../src/engine/gates/index.ts";
import { runOnce } from "../../../../src/engine/gates/suite-runs.ts";
import { placeCount } from "../../../../src/engine/gates/test-places.ts";
import { isProcessRunning, type ProcessMark, processMarkOf, processStartedAt, testPlacesDir } from "../../../../src/engine/platform/index.ts";

setDefaultTimeout(30_000);

let folder: string;
let places: { folder: string; count: number };
let started: Bun.Subprocess[];
beforeEach(() => {
  folder = mkdtempSync(path.join(tmpdir(), "tmb-test-places-"));
  places = { folder: path.join(folder, "places"), count: 1 };
  started = [];
});
afterEach(async () => {
  for (const each of started) each.kill("SIGKILL");
  await Promise.all(started.map((each) => each.exited));
  rmSync(folder, { recursive: true, force: true });
});

const MINUTE = 60_000;
const run = (project: string, limitMs = 30 * MINUTE) => ({ project, branch: `feat/${project}`, feature: project, limitMs });
const entries = () => (existsSync(places.folder) ? readdirSync(places.folder).filter((name) => name.endsWith(".json")).map((name) => JSON.parse(readFileSync(path.join(places.folder, name), "utf8")) as { project: string; at?: number; processes?: ProcessMark[] }) : []);
async function until(done: () => boolean): Promise<void> {
  for (const end = Date.now() + 20_000; !done(); await Bun.sleep(20)) if (Date.now() > end) throw new Error("waited too long");
}
const spawn = (command: string[], cwd = folder) => {
  const child = Bun.spawn(command, { cwd, stdout: "ignore", stderr: "inherit" });
  started.push(child);
  return child;
};
/** A project of its own, in a process of its own, that runs `command` as its suite. */
const project = (name: string, command: string) => {
  mkdirSync(path.join(folder, name));
  return spawn([process.execPath, path.join(import.meta.dir, "place-taker.ts"), places.folder, name, command, String(MINUTE)], path.join(folder, name));
};

test("a machine takes one run for every eight processors, and always one", () => {
  expect([1, 7, 8, 15, 16, 64].map(placeCount)).toEqual([1, 1, 1, 1, 2, 8]);
});

test("every channel shares one folder, whatever TMB_STATE_DIR names, and a test run keeps its own", () => {
  const env = { HOME: "/home/me", TMB_STATE_DIR: "/elsewhere" };
  expect(testPlacesDir(env, "linux")).toBe(path.join("/home/me", ".local", "state", "tmb-test-places"));
  expect(testPlacesDir({ ...env, TMB_TEST: "1" }, "linux")).toBe(path.join("/elsewhere", "test-places"));
});

test("runs go in the order they came, no more at once than there are places, and a waiting one names those in front", async () => {
  places.count = 2;
  const went: string[] = [];
  const held = new Map<string, () => void>();
  const all: Promise<void>[] = [];
  for (const name of ["a", "b", "c", "d"]) {
    all.push(takeTestPlace(places, run(name)).then(({ release }) => {
      went.push(name);
      held.set(name, release);
    }));
    await until(() => entries().some((entry) => entry.project === name));
    await Bun.sleep(5);
  }
  await until(() => went.length === 2);
  await Bun.sleep(600);
  expect(went).toEqual(["a", "b"]);
  expect(waitingForPlace(places.folder, "a")).toBeNull();
  const waiting = waitingForPlace(places.folder, "d")!;
  expect(waiting.waitsFor.toSorted((x, y) => (x.project < y.project ? -1 : 1))).toEqual(["a", "b", "c"].map((name) => ({ project: name, branch: `feat/${name}` })));
  expect(Math.abs(Date.now() - waiting.since)).toBeLessThan(20_000);
  held.get("b")!();
  await until(() => went.length === 3);
  held.get("a")!();
  await Promise.all(all);
  expect(went).toEqual(["a", "b", "c", "d"]);
  for (const release of held.values()) release();
  expect(entries()).toEqual([]);
});

test.skipIf(process.platform === "win32")("two projects in two processes run their suites one after the other, the first to come first", async () => {
  const log = path.join(folder, "log");
  const lines = () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []);
  const suite = (name: string) => `echo start ${name} >> ../log; sleep 1; echo end ${name} >> ../log`;
  const mine = await takeTestPlace(places, run("mine"));
  const first = project("first", suite("first"));
  await until(() => entries().length === 2);
  const second = project("second", suite("second"));
  await until(() => entries().length === 3);
  expect(lines()).toEqual([]);
  mine.release();
  await Promise.all([first.exited, second.exited]);
  expect(lines()).toEqual(["start first", "end first", "start second", "end second"]);
});

test("where the folder cannot be written, a run goes on without a place", async () => {
  writeFileSync(places.folder, "a file");
  const place = await takeTestPlace(places, run("a"));
  place.holds([]);
  place.release();
  expect(readFileSync(places.folder, "utf8")).toBe("a file");
});

describe.skipIf(process.platform === "win32")("a place nobody stands behind", () => {
  const leave = (pid: number, ago: number, limitMs: number, processes: ProcessMark[]) => {
    mkdirSync(places.folder, { recursive: true });
    const at = Date.now() - ago;
    writeFileSync(path.join(places.folder, "theirs.json"), JSON.stringify({ id: "theirs", pid, ...run("theirs", limitMs), since: at, at, processes }));
  };

  test("is taken over after a crash, and the suite that went on, a worker outside its group included, is stopped first", async () => {
    if (processStartedAt(process.ppid) === null) return;
    const worker = `require("node:fs").writeFileSync("worker.pid", String(require("node:child_process").spawn("sleep", ["60"], { detached: true, stdio: "ignore" }).pid)); setTimeout(() => {}, 60_000);`;
    const theirs = project("theirs", `"${process.execPath}" -e '${worker}'`);
    const pidFile = path.join(folder, "theirs", "worker.pid");
    await until(() => existsSync(pidFile) && entries()[0]?.processes?.some(({ pid }) => pid === Number(readFileSync(pidFile, "utf8"))) === true);
    const processes = entries()[0]!.processes!;
    theirs.kill("SIGKILL");
    await theirs.exited;
    expect(isProcessRunning(Number(readFileSync(pidFile, "utf8")))).toBe(true);
    const place = await takeTestPlace(places, run("mine"));
    expect(processes.filter(({ pid }) => isProcessRunning(pid))).toEqual([]);
    expect(entries().map((entry) => entry.project)).toEqual(["mine"]);
    place.release();
  });

  test("is taken over past the limit and the stopping time though its process lives, and a process whose id was given away stays", async () => {
    const [left, other] = [spawn(["sleep", "60"]), spawn(["sleep", "60"])];
    const mark = processMarkOf(left.pid);
    if (mark.startedAt === null) return;
    leave(process.pid, 3 * MINUTE, MINUTE, [mark, { pid: other.pid, startedAt: mark.startedAt - MINUTE }]);
    (await takeTestPlace(places, run("mine"))).release();
    await left.exited;
    expect(isProcessRunning(other.pid)).toBe(true);
  });

  test("is kept while its process lives and the limit has not passed", async () => {
    leave(process.pid, 0, MINUTE, []);
    let took = false;
    const mine = takeTestPlace(places, run("mine")).then((place) => {
      took = true;
      return place;
    });
    await Bun.sleep(700);
    expect(took).toBe(false);
    rmSync(path.join(places.folder, "theirs.json"));
    (await mine).release();
  });

  test("a ticket whose process is gone holds nobody up", async () => {
    const gone = spawn(["true"]);
    await gone.exited;
    mkdirSync(places.folder);
    writeFileSync(path.join(places.folder, "theirs.json"), JSON.stringify({ id: "theirs", pid: gone.pid, ...run("theirs"), since: Date.now() - MINUTE }));
    (await takeTestPlace(places, run("mine"))).release();
    expect(entries()).toEqual([]);
  });
});

test("a call that joins a run waits on while that run waits for a place, past the time limit of both", async () => {
  const limitMs = 1_000;
  const theirs = await takeTestPlace(places, run("theirs"));
  let ran = 0;
  const call = () =>
    runOnce<{ ran: number }>(path.join(folder, "outcomes.json"), limitMs, false, () => null, async (onWait) => {
      onWait(true);
      const place = await takeTestPlace(places, run("mine", limitMs));
      onWait(false);
      await Bun.sleep(300);
      place.release();
      return { ran: ++ran };
    });
  const calls = Promise.all([call(), call()]);
  await Bun.sleep(2 * limitMs);
  expect(ran).toBe(0);
  theirs.release();
  expect(await calls).toEqual([{ ran: 1 }, { ran: 1 }]);
});
