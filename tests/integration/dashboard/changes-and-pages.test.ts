// The dashboard, run as `tmb dashboard` over a prepared record: the user's changes through the
// engine's operations and the refusals that guard them, then every page rendered against the
// running server. The pages run after the changes in one file because they show what the
// changes wrote, such as the issue's new title.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SEED } from "./record.ts";
import { WEB, api, type ApiFailure, base, type GraphRead, ids, onceBuilt, post, projectDir, realFetch, startServer, stopServer, token } from "./server.ts";
import { closePageWindow, openPageWindow } from "../../lib/page-window.ts";
import { takeMessages } from "../../lib/record.ts";
import { openProjectStore } from "../../../src/engine/workspace/project.ts";
import type { FileResult } from "../../../src/dashboard/answers/index.ts";
import type { IssueDetail, TaskDetail } from "../../../src/dashboard/web/api/index.ts";

setDefaultTimeout(30_000);

beforeAll(startServer, 60_000);
afterAll(stopServer);

describe("the user's changes", () => {
  test("refuses a request to another host name", async () => {
    const res = await realFetch(new URL("api/issues", base), { headers: { host: "evil.example:80" } });
    expect(res.status).toBe(403);
    expect(((await res.json()) as ApiFailure).error).toBe("forbidden_host");
  });

  test("refuses a change without the token, or not sent as JSON", async () => {
    const before = await api<IssueDetail>(`issues/${ids.issueId}`);
    expect((await post(`issues/${ids.issueId}/comment`, { body: "no token" })).status).toBe(403);
    expect((await post(`issues/${ids.issueId}/comment`, { body: "bad token" }, { "x-tmb-token": "0".repeat(64) })).status).toBe(403);
    const plain = await realFetch(new URL(`api/issues/${ids.issueId}/comment`, base), {
      method: "POST",
      headers: { "content-type": "text/plain", "x-tmb-token": await token() },
      body: JSON.stringify({ body: "plain" }),
    });
    expect(plain.status).toBe(415);
    expect((await api<IssueDetail>(`issues/${ids.issueId}`)).comments).toHaveLength(before.comments.length);
  });

  test("refuses a change from another origin with a wrong or missing token, writes nothing, and gives that origin no leave to read the token", async () => {
    const origin = { origin: "https://evil.example" };
    const before = await api<IssueDetail>(`issues/${ids.issueId}`);
    const comment = `issues/${ids.issueId}/comment`;
    const wrong = await post(comment, { body: "from another origin" }, { ...origin, "x-tmb-token": "0".repeat(64) });
    expect([wrong.status, ((await wrong.json()) as ApiFailure).error]).toEqual([403, "forbidden"]);
    expect((await post(comment, { body: "from another origin" }, origin)).status).toBe(403);
    // The one content type a page of another origin may send with no preflight.
    expect((await post(comment, { body: "from another origin" }, { ...origin, "content-type": "text/plain" })).status).toBe(403);
    expect((await post(`issues/${ids.issueId}/edit`, { title: "From another origin", updated_at: before.issue.updated_at }, { ...origin, "x-tmb-token": "0".repeat(64) })).status).toBe(403);
    expect(await api<IssueDetail>(`issues/${ids.issueId}`)).toEqual(before);

    const asked = { ...origin, "access-control-request-method": "POST", "access-control-request-headers": "content-type,x-tmb-token" };
    const answers = await Promise.all([
      realFetch(new URL("api/token", base), { headers: origin }),
      realFetch(new URL("api/token", base), { method: "OPTIONS", headers: asked }),
      realFetch(new URL(`api/${comment}`, base), { method: "OPTIONS", headers: asked }),
    ]);
    for (const answer of answers) expect([...answer.headers.keys()].filter((name) => name.startsWith("access-control-"))).toEqual([]);
  });

  test("records a note and a decision as the user", async () => {
    const t = await token();
    expect((await post(`issues/${ids.issueId}/comment`, { body: "A note from the page." }, { "x-tmb-token": t })).status).toBe(200);
    expect((await post(`issues/${ids.issueId}/comment`, { body: "Ship it behind a flag.", kind: "decision" }, { "x-tmb-token": t })).status).toBe(200);
    const detail = await api<IssueDetail>(`issues/${ids.issueId}`);
    const [note, decision] = detail.comments.slice(-2);
    expect(note).toMatchObject({ kind: "note", body: "A note from the page.", author: "human" });
    expect(decision).toMatchObject({ kind: "decision", author: "human" });
    expect<unknown>(detail.decision_in_force).toBe(decision!.id);
  });

  test("an invalid change is refused by the engine's own rule", async () => {
    const res = await post(`issues/${ids.issueId}/comment`, { body: "x", kind: "verdict" }, { "x-tmb-token": await token() });
    expect(res.status).toBe(400);
    expect(((await res.json()) as ApiFailure).error).toBe("invalid_input");
  });

  test("edits an issue, and refuses an edit made from a stale page", async () => {
    const t = await token();
    const { issue } = await api<IssueDetail>(`issues/${ids.issueId}`);
    const edit = await post(`issues/${ids.issueId}/edit`, { title: "Add a dark mode switch", updated_at: issue.updated_at }, { "x-tmb-token": t });
    expect(edit.status).toBe(200);
    const stale = await post(`issues/${ids.issueId}/edit`, { title: "Stale title", updated_at: issue.updated_at }, { "x-tmb-token": t });
    expect(stale.status).toBe(409);
    expect(((await stale.json()) as ApiFailure).error).toBe("stale");
    expect((await api<IssueDetail>(`issues/${ids.issueId}`)).issue.title).toBe("Add a dark mode switch");
  });

  test("closes and reopens an issue", async () => {
    const t = await token();
    const read = async () => (await api<IssueDetail>(`issues/${ids.closedIssueId}`)).issue;
    expect((await post(`issues/${ids.closedIssueId}/reopen`, { updated_at: (await read()).updated_at }, { "x-tmb-token": t })).status).toBe(200);
    expect((await read()).state).toBe("open");
    expect((await post(`issues/${ids.closedIssueId}/close`, { updated_at: (await read()).updated_at }, { "x-tmb-token": t })).status).toBe(200);
    expect((await read()).state).toBe("closed");
    expect((await post("issues/missing/close", { updated_at: "x" }, { "x-tmb-token": t })).status).toBe(404);
    // A change to the issue itself must say which version the page read.
    expect((await post(`issues/${ids.closedIssueId}/reopen`, {}, { "x-tmb-token": t })).status).toBe(400);
  });

  test("offers no change to a task: tasks run between the planner and its agents", async () => {
    const t = await token();
    const before = (await api<TaskDetail>(`tasks/${ids.taskId}`)).task;
    for (const change of ["close", "drop", "abandon", "start", "pr", "edit"]) {
      expect((await post(`tasks/${ids.taskId}/${change}`, { reason: "from the page" }, { "x-tmb-token": t })).status).not.toBe(200);
    }
    expect((await api<TaskDetail>(`tasks/${ids.taskId}`)).task).toMatchObject({ state: before.state, title: before.title });
  });
});

