// The Live page's projects as the page draws its two reads: the cards and their chips, the chosen project's four groups with each
// reason in words, what needs the user, the words and the lines for projects that changed together, and the fold over what Live shows now. Then the page
// mounted in happy-dom, whose reads answer again with changed data: what is open and the keyboard focus stay.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { LiveItem, LiveProject, LiveProjects, LiveWork } from "../../../src/dashboard/answers/index.ts";
import { closePageWindow, openPageWindow } from "../../lib/page-window.ts";
import { textOf } from "./html-text.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const LIVE = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "views", "live");
const { LiveView } = await import(path.join(LIVE, "LiveView.tsx"));
const { NeedsYou } = await import(path.join(LIVE, "NeedsYou.tsx"));
const { chipsOf, entryOfIssue, goalOf, groupsOf, plainTitle, togetherWords } = await import(path.join(LIVE, "projectWords.ts"));
const { lanesOf, linesOf } = await import(path.join(LIVE, "projectLines.ts"));

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000 - 5_000).toISOString();
const conversation = { id: "C", host: "codex", address: "cart", name: "Cart", told_by: "name", billed_as: "subscription", api: null, started_at: ago(90), live: true, last_event_at: ago(3) } as const;
const NOTHING = { now: 0, needs_you: 0, waiting: 0, planned: 0, finished: 0 };
const project = (name: string, extra: Partial<LiveProject> = {}): LiveProject => ({ name, why: null, kind: "area", conversation: null, counts: NOTHING, now: [], blocked: [], planned: [], finished: [], ...extra });
const item = <R extends object>(id: string, title: string, why: R) => ({ issue_id: id, title, priority: null, milestone: null, ...why });
const PLANNED = { reason: null, detail: null } as const;
const DECISION = { reason: "decision", detail: null } as const;

const WORK: LiveWork = { project: "shop", frozen: null, tasks_in_no_pull_request: 0, conversations: [], sessions: [], runs: [], tasks: [], last_run_at: null };

const answerOf = (projects: LiveProject[], links: LiveProjects["links"] = []): LiveProjects => ({ days: 7, projects, links });

/** The page's reads before the projects' has answered. */
function readsOf(work: Partial<LiveWork> = {}): QueryClient {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, enabled: false, retryOnMount: false } } });
  client.setQueryData(["graph/repos"], { repos: [] });
  client.setQueryData(["live"], { ...WORK, ...work });
  return client;
}
const viewOver = (client: QueryClient) => createElement(QueryClientProvider, { client }, createElement(LiveView));

function page(projects: LiveProject[], { links = [], work = {} }: { links?: LiveProjects["links"]; work?: Partial<LiveWork> } = {}): string {
  const client = readsOf(work);
  client.setQueryData(["live-projects"], answerOf(projects, links));
  return renderToStaticMarkup(viewOver(client));
}
const cardOf = (html: string, name: string) => new RegExp(`<button [^>]*data-live-project="${name}".*?</button>`, "s").exec(html)![0];
const groupOf = (html: string, key: string) => html.slice(html.indexOf(`data-live-group="${key}"`)).split(/(?=data-live-group=)/)[0]!;

