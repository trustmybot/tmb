// The Live page's projects as the page draws its two reads: the cards and their chips, the chosen project's four groups with each
// reason in words, what needs the user, the words and the lines for projects that changed together, and the fold over what Live shows now.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { LiveItem, LiveProject, LiveProjects, LiveWork } from "../../../src/dashboard/answers/index.ts";
import { textOf } from "./html-text.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const LIVE = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "views", "live");
const { LiveView } = await import(path.join(LIVE, "LiveView.tsx"));
const { NeedsYou } = await import(path.join(LIVE, "NeedsYou.tsx"));
const { entryOfIssue, goalOf, plainTitle, togetherWords } = await import(path.join(LIVE, "projectWords.ts"));
const { lanesOf, linesOf } = await import(path.join(LIVE, "projectLines.ts"));

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000 - 5_000).toISOString();
const conversation = { id: "C", host: "codex", address: "cart", name: "Cart", told_by: "name", billed_as: "subscription", api: null, started_at: ago(90), live: true, last_event_at: ago(3) } as const;
const NOTHING = { now: 0, needs_you: 0, waiting: 0, planned: 0, finished: 0 };
const project = (name: string, extra: Partial<LiveProject> = {}): LiveProject => ({ name, why: null, kind: "area", conversation: null, counts: NOTHING, now: [], blocked: [], planned: [], finished: [], ...extra });
const item = <R extends object>(id: string, title: string, why: R) => ({ issue_id: id, title, priority: null, milestone: null, ...why });
const PLANNED = { reason: null, detail: null } as const;
const DECISION = { reason: "decision", detail: null } as const;

const WORK: LiveWork = { project: "shop", frozen: null, tasks_in_no_pull_request: 0, conversations: [], sessions: [], runs: [], tasks: [], last_run_at: null };

function page(projects: LiveProject[], { links = [], work = {} }: { links?: LiveProjects["links"]; work?: Partial<LiveWork> } = {}): string {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, enabled: false } } });
  client.setQueryData(["graph/repos"], { repos: [] });
  client.setQueryData(["live"], { ...WORK, ...work });
  client.setQueryData(["live-projects"], { days: 7, projects, links } satisfies LiveProjects);
  return renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(LiveView)));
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

describe("the four groups", () => {
  test("each says so in a sentence when it is empty, and what its rows are by", () => {
    const html = page([project("area/cart")]);
    const words = (key: string) => textOf(groupOf(html, key));
    expect(words("now")).toContain("Now0No work is under way.");
    expect(words("blocked")).toContain("Blocked0Nothing is blocked.");
    expect(words("planned")).toContain("Planned0By priorityNothing is planned.");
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

describe("what Live shows now", () => {
  test("stands in one fold, closed at first, that says how many conversations are live and tasks are open", () => {
    const live = { ...conversation, session_ids: ["S"], repos: [], launch_folder: null, ended_at: null, live_by: "connection" } as const;
    const html = page([project("area/cart")], { work: { conversations: [{ ...live, session_ids: ["S"], repos: [] }] } });
    const fold = html.slice(html.indexOf('data-tour="live-more"'));
    expect(fold).toMatch(/^[^>]*><details(?![^>]*\bopen\b)[^>]*>/);
    expect(textOf(/<summary.*?<\/summary>/s.exec(fold)![0])).toBe("Conversations and Open Tasks1 conversation live · 0 tasks open");
    for (const words of ["Live Conversations", "Open Tasks", "No task is in progress or in review."]) expect(textOf(fold)).toContain(words);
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
