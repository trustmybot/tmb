// Creates an issue on the dashboard's Issues page, changes one in its page's sidebar, or makes and changes milestones, as a person would, against a running server and in
// a process of its own, as render-page.ts does, and prints what the page showed at each step as JSON.
//
// Usage: bun new-issue-render.ts <base url> <hash> '<actions as JSON>'
// An action clicks the control of that name (its label, or its text), picks a menu's entry or turns its wheel to it, types into the field of that
// caption, ticks a box, waits for a text, edits a milestone or an issue as another open page would, has the test edit the record by a
// request to its url, holds the page's own changes on their way
// to the server and lets the oldest one through, waits until it has sent so many, or holds or refuses its reads of one path from the
// first on; each is followed by a view of the page.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import path from "node:path";
import { printReport } from "../../lib/print-report.ts";
import { contentOf } from "./manage-card.ts";
import { DEADLINE_MS, newsTurn, settledPage } from "./settled.ts";

export type NewIssueAction = { click: string } | { menu: string; pick: string; /** Turned to first, in a wheel. */ through?: string[]; /** The key that ends a wheel, its button when left out. */ end?: "Enter" | "Escape"; /** Ends a wheel by a press on this disabled button, for which a browser sends no click. */ onDisabled?: string } | { type: string; text: string } | { tick: string } | { wait: string } | { milestoneEditedElsewhere: string; fields: Record<string, string> } | { issueEditedElsewhere: string; fields: Record<string, string | string[]> } | { recordEditedElsewhere: string } | { holdWrites: true } | { release: "oldest" } | { waitForWrites: number } | { holdReads: string } | { releaseReads: true } | { refuseReads: string; why: string };
/** `writes` are the changes the page has sent so far, those held included; `running` how many of them have no answer yet; `warnsOnLeave` whether closing the page would ask first. */
export type NewIssueView = { writes: { path: string; body: Record<string, unknown> }[]; running: number; focused: string | null; warnsOnLeave: boolean; hash: string; text: string; alerts: string[]; statuses: string[]; buttons: string[]; milestones: Record<string, string>; selects: number; saveDisabled: boolean | null; values: Record<string, string>; menus: Record<string, string[]>; sections: Record<string, string>; links: Record<string, string> };

/** A menu's entries, of a list or a wheel. */
const ENTRIES = "[role^=menuitem], [role=option]";

type El = {
  textContent: string | null;
  value: string;
  disabled: boolean;
  id: string;
  getAttribute(name: string): string | null;
  querySelector(selector: string): El | null;
  querySelectorAll(selector: string): ArrayLike<El>;
  dispatchEvent(event: Event): boolean;
  click(): void;
};
type Dom = { document: { body: { appendChild(child: El): void }; createElement(tag: string): El; activeElement: El | null }; window: { location: { hash: string }; confirm: () => boolean } };

