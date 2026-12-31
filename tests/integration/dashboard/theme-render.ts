// Opens the dashboard's page in a browser of its own, against a running server: the served HTML's data
// block and inline script first, then the entry file main.tsx. Prints what its theme showed at first
// paint and after each action as JSON.
// A first action { unreachable: true } loses the server before main.tsx runs.
//
// Usage: bun theme-render.ts <base url> '<localStorage as JSON>' '<actions as JSON>'
// An action picks a choice in the Theme menu by its setting and name, waits until <html> carries a
// value, waits for a text, opens the Theme menu, waits until the server answers those values, writes a file as a person
// editing it would, loses the server from then on, asks for a restart by writing a file and waits until
// the server hands out another token, or is handed a wrong token at each read from then on.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import path from "node:path";
import { inlineScript } from "../../unit/dashboard/html-text.ts";
import { printReport } from "../../lib/print-report.ts";

export type ThemeAction = { pick: string; choice: string } | { account: string } | { wait: Record<string, string> } | { waitText: string } | { saved: Record<string, string> } | { write: string; text: string } | { open: true } | { unreachable: true } | { restart: string } | { wrongToken: true };
export type ThemeView = { attributes: Record<string, string | null>; stored: Record<string, string | null>; alert: string | null; /** What the Live control's popover says of the account and the machine, each after its label; nothing when the control opens none. */ identity: string[]; /** The popover's menu of accounts, when it shows one: what its control says, each choice it lists with whether it is checked, and the address. */ accounts: { selected: string; listed: Array<[login: string, checked: string | null]>; hash: string } | null };

type El = { textContent: string | null; getAttribute(name: string): string | null; querySelector(selector: string): El | null; querySelectorAll(selector: string): ArrayLike<El>; appendChild(child: El): void; remove(): void; click(): void; id: string };
type Dom = { location: { hash: string }; document: { documentElement: El; head: El & { innerHTML: string }; body: El; querySelector(selector: string): El | null; querySelectorAll(selector: string): ArrayLike<El>; createElement(tag: string): El }; localStorage: { getItem(key: string): string | null; setItem(key: string, value: string): void } };

const NAMES = ["color-mode", "background", "font", "docks", "identity"];

