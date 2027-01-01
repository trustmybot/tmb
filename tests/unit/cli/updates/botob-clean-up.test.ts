// The removal of what an earlier tmb kept of BoToB. An older tmb that still runs reads the pin before each send and the
// selection before it pins a build, so once both are gone it sends nothing and pins nothing.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { cleanUpOldBotob, leftOldBotob } from "../../../../src/cli/program/botob-clean-up.ts";
import { capabilitiesAnswer, machHeader, runtimeAnswer } from "../../../lib/shared-btb.ts";

setDefaultTimeout(30_000);

const ENDED_PID = 2 ** 22 + 1;
const EMPTY = { store: { state: "absent" }, compatibility: { client_store: "not_applicable", server_store: "not_applicable" } };

let root: string;
let managed: string;
let botobHome: string;
let pin: string;
let program: string;
let runtime: object;
let probes: string[];
let onProbe: () => void;

beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-botob-clean-up-")));
  managed = path.join(root, "state", "botob-releases");
  botobHome = path.join(root, "botob");
  pin = `${botobHome}.tmb-active.json`;
  program = path.join(root, ".local", "bin", "btb");
  [runtime, probes, onProbe] = [{}, [], () => undefined];
  mkdirSync(path.dirname(program), { recursive: true, mode: 0o755 });
  writeFileSync(program, machHeader("arm64"), { mode: 0o755 });
  mkdirSync(managed, { recursive: true, mode: 0o700 });
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

type Ports = NonNullable<Parameters<typeof cleanUpOldBotob>[1]>;
const ports: Ports = {
  platform: "darwin", arch: "arm64",
  probe: (_file, [operation]) => {
    probes.push(operation);
    onProbe();
    return Buffer.from(JSON.stringify(operation === "runtime" ? runtimeAnswer(runtime) : capabilitiesAnswer()));
  },
};

const at = (...names: string[]) => path.join(managed, ...names);
const cleanUp = () => cleanUpOldBotob({ stateDir: path.dirname(managed), home: root, botobHome }, ports);
const left = (env: NodeJS.ProcessEnv = {}) => leftOldBotob({ HOME: root, BTB_HOME: botobHome, ...env }, path.dirname(managed), ports);
const write = (file: string, text = "{}") => {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, text, { mode: 0o600 });
};

const OLD = ["selection-arm64.json", "selection-x64.json", "0.1.0-dev.21.gh21-arm64", "0.1.0-x64", ".probe-a1b2c3", ".stage-a1b2c3", "last-check.json"];
const KEPT = [
  "enrollment/tmb-codex-enrollment", "enrollment/results/one.json", "services/a.key", "services/a.key.enrollment",
  "shared-btb.json", ".shared-btb-download/.probe-d4e5f6/btb",
  // Names that only look like those of an earlier tmb.
  "selection-arm64.json.bak", "not-a-version-arm64/btb", "0.1.0-dev.21.gh21/btb", "0.1.0-dev.21.gh21-riscv/btb",
];

function leaveOldCopies(): void {
  write(pin);
  for (const name of OLD) write(name.endsWith(".json") ? at(name) : at(name, "btb"));
}

/** Every file and folder below the test's own folder, with its contents. */
const tree = () => readdirSync(root, { recursive: true, withFileTypes: true }).map((entry) => {
  const file = path.join(entry.parentPath, entry.name);
  return `${file} ${lstatSync(file).mode} ${entry.isFile() ? readFileSync(file, "utf8") : ""}`;
}).sort();

test.each([["has a store", {}], ["has no store yet", EMPTY]])("once the shared program answers and %s, neither the pin, a selection nor a build is left, and all else stays", (_, answer) => {
  for (const name of KEPT) write(at(name), name);
  write(at("botob-home.json"), JSON.stringify({ botobHome }));
  mkdirSync(botobHome, { mode: 0o700 });
  write(path.join(botobHome, "btb.sqlite3"), "store");
  const before = tree();
  leaveOldCopies();
  runtime = answer;
  expect(left()).toEqual({ files: [pin, ...OLD.map(name => at(name))], obstacle: null });
  expect(cleanUp()).toEqual([]);
  expect(tree()).toEqual(before);
  expect(left()).toBeNull();
});

test("nothing to remove asks the program nothing and takes no lock", () => {
  rmSync(managed, { recursive: true });
  expect(cleanUp()).toEqual([]);
  expect(probes).toEqual([]);
  expect(existsSync(managed)).toBe(false);
});

describe("nothing is removed", () => {
  test.each<[string, () => void, string]>([
    ["while the program is missing", () => rmSync(program), "There is no BoToB program"],
    ["while the program cannot use the store", () => { runtime = { store: { state: "present", schema: 9 } }; }, "schema differs"],
    ["while an older updater holds the selection", () => write(at("selection.lock"), String(process.pid)), "Another tmb is changing"],
    ["while a writer holds the data folder", () => mkdirSync(`${botobHome}.tmb-writer.lock`), "holds BoToB's writer lock"],
  ])("%s, and the next run removes it", (_, hinder, obstacle) => {
    leaveOldCopies();
    const program0 = readFileSync(program);
    hinder();
    const before = tree();
    expect(cleanUp()).toEqual([]);
    expect(tree()).toEqual(before);
    expect(left()!.obstacle).toContain(obstacle);

    [runtime] = [{}];
    writeFileSync(program, program0, { mode: 0o755 });
    rmSync(at("selection.lock"), { force: true });
    rmSync(`${botobHome}.tmb-writer.lock`, { recursive: true, force: true });
    expect(cleanUp()).toEqual([]);
    expect(left()).toBeNull();
  });

  test("when the program stops being usable before the locks are taken", () => {
    leaveOldCopies();
    onProbe = () => { if (probes.length === 3) runtime = { store: { state: "present", schema: 9 } }; };
    cleanUp();
    expect(probes).toHaveLength(4);
    expect(left()!.files).toHaveLength(OLD.length + 1);
    expect(existsSync(at("selection.lock"))).toBe(false);
    expect(existsSync(`${botobHome}.tmb-writer.lock`)).toBe(false);
  });
});

