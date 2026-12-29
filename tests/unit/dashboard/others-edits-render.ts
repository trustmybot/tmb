// Draws the page of an issue or of a pull request, or the Issues list, with edits somebody else made on GitHub, presses its buttons as a person would, and
// prints what it showed after each step and what it sent as JSON. The server is a stand-in: nothing leaves this process.
//
// Usage: bun others-edits-render.ts '<scenarios as JSON, by name>'
// `$issue`, `$comment`, `$note`, `$decision` and `$pull` in a scenario stand for the ids of the record's rows.
import { Database } from "bun:sqlite";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import path from "node:path";
import { RecordQueries } from "../../../src/dashboard/record/index.ts";
import type { Actor } from "../../../src/engine/index.ts";
import { openRecord } from "../../lib/record.ts";
import { DEADLINE_MS, settledPage } from "../../integration/dashboard/settled.ts";
import { printReport } from "../../lib/print-report.ts";

type Fields = Record<string, unknown>;
export type Scenario = {
  page: "issue" | "pull" | "list";
  /** What the page's read holds beside the record: at first, then after each answer; the last one stays. */
  reads: Fields[];
  /** On the Issues list: the paths of reads another page left in the cache. */
  cached?: string[];
  /** What the server answers to each write. */
  answers?: Fields[];
  /** Each presses the first element of a selector, or a key where the focus is. */
  steps?: ({ press: string } | { key: string })[];
};
export type View = {
  title: string;
  /** Each entry's text and whether it is folded, by its place in the list. */
  entries: { text: string; isOpen: boolean | null; marks: string[]; icons: number }[];
  dialog: { name: string; text: string; mine: string; theirs: string; marked: string[]; markup: number; buttons: { name: string; disabled: boolean; describedBy: string }[] } | null;
  /** The line above the Issues list, and the rows of its dialog. */
  line: string | null;
  titles: { group: string; link: string | null; mine: string; theirs: string; radios: string[]; chosen: string[]; icons: number; refusal: string }[];
  keepMine: string[];
  send: string | null;
  alerts: string[];
  /** The names of the buttons that confirm ticks, and the times shown with ticks and editors. */
  confirms: (string | null)[];
  times: (string | null)[];
  focus: string;
};
export type Run = { views: View[]; posts: { path: string; body: Fields }[]; readsAfterPosts: string[] };

type El = {
  textContent: string | null;
  open: boolean;
  disabled: boolean;
  checked: boolean;
  id: string;
  parentElement: El | null;
  getAttribute(name: string): string | null;
  querySelector(selector: string): El | null;
  querySelectorAll(selector: string): Iterable<El>;
  appendChild(child: El): void;
  remove(): void;
  dispatchEvent(event: Event): boolean;
  click(): void;
};
type Dom = { KeyboardEvent: new (type: string, init: object) => Event; document: { body: El; activeElement: El | null; createElement(tag: string): El }; location: { hash: string }; fetch: unknown };

const SYNCER: Actor = { kind: "tmb", source: "syncer" };
const HUMAN: Actor = { kind: "human" };
const REMOTE = "github.com/o/r";
const web = (file: string) => path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", file);

function seed() {
  const record = openRecord();
  const { store } = record;
  const repo_id = store.registerRepo(HUMAN, null);
  const issue = store.mirror.createMirrored(SYNCER, "issue", { title: "The goal", body: "My description", repo_id, state: "open", remote: REMOTE, remote_id: "I5", remote_url: `https://${REMOTE}/issues/5` });
  const comment = store.mirror.createMirrored(SYNCER, "comment", { issue_id: issue, kind: "comment", body: "My comment", remote: REMOTE, remote_id: "C1", remote_url: `https://${REMOTE}/issues/5#issuecomment-1` });
  const [note, decision] = (["note", "decision"] as const).map((kind) => store.appendComment(HUMAN, { issueId: issue, kind, body: `My ${kind}` }));
  const pull = store.mirror.createMirrored(SYNCER, "pull_request", { url: `https://${REMOTE}/pull/7`, repo_id, state: "open", remote: REMOTE, remote_id: "P7", link_source: "tmb", title: "Ship it" });
  const db = new Database(record.path, { readonly: true });
  const queries = new RecordQueries(db);
  const reads = { issue: { ...queries.issueDetail(issue), changed_on_remote: [] } as Fields, pull: queries.pullRequestDetail(pull) as unknown as Fields };
  db.close();
  record.close();
  return { ids: { issue, comment, note: note!, decision: decision!, pull } as Record<string, string>, reads };
}

