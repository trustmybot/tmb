// Edits a mirrored issue on its page, answers the conflict dialog and reads what waits, as a person would, against a running server and in a
// process of its own, as render-page.ts does, and prints what the page showed after each step and what it sent as JSON.
//
// Usage: bun conflict-render.ts <base url> <hash> '<steps as JSON>'
// A step presses the first element of a selector, or the first with a text, types into one, presses a key where the focus is, waits for a selector to show or to be gone,
// or for the element of a name to have the focus, or for every write to be answered; what is typed into a read-only field is not taken,
// or has the test act on the record by a request to its url, at once or, with `beforeNextSend`, once the page has read the issue and is about to send,
// or edits the issue as another tab would; `unseen`, the page's poll for a changed record never answers again, so only what it asks for shows it that edit.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import path from "node:path";
import { printReport } from "../../lib/print-report.ts";
import { DEADLINE_MS, newsTurn, settledPage } from "./settled.ts";

export type ConflictStep = { press: string; text?: string } | { type: string; text: string } | { key: string } | { shows: string; text?: string } | { gone: string } | { focused: string } | { answered: true } | { asksTest: string; beforeNextSend?: true } | { otherTabEdits: Record<string, unknown>; unseen?: true };
export type ConflictView = {
  /** The dialog's fields, with each side's text; null while no dialog is open. */
  dialog: { name: string; fields: Record<string, { text: string; mine: string; theirs: string }>; keepAll: string[]; only: string[]; images: number; agentQuestion: string; help: string } | null;
  focus: string | null;
  waiting: Record<string, string>;
  sync: string[];
  title: string;
  /** What is typed in the edit form; null while it is closed. */
  form: string[] | null;
  /** Which of the form's fields are read-only, whether its Save button is disabled, and what its status elements say; null while it is closed. */
  formHold: { readOnly: boolean[]; saveDisabled: boolean; status: string[] } | null;
  sections: Record<string, string>;
  alerts: string[];
};
export type ConflictRun = { views: ConflictView[]; posts: { path: string; body: Record<string, unknown> }[]; copied: string[] };

type El = {
  textContent: string | null;
  value: string;
  disabled: boolean;
  readOnly: boolean;
  getAttribute(name: string): string | null;
  querySelector(selector: string): El | null;
  querySelectorAll(selector: string): ArrayLike<El>;
  appendChild(child: El): void;
  dispatchEvent(event: Event): boolean;
  click(): void;
};
type Dom = { KeyboardEvent: new (type: string, init: object) => Event; document: { body: El; activeElement: El | null; createElement(tag: string): El }; navigator: { clipboard: { writeText(text: string): Promise<void> } }; window: { location: { hash: string }; confirm: () => boolean } };