describe("every page shows its data", () => {
  // The root tsconfig has no DOM types, so the few DOM pieces used here are typed by hand.
  type Node = { textContent: string | null; appendChild(child: Node): void };
  const dom = () => globalThis as unknown as { document: { body: Node; createElement(tag: string): Node; title: string }; window: { location: { hash: string } } };
  let root: Node;
  // Kept so teardown can stop them before happy-dom goes: a React update or a query still live
  // after the DOM is unregistered throws "window is not defined" (trustmybot/tmb#377).
  let reactRoot: { unmount(): void } | undefined;
  let client: { cancelQueries(): Promise<void>; clear(): void } | undefined;
  let act: (callback: () => void | Promise<void>) => Promise<void>;

  /** Tears the page down in the order that leaves no work behind: React, then queries, then the DOM. */
  async function stopPages(): Promise<void> {
    if (reactRoot) {
      const unmounting = reactRoot;
      reactRoot = undefined;
      const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
      env.IS_REACT_ACT_ENVIRONMENT = true;
      try {
        await act(() => unmounting.unmount());
      } finally {
        env.IS_REACT_ACT_ENVIRONMENT = false;
      }
    }
    if (client) {
      await client.cancelQueries();
      client.clear();
      client = undefined;
    }
    await closePageWindow();
  }

  beforeAll(async () => {
    openPageWindow({ url: base });
    // A non-literal path keeps the pages, which the dashboard's own tsconfig checks, out of the root typecheck.
    const app = path.join(WEB, "App.tsx");
    const [{ App }, { createRoot }, { QueryClient, QueryClientProvider }, react] = await Promise.all([
      import(app),
      import("react-dom/client"),
      import("@tanstack/react-query"),
      import("react"),
    ]);
    act = react.act;
    root = dom().document.createElement("div");
    dom().document.body.appendChild(root);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    client = queryClient;
    const page = createRoot(root);
    reactRoot = page;
    page.render(react.createElement(QueryClientProvider, { client: queryClient }, react.createElement(App)));
  });

  // Runs before the file's stopServer, so happy-dom is never unregistered under a live page,
  // even when a test fails before the teardown test below.
  afterAll(stopPages);

  async function show(hash: string, ...texts: string[]): Promise<void> {
    dom().window.location.hash = hash;
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      const text = root.textContent ?? "";
      if (texts.every((t) => text.includes(t))) return;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    const missing = texts.filter((t) => !(root.textContent ?? "").includes(t));
    throw new Error(`${hash} never showed ${JSON.stringify(missing)}; it shows: ${(root.textContent ?? "").slice(0, 1500)}`);
  }

  test("overview", async () => {
    await show("#/overview", "Open Issues", "Tasks Not in a Pull Request Yet", "Add a dark mode switch", "Recent Agent Runs", SEED.taskTitle);
  });

  test("issues, open and closed", async () => {
    await show("#/issues", "Add a dark mode switch", SEED.milestone);
    await show("#/issues?state=closed", SEED.closedIssueTitle);
  });

  test("one issue: body, notes, the newest decision, and tasks", async () => {
    await show(`#/issues/${ids.issueId}`, "Add a dark mode switch", "dark mode", SEED.note, SEED.oldDecision, "Earlier decision", "Newest decision", SEED.taskTitle, "0 of 1 done");
    expect(root.textContent).not.toContain(SEED.featureName);
  });

  test("one mirrored issue: the remote's author, address and opened time, and its comment's", async () => {
    await show(`#/issues/${ids.mirroredIssueId}`, SEED.mirroredTitle, `opened on Mar 1, 2025 by ${SEED.mirroredAuthor}`, "mirrored from", "o/r#7", "tmb's syncer");
    await show(`#/issues/${ids.mirroredIssueId}`, SEED.comment, SEED.commentAuthor, "Mirrored comment", "Mar 1, 2025");
    expect(root.textContent).not.toContain("undefined");
  });

  test("tasks", async () => {
    await show("#/tasks", SEED.taskTitle, SEED.branch, "Not in a pull request yet");
    expect(root.textContent).not.toContain(SEED.featureName);
  });

  test("one task: spec, and the runs and gates of its worker run and its check commands with their output, without the review that did not cover it", async () => {
    await show(`#/tasks/${ids.taskId}`, "ThemeToggle", SEED.checkCommand, SEED.checkOutput, SEED.failedCommand, SEED.failedOutput, "Runs & Gates", "Work 1", "stopped", "Not in a pull request yet");
    for (const gone of [SEED.featureName, SEED.branch, "review covering"]) expect(root.textContent).not.toContain(gone);
  });

  test("one task whose spec is stored as a JSON object: the API sends an object and the page shows labelled fields", async () => {
    const spec = { intent: "Give the toggle an **aria-label**.", files: ["src/header.tsx"], criteria: ["The toggle has a label"], checks: ["bun test header"] };
    const opened = openProjectStore(projectDir(), { create: false });
    if (!opened.ok) throw opened.error;
    let taskId: string;
    try {
      // On the closed issue, so the open issue's task count stays as seeded. The record stores the spec as text.
      taskId = opened.store.appendTask({ kind: "agent", role: "planner", host: "claude-code" }, { issueId: ids.closedIssueId, title: "Label the theme toggle", spec: JSON.stringify(spec), kind: "code" });
    } finally {
      opened.store.close();
    }
    expect((await api<TaskDetail>(`tasks/${taskId}`)).task.spec).toEqual(spec);
    await show(`#/tasks/${taskId}`, "Label the theme toggle", "Intent", "aria-label", "Files", "src/header.tsx", "Criteria", "The toggle has a label", "Checks", "bun test header");
    const page = (root as unknown as { innerHTML: string }).innerHTML;
    expect(page).not.toContain("{&quot;");
    expect(page).not.toContain('{"intent"');
  });

  test("one task whose spec is plain text: the API sends the text and the page renders it as Markdown", async () => {
    expect((await api<TaskDetail>(`tasks/${ids.taskId}`)).task.spec).toBe(SEED.taskSpec);
    await show(`#/tasks/${ids.taskId}`, SEED.taskTitle, "ThemeToggle");
    expect((root as unknown as { innerHTML: string }).innerHTML).toMatch(/<code[^>]*>ThemeToggle<\/code>/);
  });

  describe("the task page's Spec section", () => {
    // Imported by a computed path: the tests' tsconfig has no JSX setting for a .tsx import.
    const render = async (spec: unknown) => {
      const { SpecSection } = await import(path.join(WEB, "views", "tasks", "sections.tsx"));
      return renderToStaticMarkup(createElement(SpecSection, { body: spec }));
    };

    test("shows intent, files, criteria and checks as labelled fields, not as JSON", async () => {
      const html = await render({ intent: "Add a **toggle**", files: ["src/a.ts"], criteria: ["It toggles", "It persists"], checks: ["bun test"], extra: "kept" });
      for (const label of ["Intent", "Files", "Criteria", "Checks", "Other", "extra", "kept"]) expect(html).toContain(label);
      expect(html).toContain("<strong>toggle</strong>");
      expect(html).toContain("<code");
      expect(html).toContain("<ol");
      expect(html).toContain("It persists");
      expect(html).not.toContain("{");
      expect(html).not.toContain("&quot;");
    });

    test("keeps the blank state for a missing or empty spec, and Markdown for a string", async () => {
      for (const spec of [undefined, null, {}, "  "]) expect(await render(spec)).toContain("No spec written.");
      expect(await render("Do **this**")).toContain("<strong>this</strong>");
    });
  });

  test("runs, checks and gate decisions", async () => {
    await show("#/runs", "Runs", "Conversations", "Days", "Gate Decisions", "Agent run", "Check", SEED.taskTitle, SEED.workerModel, "max turns");
    await show("#/runs?list=gates", SEED.guardReason);
  });

  test.each(["#/audit", "#/audit?kind=waiver&sort=what&order=asc", "#/audit/1"])("%s, an address of the page that is gone, shows Overview", async (hash) => {
    await show("#/issues", SEED.milestone);
    await show(hash, "Open Issues", "Tasks Not in a Pull Request Yet", "Recent Agent Runs");
    expect(root.textContent).not.toContain("Audit");
    expect(dom().document.title).toStartWith("Overview");
  });

  test("code: the areas, folders, then a file's functions, then one function", async () => {
    // Built first: query-core polls only when it was first loaded with a window, which another file of the
    // run may have done without. graph-builds.test.ts shows the page wait for a build, in its own process.
    await onceBuilt(() => realFetch(new URL("api/graph/tree?path=.", base)));
    await show("#/code", "Code Graph", "No areas yet", "From the graph of main");
    await show("#/code/files", "3 functions", "From the graph of main", "Files per Language", "Treemap");
    // The tests' types have no DOM library, so the queries used here are typed by hand.
    type Found = { getAttribute(name: string): string | null; textContent: string | null; querySelectorAll(selector: string): ArrayLike<Found>; };
    const page = root as unknown as { querySelectorAll(selector: string): ArrayLike<Found>; querySelector(selector: string): Found | null };
    const cells = (selector: string) => Array.from(page.querySelector(selector)?.querySelectorAll("td") ?? [], (td) => td.textContent);
    const current = () => page.querySelector('[role="tree"] [aria-current="true"] > div')?.textContent;
    // The folder page: the folder tree on the left with the top folder current, the folder's
    // contents listed with their files, functions, language and area, and no graph canvas.
    expect(current()).toBe("project");
    expect(page.querySelector('nav[aria-label="Path"]')?.textContent).toBe("project");
    expect(cells('tr[data-path="src"]')).toEqual(["src", "1", "3", "—", "—"]);
    expect(Array.from(page.querySelectorAll('[aria-label="Folder contents"] th'), (th) => th.textContent)).toEqual(["Name", "Files", "Functions", "Language", "Area"]);
    expect(page.querySelector('[role="img"][aria-label^="The parts of"]')).toBeNull();
    const languages = Array.from(page.querySelectorAll("[data-language]"), (row) => `${row.getAttribute("data-language")}: ${row.textContent}`);
    expect(languages).toEqual(["TypeScript: TypeScript1", "no language: no language1"]);
    expect(page.querySelectorAll('[aria-label="Files per language"] [role="progressbar"]').length).toBe(2);
    // The counts are the whole repo's: a folder below the top does not show them.
    await show("#/code/files?dir=src", "theme.ts");
    expect(page.querySelector("[data-language]")).toBeNull();
    expect(cells('tr[data-path="src/theme.ts"]')).toEqual(["theme.ts", "—", "3", "typescript", "—"]);
    expect(current()).toBe("src");
    // The file page: the files around it, then one row per named function, its callbacks folded in.
    await show("#/code?file=src/theme.ts", "Code Graph", "Direct dependents", "Used by", "Functions and types", "toggleTheme", "pick", "+1 callback", "3 functions in this file");
    expect(root.textContent).not.toContain("callback of `map`");
    const theme = await api<GraphRead<FileResult>>("graph/file?path=src/theme.ts");
    const pick = theme.symbols.find((s) => s.qualifiedName === "pick")!;
    await show(`#/code?fn=${pick.id}`, "Callers", "toggleTheme", "lines 5–7");
  });

  test("code: the Databases part says when the project has no SQL table", async () => {
    await show("#/code/databases", "Databases", "No SQL tables in this project");
  });

  test("messages: one line while sessions sent none, and an address of a thread the record lacks is not found", async () => {
    await show("#/messages", "No messages yet");
    expect(dom().document.title).toStartWith("Messages");
    expect((await realFetch(new URL("api/messages/01M00000000000000000000000", base))).status).toBe(404);
  });

  // Last in the file's order: the pages are done once it runs.
  test("tearing the pages down leaves no update to run after the DOM is gone", async () => {
    const errors: unknown[] = [];
    const record = (error: unknown) => errors.push(error);
    process.on("uncaughtException", record);
    process.on("unhandledRejection", record);
    try {
      await stopPages();
      expect(GlobalRegistrator.isRegistered).toBe(false);
      // Let timers, React's scheduler and the microtask queue run as they would after the file ends.
      for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 20));
    } finally {
      process.off("uncaughtException", record);
      process.off("unhandledRejection", record);
    }
    expect(errors).toEqual([]);
  });
});

