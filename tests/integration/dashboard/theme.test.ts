// The Theme settings are the project's: kept in .tmb/config.toml's `dashboard` table, read by every
// browser on every port, and changed in the Theme menu through a route that writes that table alone.
import { afterAll, afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import path from "node:path";
import { ALL_ACCOUNTS } from "../../../src/account-choice.ts";
import { type Actor, openProjectStore, SETTING_NAMES, type Store, writeSetting } from "../../../src/engine/index.ts";
import { settingsGet } from "../../../src/engine/tools/handlers/index.ts";
import { gitRepo } from "../../lib/project.ts";
import { type RunningDashboard, spawnDashboard } from "./server.ts";
import type { ThemeAction, ThemeView } from "./theme-render.ts";
import { SYNC_OFF } from "../../lib/values.ts";
import { usingStore } from "../../lib/record.ts";

setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const DEFAULTS = { color_mode: "auto", background: "static", font: "jetbrains-mono", docks: "shown", identity: "shown" };

const folders: string[] = [];
let dir: string;
let running: RunningDashboard[];

function inStore<T>(use: (store: Store) => T): T {
  return usingStore(openProjectStore(dir, { create: true }), use);
}

async function launch(): Promise<string> {
  const dashboard = await spawnDashboard(dir);
  running.push(dashboard);
  return dashboard.url;
}

beforeEach(() => {
  running = [];
  dir = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-dashboard-theme-")));
  folders.push(dir);
  gitRepo(dir, { "README.md": "one\n" });
  inStore((store) => {
    writeSetting(store, HUMAN, "sync", SYNC_OFF);
    writeSetting(store, HUMAN, "base_branch", "main");
  });
});
afterEach(() => {
  for (const { process } of running) process.kill("SIGTERM");
});
afterAll(() => {
  for (const folder of folders) rmSync(folder, { recursive: true, force: true });
});

const configFile = () => path.join(dir, ".tmb", "config.toml");
const configText = () => readFileSync(configFile(), "utf8");
/** Leaves `keys` alone under the file's [dashboard] header, as a hand edit does. */
const writeDashboard = (keys: string) => writeFileSync(configFile(), configText().replace(/(?<=^\[dashboard\]\n)(?:\w.*\n)+/m, keys));
const read = async (url: string) => (await fetch(new URL("api/theme", url))).json();

async function post(url: string, body: unknown, headers: Record<string, string> = {}): Promise<{ status: number; body: Record<string, unknown> }> {
  const { token } = (await (await fetch(new URL("api/token", url))).json()) as { token: string };
  const res = await fetch(new URL("api/theme", url), { method: "POST", headers: { "content-type": "application/json", "x-tmb-token": token, ...headers }, body: JSON.stringify(body) });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

/** Opens the page in a new browser that holds `stored`, and gives what it showed at first and after each action. */
async function browser(url: string, actions: ThemeAction[], stored: Record<string, string> = {}): Promise<ThemeView[]> {
  const child = Bun.spawn([process.execPath, path.join(import.meta.dir, "theme-render.ts"), url, JSON.stringify(stored), JSON.stringify(actions)], { stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  if (code !== 0) throw new Error(err);
  return JSON.parse(out) as ThemeView[];
}

describe("the route", () => {
  test("answers each setting's default while none is set, and writes one key as the user, keeping the others", async () => {
    const url = await launch();
    expect(await read(url)).toEqual(DEFAULTS);
    expect(await post(url, { key: "background", value: "rain" })).toEqual({ status: 200, body: { ...DEFAULTS, background: "rain" } });
    expect(await post(url, { key: "font", value: "geist" })).toMatchObject({ status: 200, body: { background: "rain", font: "geist" } });
    expect(configText()).toContain('[dashboard]\ncolor_mode = "auto" # auto | light | dark\nbackground = "rain" # static | rain | aurora | stars\nfont = "geist" # jetbrains-mono | geist | system\ndocks = "shown" # hide | shown\nidentity = "shown" # shown | hidden\n');
    expect(configText()).toContain('\n# checks = [] # not set: ');
    expect(configText()).toContain('\n# labels = "remote"\n');
    inStore((store) => {
      expect(settingsGet(store, HUMAN, {}, { projectDir: dir }).settings).toMatchObject({ dashboard: { background: "rain", font: "geist" }, base_branch: "main", sync: SYNC_OFF });
      const change = store.newestSettingChange("dashboard", null)!;
      expect(change).toMatchObject({ key: "dashboard", createdBy: HUMAN });
      expect(JSON.parse(change.oldValue!)).toEqual({ ...DEFAULTS, background: "rain" });
    });
  });

  test("refuses every other setting, an unknown value, a body of more than one key and value, and a change without the token; none writes", async () => {
    const url = await launch();
    const before = configText();
    for (const key of [...SETTING_NAMES, "repo_defaults", "__proto__", "constructor"]) {
      const refused = await post(url, { key, value: "dark" });
      expect(refused.status).toBe(400);
      expect(refused.body.message).toBe(`dashboard takes color_mode, background, font, docks and identity, not ${key}`);
    }
    expect((await post(url, { key: "font", value: "comic" })).body.message).toBe('dashboard\'s font must be jetbrains-mono, geist or system, got "comic"');
    for (const body of [{}, { key: "font" }, { value: "geist" }, { key: "font", value: "geist", base_branch: "x" }, { setting: "base_branch", key: "font", value: "geist" }]) expect((await post(url, body)).status).toBe(400);
    expect((await post(url, { key: "font", value: "geist" }, { "x-tmb-token": "wrong" })).status).toBe(403);
    expect(configText()).toBe(before);
  });
});

describe("the page", () => {
  test("a setting changed in one browser is what another shows on another port, whatever that one had kept, and after a reload", async () => {
    const [first, second] = await Promise.all([launch(), launch()]);
    expect(first).not.toBe(second);
    await browser(first, [
      { pick: "background", choice: "Digital rain" },
      { pick: "colorMode", choice: "Dark" },
      { pick: "docks", choice: "Automatically hide" },
      { pick: "font", choice: "Geist" },
      { wait: { "color-mode": "dark", docks: "hide", font: "geist" } },
      { saved: { color_mode: "dark", background: "rain", font: "geist", docks: "hide", identity: "shown" } },
    ]);
    const project = { "color-mode": "dark", background: "rain", font: "geist", docks: "hide", identity: "shown" };
    const views = await browser(second, [{ wait: project }], { "tmb-background": "aurora", "tmb-color-mode": "light" });
    expect(views[0]!.attributes).toEqual(project);
    expect(views[1]!).toEqual({ attributes: project, stored: project, alert: null, identity: expect.any(Array), accounts: null });
  });

  test("the served HTML carries the values in force at each load, so a browser with empty storage first paints them", async () => {
    const url = await launch();
    const block = async () => {
      const page = await fetch(url);
      expect(page.headers.get("cache-control")).toBe("no-store");
      return JSON.parse(/<script type="application\/json" id="tmb-theme">([^<]*)<\/script>/.exec(await page.text())![1]!) as unknown;
    };
    expect(await block()).toEqual(DEFAULTS);
    writeDashboard('color_mode = "dark"\nbackground = "rain"\nfont = "geist"\n');
    expect(await block()).toEqual({ ...DEFAULTS, color_mode: "dark", background: "rain", font: "geist" });
    const [first] = await browser(url, []);
    expect(first).toMatchObject({ attributes: { "color-mode": "dark", background: "rain", font: "geist", docks: "shown" }, stored: { background: null } });
  });

  test("a config.toml from before the menu's Light, Dark and Automatically hide reads the same, and those choices write the same keys and values", async () => {
    writeDashboard('color_mode = "dark"\ndocks = "shown"\n');
    const url = await launch();
    expect(await read(url)).toEqual({ ...DEFAULTS, color_mode: "dark", docks: "shown" });
    const views = await browser(url, [
      { wait: { "color-mode": "dark", docks: "shown" } },
      { pick: "colorMode", choice: "Light" },
      { pick: "docks", choice: "Automatically hide" },
      { saved: { ...DEFAULTS, color_mode: "light", docks: "hide" } },
    ]);
    expect(views[0]!.attributes).toMatchObject({ "color-mode": "dark", docks: "shown" });
    expect(Bun.TOML.parse(configText())).toMatchObject({ dashboard: { color_mode: "light", docks: "hide" } });
    expect(await browser(url, [{ pick: "colorMode", choice: "System" }, { saved: { ...DEFAULTS, docks: "hide" } }])).toHaveLength(3);
    expect(Bun.TOML.parse(configText())).toMatchObject({ dashboard: { color_mode: "auto", docks: "hide" } });
  });

  test("the Live control's popover names the project's account and this machine, and Hidden removes both, kept in config.toml across a restart", async () => {
    const machine = hostname().replace(/\.local$/i, "");
    const first = await launch();
    expect(await (await fetch(new URL("api/identity", first))).json()).toEqual({ account: null, all: false, logins: [], machine, user: null });
    expect(await (await fetch(new URL("api/identity?account=*", first))).json()).toEqual({ account: null, all: false, logins: [], machine, user: null });
    const unset = (await browser(first, [{ waitText: machine }])).at(-1)!;
    expect([unset.identity, unset.accounts]).toEqual([["Remote account: No account set", `Machine: ${machine}`], null]);

    inStore((store) => writeSetting(store, HUMAN, "account", "octo-cat"));
    const views = await browser(first, [{ waitText: "octo-cat" }, { pick: "identity", choice: "Hidden" }, { saved: { ...DEFAULTS, identity: "hidden" } }]);
    expect(views[1]!.identity).toEqual(["Remote account: octo-cat", `Machine: ${machine}`]);
    expect(views.at(-1)!.identity).toEqual([]);
    expect(Bun.TOML.parse(configText())).toMatchObject({ dashboard: { identity: "hidden" } });

    const restarted = await launch();
    const again = await browser(restarted, [{ open: true }, { pick: "identity", choice: "Shown" }, { waitText: "octo-cat" }]);
    expect(again[0]!.attributes["identity"]).toBe("hidden");
    expect(again[1]!.identity).toEqual([]);
    expect(again.at(-1)!.identity).toEqual(["Remote account: octo-cat", `Machine: ${machine}`]);

    expect(again.at(-1)!.accounts).toEqual({ selected: "Remote account: octo-cat", listed: [["octo-cat", "true"], ["All accounts", "false"]], hash: "" });
  });

  test("an account of several logins shows one selected login in a menu that chooses another or all of them, kept in the address, and Hidden removes the menu", async () => {
    const machine = hostname().replace(/\.local$/i, "");
    inStore((store) => writeSetting(store, HUMAN, "account", ["octo-cat", "Mona"]));
    const url = await launch();
    const identity = async (query: string) => (await fetch(new URL(`api/identity${query}`, url))).json();
    expect(await identity("")).toEqual({ account: "octo-cat", all: false, logins: ["octo-cat", "Mona"], machine, user: null });
    expect(await identity("?account=mona")).toEqual({ account: "Mona", all: false, logins: ["octo-cat", "Mona"], machine, user: null });
    expect(await identity("?account=ann")).toEqual({ account: "octo-cat", all: false, logins: ["octo-cat", "Mona"], machine, user: null });
    expect(await identity(`?account=${encodeURIComponent(ALL_ACCOUNTS)}`)).toEqual({ account: null, all: true, logins: ["octo-cat", "Mona"], machine, user: null });
    const assignees = async (query: string) => ((await (await fetch(new URL(`api/issues/new${query}`, url))).json()) as { assignees: string[] }).assignees;
    expect([await assignees(""), await assignees("?account=Mona"), await assignees(`?account=${encodeURIComponent(ALL_ACCOUNTS)}`)]).toEqual([["octo-cat"], ["Mona"], ["Mona", "octo-cat"]]);

    const views = await browser(url, [{ waitText: machine }, { account: "Mona" }, { account: "All accounts" }, { account: "octo-cat" }, { pick: "identity", choice: "Hidden" }, { wait: { identity: "hidden" } }]);
    expect(views[1]!.identity).toEqual(["Remote account: octo-cat", `Machine: ${machine}`]);
    expect(views[1]!.accounts).toEqual({ selected: "Remote account: octo-cat", listed: [["octo-cat", "true"], ["Mona", "false"], ["All accounts", "false"]], hash: "" });
    expect(views[2]!.accounts).toEqual({ selected: "Remote account: Mona", listed: [["octo-cat", "false"], ["Mona", "true"], ["All accounts", "false"]], hash: "#/?account=Mona" });
    expect(views[3]!.accounts).toEqual({ selected: "Remote account: All accounts", listed: [["octo-cat", "false"], ["Mona", "false"], ["All accounts", "true"]], hash: `#/?account=${ALL_ACCOUNTS}` });
    expect(views[4]!.accounts).toMatchObject({ selected: "Remote account: octo-cat", hash: "#/" });
    expect([views.at(-1)!.accounts, views.at(-1)!.identity]).toEqual([null, []]);
  });

  test("a save of the Appearance that is refused names it so", async () => {
    const url = await launch();
    const views = await browser(url, [{ write: configFile(), text: 'base_branch = ""\n' }, { pick: "colorMode", choice: "Dark" }, { waitText: "Appearance was not saved" }]);
    expect(views.at(-1)!.alert).toStartWith("Appearance was not saved: ");
  });

  test("the page is served whole through a proxy setting that leads nowhere, with its styles and script", async () => {
    const dashboard = await spawnDashboard(dir, { HTTP_PROXY: "http://127.0.0.1:1", http_proxy: "http://127.0.0.1:1", NO_PROXY: "", no_proxy: "" });
    running.push(dashboard);
    const page = await fetch(dashboard.url);
    expect(page.status).toBe(200);
    const assets = [...(await page.text()).matchAll(/(?:href|src)="(\/[^"]+\.(?:css|js))"/g)].map((m) => m[1]!);
    expect(assets.length).toBeGreaterThanOrEqual(2);
    for (const asset of assets) expect((await fetch(new URL(asset, dashboard.url))).status).toBe(200);
  });

  test("a value the settings refuse never reaches the page, which paints the browser's own and says in words why the read failed", async () => {
    const url = await launch();
    writeDashboard(`background = '</script><script>globalThis.ran = "yes"</script>'\n`);
    const page = await fetch(url);
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).not.toContain("globalThis.ran");
    expect(html).toContain('id="tmb-theme">null</script>');
    const views = await browser(url, [{ open: true }, { waitText: "Theme settings could not be read" }], { "tmb-background": "stars" });
    expect(views[0]!.attributes["background"]).toBe("stars");
    expect(views.at(-1)!.alert).toContain("dashboard's background must be static, rain, aurora or stars");
    expect(views.at(-1)!.attributes["background"]).toBe("stars");
  });

  test("a server that does not answer the read after load is said in the Theme menu, and the page keeps the values it was served with", async () => {
    const url = await launch();
    await post(url, { key: "background", value: "stars" });
    const views = await browser(url, [{ unreachable: true }, { open: true }, { waitText: "Theme settings could not be read" }]);
    expect(views.at(-1)!).toMatchObject({ alert: "The project's Theme settings could not be read: Failed to fetch. The page shows the values it last had.", attributes: { background: "stars" } });
  });

  test("a refused save says why in words and returns the page to the project's value", async () => {
    const url = await launch();
    await post(url, { key: "background", value: "stars" });
    const valid = configText();
    const views = await browser(url, [{ wait: { background: "stars" } }, { write: configFile(), text: 'base_branch = ""\n' }, { pick: "background", choice: "Aurora" }, { waitText: "Background was not saved" }]);
    expect(views[3]!.attributes["background"]).toBe("aurora");
    const last = views.at(-1)!;
    expect(last.alert).toContain("base branch must be a non-empty text");
    expect(last.alert).toEndWith("The page is back to the project's value.");
    expect(last.attributes["background"]).toBe("stars");
    expect(last.stored["background"]).toBe("stars");
    writeFileSync(configFile(), valid);
    expect(await read(url)).toMatchObject({ background: "stars" });
  });

  test("a save the server does not answer says so and returns the page to the project's value", async () => {
    const url = await launch();
    await post(url, { key: "font", value: "geist" });
    const views = await browser(url, [{ wait: { font: "geist" } }, { unreachable: true }, { pick: "font", choice: "System" }, { waitText: "Font was not saved" }]);
    expect(views.at(-1)!).toMatchObject({ alert: "Font was not saved: the dashboard server did not answer. The page is back to the project's value.", attributes: { font: "geist" }, stored: { font: "geist" } });
    expect(await read(url)).toMatchObject({ font: "geist" });
  });

  test("a page that outlived a restart of the dashboard saves its next change without a reload", async () => {
    const url = await launch();
    const asked = path.join(dir, "restart-asked");
    const page = browser(url, [
      { pick: "font", choice: "Geist" },
      { saved: { ...DEFAULTS, font: "geist" } },
      { restart: asked },
      { pick: "background", choice: "Aurora" },
      { saved: { ...DEFAULTS, font: "geist", background: "aurora" } },
    ]);
    const restart = async () => {
      while (!existsSync(asked)) await Bun.sleep(20);
      const old = running[0]!.process;
      const exited = new Promise((resolve) => old.once("exit", resolve));
      old.kill("SIGTERM");
      await exited;
      const restarted = await spawnDashboard(dir, {}, Number(new URL(url).port));
      running.push(restarted);
      expect(restarted.url).toBe(url);
    };
    const [views] = await Promise.all([page, restart()]);
    expect(views.at(-1)!).toMatchObject({ alert: null, attributes: { background: "aurora", font: "geist" } });
  });

  test("a change whose token the server refuses twice is not saved, and the page says to reload", async () => {
    const url = await launch();
    const views = await browser(url, [{ wrongToken: true }, { pick: "font", choice: "Geist" }, { waitText: "Font was not saved" }]);
    expect(views.at(-1)!.alert).toBe("Font was not saved: a change needs the token this dashboard page was given; reload the page and try again. The page is back to the project's value.");
    expect(await read(url)).toEqual(DEFAULTS);
  });
});