async function main(): Promise<void> {
  const [base, hash, stepsJson] = process.argv.slice(2);
  if (base === undefined || hash === undefined || stepsJson === undefined) throw new Error("usage: bun conflict-render.ts <base url> <hash> '<steps as JSON>'");
  GlobalRegistrator.register({ url: base });
  const posts: ConflictRun["posts"] = [];
  const copied: string[] = [];
  const pageFetch = globalThis.fetch;
  let isPollSilent = false;
  let askedBeforeSend: string | null = null;
  const askTest = async (url: string) => {
    const done = await pageFetch(url);
    if (!done.ok) throw new Error(`the test answered ${done.status}: ${await done.text()}`);
  };
  globalThis.fetch = (async (input: string, init?: RequestInit) => {
    if (init?.method === "POST") {
      posts.push({ path: String(input), body: JSON.parse(String(init.body)) as Record<string, unknown> });
      const url = askedBeforeSend;
      askedBeforeSend = null;
      if (url !== null) await askTest(url);
    }
    return isPollSilent && String(input).endsWith("/api/version") ? new Promise<Response>(() => {}) : pageFetch(input, init);
  }) as typeof fetch;
  // A non-literal path keeps the pages, which the dashboard's own tsconfig checks, out of the root typecheck.
  const app = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "App.tsx");
  const [{ App }, { createRoot }, { QueryClient, QueryClientProvider }, react] = await Promise.all([import(app), import("react-dom/client"), import("@tanstack/react-query"), import("react")]);
  const dom = globalThis as unknown as Dom;
  // Close Issue asks first, and the person says yes.
  dom.window.confirm = () => true;
  dom.navigator.clipboard.writeText = async (value) => void copied.push(value);
  dom.window.location.hash = hash;
  const { body } = dom.document;
  const root = dom.document.createElement("div");
  body.appendChild(root);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  createRoot(root).render(react.createElement(QueryClientProvider, { client }, react.createElement(App)));
  const neverAnswered = () => (isPollSilent ? ["__version"] : []);
  const settle = settledPage(dom.document.body, client, neverAnswered);
  const turn = newsTurn(client, neverAnswered);

  const text = (el: El | null | undefined) => (el?.textContent ?? "").trim();
  const all = (selector: string, within: El = body) => Array.from(within.querySelectorAll(selector));
  const byAttribute = (attribute: string) => Object.fromEntries(all(`[${attribute}]`).map((el) => [el.getAttribute(attribute) ?? "", text(el)]));
  const until = async <T>(what: string, find: () => T | undefined | false | null): Promise<T> => {
    const deadline = Date.now() + DEADLINE_MS;
    for (;;) {
      const found = find();
      if (found) return found;
      if (Date.now() > deadline) throw new Error(`the page never showed ${what}; it shows: ${text(body).slice(0, 2500)}`);
      await turn();
    }
  };
  const focusName = () => dom.document.activeElement?.getAttribute("aria-label") ?? text(dom.document.activeElement);
  const act = async (step: ConflictStep): Promise<void> => {
    if ("press" in step) (await until(step.press, () => all(step.press).find((el) => !el.disabled && text(el).includes(step.text ?? "")))).click();
    else if ("type" in step) {
      const field = await until(step.type, () => body.querySelector(step.type));
      if (field.readOnly) return settle();
      // React ignores a value set through the element's own setter, which it tracks.
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!.call(field, step.text);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    } else if ("key" in step) (dom.document.activeElement ?? body).dispatchEvent(new dom.KeyboardEvent("keydown", { key: step.key, bubbles: true, cancelable: true }));
    else if ("asksTest" in step) {
      if (step.beforeNextSend) askedBeforeSend = step.asksTest;
      else await askTest(step.asksTest);
    } else if ("otherTabEdits" in step) {
      if (step.unseen) isPollSilent = true;
      const at = `/api/issues/${hash.split("/").at(-1)}`;
      const [{ token }, { issue }] = (await Promise.all(["/api/token", at].map(async (url) => (await pageFetch(url)).json()))) as [{ token: string }, { issue: { updated_at: string } }];
      await pageFetch(`${at}/edit`, { method: "POST", headers: { "content-type": "application/json", "x-tmb-token": token }, body: JSON.stringify({ updated_at: issue.updated_at, ...step.otherTabEdits }) });
    } else if ("shows" in step) await until(`${step.shows} with ${step.text ?? "any text"}`, () => all(step.shows).some((el) => text(el).includes(step.text ?? "")));
    else if ("focused" in step) await until(`the focus on ${step.focused}`, () => focusName() === step.focused);
    else if ("answered" in step) await until("the end of its writes", () => client.isMutating() === 0);
    else await until(`the end of ${step.gone}`, () => body.querySelector(step.gone) === null);
    await settle();
  };
  const formFields = () => all("form input, form textarea.h-40");
  const view = (): ConflictView => {
    const isFormOpen = body.querySelector("form textarea.h-40") !== null;
    const dialog = body.querySelector("[data-dialog]");
    const side = (field: El, name: string) => text(field.querySelector(`[data-value=${name}]`));
    return {
      dialog: dialog && {
        name: text(dialog.querySelector("h2")),
        fields: Object.fromEntries(all("[data-conflict]", dialog).map((field) => [field.getAttribute("data-conflict") ?? "", { text: text(field), mine: side(field, "mine"), theirs: side(field, "theirs") }])),
        keepAll: all("[data-keep-all]", dialog).map(text),
        only: all("[data-only]", dialog).map(text),
        agentQuestion: text(dialog.querySelector("[data-agent-question]")),
        help: text(dialog),
        images: all("img, script", dialog).length,
      },
      focus: focusName(),
      waiting: byAttribute("data-waiting-change"),
      sync: all("[data-sidebar-section=Sync] [data-sync-status]").map(text),
      title: text(body.querySelector("main h2")),
      form: isFormOpen ? formFields().map((el) => el.value) : null,
      formHold: isFormOpen ? { readOnly: formFields().map((el) => el.readOnly), saveDisabled: body.querySelector("form button[type=submit]")!.disabled, status: all("form [role=status]").map(text) } : null,
      sections: byAttribute("data-sidebar-section"),
      alerts: all("[role=alert]").map(text),
    };
  };
  const views: ConflictView[] = [];
  for (const step of JSON.parse(stepsJson) as ConflictStep[]) {
    await act(step);
    views.push(view());
  }
  await printReport({ views, posts, copied } satisfies ConflictRun);
}

main().then(
  () => process.exit(0),
  (error: unknown) => {
    process.stderr.write(String(error instanceof Error ? error.message : error));
    process.exit(1);
  },
);