// After the pages, which show a record with no messages.
describe("the user's notice", () => {
  test("sends the user's notice to every planner session, one opened later too, and ends it; each refusal says why", async () => {
    const opened = openProjectStore(projectDir(), { create: false });
    if (!opened.ok) throw opened.error;
    const { store } = opened;
    try {
      const planner = (hostSessionId: string) => store.openSession({ host: "claude-code", hostSessionId, role: "planner" });
      const first = planner("broadcast-1");
      const t = { "x-tmb-token": await token() };
      const failed = async (res: Response) => [res.status, ((await res.json()) as ApiFailure).error];
      const text = { text: "Stop starting tasks" };
      expect(await failed(await post("broadcasts", text))).toEqual([403, "forbidden"]);
      expect(await failed(await post("broadcasts", text, { origin: "https://evil.example", "x-tmb-token": "0".repeat(64) }))).toEqual([403, "forbidden"]);
      expect(await failed(await realFetch(new URL("api/broadcasts", base), { method: "POST", headers: { ...t, host: "evil.example:80", "content-type": "application/json" }, body: JSON.stringify(text) }))).toEqual([403, "forbidden_host"]);
      for (const body of [{}, { text: " " }, { text: 7 }, { text: "x".repeat(4_001) }]) expect(await failed(await post("broadcasts", body, t))).toEqual([400, "invalid_input"]);
      expect(store.messages.activeNotices()).toEqual([]);

      const sent = await post("broadcasts", text, t);
      expect(sent.status).toBe(200);
      const { id, ...rest } = (await sent.json()) as { id: string; state: string };
      expect(rest).toEqual({ state: "active" });
      expect(store.messages.get(id)).toMatchObject({ fromSession: null, createdBy: { kind: "human" } });
      for (const session of [first, planner("broadcast-2")]) expect(takeMessages(store, session)).toContain(`Notice ${id} from the user: "Stop starting tasks"`);
      expect(await api<object>(`messages/${id}`)).toMatchObject({ thread: { sender: { is_user: true }, state: "active" } });

      expect(await failed(await post(`broadcasts/${id}/end`, {}))).toEqual([403, "forbidden"]);
      const end = await post(`broadcasts/${id}/end`, {}, t);
      expect([end.status, await end.json()]).toEqual([200, { id, state: "lifted" }]);
      expect(await failed(await post(`broadcasts/${id}/end`, {}, t))).toEqual([409, "refused"]);
      expect(await failed(await post("broadcasts/missing/end", {}, t))).toEqual([404, "not_found"]);
      expect(takeMessages(store, first)).toContain(`The user ended notice ${id}`);

      const { id: old } = (await (await post("broadcasts", { text: "Hold merges" }, t)).json()) as { id: string };
      for (const [body, answer] of [
        [{ text: " ", replaces: old }, [400, "invalid_input"]],
        [{ text: "x".repeat(4_001), replaces: old }, [400, "invalid_input"]],
        [{ text: "Merge again", replaces: 7 }, [400, "invalid_input"]],
        [{ text: "Merge again", replaces: id }, [409, "refused"]],
        [{ text: "Merge again", replaces: "missing" }, [404, "not_found"]],
      ] as const) expect(await failed(await post("broadcasts", body, t))).toEqual([...answer]);
      expect(store.messages.activeNotices().map((notice) => notice.id)).toEqual([old]);
      const replaced = (await (await post("broadcasts", { text: "Merge again", replaces: old }, t)).json()) as { id: string };
      expect(store.messages.activeNotices().map((notice) => notice.id)).toEqual([replaced.id]);
      expect(await api<object>("messages")).toMatchObject({ from_user: [{ id: replaced.id, state: "active" }, { id: old, state: "lifted" }, { id, state: "lifted" }] });
      expect(await api<object>("broadcasts")).toEqual({ text_max: 4_000 });
    } finally {
      store.close();
    }
  });
});
