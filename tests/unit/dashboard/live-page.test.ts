// The Live page: each conversation's card, and that of each agent in its own session, with its host in words and its runs, a silent run told apart in words,
// the tasks in progress, the freeze, the empty state, and no control that changes anything.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { LiveConversation, LiveRun, LiveSession, LiveTask, LiveWork } from "../../../src/dashboard/answers/index.ts";
import { textOf } from "./html-text.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const WEB = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web");
const { FrozenNotice, Live } = await import(path.join(WEB, "views", "live", "Live.tsx"));
const { LiveView } = await import(path.join(WEB, "views", "live", "LiveView.tsx"));
const { hostWords, runState } = await import(path.join(WEB, "views", "live", "runState.ts"));

const MINUTE = 60_000;
const ago = (minutes: number) => new Date(Date.now() - minutes * MINUTE - 5_000).toISOString();
const ahead = () => new Date(Date.now() + 30 * MINUTE).toISOString();

const NOT_LIVE = { live: false, live_by: null } as const;
const conversation = (id: string, host: string, extra: Partial<LiveConversation> = {}): LiveConversation => ({ id, host, session_ids: [id], address: null, name: null, told_by: "name", billed_as: "subscription", api: null, repos: [], launch_folder: null, started_at: ago(180), ended_at: null, last_event_at: ago(1), live: true, live_by: "connection", ...extra });
const session = (id: string, host: string, extra: Partial<LiveSession> = {}): LiveSession => {
  const { session_ids: _, ...signs } = conversation(id, host);
  return { ...signs, role: "worker", ran_on: null, ...extra };
};
const run = (id: string, session_id: string | null, extra: Partial<LiveRun> = {}): LiveRun => ({
  id, session_id, role: "worker", host: "codex", model: "gpt-x", requested_model: null, effort: "high", task_id: `T${id}`, task_title: `Task ${id}`,
  issue_id: "I1", issue_title: "The issue", started_at: ago(67), stalled: false, stalled_at: ahead(), last_event_at: ago(3), author_session: null, maker: "OpenAI", billed_as: "subscription", api: null, ran_another_model: false, ...extra,
});
const task = (extra: Partial<LiveTask> = {}): LiveTask => ({
  id: "T1", title: "Task 1", state: "in_progress", issue_id: "I1", issue_title: "The issue", pull_request: null, repo: null,
  run_id: "1", run_role: "worker", run_host: "codex", run_ran_on: { maker: "OpenAI", billed_as: "subscription", api: null }, run_session: null, run_outcome: null, run_ended_at: null, ...extra,
});
const work = (extra: Partial<LiveWork> = {}): LiveWork => ({ project: "shop", frozen: null, tasks_in_no_pull_request: 1, conversations: [], sessions: [], runs: [], tasks: [], last_run_at: null, ...extra });
/** The open tasks' rows, which stand last on the page. */
const taskRows = (page: string): string[] => page.split(/(?=<li data-hover-highlight-row)/).slice(1);
const render = (shown: LiveWork): string => renderToStaticMarkup(createElement(Live, { work: shown, inWorkspace: false }));