async function main(): Promise<void> {
  const [base, hash, actionsJson] = process.argv.slice(2);
  if (base === undefined || hash === undefined || actionsJson === undefined) throw new Error("usage: bun new-issue-render.ts <base url> <hash> '<actions as JSON>'");
  GlobalRegistrator.register({ url: base });
  const writes: NewIssueView["writes"] = [];
  const held: (() => void)[] = [];
  let holds = false;
  let reads: { path: string; answer: Promise<Response | null>; release: () => void } | null = null;
  /** The reads that get no answer for now, by the path their query is kept under. */
  let unanswered: string[] = [];
  let running = 0;
  const serverFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    if (init?.method !== "POST") return (reads !== null && String(input) === `/api/${reads.path}` ? await reads.answer : null)?.clone() ?? serverFetch(input, init);
    writes.push({ path: String(input), body: JSON.parse(String(init.body)) as Record<string, unknown> });
    running += 1;
    if (holds) await new Promise<void>((resolve) => held.push(resolve));
    return serverFetch(input, init).finally(() => (running -= 1));
  }) as typeof fetch;
  // A non-literal path keeps the pages, which the dashboard's own tsconfig checks, out of the root typecheck.
  const app = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "App.tsx");
  const [{ App }, { createRoot }, { QueryClient, QueryClientProvider }, react] = await Promise.all([import(app), import("react-dom/client"), import("@tanstack/react-query"), import("react")]);
  const dom = globalThis as unknown as Dom;
  // Close Issue asks first, and the person says yes.
  dom.window.confirm = () => true;
  dom.window.location.hash = hash;
  const root = dom.document.createElement("div");
  dom.document.body.appendChild(root);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  createRoot(root).render(react.createElement(QueryClientProvider, { client }, react.createElement(App)));
  const settle = settledPage(dom.document.body, client, () => unanswered);
  const turn = newsTurn(client, () => unanswered);

  const { page, within } = contentOf(hash, dom.document.body, root);
  const all = (selector: string) => Array.from(page().querySelectorAll(within(selector)));
  const text = (el: El) => (el.textContent ?? "").trim();
  const until = async <T>(what: string, find: () => T | undefined | false | null): Promise<T> => {
    const deadline = Date.now() + DEADLINE_MS;
    for (;;) {
      const found = find();
      if (found) return found;
      if (Date.now() > deadline) throw new Error(`the page never showed ${what}; it shows: ${text(page()).slice(0, 1500)}`);
      await turn();
    }
  };
  /** A field's name: its aria-label, the label that names it by id, or the one it is in. */
  const captionOf = (el: El): string => {
    const label = all("label").find((l) => (el.id !== "" && l.getAttribute("for") === el.id) || l.querySelector("input, textarea") === el);
    return el.getAttribute("aria-label") ?? text(label?.getAttribute("for") ? label : (label?.querySelector("span") ?? el));
  };
  const fields = () => all("form[aria-label] input:not([type=checkbox]), form[aria-label] textarea, [data-sidebar-section] input, form label > input:not([type=checkbox]), form label > textarea[data-edit-body]");
  const menu = (label: string) => all("[data-choice-menu]").find((el) => el.getAttribute("data-choice-menu") === label);
  const names = (el: El) => Array.from(el.querySelectorAll(ENTRIES), text);
  /** What each wheel offered when it was last open. */
  const offered: Record<string, string[]> = {};

  const act = async (action: NewIssueAction): Promise<void> => {
    if ("click" in action) (await until(`the button ${action.click}`, () => all("button").find((b) => (b.getAttribute("aria-label") ?? text(b)) === action.click && !b.disabled))).click();
    else if ("menu" in action) {
      const at = await until(`the menu ${action.menu}`, () => menu(action.menu));
      at.querySelector("button")!.click();
      for (const entry of [...(action.through ?? []), action.pick]) (await until(`the entry ${entry}`, () => Array.from(at.querySelectorAll(ENTRIES)).find((el) => text(el).startsWith(entry)))).click();
      const wheel = at.querySelector("[role=listbox]");
      if (wheel) {
        offered[action.menu] = names(at);
        await settle();
        if (action.end) wheel.dispatchEvent(Object.assign(new Event("keydown", { bubbles: true, cancelable: true }), { key: action.end }));
        else if (action.onDisabled) {
          const off = await until(`the disabled button ${action.onDisabled}`, () => all("button").find((b) => text(b) === action.onDisabled && b.disabled));
          for (const type of ["pointerdown", "pointerup"]) off.dispatchEvent(new Event(type, { bubbles: true }));
        } else at.querySelector("button")!.click();
      }
    } else if ("type" in action) {
      const at = await until(`the field ${action.type}`, () => fields().find((el) => captionOf(el) === action.type));
      // React ignores a value set through the element's own setter, which it tracks.
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(at), "value")!.set!.call(at, action.text);
      at.dispatchEvent(new Event("input", { bubbles: true }));
    } else if ("tick" in action) {
      (await until(`the box ${action.tick}`, () => all("label").find((l) => text(l).startsWith(action.tick))?.querySelector("input[type=checkbox]"))).click();
    } else if ("milestoneEditedElsewhere" in action || "issueEditedElsewhere" in action || "recordEditedElsewhere" in action) {
      // The page's poll for a changed record never answers again, so the page is stale at the next action every time.
      unanswered.push("__version");
      const pageFetch = globalThis.fetch;
      globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => (String(input).endsWith("/api/version") ? new Promise<Response>(() => {}) : pageFetch(input, init))) as typeof fetch;
      if ("recordEditedElsewhere" in action) {
        const edited = await serverFetch(action.recordEditedElsewhere);
        if (!edited.ok) throw new Error(`the test's edit answered ${edited.status}`);
        return;
      }
      const [at, kind] = "issueEditedElsewhere" in action ? ([`/api/issues/${action.issueEditedElsewhere}`, "issue"] as const) : ([`/api/milestones/${action.milestoneEditedElsewhere}`, "milestone"] as const);
      const [{ token }, held] = (await Promise.all(["/api/token", at].map(async (url) => (await serverFetch(url)).json()))) as [{ token: string }, Record<typeof kind, { updated_at: string }>];
      const res = await serverFetch(`${at}/edit`, { method: "POST", headers: { "content-type": "application/json", "x-tmb-token": token }, body: JSON.stringify({ updated_at: held[kind].updated_at, ...action.fields }) });
      if (!res.ok) throw new Error(`the other page's edit answered ${res.status}`);
    } else if ("holdWrites" in action) holds = true;
    else if ("holdReads" in action) {
      const { promise, resolve } = Promise.withResolvers<null>();
      unanswered.push(action.holdReads);
      const release = () => {
        unanswered = unanswered.filter((path) => path !== action.holdReads);
        resolve(null);
      };
      reads = { path: action.holdReads, answer: promise, release };
    } else if ("releaseReads" in action) reads!.release();
    else if ("refuseReads" in action) reads = { path: action.refuseReads, answer: Promise.resolve(Response.json({ error: "refused", message: action.why }, { status: 400 })), release: () => {} };
    else if ("waitForWrites" in action) await until(`${action.waitForWrites} changes sent`, () => writes.length >= action.waitForWrites);
    else if ("release" in action) (await until("a change held on its way", () => held.shift()))();
    else await until(action.wait, () => text(page()).includes(action.wait));
    await settle();
  };

  const views: NewIssueView[] = [];
  for (const action of JSON.parse(actionsJson) as NewIssueAction[]) {
    await act(action);
    const leaving = new Event("beforeunload", { cancelable: true });
    (globalThis as unknown as { window: EventTarget }).window.dispatchEvent(leaving);
    views.push({
      writes: [...writes],
      running,
      focused: dom.document.activeElement?.textContent ?? null,
      warnsOnLeave: leaving.defaultPrevented,
      hash: dom.window.location.hash,
      text: text(page()),
      alerts: all("[role=alert]").map(text),
      statuses: all("[role=status]").map(text).filter((shown) => shown !== ""),
      buttons: all("main button").map((b) => b.getAttribute("aria-label") ?? text(b)),
      milestones: Object.fromEntries(all("[data-milestone]").map((el) => [el.getAttribute("data-milestone"), text(el)])),
      selects: all("select").length,
      saveDisabled: all("button[type=submit]").find((b) => text(b) === "Create issue")?.disabled ?? null,
      values: Object.fromEntries(fields().map((el) => [captionOf(el), el.value])),
      menus: Object.fromEntries(all("[data-choice-menu]").map((el) => [el.getAttribute("data-choice-menu"), el.querySelector("[role=menu]") ? names(el) : (offered[el.getAttribute("data-choice-menu")!] ?? [])])),
      sections: Object.fromEntries(all("[data-sidebar-section]").map((el) => [el.getAttribute("data-sidebar-section"), text(el)])),
      links: Object.fromEntries(all("main a").map((el) => [text(el), el.getAttribute("href") ?? ""])),
    });
  }
  await printReport(views);
}

main().then(
  () => process.exit(0),
  (error: unknown) => {
    process.stderr.write(String(error instanceof Error ? error.message : error));
    process.exit(1);
  },
);
