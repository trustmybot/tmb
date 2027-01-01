import { afterEach, beforeEach, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import path from "node:path";
import { SettingsFile } from "../../../../src/adapters/claude-code/settings.ts";
import { gitInit, project, useTempProject } from "./adapter-fixture.ts";

setDefaultTimeout(30_000);

useTempProject();

const settings = new SettingsFile();
let root: string;
let primary: string;
const writeEnvironment = (file: string, env: Record<string, string>) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ env }));
};
const writeLocal = (folder: string, env: Record<string, string>) => writeEnvironment(settings.path(folder), env);
const modelEnvironment = () => settings.modelEnvironment({ projectDir: root, folder: primary });

const original = { CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR, HOME: process.env.HOME };
beforeEach(() => {
  root = fs.realpathSync(project);
  primary = path.join(root, "nested");
  process.env.HOME = path.join(root, "home");
  process.env.CLAUDE_CONFIG_DIR = path.join(root, "config");
  fs.mkdirSync(process.env.HOME);
  writeEnvironment(path.join(process.env.CLAUDE_CONFIG_DIR, "settings.json"), { LAYER: "user", USER: "user" });
  writeEnvironment(path.join(primary, ".claude", "settings.json"), { LAYER: "shared", SHARED: "shared" });
});
afterEach(() => {
  for (const [name, value] of Object.entries(original)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

test("outside git, local settings beside the shared file override shared and user values key by key", () => {
  expect(modelEnvironment()).toEqual({ LAYER: "shared", USER: "user", SHARED: "shared" });
  writeLocal(root, { LAYER: "parent" });
  writeLocal(primary, { LAYER: "local" });
  expect(modelEnvironment()).toEqual({ LAYER: "local", USER: "user", SHARED: "shared" });
});

test.skipIf(process.platform === "win32")("an owned repository applies root-local values over legacy local values", () => {
  gitInit(root);
  writeLocal(primary, { LAYER: "local", LEGACY: "legacy" });

  expect(fs.existsSync(path.join(root, ".claude"))).toBe(false);
  expect(modelEnvironment()).toEqual({ LAYER: "local", USER: "user", SHARED: "shared", LEGACY: "legacy" });

  writeLocal(root, { LAYER: "root", ROOT: "root" });
  expect(modelEnvironment()).toEqual({ LAYER: "root", USER: "user", SHARED: "shared", LEGACY: "legacy", ROOT: "root" });
});

test("on Windows, local settings stay beside the shared file", () => {
  gitInit(root);
  writeLocal(root, { LAYER: "root", ROOT: "root" });
  writeLocal(primary, { LAYER: "local" });
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  Object.defineProperty(process, "platform", { ...platform, value: "win32" });
  try {
    expect(modelEnvironment()).toEqual({ LAYER: "local", USER: "user", SHARED: "shared" });
  } finally {
    Object.defineProperty(process, "platform", platform);
  }
});

for (const foreignEntry of [".", ".git", ".claude"]) {
  test.skipIf(process.platform === "win32")(`a foreign-owned repository entry (${foreignEntry}) keeps local settings beside the shared file`, () => {
    gitInit(root);
    writeLocal(root, { LAYER: "root", ROOT: "root" });
    writeLocal(primary, { LAYER: "local" });
    const originalLstat = fs.lstatSync;
    const lstat = spyOn(fs, "lstatSync").mockImplementation(((file, options) => {
      const entry = originalLstat(file, options);
      if (entry !== undefined && file === path.join(root, foreignEntry)) Object.assign(entry, { uid: Number(entry.uid) + 1 });
      return entry;
    }) as typeof fs.lstatSync);
    try {
      expect(modelEnvironment()).toEqual({ LAYER: "local", USER: "user", SHARED: "shared" });
    } finally {
      lstat.mockRestore();
    }
  });
}