describe("the Live page", () => {
  const html = render(work({
    conversations: [conversation("A", "claude-code", { name: "Dashboard", address: "dashboard" }), conversation("B", "codex", { repos: ["api"] })],
    runs: [run("1", "A", { host: "claude-code", maker: "Anthropic", billed_as: "api", api: "OpenRouter API" }), run("2", "B", { role: "reviewer", stalled: true, stalled_at: null, last_event_at: ago(42) }), run("3", null)],
    tasks: [task(), task({ id: "T2", title: "Task 2", state: "in_review", run_id: "2", run_role: "reviewer" }), task({ id: "T4", title: "Task 4", run_id: "4", run_outcome: "stopped", run_ended_at: ago(5) })],
  }));
  const text = textOf(html);

  const cardIn = (shown: Partial<LiveWork>) => /data-live-card.*?<\/p>/s.exec(render(work(shown)))![0];
  const card = (extra: Partial<LiveConversation>, host = "claude-code") => cardIn({ conversations: [conversation("A", host, extra)] });
  const heading = (extra: Partial<LiveConversation>, host?: string) => textOf(/<h3.*?<\/h3>/s.exec(card(extra, host))![0]);

  test("says where each planner's session works and never its role, as every card is a planner's", () => {
    const lines = [...html.matchAll(/<p class="text-xs text-fg-muted">(.*?)<\/p>/gs)].map(([, line]) => textOf(line!));
    expect(lines[0]).toStartWith("No repo · started ");
    expect(lines[1]).toStartWith("api · started ");
    expect(text).not.toContain("Planner");
  });

  test("a session of another role has its model's maker's logo and its role in words, with its app's bare logo before its name", () => {
    const worker = cardIn({ sessions: [session("A", "codex", { name: "Dashboard", ran_on: { maker: "Google", billed_as: "subscription", api: null } })] });
    expect(worker).toMatch(/<span role="img" aria-label="Google" title="Google" data-maker-logo="Google" class="[^"]*size-10[^"]*">.*<h3[^>]*><span role="img" aria-label="Codex" title="Codex"[^>]*><svg.*<\/svg><\/span>Dashboard<\/h3>/s);
    expect(textOf(worker)).toContain("Worker · No repo · started ");
  });

  test("heads each planner's card with its app's logo on the chip and its name, and no app or model in words", () => {
    expect([...html.matchAll(/<h3.*?<\/h3>/gs)].map(([found]) => textOf(found))).toEqual(["Dashboard", "Codex", "No session recorded"]);
    expect(card({ name: "Dashboard" })).toMatch(/<span role="img" aria-label="Claude Code" title="Claude Code" data-app-logo="claude-code" class="[^"]*size-10[^"]*"><svg.*<h3[^>]*>Dashboard<\/h3>/s);
    expect(card({ name: "Dashboard" })).not.toContain("lucide-cpu");
  });

  test("the logo stands beside both rows of the heading: the name, then the details", () => {
    expect(card({ name: "Dashboard" })).toMatch(/<header class="[^"]*\bflex items-center\b[^"]*"><span role="img"[^>]*><svg[^>]*><path[^>]*><\/path><\/svg><\/span><div class="[^"]*"><div class="[^"]*"><h3[^>]*>Dashboard<\/h3><p class="text-xs/s);
  });

  test("a planner's card is marked only when its session is billed by the API", () => {
    const billed = card({ name: "Dashboard", billed_as: "api", api: "Custom endpoint" });
    expect(billed).toContain('<span role="img" aria-label="Claude Code, billed by the API" title="Claude Code, billed by the API"');
    expect(billed).toContain("data-api-mark");
    expect(textOf(billed)).toContain("No repo · Custom endpoint · started ");
    expect(card({ name: "Dashboard" })).not.toMatch(/data-api-mark|billed by the API|data-local-mark|local model/);
  });

  test("a planner's session on a local model shows the small computer on a solid border, and Local before when it started", () => {
    const local = card({ name: "Dashboard", billed_as: "local" });
    expect(local).toContain('<span role="img" aria-label="Claude Code, local model" title="Claude Code, local model"');
    expect(local).toContain("data-local-mark");
    expect(local).not.toMatch(/data-api-mark|border-transparent/);
    expect(textOf(local)).toContain("No repo · Local · started ");
  });

  test("a run on a local model shows the small computer and says Local after its model and effort", () => {
    const local = render(work({ runs: [run("1", null, { model: "gpt-oss:20b", billed_as: "local" })] }));
    expect(local).toContain('aria-label="OpenAI, local model"');
    expect(local).toContain("data-local-mark");
    expect(textOf(local)).toContain("gpt-oss:20b · high effort · Local");
  });

  test("names a session with no name by its short name, and one with neither by its app", () => {
    expect(heading({ address: "codex-3" }, "codex")).toBe("Codex 3");
    expect(heading({ address: "code-graph" })).toBe("Code Graph");
    expect(heading({})).toBe("Claude Code");
    expect(card({})).not.toContain("role=\"img\"");
  });

  test("tells sessions of one name on one app apart by the address, else by when each started, and on two apps by the logo alone", () => {
    const planner = { name: "Planner", address: "planner-2" };
    expect(heading({ ...planner, told_by: "app" }, "codex")).toBe("Planner");
    for (const told_by of ["address", "app_and_address"] as const) expect(heading({ ...planner, told_by })).toBe("Planner (planner-2)");
    const unaddressed = [180, 240].map((minutes) => heading({ name: "Planner", told_by: "address", started_at: ago(minutes) }));
    for (const words of unaddressed) expect(words).toMatch(/^Planner \(started .*\d\d?:\d\d.*\)$/);
    expect(new Set(unaddressed).size).toBe(2);
    const inOneMinute = (told_by: LiveConversation["told_by"]) => ["05", "40"].map((second) => heading({ name: "Planner", told_by, started_at: `2026-12-20T10:00:${second}.000Z` }));
    for (const told_by of ["second", "app_and_second"] as const) {
      const [first, second] = inOneMinute(told_by);
      expect(first).toMatch(/:00:05\b/);
      expect(second).toMatch(/:00:40\b/);
    }
    expect(new Set(inOneMinute("address")).size).toBe(1);
  });

  test("a planner's card shows its logo, then its words, then its status at the right end, under the words on a narrow page", () => {
    const shown = render(work({ conversations: [conversation("A", "codex", { name: "Dashboard", live_by: "recent_event" })] }));
    const header = /<header.*?<\/header>/s.exec(shown.slice(shown.indexOf("data-live-card")))![0];
    const places = ["data-app-logo", ">Dashboard</h3>", "last event", "data-live-by"].map((part) => header.indexOf(part));
    expect(places).not.toContain(-1);
    expect(places).toEqual(places.toSorted((a, b) => a - b));
    expect(header).toContain("flex-col gap-x-3 gap-y-1 sm:flex-row");
  });

  test("an agent's row starts with the small logo in a column as wide as the planner's, then its words, then its status above the time", () => {
    const row = html.slice(html.indexOf('data-live-run="1"'), html.indexOf('data-live-run="2"'));
    expect(row).toMatch(/^[^>]*><span class="flex w-10 justify-center"><span [^>]*data-maker-logo="Anthropic" class="[^"]*size-5/);
    const places = ["data-maker-logo", ">Worker<", "high effort", 'title="Issue"', "data-status-tone", "running for"].map((part) => row.indexOf(part));
    expect(places).not.toContain(-1);
    expect(places).toEqual(places.toSorted((a, b) => a - b));
    expect(row).toContain("sm:flex-col sm:items-end");
  });

  test("marks a session whose name reads as the user", () => {
    expect(heading({ name: "You" })).toBe("bro “You”");
  });

  test("each run has its model's maker's logo, its role, model, effort, the API that billed it, linked task, its issue and hours and minutes", () => {
    for (const words of ["Worker", "Reviewer", "gpt-x · high effort · OpenRouter API", "The issue", "running for 1 hour 7 minutes"]) expect(text).toContain(words);
    for (const [id, label, isMarked] of [["1", "Anthropic, billed by the API", true], ["2", "OpenAI", false]] as const) {
      const row = html.slice(html.indexOf(`data-live-run="${id}"`));
      const title = row.slice(0, row.indexOf("gpt-x"));
      expect(title).toContain(`<span role="img" aria-label="${label}" title="${label}"`);
      expect(title.includes("data-api-mark")).toBe(isMarked);
      expect(title).not.toContain("data-app-logo");
      expect(textOf(title)).not.toMatch(/API|OpenAI|Anthropic/);
    }
    expect(html).toContain('href="#/tasks/T1"');
    expect(html.slice(0, html.indexOf("data-row-title"))).toContain('href="#/issues/I1"');
  });

  test("a review of a whole branch says how many tasks it covers and links to their first issue while they are in no pull request", () => {
    const review = { ...run("9", null, { role: "reviewer", task_id: null, task_title: null, issue_id: null, issue_title: null }), delivery: { pull_request: null, issues: [{ id: "I7", title: "The goal" }], tasks: 3 } };
    const shown = render(work({ runs: [review] }));
    expect(textOf(shown)).toContain("review covering 3 tasks for The goal · Not in a pull request yet");
    expect(shown).toContain('href="#/issues/I7"');
    expect(textOf(shown)).not.toContain("no task");
  });

  test("tells a silent run apart in words, and only a running one has the running highlight", () => {
    expect(text).toContain("No event for 42 min");
    const row = (id: string) => new RegExp(`<div data-live-run="${id}"[^>]*>`).exec(html)![0];
    expect(row("1")).toContain('data-hover-highlight-tone="run"');
    expect(row("2")).toContain('data-run-state="no_event"');
    expect(row("2")).not.toContain("data-hover-highlight-tone");
  });

  test("lists a run whose session is not in the record under No session recorded", () => {
    expect(html.indexOf('data-live-run="3"')).toBeGreaterThan(html.indexOf("No session recorded"));
  });

  /** A row's text as a screen reader has it, each named icon read before its words. */
  const saidIn = (row: string) => textOf(row.replace(/<svg[^>]*aria-label="([^"]+)"[^>]*>/g, "$1: "));

  test("each task's row has its state, its issue, and its latest run's maker's logo, role and state", () => {
    const [running, silent, stopped] = taskRows(html);
    expect(running).toMatch(/data-task-state="in_progress" role="img" aria-label="In progress" title="In progress"/);
    expect(silent).toMatch(/role="img" aria-label="In review" title="In review"/);
    for (const [row, title, run] of [[running, "Task 1", "WorkerRunning"], [silent, "Task 2", "ReviewerNo event for 42 min"], [stopped, "Task 4", "WorkerStopped"]] as const) {
      const words = saidIn(row!);
      expect(words).toContain(title);
      expect(words).toContain("Issue: The issue");
      expect(words).toContain(`Latest run: ${run}`);
      expect(words).not.toContain("Codex");
    }
    expect(silent).toMatch(/<span role="img" aria-label="OpenAI" title="OpenAI".*Reviewer/s);
  });

  test("a task's row opens the task, links its issue, and leaves out what this read does not give", () => {
    const row = taskRows(html)[0]!;
    expect(row).toMatch(/^<li [^>]*tabindex="0"/);
    expect(row).toMatch(/data-row-title.*href="#\/tasks\/T1".*data-row-facts.*href="#\/issues\/I1"/s);
    expect(row).not.toMatch(/data-row-side|data-row-figure/);
  });

  test("a task's row names its repo in a workspace, and says when no run worked on it yet", () => {
    const [placed, unplaced] = taskRows(render(work({ tasks: [task({ repo: "api" }), task({ id: "T2", run_id: null, run_role: null })] })));
    expect(saidIn(placed!)).toContain("Repo: api");
    expect(textOf(unplaced!)).toContain("No run yet");
    expect(saidIn(unplaced!)).not.toMatch(/Repo:|Latest run:/);
  });

  test("a planner's own run and a task it ran last show its app's logo on the chip and its session's name, or Planner with no session", () => {
    const own = { address: "dashboard", host: "codex", name: "Dashboard", started_at: ago(180), told_by: "name", billed_as: "subscription", api: null } as const;
    const planner = { role: "planner", host: "codex" };
    const shown = (session: typeof own | null) => render(work({ runs: [run("1", null, { ...planner, author_session: session })], tasks: [task({ run_id: "9", run_role: "planner", run_session: session })] }));
    for (const [session, name] of [[own, "Dashboard"], [null, "Planner"]] as const) {
      const markup = shown(session);
      const chipThenName = (between: string) => new RegExp(`<span role="img" aria-label="Codex" title="Codex" data-app-logo="codex" class="[^"]*size-5[^"]*"><svg[^>]*><path[^>]*></path></svg></span>${between}<span class="[^"]*">${name}</span>`);
      expect(markup.slice(0, markup.indexOf("data-row-title"))).toMatch(chipThenName('</span><span class="min-w-0"><span class="[^"]*">'));
      expect(taskRows(markup)[0]!).toMatch(chipThenName(""));
      expect(markup).not.toContain("lucide-cpu");
    }
  });

  test("each task's row gives its pull request by number and state in words, or says it is in none yet", () => {
    const bound = { id: "P1", number: 7, title: null, state: "merged", url: "https://github.com/o/r/pull/7", draft: false, merged: true, opened_at: ago(60), merged_at: ago(5) };
    const [inOne, inNone] = taskRows(render(work({ tasks: [task({ pull_request: bound }), task({ id: "T2", title: "Task 2" })] })));
    expect(textOf(inOne!, "|")).toMatch(/#7\|+merged\|/);
    expect(inOne).toContain('href="#/pulls/P1"');
    expect(textOf(inNone!)).toContain("Not in a pull request yet");
  });

  test("the tile counts the tasks not in a pull request yet, leads to them on Tasks, and nothing names a feature branch", () => {
    expect(text).toContain("1Tasks Not in a Pull Request Yet");
    expect(html).toContain('href="#/tasks?delivery=none"');
    expect(html).not.toMatch(/feature/i);
  });

  test("the tasks tile and the tasks list share the name Open Tasks and the count of tasks in progress and in review", () => {
    expect(text).toContain("3Open Tasks");
    expect(text.split("Open Tasks")).toHaveLength(3);
    expect(text).not.toContain("Tasks in Progress");
    expect(taskRows(html)).toHaveLength(3);
  });

  test("has no control", () => {
    expect(html).not.toMatch(/<(form|input|select|textarea|button)\b/);
  });

  test("a frozen project shows the word and its reason", () => {
    const frozen = renderToStaticMarkup(createElement(FrozenNotice, { frozen: { reason: "release day", at: ago(10) } }));
    expect(textOf(frozen)).toContain("Frozen");
    expect(textOf(frozen)).toContain("release day");
    expect(renderToStaticMarkup(createElement(FrozenNotice, { frozen: null }))).toBe("");
  });

  test("with nothing live it says so, with the time of the last recorded run", () => {
    const idle = render(work({ last_run_at: ago(120) }));
    expect(textOf(idle)).toContain("Nothing is running now.");
    expect(textOf(idle)).toContain("Last recorded run: 2 hours ago");
    expect(textOf(render(work()))).toContain("No run is recorded yet.");
  });
});

describe("the Live page's conversations", () => {
  const html = render(work({
    conversations: [conversation("A", "claude-code"), conversation("B", "antigravity", { ...NOT_LIVE, last_event_at: ago(15 * 24 * 60) }), conversation("C", "codex", { ...NOT_LIVE, last_event_at: ago(24 * 60) })],
    runs: [run("1", "A", { host: "claude-code" })],
  }));
  const text = textOf(html);
  const silentAt = html.indexOf("data-live-silent");

  test("the tile counts only the live conversations", () => {
    expect(text).toContain("1Live Conversations");
  });

  test("a live conversation is listed above, and the others in a collapsed section named with their count", () => {
    expect(html.indexOf(">Claude Code</h3>")).toBeLessThan(silentAt);
    expect(html.indexOf(">Antigravity</h3>")).toBeGreaterThan(silentAt);
    expect(html.indexOf(">Codex</h3>")).toBeGreaterThan(silentAt);
    expect(text).toContain("Not live (2)");
    expect(html.slice(silentAt)).toMatch(/<details(?![^>]*\bopen\b)[^>]*>/);
  });

  test("each live conversation's card says in words which signal made it live, and one not live says neither", () => {
    const cards = render(work({ conversations: [conversation("A", "claude-code"), conversation("B", "codex", { live_by: "recent_event" }), conversation("C", "antigravity", NOT_LIVE)] }));
    const card = (name: string) => textOf(cards.slice(cards.indexOf(name)).split("data-live-card")[0]!);
    expect(card(">Claude Code</h3>")).toContain("Connected");
    expect(card(">Claude Code</h3>")).not.toContain("Recent event");
    expect(card(">Codex</h3>")).toContain("Recent event");
    expect(card(">Codex</h3>")).not.toContain("Connected");
    expect(card(">Antigravity</h3>")).not.toMatch(/Connected|Recent event/);
  });

  /** A session's line on the page as the browser draws it, in a project whose workspace has `workspaceRepos`, none for a project of one repo. */
  const note = (workspaceRepos: string[], extra: Partial<LiveConversation>, own?: Partial<LiveSession>): string => {
    const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, enabled: false } } });
    client.setQueryData(["graph/repos"], { repos: workspaceRepos });
    client.setQueryData(["live-projects"], { days: 7, projects: [], links: [] });
    client.setQueryData(["live"], work(own ? { sessions: [session("A", "codex", own)] } : { conversations: [conversation("A", "codex", extra)] }));
    return textOf(renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(LiveView))));
  };

  test("in a workspace, shows where a session was launched before its repos", () => {
    const line = (extra: Partial<LiveConversation>) => note(["api", "shop"], extra);
    expect(note(["api", "shop"], {}, { role: "reviewer", launch_folder: "." })).toContain("Reviewer · Whole workspace · started");
    expect(line({ launch_folder: "." })).toContain("Whole workspace · started");
    expect(line({ launch_folder: ".", repos: ["api", "shop"] })).toContain("Whole workspace · api, shop · started");
    expect(line({ launch_folder: "shop/web" })).toContain("Folder shop/web · started");
    expect(line({ launch_folder: "shop/web", repos: ["shop"] })).toContain("Folder shop/web · shop · started");
  });

  test("in a project of one repo, names a folder below the root and says nothing for the root", () => {
    expect(note([], { launch_folder: "." })).toMatch(/Codexstarted .*Connected/);
    expect(note([], {}, { launch_folder: "." })).toContain("Worker · started");
    expect(note([], { launch_folder: "src/web" })).toContain("Folder src/web · started");
  });

  test("a session whose folder is not in the record reads as before in both", () => {
    for (const repos of [[], ["api", "shop"]]) expect(note(repos, {})).toContain("No repo · started");
    expect(note(["api", "shop"], { repos: ["api"] })).toContain("api · started");
  });

  test("a session with no recent event keeps the time of its last event", () => {
    expect(textOf(html.slice(silentAt))).toContain("last event 15 days ago");
  });

  test("with every conversation live there is no such section, and with none live the page says so", () => {
    expect(render(work({ conversations: [conversation("A", "codex")] }))).not.toContain("data-live-silent");
    const none = textOf(render(work({ conversations: [conversation("B", "codex", NOT_LIVE)] })));
    expect(none).toContain("0Live Conversations");
    expect(none).toContain("No conversation is live.");
    expect(none).toContain("Not live (1)");
  });
});