async function main(): Promise<void> {
  const { ids, reads } = seed();
  const scenarios = JSON.parse(process.argv[2]!.replace(/\$(issue|comment|note|decision|pull)\b/g, (_, name: string) => ids[name]!)) as Record<string, Scenario>;
  GlobalRegistrator.register({ url: "http://127.0.0.1/" });
  const dom = globalThis as unknown as Dom;
  const [{ IssueView }, { IssuesView }, { PullRequestView }, { createRoot }, { createElement }, { QueryClient, QueryClientProvider }] = await Promise.all([
    import(web("views/issues/IssueView.tsx")),
    import(web("views/issues/IssuesView.tsx")),
    import(web("views/pulls/PullRequestView.tsx")),
    import("react-dom/client"),
    import("react"),
    import("@tanstack/react-query"),
  ]);
  const { body } = dom.document;
  const text = (el: El | null | undefined) => (el?.textContent ?? "").replaceAll("\u00a0", " ").trim();
  const all = (selector: string, within: El = body) => [...within.querySelectorAll(selector)];

  const view = (): View => {
    const dialog = body.querySelector("[data-dialog]");
    return {
      title: text(body.querySelector("h2")?.parentElement),
      entries: all("[data-comment]").map((entry) => ({ text: text(entry), isOpen: entry.querySelector("details")?.open ?? null, marks: all("[data-remote-edit], [data-ticks]", entry).map(text), icons: all("[data-remote-edit] svg", entry).length })),
      dialog: dialog && {
        name: text(dialog.querySelector("h2")),
        text: text(dialog),
        mine: text(dialog.querySelector("[data-value=mine]")),
        theirs: text(dialog.querySelector("[data-value=theirs]")),
        marked: all("[data-only]", dialog).map(text),
        markup: all("img, script, strong", dialog).length,
        buttons: all("[data-value] button", dialog).map((button) => ({ name: text(button), disabled: button.disabled, describedBy: text(all("p", dialog).find(({ id }) => id !== "" && id === button.getAttribute("aria-describedby"))) })),
      },
      line: body.querySelector("[data-edited-titles]") && text(body.querySelector("[data-edited-titles]")),
      titles: all("[data-edited-title]").map((row) => {
        const radios = all("input[type=radio]", row);
        const labelled = (radio: El) => text(radio.parentElement);
        return {
          group: text(row.querySelector("legend")),
          link: row.querySelector("legend a")?.getAttribute("href") ?? null,
          mine: text(row.querySelector("[data-value=mine] div")),
          theirs: text(row.querySelector("[data-value=theirs] div")),
          radios: radios.map(labelled),
          chosen: radios.filter(({ checked }) => checked).map(labelled),
          icons: all("[data-chosen] svg", row).length,
          refusal: text(row.querySelector("[data-refusal]")),
        };
      }),
      keepMine: all("[data-dialog] [data-keep-mine-words]").map(text),
      send: body.querySelector("[data-send]") && `${text(body.querySelector("[data-send]"))}${body.querySelector("[data-send]")!.disabled ? " (disabled)" : ""}`,
      alerts: all("main [role=alert], [data-dialog] [role=alert], [data-comment] [role=alert]").map(text),
      confirms: all("[data-ticks] button").map((button) => button.getAttribute("aria-label")),
      times: all("[data-ticks] time, [data-editors] time").map((time) => time.getAttribute("datetime")),
      focus: dom.document.activeElement?.getAttribute("aria-label") ?? text(dom.document.activeElement),
    };
  };

  async function run({ page, reads: over, cached = [], answers = [], steps = [] }: Scenario): Promise<Run> {
    const posts: Run["posts"] = [];
    const readsAfterPosts: string[] = [];
    dom.fetch = async (url: string, init?: RequestInit) => {
      if (url === "/api/token") return Response.json({ token: "t" });
      if (init?.method === "POST") {
        posts.push({ path: url, body: JSON.parse(String(init.body)) as Fields });
        const answer = answers[posts.length - 1];
        return answer === undefined ? Response.json({ error: "internal", message: "The record is busy" }, { status: 500 }) : Response.json(answer);
      }
      if (posts.length > 0) readsAfterPosts.push(url);
      const now = over[Math.min(posts.length, over.length - 1)]!;
      if (page === "list") {
        if (url === "/api/remote-edits") return Response.json(now["remote_edits"]);
        if (url === "/api/issues") return Response.json([]);
        if (url === "/api/graph/repos") return Response.json({ repos: [] });
        if (cached.includes(url.slice("/api/".length))) return Response.json({});
      }
      if (/^\/api\/(issues|pull-requests)\/\w{26}$/.test(url)) return Response.json({ ...reads[page as "issue" | "pull"], ...now });
      return Response.json({ error: "not_found" }, { status: 404 });
    };
    const root = dom.document.createElement("div");
    body.appendChild(root);
    dom.location.hash = { issue: `#/issues/${ids.issue}`, pull: `#/pulls/${ids.pull}`, list: "#/issues" }[page];
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    for (const at of cached) await client.prefetchQuery({ queryKey: [at], queryFn: async () => (await fetch(`/api/${at}`)).json() });
    const settled = settledPage(body, client);
    const isBusy = () => client.isMutating() > 0 || text(body).includes("Loading…");
    // settledPage waits for the reads but not for the end of a write: the page must rest once more after it.
    const settle = async () => {
      const deadline = Date.now() + DEADLINE_MS;
      for (let wasBusy = true; wasBusy || isBusy(); ) {
        wasBusy = isBusy();
        await settled(deadline);
      }
    };
    const drawn = createRoot(root as never);
    drawn.render(createElement(QueryClientProvider, { client }, page === "list" ? createElement(IssuesView) : createElement(page === "issue" ? IssueView : PullRequestView, { id: ids[page]! })));
    await settle();
    const views = [view()];
    for (const step of steps) {
      if ("key" in step) (dom.document.activeElement ?? body).dispatchEvent(new dom.KeyboardEvent("keydown", { key: step.key, bubbles: true, cancelable: true }));
      else {
        const target = body.querySelector(step.press) as (El & { focus(): void }) | null;
        if (target === null) throw new Error(`nothing to press at ${step.press}; the page shows ${text(body)}`);
        target.focus();
        target.click();
      }
      await settle();
      views.push(view());
    }
    drawn.unmount();
    root.remove();
    return { views, posts, readsAfterPosts };
  }

  const runs: Record<string, Run> = {};
  for (const [name, scenario] of Object.entries(scenarios)) runs[name] = await run(scenario);
  await printReport({ ids, runs });
}

main().then(
  () => process.exit(0),
  (error: unknown) => {
    process.stderr.write(error instanceof Error ? (error.stack ?? error.message) : String(error));
    process.exit(1);
  },
);
