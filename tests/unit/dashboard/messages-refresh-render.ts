// Draws the Broadcast page in a DOM of its own process at an address that names no thread, then has it read again as a live refresh does,
// and prints what is open before and after. It takes the reads' answers as JSON on its standard input.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import path from "node:path";
import type { MessageThreadDetail, MessageThreads } from "../../../src/dashboard/record/index.ts";

type Shown = { threads: number; open: string | undefined; /** Whether the open thread is still the element first drawn, so its scroll stands. */ sameThread: boolean };
export type RefreshReport = { before: Shown; after: Shown };

type El = { textContent: string | null; querySelector(selector: string): El | null; querySelectorAll(selector: string): ArrayLike<El> };
type Dom = { document: { body: El & { appendChild(child: El): void }; createElement(tag: string): El } };

async function until<T>(what: string, read: () => T | null | undefined | false): Promise<T> {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    const found = read();
    if (found) return found;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`the page never showed ${what}`);
}

async function main(): Promise<void> {
  const { lists, details } = (await Bun.stdin.json()) as { lists: [MessageThreads, MessageThreads]; details: Record<string, MessageThreadDetail> };
  GlobalRegistrator.register({ url: "http://127.0.0.1/#/broadcast" });
  let list = lists[0];
  globalThis.fetch = (async (input: unknown) => {
    const { pathname } = new URL(String(input), "http://127.0.0.1/");
    const id = /\/messages\/(\w+)$/.exec(pathname)?.[1];
    return Response.json(id === undefined ? list : details[id]);
  }) as unknown as typeof fetch;
  const page = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "views", "messages", "index.ts");
  const [{ MessagesView }, { createRoot }, { QueryClient, QueryClientProvider }, { createElement }] = await Promise.all([import(page), import("react-dom/client"), import("@tanstack/react-query"), import("react")]);
  const { document } = globalThis as unknown as Dom;
  const root = document.createElement("div");
  document.body.appendChild(root);
  const client = new QueryClient();
  createRoot(root as never).render(createElement(QueryClientProvider, { client }, createElement(MessagesView, { id: undefined })));
  const threads = () => root.querySelectorAll('[aria-label="Threads"] li').length;
  const first = await until("a thread", () => root.querySelector("article"));
  const shown = (): Shown => ({ threads: threads(), open: root.querySelector("article h2")?.textContent ?? undefined, sameThread: root.querySelector("article") === first });
  const before = shown();
  list = lists[1];
  await client.refetchQueries();
  await until("the newer thread", () => threads() === 2);
  process.stdout.write(JSON.stringify({ before, after: shown() } satisfies RefreshReport));
  process.exit(0);
}

if (import.meta.main) await main();