describe("a project's card", () => {
  const html = page([
    project("area/cart", { why: "What the buyer chose", conversation, counts: { now: 1, needs_you: 1, waiting: 2, planned: 3, finished: 1200 } }),
    project("area/pay", { counts: { ...NOTHING, needs_you: 2 } }),
  ]);

  test("says its name, what it is for, its conversation by the app's logo and its name, and its last event", () => {
    const card = cardOf(html, "area/cart");
    expect(card).toContain('data-app-logo="codex"');
    for (const words of ["area/cart", "What the buyer chose", "Cart · last event 3 minutes ago"]) expect(textOf(card)).toContain(words);
    expect(textOf(cardOf(html, "area/pay"))).toContain("No conversation yet");
  });

  test("has a chip of an icon and words for each count, and none for what needs you or waits at 0", () => {
    const chips = (name: string) => [...cardOf(html, name).matchAll(/<span data-status-tone="(\w+)"[^>]*><svg.*?<\/svg>(.*?)<\/span>/gs)].map(([, tone, words]) => `${tone}: ${textOf(words!)}`);
    expect(chips("area/cart")).toEqual(["warn: 1 needs you", "warn: 2 waiting", "ok: 1,200 finished", "neutral: 3 planned"]);
    expect(chips("area/pay")).toEqual(["warn: 2 need you", "ok: 0 finished", "neutral: 0 planned"]);
  });

  test("leaves out a conversation's name that is the project's own, which the app's logo then says", () => {
    const own = project("area/cart", { conversation: { ...conversation, name: "area/cart" }, blocked: [item("I1", "Pick a price", DECISION)] });
    for (const shown of [cardOf(page([own]), "area/cart"), renderToStaticMarkup(createElement(NeedsYou, { projects: [own], now: Date.now() }))]) {
      expect(textOf(shown)).toContain("area/cartLast event 3 minutes ago");
      expect(shown).toMatch(/aria-label="Codex: area\/cart"[^>]*data-app-logo="codex"/);
    }
    expect(html).toMatch(/aria-label="Codex"[^>]*data-app-logo="codex"/);
  });

  test("its chips count what its groups list during a search, and the whole project without one", () => {
    const found = project("area/cart", {
      counts: { now: 4, needs_you: 5, waiting: 6, planned: 3, finished: 9 },
      blocked: [item("I1", "Pick a price", DECISION), item("I2", "Wait for it", { reason: "issue", detail: { issue_id: "I9", title: "Other" } } as const)],
      finished: [{ pull_request_id: "P1", title: "Keep it", merged_at: ago(1), issues: [] }],
    });
    const words = (isSearching: boolean) => chipsOf(found, isSearching).map(({ words }: { words: string }) => words);
    expect(words(true)).toEqual(["1 needs you", "1 waiting", "1 finished", "0 planned"]);
    expect(words(false)).toEqual(["5 need you", "6 waiting", "9 finished", "3 planned"]);
    expect(groupsOf(found, 7).map(({ entries }: { entries: unknown[] }) => entries.length)).toEqual([0, 2, 0, 1]);
    expect(chipsOf(project("area/pay", { counts: found.counts }), true).map(({ words }: { words: string }) => words)).toEqual(["0 finished", "0 planned"]);
  });

  test("the first is the chosen one, told by aria and an arrow, and its work follows it", () => {
    expect(cardOf(html, "area/cart")).toContain('aria-current="true"');
    expect(cardOf(html, "area/cart")).toContain("octicon-chevron-right");
    expect(cardOf(html, "area/pay")).not.toMatch(/aria-current|octicon-chevron-right/);
    expect(html.match(/data-live-work=/g)).toHaveLength(1);
    expect(html).toContain('data-live-work="area/cart"');
  });

  test("areas stand under the project's name and repos under Other repos, and repos alone under the name", () => {
    const headings = (projects: LiveProject[]) => [...page(projects).matchAll(/<h2 data-live-heading[^>]*>(.*?)<\/h2>/g)].map(([, words]) => words);
    expect(headings([project("api", { kind: "repo" }), project("area/cart")])).toEqual(["shop", "Other repos"]);
    expect(headings([project("api", { kind: "repo" })])).toEqual(["shop"]);
  });
});

