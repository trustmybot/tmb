// Draws the Messages page in a DOM of its own process and prints what a person sees, as JSON. With no `dialog` it opens an address that
// names no thread and reads the page again as a live refresh does; with one it goes through the dialog that sends the user's messages.
// It takes the reads' answers as JSON on its standard input.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import path from "node:path";
import type { MessageThreadDetail, MessageThreads } from "../../../src/dashboard/answers/index.ts";
import { printReport } from "../../lib/print-report.ts";

type Shown = { threads: number; open: string | undefined; /** Whether the open thread is still the element first drawn, so its scroll stands. */ sameThread: boolean };
export type RefreshReport = { before: Shown; after: Shown };

export type Scenario = {
  /** What the list answers at first, and from the refresh on. */
  lists: [MessageThreads, MessageThreads];
  details: Record<string, MessageThreadDetail>;
  /** The user's active message `id` as it reads once it has `ended`, and the message a send that is taken makes. */
  dialog?: { id: string; ended: MessageThreadDetail; sentAs: string; textMax: number };
  /** The dialog that `press` opens on the user's message `id`, and what the message reads as at each refresh after a refused Send. */
  lost?: { id: string; press: "Replace" | "Send again"; reads: MessageThreadDetail[]; sentAs: string };
};

type LostView = DialogView & { newer: string | null; reach: string | null | undefined };
export type LostReport = { views: LostView[]; sent: unknown[] };

type DialogView = { label: string | undefined; text: string; isTextFocused: boolean; alert: string | null; dialogs: number };
export type DialogReport = {
  opened: DialogView;
  refused: DialogView;
  refreshed: DialogView & { threads: number };
  ended: DialogView;
  sent: unknown[];
  after: { dialogs: number; hash: string; isPageFocused: boolean };
  empty: { label: string | undefined; text: string; canSend: boolean; reach: string | null | undefined };
  lengths: [number, string | null, boolean][];
  escaped: { dialogs: number; focused: string | null | undefined };
  endedBy: string[];
};

type El = {
  textContent: string | null;
  value: string;
  disabled: boolean;
  querySelector(selector: string): El | null;
  querySelectorAll(selector: string): ArrayLike<El>;
  contains(other: El | null): boolean;
  dispatchEvent(event: unknown): boolean;
  focus(): void;
  click(): void;
};
type Dom = {
  document: { body: El & { appendChild(child: El): void }; createElement(tag: string): El; activeElement: El | null; dispatchEvent(event: unknown): boolean };
  location: { hash: string };
  HTMLTextAreaElement: { prototype: object };
  Event: new (type: string, init: object) => unknown;
  KeyboardEvent: new (type: string, init: object) => unknown;
};
type Client = { refetchQueries(): Promise<unknown> };

async function until<T>(what: string, read: () => T | null | undefined | false): Promise<T> {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    const found = read();
    if (found) return found;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`the page never showed ${what}`);
}

const dom = globalThis as unknown as Dom;

async function refresh(root: El, client: Client, showNewer: () => void): Promise<RefreshReport> {
  const threads = () => root.querySelectorAll('[aria-label="Threads"] li').length;
  const first = await until("a thread", () => root.querySelector("article"));
  const shown = (): Shown => ({ threads: threads(), open: root.querySelector("article h2")?.textContent ?? undefined, sameThread: root.querySelector("article") === first });
  const before = shown();
  showNewer();
  await client.refetchQueries();
  await until("the newer thread", () => threads() === 2);
  return { before, after: shown() };
}

function dialogOn(root: El) {
  const all = () => dom.document.body.querySelectorAll("[data-dialog]");
  const panel = () => dom.document.body.querySelector("[data-dialog]");
  const field = () => panel()!.querySelector("textarea")!;
  const named = (within: El, name: string) => Array.from(within.querySelectorAll("button")).find(({ textContent }) => textContent === name);
  const press = async (within: () => El | null, name: string) => {
    const button = await until(`the button ${name}`, () => within() && named(within()!, name));
    button.focus();
    button.click();
  };
  const type = async (text: string) => {
    // React ignores a value set through the element's own setter, which it tracks.
    Object.getOwnPropertyDescriptor(dom.HTMLTextAreaElement.prototype, "value")!.set!.call(field(), text);
    field().dispatchEvent(new dom.Event("input", { bubbles: true }));
  };
  const label = () => panel()?.querySelector("h2")?.textContent ?? undefined;
  const alert = () => panel()?.querySelector('[role="alert"]')?.textContent ?? null;
  const view = (): DialogView => ({ label: label(), text: field().value, isTextFocused: dom.document.activeElement === field(), alert: alert(), dialogs: all().length });
  const reachLine = () => panel()?.querySelector('p[id$="-reach"]')?.textContent;
  // The dialog takes and gives back the focus in an effect, which React may run a while after it has drawn the page.
  const focused = (what: string, holds: () => boolean) => until(`the focus on ${what}`, holds);
  const isPageFocused = () => dom.document.activeElement !== dom.document.body && dom.document.activeElement!.contains(root.querySelector("article"));
  return { all, panel, field, named, press, type, label, alert, view, reachLine, focused, isPageFocused };
}

const DRAFT = "Finish what you hold";