test("a conversation a clear carried on is one card with the runs of all its sessions, and has ended only when it says so", () => {
  const cleared = conversation("C", "codex", { name: "Dashboard", session_ids: ["new", "old"] });
  const shown = (extra: Partial<LiveConversation>) => render(work({ conversations: [{ ...cleared, ...extra }], runs: [run("1", "old"), run("2", "new")] }));
  const html = shown({});
  expect(html.match(/data-live-card/g)).toHaveLength(1);
  expect(html.match(/data-live-run="/g)).toHaveLength(2);
  expect(textOf(html)).not.toMatch(/No session recorded|Ended/);
  expect(textOf(shown({ ended_at: ago(1) }))).toContain("Ended");
});

describe("the agents in a session of their own", () => {
  const HEADING = "Workers and Reviewers in Their Own Session";

  test("have a group of their own under the conversations, live ones first, and neither the tile nor the conversations count them", () => {
    const html = render(work({ conversations: [conversation("A", "claude-code")], sessions: [session("W", "codex", { ...NOT_LIVE, name: "Silent" }), session("R", "codex", { role: "reviewer", name: "Busy" })], runs: [run("1", "R")] }));
    const group = html.slice(html.indexOf(HEADING));
    expect(html.indexOf(">Claude Code</h3>")).toBeLessThan(html.indexOf(HEADING));
    expect(group.indexOf("Busy</h3>")).toBeLessThan(group.indexOf("Silent</h3>"));
    expect(group.indexOf("Busy</h3>")).toBeGreaterThan(-1);
    expect(textOf(group)).toContain("Reviewer · No repo · started");
    expect(group).toContain('data-live-run="1"');
    expect(textOf(html)).toContain("1Live Conversations");
    expect(textOf(html)).not.toMatch(/No session recorded|Not live/);
  });

  test("have no heading while there is none, and are work in progress when there is no conversation", () => {
    expect(render(work({ conversations: [conversation("A", "codex")] }))).not.toContain(HEADING);
    const alone = textOf(render(work({ sessions: [session("W", "codex")] })));
    expect(alone).toContain(HEADING);
    expect(alone).toContain("0Live Conversations");
    expect(alone).not.toContain("Nothing is running now.");
  });
});

describe("a run's state", () => {
  test("turns to no event at the time the stale rule holds it, though the page read nothing new", () => {
    const now = Date.now();
    const held = run("1", "A", { stalled_at: new Date(now).toISOString(), last_event_at: new Date(now - 30 * MINUTE).toISOString() });
    expect(runState(held, now - 1).words).toBe("Running");
    expect(runState(held, now).words).toBe("No event for 30 min");
  });

  test("a host is named in words, and one the record lacks says so", () => {
    expect([hostWords("claude-code"), hostWords("antigravity"), hostWords(null)]).toEqual(["Claude Code", "Antigravity", "Host not recorded"]);
  });
});