describe("the search field", () => {
  const withRead = (key: string, error: Error | null) => {
    const client = readsOf();
    client.getQueryCache().build(client, { queryKey: [key] }).setState(error === null ? { data: undefined, status: "pending" } : { data: undefined, status: "error", error });
    return renderToStaticMarkup(viewOver(client));
  };

  test.each([
    ["the projects' read failed", "live-projects", new Error("the search is too long"), "the search is too long"],
    ["the projects' read has not answered", "live-projects", null, "Loading…"],
    ["the page's other read failed", "live", new Error("the record is locked"), "the record is locked"],
  ])("stands over what takes the projects' place when %s, with no count of what needs you", (_, key, error, words) => {
    const html = withRead(key, error);
    expect(html).toMatch(/<input type="search"(?![^>]*disabled)/);
    expect(html.indexOf('type="search"')).toBeLessThan(html.indexOf(words));
    expect(textOf(html)).toContain(words);
    expect(textOf(/<button[^>]*aria-pressed.*?<\/button>/s.exec(html)![0])).toBe("Needs you");
    expect(html).not.toContain("data-live-project");
  });
});

describe("the four groups", () => {
  test("each says so in a sentence when it is empty, and what its rows are by", () => {
    const html = page([project("area/cart")]);
    const words = (key: string) => textOf(groupOf(html, key));
    expect(words("now")).toContain("Now0No work is under way.");
    expect(words("blocked")).toContain("Blocked0Nothing is blocked.");
    expect(words("planned")).toContain("Planned0To do first, then by priorityNothing is planned.");
    expect(words("finished")).toContain("Finished0In the last 7 daysNothing was finished.");
  });

  test("a row has its plain title, its priority and milestone, or when it merged, and opens by a button that is closed at first", () => {
    const html = page([
      project("area/cart", {
        planned: [{ ...item("I1", "✨ Save the cart", PLANNED), priority: "high", milestone: "v1" }],
        finished: [{ pull_request_id: "P1", title: "🐛 fix(cart): keep the coupon", merged_at: ago(120), issues: [] }, { pull_request_id: "P2", title: null, merged_at: ago(121), issues: [] }],
      }),
    ]);
    expect(textOf(groupOf(html, "planned"))).toContain("Save the cartHigh priority · v1");
    expect(textOf(groupOf(html, "finished"))).toContain("Keep the couponMerged 2 hours ago");
    expect(textOf(groupOf(html, "finished"))).toContain("Pull request with no title");
    expect(groupOf(html, "planned")).toMatch(/<button type="button" aria-expanded="false"/);
    expect(html).not.toContain("data-live-context");
  });

  test.each<[string, LiveItem, string, string | null]>([
    ["a task", item("I", "x", { reason: "task", detail: { task_id: "T1", title: "✨ Write it" } } as const), "Task: Write it", "#/tasks/T1"],
    ["a pull request", item("I", "x", { reason: "pull_request", detail: { pull_request_id: "P1", title: "✨ feat: ship it" } } as const), "Pull request: Ship it", "#/pulls/P1"],
    ["a branch", item("I", "x", { reason: "branch", detail: { feature_id: "F", name: "feat/cart" } } as const), "Branch: feat/cart", null],
    ["outcomes", item("I", "x", { reason: "outcomes", detail: { ticked: 1, total: 3 } } as const), "Merged, 1 of 3 outcomes confirmed", null],
    ["no outcomes", item("I", "x", { reason: "outcomes", detail: { ticked: 0, total: 0 } } as const), "Merged, no outcomes listed", null],
    ["a decision", item("I", "x", DECISION), "Waits for your decision", null],
    ["an issue", item("I", "x", { reason: "issue", detail: { issue_id: "I9", title: "🐛 Prices are late" } } as const), "Waits on: Prices are late", "#/issues/I9"],
    ["a review", item("I", "x", { reason: "review", detail: { feature_id: "F", name: "feat/cart" } } as const), "Its review did not pass", null],
  ])("says %s as its reason, with a link to what it names", (_, of, words, href) => {
    const { reason } = entryOfIssue(of);
    expect([reason.words, reason.named?.text].filter(Boolean).join(" ")).toBe(words);
    expect(reason.named?.href ?? null).toBe(href);
  });

  test("a long group draws its first rows, and the next as the reader scrolls, with no button for them", () => {
    const html = page([project("area/cart", { planned: Array.from({ length: 80 }, (_, at) => item(`I${at}`, `Issue ${at}`, PLANNED)) })]);
    expect(html.match(/data-live-item=/g)).toHaveLength(30);
    expect(html).toContain("data-load-more");
    expect(textOf(html)).not.toMatch(/show more/i);
  });
});