async function throughLost(root: El, client: Client, { details, lost }: Pick<Scenario, "details"> & Required<Pick<Scenario, "lost">>, posts: Posts): Promise<LostReport> {
  const { all, panel, field, press, type, alert, view, reachLine, focused } = dialogOn(root);
  const newer = () => panel()!.querySelector('[role="status"] [aria-label="Newer message"]')?.textContent?.trim() ?? null;
  await press(() => root, lost.press);
  await until("the dialog", panel);
  await focused("the text", () => dom.document.activeElement === field());
  await type(DRAFT);
  await press(panel, "Send");
  await until("the refusal", alert);
  field().focus();
  const views: LostView[] = [];
  for (const read of lost.reads) {
    details[lost.id] = read;
    await client.refetchQueries();
    await until("the read drawn", () => lost.press === "Send again" || newer() === (read.newer_active?.text ?? null));
    views.push({ ...view(), newer: newer(), reach: reachLine() });
  }
  posts.isTaken = true;
  await press(panel, "Send");
  await until("the dialog closed", () => all().length === 0);
  return { views, sent: posts.sent };
}

async function throughDialog(root: El, client: Client, { details, dialog }: Pick<Scenario, "details"> & Required<Pick<Scenario, "dialog">>, showNewer: () => void, posts: Posts): Promise<DialogReport> {
  const { all, panel, field, named, press, type, label, alert, view, reachLine, focused, isPageFocused } = dialogOn(root);
  await press(() => root, "Replace");
  await until("the dialog", panel);
  await focused("the text", () => dom.document.activeElement === field());
  const opened = view();
  await type(DRAFT);
  await press(panel, "Send");
  await until("the refusal", alert);
  const refused = view();
  showNewer();
  await client.refetchQueries();
  const threads = () => root.querySelectorAll('[aria-label="Threads"] li').length;
  await until("the newer thread", () => threads() === 1);
  const refreshed = { ...view(), threads: threads() };
  details[dialog.id] = dialog.ended;
  await client.refetchQueries();
  await until("the end of the old message", () => label() === "Send message again");
  const ended = view();
  posts.isTaken = true;
  await press(panel, "Send");
  await until("the new message", () => all().length === 0 && root.querySelector("article"));
  await focused("the page", isPageFocused);
  const after = { dialogs: all().length, hash: dom.location.hash, isPageFocused: isPageFocused() };

  await press(() => root, "Message all bros");
  await until("the empty dialog", reachLine);
  const canSend = () => !named(panel()!, "Send")!.disabled;
  const empty = { label: label(), text: field().value, canSend: canSend(), reach: reachLine() };
  const lengths: DialogReport["lengths"] = [];
  const counted = () => panel()!.querySelector("[data-message-length]")?.textContent ?? null;
  for (const length of [3_799, 3_800, 4_000, 4_001]) {
    await type("x".repeat(length));
    await until(`${length} characters counted`, () => (length < 3_800 ? canSend() : counted()?.startsWith(length.toLocaleString("en-US"))));
    lengths.push([length, counted(), canSend()]);
  }
  dom.document.dispatchEvent(new dom.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  await until("the dialog closed", () => all().length === 0);
  await focused("the button that opened it", () => dom.document.activeElement?.textContent === "Message all bros");
  const escaped = { dialogs: all().length, focused: dom.document.activeElement?.textContent };
  await press(() => root, "End");
  await until("the end sent", () => posts.ended.length > 0);
  return { opened, refused, refreshed, ended, sent: posts.sent, after, empty, lengths, escaped, endedBy: posts.ended };
}

type Posts = { isTaken: boolean; sent: unknown[]; ended: string[] };

async function main(): Promise<void> {
  const scenario = (await Bun.stdin.json()) as Scenario;
  const { lists, details, dialog, lost } = scenario;
  const opened = dialog ?? lost;
  GlobalRegistrator.register({ url: `http://127.0.0.1/#/messages${opened === undefined ? "" : `/${opened.id}`}` });
  let list = lists[0];
  const posts: Posts = { isTaken: false, sent: [], ended: [] };
  globalThis.fetch = (async (input: unknown, init?: { method?: string; body?: string }) => {
    const { pathname } = new URL(String(input), "http://127.0.0.1/");
    if (pathname === "/api/token") return Response.json({ token: "t" });
    if (init?.method === "POST" && pathname.endsWith("/end")) {
      posts.ended.push(pathname);
      return Response.json({});
    }
    if (init?.method === "POST") {
      posts.sent.push(JSON.parse(init.body!));
      return posts.isTaken ? Response.json({ id: opened!.sentAs, state: "active" }) : Response.json({ error: "refused", message: "notice X could not be ended" }, { status: 409 });
    }
    if (pathname === "/api/broadcasts") return Response.json({ text_max: dialog?.textMax ?? 4_000 });
    const id = /\/messages\/(\w+)$/.exec(pathname)?.[1];
    return Response.json(id === undefined ? list : details[id]);
  }) as unknown as typeof fetch;
  const page = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "views", "messages", "index.ts");
  const [{ MessagesView }, { createRoot }, { QueryClient, QueryClientProvider }, { createElement, useSyncExternalStore }] = await Promise.all([import(page), import("react-dom/client"), import("@tanstack/react-query"), import("react")]);
  const root = dom.document.createElement("div");
  dom.document.body.appendChild(root);
  const onHash = (listener: () => void) => {
    globalThis.addEventListener("hashchange", listener);
    return () => globalThis.removeEventListener("hashchange", listener);
  };
  const Routed = () => createElement(MessagesView, { id: useSyncExternalStore(onHash, () => dom.location.hash.split("/")[2]) });
  const client = new QueryClient();
  createRoot(root as never).render(createElement(QueryClientProvider, { client }, createElement(Routed)));
  const showNewer = () => void (list = lists[1]);
  const report =
    dialog !== undefined
      ? await throughDialog(root, client, { details, dialog }, showNewer, posts)
      : lost !== undefined
        ? await throughLost(root, client, { details, lost }, posts)
        : await refresh(root, client, showNewer);
  await printReport(report);
  process.exit(0);
}

if (import.meta.main) await main();