async function main(): Promise<void> {
  const [base, storedJson, actionsJson] = process.argv.slice(2);
  if (base === undefined || storedJson === undefined || actionsJson === undefined) throw new Error("usage: bun theme-render.ts <base url> '<localStorage as JSON>' '<actions as JSON>'");
  GlobalRegistrator.register({ url: base });
  const { MotionGlobalConfig } = await import("motion/react");
  MotionGlobalConfig.skipAnimations = true;
  const { document, localStorage, location } = globalThis as unknown as Dom;
  for (const [key, value] of Object.entries(JSON.parse(storedJson) as Record<string, string>)) localStorage.setItem(key, value);
  const root = document.createElement("div");
  root.id = "root";
  document.body.appendChild(root);
  const html = document.documentElement;
  // The Live control's popover is kept open, as by a person reading it.
  const openLive = () => {
    const control = document.querySelector('[data-live] > button[aria-expanded="false"]');
    control?.click();
  };
  const accountControl = () => document.querySelector('[data-live] [data-choice-menu="Remote account"] button[aria-haspopup="dialog"]');
  const accountItems = () => Array.from(document.querySelectorAll('[data-live] [data-choice-menu="Remote account"] [role="option"]'));
  const tick = () => new Promise((resolve) => setTimeout(resolve, 20));
  /** Opens the menu of accounts to read it, and closes it as it was. */
  const accounts = async (): Promise<ThemeView["accounts"]> => {
    const control = accountControl();
    control?.click();
    await tick();
    const read = control === null ? null : { selected: control.textContent ?? "", listed: accountItems().map((item): [string, string | null] => [item.textContent ?? "", item.getAttribute("aria-selected")]), hash: location.hash };
    accountControl()?.click();
    await tick();
    return read;
  };
  const view = async (): Promise<ThemeView> => ({
    attributes: Object.fromEntries(NAMES.map((name) => [name, html.getAttribute(`data-${name}`)])),
    stored: Object.fromEntries(NAMES.map((name) => [name, localStorage.getItem(`tmb-${name}`)])),
    alert: document.querySelector('.tmb-settings-menu-panel [role="alert"]')?.textContent ?? null,
    identity: Array.from(document.querySelectorAll("[data-live] [data-live-detail]"), (row) => row.querySelector('button[aria-haspopup="dialog"]')?.textContent ?? `${row.getAttribute("data-live-detail")}: ${row.querySelector("dd")?.textContent}`),
    // Read last, as opening the menu takes time, in which a refused save changes the rest.
    accounts: await accounts(),
  });
  const served = await (await fetch(base)).text();
  // A template loads nothing, so what the head links to is taken out there.
  const head = document.createElement("template") as El & { innerHTML: string; content: El };
  head.innerHTML = /<head>([\s\S]*?)<\/head>/.exec(served)![1]!;
  for (const linked of Array.from(head.content.querySelectorAll("link[href], script[src]"))) linked.remove();
  document.head.innerHTML = head.innerHTML;
  new Function(inlineScript(served))();
  const views = [await view()];
  const actions = JSON.parse(actionsJson) as ThemeAction[];
  const loseServer = () => (globalThis.fetch = (() => Promise.reject(new TypeError("Failed to fetch"))) as unknown as typeof fetch);
  if (actions[0] !== undefined && "unreachable" in actions[0]) loseServer();
  // A non-literal path keeps the pages, which the dashboard's own tsconfig checks, out of the root typecheck.
  await import(path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "main.tsx"));

  const until = async <T>(what: string, find: () => T | null | undefined | false): Promise<T> => {
    const deadline = Date.now() + 10_000;
    for (;;) {
      openLive();
      const found = find();
      if (found) return found;
      if (Date.now() > deadline) throw new Error(`the page never showed ${what}; it shows ${JSON.stringify(await view())}`);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  };
  // Whether the account and machine are shown is settled once the Live control, a button only when it has something to name, has been opened.
  const settled = () => until("the Live control settled", () => document.querySelector('[data-live] > button[aria-expanded="false"]') === null);
  for (const action of actions) {
    if ("pick" in action) {
      const button = await until("the Theme button", () => document.querySelector(".tmb-settings-menu-trigger"));
      if (button.getAttribute("aria-expanded") !== "true") button.click();
      (await until(`the ${action.pick} tile`, () => document.querySelector(`.tmb-settings-menu-row[data-setting="${action.pick}"] .tmb-settings-menu-sub-trigger`))).click();
      const choice = await until(`the choice ${action.choice}`, () => Array.from(document.querySelector(`.tmb-settings-menu-row[data-setting="${action.pick}"]`)!.querySelectorAll(".tmb-settings-menu-item")).find((el) => el.textContent === action.choice));
      choice.click();
    } else if ("account" in action) {
      (await until("the menu of accounts", accountControl)).click();
      (await until(`the account ${action.account}`, () => accountItems().find((el) => el.textContent === action.account))).click();
      await tick();
      accountControl()!.click();
      await until(`${action.account} selected`, () => accountControl()?.textContent === `Remote account: ${action.account}`);
    } else if ("wait" in action) await until(JSON.stringify(action.wait), () => Object.entries(action.wait).every(([name, value]) => html.getAttribute(`data-${name}`) === value));
    else if ("waitText" in action) await until(action.waitText, () => document.body.textContent?.includes(action.waitText));
    else if ("saved" in action) {
      const deadline = Date.now() + 10_000;
      while (!Bun.deepEquals(await (await fetch("/api/theme")).json(), action.saved)) {
        if (Date.now() > deadline) throw new Error(`the server never answered ${JSON.stringify(action.saved)}`);
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    } else if ("write" in action) await Bun.write(action.write, action.text);
    else if ("open" in action) (await until("the Theme button", () => document.querySelector(".tmb-settings-menu-trigger"))).click();
    else if ("restart" in action) {
      const token = async () => ((await (await fetch("/api/token")).json()) as { token: string }).token;
      const before = await token();
      await Bun.write(action.restart, "");
      const deadline = Date.now() + 20_000;
      while ((await token().catch(() => before)) === before) {
        if (Date.now() > deadline) throw new Error("the server never restarted");
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    } else if ("wrongToken" in action) {
      const served = globalThis.fetch;
      globalThis.fetch = ((...args: Parameters<typeof fetch>) => (args[0] === "/api/token" ? Promise.resolve(Response.json({ token: "0".repeat(64) })) : served(...args))) as unknown as typeof fetch;
    } else loseServer();
    await settled();
    views.push(await view());
  }
  await printReport(views);
}

main().then(
  () => process.exit(0),
  (error: unknown) => {
    process.stderr.write(String(error instanceof Error ? error.stack : error));
    process.exit(1);
  },
);