describe("what needs the user", () => {
  const projects = [
    project("area/cart", { blocked: [item("I1", "Pick a price", DECISION), item("I2", "Wait for it", { reason: "issue", detail: { issue_id: "I9", title: "Other" } } as const)] }),
    project("area/pay", { blocked: [item("I1", "Pick a price", DECISION)] }),
    project("area/docs"),
  ];

  test("stands under each of its projects, and nothing else does", () => {
    const html = renderToStaticMarkup(createElement(NeedsYou, { projects, now: Date.now() }));
    expect([...html.matchAll(/data-live-needs-you="([^"]+)"/g)].map(([, name]) => name)).toEqual(["area/cart", "area/pay"]);
    expect(textOf(html)).not.toContain("Wait for it");
  });

  test("the button counts an issue of two projects once, and is not pressed at first", () => {
    expect(textOf(page(projects))).toContain("Needs you (1)");
    expect(page(projects)).toContain('aria-pressed="false"');
  });

  test("with none the page says so", () => {
    expect(textOf(renderToStaticMarkup(createElement(NeedsYou, { projects: [project("area/docs")], now: Date.now() })))).toBe("Nothing needs you.");
  });
});

describe("projects that changed together", () => {
  const links = [{ a: "area/cart", b: "area/pay", count: 1 }, { a: "area/cart", b: "area/docs", count: 6 }];

  test("are named in words in the chosen project's work, the most often first", () => {
    expect(textOf(page([project("area/cart"), project("area/pay")], { links }))).toContain("Changed together with area/docs 6 times and area/pay 1 time in 7 days");
    expect(togetherWords(project("area/pay"), { links, days: 7 })).toBe("Changed together with area/cart 1 time in 7 days");
    expect(togetherWords(project("area/other"), { links, days: 7 })).toBeNull();
  });

  test("two links beside the same cards take lanes of their own, and two that only meet at a card share one", () => {
    const lanes = (names: string[]) => Object.fromEntries(lanesOf(names, links).map(({ a, b, lane }: { a: string; b: string; lane: number }) => [`${a} ${b}`, lane]));
    expect(lanes(["area/cart", "area/pay", "area/docs"])).toEqual({ "area/cart area/pay": 0, "area/cart area/docs": 1 });
    expect(lanes(["area/pay", "area/cart", "area/docs"])).toEqual({ "area/cart area/pay": 0, "area/cart area/docs": 0 });
    expect(lanes(["area/cart"])).toEqual({});
  });

  test("a dashed line breaks for its count between two cards, where no tree line runs", () => {
    const cards = ["area/cart", "area/pay", "area/docs"].map((name, at) => ({ name, left: 100, right: 400, top: 30 + at * 112, bottom: 130 + at * 112 }));
    const { tree, together } = linesOf({ sections: [{ headingBottom: 20, cards }], links, chosen: cards[0]!, groups: [{ left: 460, right: 900, top: 30, bottom: 90 }] });
    expect(tree).toHaveLength(4);
    for (const { x, y, paths } of together) {
      expect(paths).toHaveLength(2);
      expect(x).toBeGreaterThan(10);
      expect(x).toBeLessThan(100);
      expect(cards.some(({ top, bottom }) => y >= top && y <= bottom)).toBe(false);
    }
  });
});

describe("lines from the chosen project to its groups", () => {
  const chosen = { left: 100, right: 400, top: 60, bottom: 160 };
  const lines = (...heights: number[]): string[] => linesOf({
    sections: [], links: [], chosen,
    groups: heights.map((y) => ({ left: 460, right: 900, top: y - 20, bottom: y + 60 })),
  }).tree;

  test("shares the stem and each stretch of the trunk across groups above and below", () => {
    expect(lines(140, 70, 150, 50).flatMap((path) => path.split(/(?=M)/))).toEqual([
      "M400 100H422",
      "M422 100Q430 100 430 92V58Q430 50 438 50H460",
      "M430 78Q430 70 438 70H460",
      "M422 100Q430 100 430 108V142Q430 150 438 150H460",
      "M430 132Q430 140 438 140H460",
    ]);
  });

  test("goes straight across to a level group and fits the bends to the groups just above and below", () => {
    expect(lines(108, 100, 94).flatMap((path) => path.split(/(?=M)/))).toEqual([
      "M400 100H460",
      "M427 100Q430 100 430 97V97Q430 94 433 94H460",
      "M426 100Q430 100 430 104V104Q430 108 434 108H460",
    ]);
  });

  test("draws no stem without a group", () => {
    expect(lines()).toEqual([]);
  });
});

describe("what Live shows now", () => {
  test("stands in one fold, closed at first, that says how many conversations are live and tasks are open", () => {
    const live = { ...conversation, session_ids: ["S"], repos: [], launch_folder: null, ended_at: null, live_by: "connection" } as const;
    const html = page([project("area/cart")], { work: { conversations: [{ ...live, session_ids: ["S"], repos: [] }] } });
    const fold = html.slice(html.indexOf('data-tour="live-more"'));
    expect(fold).toMatch(/^[^>]*><details(?![^>]*\bopen\b)[^>]*>/);
    expect(textOf(/<summary.*?<\/summary>/s.exec(fold)![0])).toBe("Conversations and Open Tasks1 conversation live · 0 tasks open");
    for (const words of ["Live Conversations", "Open Tasks", "No task is in progress or in review."]) expect(textOf(fold)).toContain(words);
  });

  test.each([new Error("The record is locked"), null])("projects stay visible when the Live fold fails or is pending (%s)", (error) => {
    const client = readsOf();
    client.setQueryData(["live-projects"], answerOf([project("area/cart")]));
    client.getQueryCache().find({ queryKey: ["live"] })!.setState({ data: undefined, status: error ? "error" : "pending", error });
    const html = renderToStaticMarkup(viewOver(client));
    expect(html).toContain('data-live-project="area/cart"');
    expect(html).toMatch(/data-live-heading=""[^>]*>Projects<\/h2>/);
    expect(textOf(html)).toContain(error?.message ?? "Loading…");
  });

  test.each([new Error("Projects could not be read"), null])("the Live fold stays visible when projects fail or are pending (%s)", (error) => {
    const client = readsOf();
    client.getQueryCache().build(client, { queryKey: ["live-projects"] }).setState({ status: error ? "error" : "pending", error });
    const html = renderToStaticMarkup(viewOver(client));
    expect(html).toContain('data-tour="live-more"');
    expect(textOf(html)).toContain(error?.message ?? "Loading…");
  });

  test("the freeze stands above the projects", () => {
    const html = page([project("area/cart")], { work: { frozen: { reason: "release day", at: ago(10) } } });
    expect(html.indexOf("data-frozen")).toBeGreaterThan(-1);
    expect(html.indexOf("data-frozen")).toBeLessThan(html.indexOf("data-live-project"));
  });
});

describe("a title and a goal", () => {
  test.each([
    ["✨ feat(dashboard): read by project", "Read by project"],
    ["♻️ refactor!: split it", "Split it"],
    ["🐛 npm install fails", "npm install fails"],
    ["Cart: keep the coupon", "Cart: keep the coupon"],
    ["3 tests fail", "3 tests fail"],
    ["✨", "✨"],
  ])("%s reads %s", (title, plain) => {
    expect(plainTitle(title)).toBe(plain);
  });

  test("the goal is the body up to its required outcomes, without a heading that only says Goal", () => {
    expect(goalOf("## Goal\n\nSell more.\n\n## Required outcomes\n\n- [ ] One")).toBe("Sell more.");
    expect(goalOf("## Problem\n\nSlow.")).toBe("## Problem\n\nSlow.");
    expect(goalOf("## Required outcomes\n\n- [ ] One")).toBe("");
    expect(goalOf("")).toBe("");
  });
});

describe("a refresh with changed data", () => {
  type El = { textContent: string | null; isConnected: boolean; dataset: Record<string, string>; focus(): void; blur(): void; click(): void; closest(selector: string): El | null; querySelector(selector: string): El | null; getAttribute(name: string): string | null };
  const dom = globalThis as unknown as { document: { activeElement: El | null; body: El & { appendChild(el: El): void }; createElement(tag: string): El }; window: { location: { hash: string } }; IS_REACT_ACT_ENVIRONMENT?: boolean };
  const planned = (...ids: string[]) => ids.map((id) => item(id, `Issue ${id}`, PLANNED));
  const cart = (extra: Partial<LiveProject>) => project("area/cart", extra);

  /** Mounts the page over `projects` and hands `use` what presses an item, answers the read again and reads the page. */
  async function mounted(projects: LiveProject[], use: (page: { find: (selector: string) => El | null; press: (selector: string) => Promise<void>; refresh: (projects: LiveProject[]) => Promise<void>; fail: (read: string) => Promise<void> }) => Promise<void>, hash = "#/live"): Promise<void> {
    openPageWindow({ url: `http://127.0.0.1/${hash}`, width: 1400, height: 1000 });
    const client = readsOf();
    for (const id of ["I1", "I2"]) client.setQueryData([`issues/${id}`], { issue: { body: "Sell more." }, comments: [] });
    const { createRoot } = await import("react-dom/client");
    dom.IS_REACT_ACT_ENVIRONMENT = true;
    const host = dom.document.createElement("div");
    dom.document.body.appendChild(host);
    const root = createRoot(host as never);
    const answer = (next: LiveProject[]) => act(async () => (client.setQueryData(["live-projects"], answerOf(next)), await Bun.sleep(1)));
    const fail = (read: string) => act(async () => (client.getQueryCache().find({ queryKey: [read] })!.setState({ status: "error", error: new Error("the record is locked") }), await Bun.sleep(1)));
    const find = (selector: string) => host.querySelector(selector);
    try {
      client.setQueryData(["live-projects"], answerOf(projects));
      await act(async () => root.render(viewOver(client)));
      await use({ find, press: (selector) => act(async () => (find(selector)!.click(), await Bun.sleep(1))), refresh: answer, fail });
    } finally {
      await act(async () => root.unmount());
      client.clear();
      await closePageWindow();
    }
  }
  const buttonOf = (id: string) => `[data-live-item="${id}"] button`;
  const focused = () => dom.document.activeElement;
  const focusedItem = () => focused()?.closest("[data-live-item]")?.dataset["liveItem"] ?? null;

  test("an open item stays open and focused under one added above it, and in the group it moves to", () =>
    mounted([cart({ planned: planned("I1", "I2") })], async ({ find, press, refresh }) => {
      await press(buttonOf("I2"));
      await refresh([cart({ planned: planned("I0", "I1", "I2") })]);
      expect(find('[data-live-group="planned"] [data-live-item="I2"] [data-live-context]')).not.toBeNull();
      expect(focusedItem()).toBe("I2");
      await refresh([cart({ planned: planned("I0", "I1"), blocked: [item("I2", "Issue I2", DECISION)] })]);
      expect(find('[data-live-group="blocked"] [data-live-item="I2"] [data-live-context]')).not.toBeNull();
      expect(focusedItem()).toBe("I2");
    }));

  test("an open item that is gone leaves the focus to its group's card, and with its project gone to the project now chosen", () =>
    mounted([cart({ planned: planned("I1", "I2") }), project("area/pay")], async ({ press, refresh }) => {
      await press(buttonOf("I2"));
      await refresh([cart({ planned: planned("I1") }), project("area/pay")]);
      expect(focused()?.dataset["liveGroup"]).toBe("planned");
      await press(buttonOf("I1"));
      await refresh([project("area/pay")]);
      expect(focused()?.dataset["liveProject"]).toBe("area/pay");
    }));

  test("the focus the reader took off the page stays off it", () =>
    mounted([cart({ planned: planned("I1", "I2") })], async ({ press, refresh }) => {
      await press(buttonOf("I2"));
      await act(async () => focused()!.blur());
      await refresh([cart({ planned: planned("I1") })]);
      expect(focused()).toBe(dom.document.body);
    }));

  test("the focused item of a long group stays drawn when those added above it pass the rows drawn at first", () =>
    mounted([cart({ planned: planned(...Array.from({ length: 40 }, (_, at) => `I${at}`)) })], async ({ find, refresh }) => {
      await act(async () => find(buttonOf("I29"))!.focus());
      await refresh([cart({ planned: planned("N1", "N2", ...Array.from({ length: 40 }, (_, at) => `I${at}`)) })]);
      expect(focusedItem()).toBe("I29");
    }));

  test("the project on view stays when another takes the first place, until the address names one", () =>
    mounted([cart({ planned: planned("I1") }), project("area/pay")], async ({ find, press, refresh }) => {
      await press(buttonOf("I1"));
      await refresh([project("area/pay"), cart({ planned: planned("I1") })]);
      expect(find("[data-live-work]")!.dataset["liveWork"]).toBe("area/cart");
      expect(find('[data-live-item="I1"] [data-live-context]')).not.toBeNull();
      await press('[data-live-project="area/pay"]');
      expect(find("[data-live-work]")!.dataset["liveWork"]).toBe("area/pay");
    }));

  test.each(["live", "live-projects"])("a refresh of %s that fails keeps the last answer, the open item and the focus, and says so above the projects until one answers", (read) =>
    mounted([cart({ planned: planned("I1", "I2") })], async ({ find, press, refresh, fail }) => {
      const words = () => find("[data-refresh-failed]")?.textContent ?? "";
      await press(buttonOf("I2"));
      const open = find('[data-live-item="I2"] [data-live-context]')!;
      expect(words()).toBe("");
      await fail(read);
      expect(words()).toBe("The last refresh failed, so what is shown may be old: the record is locked");
      expect(find("[data-refresh-failed] ~ div [data-live-project]")).not.toBeNull();
      expect(open.isConnected).toBe(true);
      expect(focusedItem()).toBe("I2");
      if (read === "live") return;
      await refresh([cart({ planned: planned("I0", "I1", "I2") })]);
      expect(words()).toBe("");
      expect(open.isConnected).toBe(true);
    }));

  test("an open item whose own refresh fails keeps its text and says so", () =>
    mounted([cart({ planned: planned("I1") })], async ({ find, press, fail }) => {
      await press(buttonOf("I1"));
      await fail("issues/I1");
      const text = find("[data-live-context]")!.textContent!;
      for (const words of ["The last refresh failed, so what is shown may be old: the record is locked", "Sell more."]) expect(text).toContain(words);
    }));

  test("under Needs you, the focus of an item that is gone goes to its project's card", () =>
    mounted([cart({ blocked: [item("I1", "Pick a price", DECISION), item("I2", "Pick a name", DECISION)] })], async ({ press, refresh }) => {
      await press(buttonOf("I2"));
      await refresh([cart({ blocked: [item("I1", "Pick a price", DECISION)] })]);
      expect(focused()?.dataset["liveNeedsYou"]).toBe("area/cart");
    }, "#/live?needs=you"));
});