test("it holds both locks while it asks again and removes", () => {
  leaveOldCopies();
  const held: boolean[] = [];
  onProbe = () => held.push(existsSync(at("selection.lock")) && existsSync(`${botobHome}.tmb-writer.lock`) && existsSync(pin));
  cleanUp();
  expect(held).toEqual([false, false, true, true]);
  expect(existsSync(pin)).toBe(false);
});

test("a selection lock that an ended updater left is taken over", () => {
  leaveOldCopies();
  write(at("selection.lock"), String(ENDED_PID));
  expect(cleanUp()).toEqual([]);
  expect(left()).toBeNull();
});

test("links and things of another kind stay, are told, and keep what they name", () => {
  const elsewhere = path.join(root, "elsewhere");
  write(path.join(elsewhere, "btb"), "the user's own");
  write(path.join(elsewhere, "pin.json"), "the user's own");
  symlinkSync(path.join(elsewhere, "pin.json"), pin);
  symlinkSync(elsewhere, at("0.1.0-arm64"));
  symlinkSync(elsewhere, at(".stage-a1b2c3"));
  mkdirSync(at("selection-arm64.json"));
  write(at("0.2.0-arm64"), "a file");
  write(at("0.3.0-arm64", "btb"));
  symlinkSync(elsewhere, at("0.3.0-arm64", "link"));
  const foreign = [pin, at("selection-arm64.json"), at("0.1.0-arm64"), at("0.2.0-arm64"), at(".stage-a1b2c3")];
  expect(cleanUp()).toEqual(foreign);
  expect(existsSync(at("0.3.0-arm64"))).toBe(false);
  expect(readdirSync(elsewhere).sort()).toEqual(["btb", "pin.json"]);
  const found = left()!;
  expect(found.files).toEqual(foreign);
  for (const file of foreign) expect(found.obstacle).toContain(JSON.stringify(file));
});

test("nothing is removed through a link that stands for the state folder", () => {
  leaveOldCopies();
  const real = path.join(root, "real");
  mkdirSync(real);
  for (const name of OLD) write(name.endsWith(".json") ? path.join(real, name) : path.join(real, name, "btb"));
  rmSync(managed, { recursive: true });
  write(path.join(real, "last-activation.json"), JSON.stringify({ status: "activated", botobHome }));
  write(path.join(real, "botob-home.json"), JSON.stringify({ botobHome }));
  symlinkSync(real, managed);
  const stuck = [...OLD, "last-activation.json"].map(name => at(name));
  expect(cleanUp()).toEqual(stuck);
  expect(existsSync(pin)).toBe(false);
  expect(readdirSync(real).sort()).toEqual([...OLD, "botob-home.json", "last-activation.json"].sort());
  const found = left()!;
  expect(found.files).toEqual(stuck);
  for (const file of stuck) expect(found.obstacle).toContain(JSON.stringify(file));
});

test("a last activation alone behind a link that stands for the state folder stays and is told", () => {
  const real = path.join(root, "real");
  write(path.join(real, "last-activation.json"), JSON.stringify({ status: "activated", botobHome }));
  write(path.join(real, "botob-home.json"), JSON.stringify({ botobHome }));
  rmSync(managed, { recursive: true });
  symlinkSync(real, managed);
  expect(cleanUp()).toEqual([at("last-activation.json")]);
  expect(readdirSync(real).sort()).toEqual(["botob-home.json", "last-activation.json"]);
  expect(left()!.files).toEqual([at("last-activation.json")]);
});

test.skipIf(process.getuid?.() === 0)("a run that stopped halfway has taken the pin, says what is left, and the next one goes on", () => {
  leaveOldCopies();
  const build = at("0.1.0-dev.21.gh21-arm64");
  chmodSync(build, 0o500);
  expect(cleanUp()).toEqual([build]);
  expect(existsSync(pin)).toBe(false);
  expect(left()!.files).toEqual([build]);
  chmodSync(build, 0o700);
  expect(cleanUp()).toEqual([]);
  expect(left()).toBeNull();
});

describe("the last activation of an earlier build", () => {
  const activated = (folder: string) => write(at("last-activation.json"), JSON.stringify({ status: "activated", botobHome: folder }));

  test("stays while it alone remembers the data folder, and goes once that is remembered for good", () => {
    activated(botobHome);
    write(pin);
    cleanUp();
    expect(existsSync(pin)).toBe(false);
    expect(existsSync(at("last-activation.json"))).toBe(true);
    write(at("botob-home.json"), JSON.stringify({ botobHome }));
    expect(cleanUp()).toEqual([]);
    expect(readdirSync(managed)).toEqual(["botob-home.json"]);
  });

  test("stays when it names another folder than the one remembered", () => {
    activated(path.join(root, "other"));
    write(at("botob-home.json"), JSON.stringify({ botobHome }));
    cleanUp();
    expect(existsSync(at("last-activation.json"))).toBe(true);
  });
});

test.each([
  ["updates are off", { TMB_NO_BOTOB_INSTALL: "1" }, "TMB_NO_BOTOB_INSTALL=1"],
  ["the data folder is refused", { BTB_HOME: "relative" }, "relative"],
])("when %s, that is what stands in the way, and no program is asked", (_, env, obstacle) => {
  leaveOldCopies();
  expect(left(env)!.obstacle).toContain(obstacle);
  expect(probes).toEqual([]);
});
