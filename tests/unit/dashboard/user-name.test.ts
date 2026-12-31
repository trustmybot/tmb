// The user's name in the identity the dashboard answers: git's `user.name` for the project's folder.
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Identity } from "../../../src/dashboard/answers/index.ts";
import { HOST, RequestGuard } from "../../../src/dashboard/http/index.ts";
import { DashboardRoutes } from "../../../src/dashboard/routes/routes.ts";
import { openRecord, type TestRecord } from "../../lib/record.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const PORT = 4323;
const GIT_ENV = ["GIT_CONFIG_GLOBAL", "GIT_CONFIG_NOSYSTEM", "GIT_CEILING_DIRECTORIES"] as const;
const savedEnv = GIT_ENV.map((name) => [name, process.env[name]] as const);

let record: TestRecord;
let folder: string;
let globalConfig: string;

beforeEach(() => {
  record = openRecord();
  folder = path.join(record.dir, "project");
  mkdirSync(folder);
  globalConfig = path.join(record.dir, "gitconfig");
  writeFileSync(globalConfig, "");
  process.env.GIT_CONFIG_GLOBAL = globalConfig;
  process.env.GIT_CONFIG_NOSYSTEM = "1";
  process.env.GIT_CEILING_DIRECTORIES = record.dir;
});
afterEach(() => {
  for (const [name, value] of savedEnv) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  record.close();
});

const nameGlobally = (name: string) => writeFileSync(globalConfig, `[user]\n\tname = "${name}"\n`);

function git(...args: string[]): void {
  const { status, stderr } = spawnSync("git", args, { cwd: folder, encoding: "utf8" });
  if (status !== 0) throw new Error(`git ${args.join(" ")}: ${stderr}`);
}

function dashboard(projectDir = folder) {
  const guard = new RequestGuard();
  guard.listenOn(PORT);
  const routes = new DashboardRoutes(record.store, { kind: "human" }, {} as never, guard, { route: () => () => new Response() } as never, {} as never, { projectDir }).table(() => new Response("the page"));
  const identity = async (query = ""): Promise<Identity> => {
    const req = Object.assign(new Request(`http://${HOST}:${PORT}/api/identity${query}`, { headers: { host: `${HOST}:${PORT}` } }), { params: {} });
    const res = await routes["/api/identity"](req);
    expect(res.status).toBe(200);
    return (await res.json()) as Identity;
  };
  return { identity, loadPage: () => routes["/"]() };
}

test("the user is git's user.name, the folder's own before the global one, with the blanks around it left out", async () => {
  nameGlobally("  Ann Lee ");
  expect((await dashboard().identity()).user).toBe("Ann Lee");
  git("init", "-q");
  git("config", "user.name", "Ann at work");
  expect((await dashboard().identity()).user).toBe("Ann at work");
});

test("the user is null when git has no name, an empty one, or fails", async () => {
  expect((await dashboard().identity()).user).toBeNull();
  nameGlobally("");
  expect((await dashboard().identity()).user).toBeNull();
  writeFileSync(globalConfig, "[user\n");
  expect((await dashboard().identity()).user).toBeNull();
  nameGlobally("Ann Lee");
  expect((await dashboard(path.join(folder, "gone")).identity()).user).toBeNull();
});

test("no account changes the user's name", async () => {
  record.store.recordSettingChange({ kind: "human" }, { key: "account", repo: null, oldValue: null, newValue: JSON.stringify(["octo-cat", "Mona"]) });
  expect(await dashboard().identity("?account=Mona")).toMatchObject({ account: "Mona", user: null });
  nameGlobally("Ann Lee");
  expect(await dashboard().identity("?account=Mona")).toMatchObject({ account: "Mona", user: "Ann Lee" });
});

test("a changed name is answered from the next load of the page on, and git is not asked again before", async () => {
  nameGlobally("Ann");
  const { identity, loadPage } = dashboard();
  expect((await identity()).user).toBe("Ann");
  nameGlobally("Bea");
  expect((await identity()).user).toBe("Ann");
  loadPage();
  expect((await identity()).user).toBe("Bea");
});
