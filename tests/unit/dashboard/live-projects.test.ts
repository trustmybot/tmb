// The Live page's projects: what a project is, the one group of each open issue by the order of the rules, the finished work and
// the links it makes, the conversation of each project, the search, and a read that costs the same however many issues there are.
import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import type { LiveProject } from "../../../src/dashboard/answers/index.ts";
import { FINISHED_DAYS, NEEDS_HUMAN_LABEL, RecordQueries } from "../../../src/dashboard/record/index.ts";
import { foldSearch } from "../../../src/dashboard/record/live-projects.ts";
import type { Actor, Store } from "../../../src/engine/index.ts";
import { openRecord, type TestRecord } from "../../lib/record.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const PLANNER: Actor = { kind: "agent", role: "planner", host: "codex" };
const SYNCER: Actor = { kind: "tmb", source: "syncer" };
const REMOTE = "github.com/o/r";
const DAY = 86_400_000;
const TIP = "c".repeat(40);
const [CART, PAY, DOCS] = ["area/cart", "area/pay", "area/docs"];

let record: TestRecord;
let store: Store;
let db: Database;
let clock: number;
let made: number;

const queriesOf = (of: Database) => new RecordQueries(of, () => () => TIP, () => clock);
const read = (ask: { search?: string; repo?: string } = {}) => queriesOf(db).projects.liveProjects("/work/shop", ask);
const projectOf = (name: string, ask?: Parameters<typeof read>[0]): LiveProject => read(ask).projects.find((project) => project.name === name)!;
const ago = (ms: number) => new Date(clock - ms).toISOString();

type IssueFields = { labels?: string[]; repo?: string | null; body?: string; [field: string]: unknown };
function issue(title: string, { labels = [CART!], repo = null, body = "", ...fields }: IssueFields = {}): string {
  made += 1;
  return store.mirror.createMirrored(SYNCER, "issue", { title, body, labels: JSON.stringify(labels), repo_id: store.registerRepo(HUMAN, repo), state: "open", remote: REMOTE, remote_id: `I${made}`, remote_url: `https://${REMOTE}/issues/${made}`, ...fields });
}
function pullRequest(title: string, fields: Record<string, unknown> = {}): string {
  made += 1;
  return store.mirror.createMirrored(SYNCER, "pull_request", { url: `https://${REMOTE}/pull/${made}`, title, repo_id: store.registerRepo(HUMAN, null), state: "open", remote: REMOTE, remote_id: `P${made}`, link_source: "tmb", ...fields });
}
const merged = (title: string, labels: string[], fields: Record<string, unknown> = {}) => pullRequest(title, { state: "merged", labels: JSON.stringify(labels), remote_merged_at: ago(DAY), ...fields });
const branch = (name: string) => store.createFeature(PLANNER, { name, baseBranch: "main", baseCommit: "base" });
const task = (issueId: string, title: string, fields: { state?: string; featureId?: string; actor?: Actor } = {}) =>
  store.appendTask(fields.actor ?? PLANNER, { issueId, title, state: fields.state ?? "in_progress", ...(fields.featureId === undefined ? {} : { featureId: fields.featureId }) });
function conversation(name: string | null, hostSessionId: string): { actor: Actor; id: string } {
  const session = store.openSession({ host: "codex", hostSessionId, role: "planner" });
  const actor = { kind: "agent", role: "planner", host: "codex", session } as const;
  if (name !== null) store.sessions.setHostName(actor, session, name);
  return { actor, id: store.getSession(session)!.conversationId! };
}

beforeEach(() => {
  record = openRecord({ labels: { groups: { area: { labels: { [CART!]: "What the buyer chose", [PAY!]: "Taking money" } } } } });
  ({ store } = record);
  db = new Database(record.path, { readonly: true });
  clock = Date.now();
  made = 0;
});
afterEach(() => {
  db.close();
  record.close();
});

describe("what a project is", () => {
  test("every area label of the list is one, with its description, and an issue in two areas is in both", () => {
    const both = issue("In two", { labels: [CART!, PAY!] });
    const { projects, days, links } = read();
    expect({ days, links }).toEqual({ days: FINISHED_DAYS, links: [] });
    expect(projects.map(({ name, kind, why, planned }) => [name, kind, why, planned.map((item) => item.issue_id)])).toEqual([
      [CART, "area", "What the buyer chose", [both]],
      [PAY, "area", "Taking money", [both]],
    ]);
  });

  test("an area with nothing is still listed, and one that only an issue names has no description", () => {
    issue("Elsewhere", { labels: [DOCS!] });
    expect(read().projects.map(({ name, why, counts }) => [name, why, counts.planned])).toEqual([
      [CART, "What the buyer chose", 0],
      [DOCS, null, 1],
      [PAY, "Taking money", 0],
    ]);
  });

  test("with no area label, an issue and a merged pull request are in the project's own name in one repo, and in their repo's in a workspace", () => {
    issue("Of the folder", { labels: [] });
    issue("Of the repo", { labels: ["theme/other"], repo: "tools/lint" });
    merged("Of the repo too", [], { repo_id: store.registerRepo(HUMAN, "tools/lint") });
    const repos = read().projects.filter(({ kind }) => kind === "repo");
    expect(repos.map(({ name, why, counts }) => [name, why, counts.planned, counts.finished])).toEqual([["shop", null, 1, 0], ["tools/lint", null, 1, 1]]);
  });

  test("a repo with no open issue and nothing finished of late is left out, as are closed issues and those gone from their remote", () => {
    issue("Closed", { labels: [], state: "closed" });
    issue("Gone", { labels: [], remote_gone_at: ago(DAY) });
    expect(read().projects.map(({ name }) => name)).toEqual([CART!, PAY!]);
  });

  test("the chosen repo keeps its own issues and pull requests", () => {
    store.registerRepo(HUMAN, "tools/lint");
    issue("Here", { repo: "tools/lint" });
    issue("There");
    merged("There too", [CART!]);
    expect(projectOf(CART!, { repo: "tools/lint" })).toMatchObject({ counts: { planned: 1, finished: 0 }, planned: [{ title: "Here" }] });
  });
});

describe("the group of an issue, by the first rule that fits", () => {
  const groupOf = (id: string) => {
    const { now, blocked, planned } = projectOf(CART!);
    const held = Object.entries({ now, blocked, planned }).flatMap(([group, items]) => items.filter((item) => item.issue_id === id).map(({ reason, detail }) => ({ group, reason, detail })));
    expect(held).toHaveLength(1);
    return held[0]!;
  };

  test("each rule stands before the next, as what an earlier one rests on is taken away", () => {
    const blocker = issue("The blocker", { labels: [DOCS!] });
    const id = issue("The work", { labels: [CART!, NEEDS_HUMAN_LABEL] });
    store.linkIssues(id, "blocked_by", blocker, HUMAN);
    const featureId = branch("feat/work");
    task(id, "Older", { featureId });
    const newest = task(id, "Newest", { featureId, state: "in_review" });
    store.appendReview(PLANNER, { featureId, commitSha: TIP, verdict: "fail", findings: [] });
    const opened = pullRequest("The pull request", { feature_id: featureId });

    expect(groupOf(id)).toEqual({ group: "blocked", reason: "decision", detail: null });
    store.updateIssue(HUMAN, id, { labels: [CART!] });
    expect(groupOf(id)).toEqual({ group: "blocked", reason: "issue", detail: { issue_id: blocker, title: "The blocker" } });
    store.updateIssue(HUMAN, blocker, { state: "closed" });
    expect(groupOf(id)).toEqual({ group: "now", reason: "task", detail: { task_id: newest, title: "Newest" } });
    for (const { id: each } of store.listTasks()) store.updateTask(PLANNER, each, { state: "done", commitSha: TIP, move: { cause: "folded", causeRef: null } });
    expect(groupOf(id)).toEqual({ group: "blocked", reason: "review", detail: { feature_id: featureId, name: "feat/work" } });
    store.appendReview(PLANNER, { featureId, commitSha: TIP, verdict: "pass", findings: [] });
    expect(groupOf(id)).toEqual({ group: "now", reason: "pull_request", detail: { pull_request_id: opened, title: "The pull request" } });
    store.mirror.updateMirrored(SYNCER, "pull_request", opened, { state: "closed" });
    expect(groupOf(id)).toEqual({ group: "now", reason: "branch", detail: { feature_id: featureId, name: "feat/work" } });
  });

  test("a removed link to a blocker blocks nothing, and an issue with no work is planned", () => {
    const blocker = issue("The blocker", { labels: [DOCS!] });
    const id = issue("The work");
    store.linkIssues(id, "blocked_by", blocker, HUMAN);
    store.unlinkIssues(id, "blocked_by", blocker, HUMAN);
    expect(groupOf(id)).toEqual({ group: "planned", reason: null, detail: null });
  });

  test("an issue whose work merged stays under way with its outcomes counted, a struck out one in neither number", () => {
    const body = "## Required outcomes\n\n- [x] One\n- [X] Two\n- [ ] Three\n- [x] ~~Dropped~~\n\n## Notes\n\n- [x] Not an outcome";
    const featureId = branch("feat/merged");
    const id = issue("The work", { body });
    const done = task(id, "Done", { featureId });
    store.updateTask(PLANNER, done, { state: "done", commitSha: TIP, move: { cause: "folded", causeRef: null } });
    task(id, "Given up", { state: "abandoned", featureId });
    store.updateFeature(PLANNER, featureId, { state: "merged" });
    expect(groupOf(id)).toEqual({ group: "now", reason: "outcomes", detail: { ticked: 2, total: 3 } });
    task(id, "Left over", { state: "failed" });
    expect(groupOf(id).group).toBe("planned");
  });

  test("the counts tell what needs the user from what waits for something else", () => {
    issue("A decision", { labels: [CART!, NEEDS_HUMAN_LABEL] });
    const blocker = issue("The blocker");
    for (const title of ["One", "Two"]) store.linkIssues(issue(title), "blocked_by", blocker, HUMAN);
    expect(projectOf(CART!).counts).toEqual({ now: 0, needs_you: 1, waiting: 2, planned: 1, finished: 0 });
  });
});

test("planned is by todo, then priority with an unlisted one before none, then the oldest", () => {
  const at = (days: number) => ({ remote_created_at: ago(days * DAY) });
  issue("none", at(9));
  issue("low", { priority: "low", ...at(8) });
  issue("other", { priority: "Someday", ...at(8) });
  issue("high, newer", { priority: "high", ...at(1) });
  issue("high, older", { priority: "high", ...at(2) });
  issue("urgent", { priority: "urgent", ...at(1) });
  issue("medium", { priority: "medium", ...at(7) });
  issue("todo, low", { priority: "low", status: "todo", ...at(1) });
  expect(projectOf(CART!).planned.map(({ title }) => title)).toEqual(["todo, low", "urgent", "high, older", "high, newer", "medium", "low", "other", "none"]);
});

describe("finished work", () => {
  test("holds what merged within the days, the edge included, newest first", () => {
    const edge = FINISHED_DAYS * DAY;
    merged("On the edge", [CART!], { remote_merged_at: ago(edge) });
    merged("Past the edge", [CART!], { remote_merged_at: ago(edge + 1) });
    const newest = merged("Newest", [CART!], { remote_merged_at: ago(1000) });
    pullRequest("Closed", { state: "closed", labels: JSON.stringify([CART!]), remote_closed_at: ago(1000) });
    const { finished, counts } = projectOf(CART!);
    expect(finished.map(({ title }) => title)).toEqual(["Newest", "On the edge"]);
    expect(finished[0]).toEqual({ pull_request_id: newest, title: "Newest", merged_at: ago(1000), issues: [] });
    expect(counts.finished).toBe(2);
  });

  test("a pull request without an area takes those of the issues it serves, and one with its own keeps to it", () => {
    const featureId = branch("feat/served");
    const served = issue("Served", { labels: [CART!], state: "closed" });
    const alsoServed = issue("Also served", { labels: [PAY!], state: "closed" });
    task(served, "One", { featureId, state: "done" });
    task(alsoServed, "Two", { featureId, state: "done" });
    merged("By its issues", [], { feature_id: featureId });
    merged("By itself", [PAY!], { closes: JSON.stringify([1]), closes_read: 1 });
    expect(projectOf(CART!).finished).toMatchObject([{ title: "By its issues", issues: [{ id: served, title: "Served" }, { id: alsoServed, title: "Also served" }] }]);
    expect(projectOf(PAY!).finished.map(({ title }) => title).sort()).toEqual(["By its issues", "By itself"]);
  });

  test("links join each pair of areas once, with how many pull requests are in both", () => {
    merged("One", [CART!, PAY!]);
    merged("Two", [PAY!, CART!, DOCS!]);
    merged("Alone", [CART!]);
    merged("Too old", [CART!, PAY!], { remote_merged_at: ago(30 * DAY) });
    expect(read().links).toEqual([{ a: CART!, b: DOCS!, count: 1 }, { a: CART!, b: PAY!, count: 2 }, { a: DOCS!, b: PAY!, count: 1 }]);
  });
});

describe("a project's conversation", () => {
  test("is the one of its name, before the one that made its newest task", () => {
    const named = conversation(CART!, "named");
    const other = conversation("Somebody", "other");
    task(issue("Work"), "Task", { actor: other.actor });
    expect(projectOf(CART!).conversation).toMatchObject({ id: named.id, name: CART!, host: "codex", live: true });
  });

  test("with none of its name, is the one that made the newest task on its issues, and null for no task", () => {
    const [first, last] = [conversation("First", "first"), conversation("Last", "last")];
    const id = issue("Work");
    task(id, "Older", { actor: first.actor });
    Bun.sleepSync(2);
    task(issue("More work", { state: "closed" }), "Newer", { actor: last.actor });
    expect(projectOf(CART!).conversation).toMatchObject({ id: last.id, name: "Last" });
    expect(projectOf(PAY!).conversation).toBeNull();
  });

  test("is live as the Live read says, with the same last event", () => {
    conversation(CART!, "named");
    const agrees = () => {
      const [listed] = queriesOf(db).attention.liveWork("shop").conversations;
      const { live, last_event_at } = projectOf(CART!).conversation!;
      expect({ live, last_event_at }).toEqual({ live: listed!.live, last_event_at: listed!.last_event_at });
      return live;
    };
    expect(agrees()).toBe(true);
    clock += DAY;
    expect(agrees()).toBe(false);
  });

  test("one whose sessions all ended is not live", () => {
    conversation(CART!, "named");
    store.endSession("codex", "named");
    expect(projectOf(CART!).conversation).toMatchObject({ name: CART!, live: false });
  });

  test("the projects that need the user come first, then those with a live conversation, then by name", () => {
    conversation(PAY!, "named");
    issue("Waits", { labels: ["area/zoo", NEEDS_HUMAN_LABEL] });
    expect(read().projects.map(({ name }) => name)).toEqual(["area/zoo", PAY!, CART!]);
  });
});

describe("a search", () => {
  const letters: string[] = [];
  const marks: string[] = [];
  for (let codePoint = 0; codePoint <= 0x10ffff; codePoint += 1) {
    const character = String.fromCodePoint(codePoint);
    if (/\p{L}/u.test(character)) letters.push(character);
    if (/\p{M}/u.test(character)) marks.push(character);
  }

  const formsOf = (text: string): string[] =>
    [text, text.toLowerCase(), text.toUpperCase()].flatMap((form) => [form, form.normalize("NFC"), form.normalize("NFD")]);

  test("keeps the issues that hold every word in the title, the body or a decision, whatever the case, and leaves the counts whole", () => {
    const id = issue("Round the Total", { body: "Half a cent is 100% lost" });
    store.appendComment(PLANNER, { issueId: id, kind: "decision", body: "Use banker's rounding" });
    store.appendComment(PLANNER, { issueId: id, kind: "note", body: "Seen in a notebook" });
    issue("Another total");
    const titles = (search: string) => read({ search }).projects.flatMap(({ planned }) => planned.map(({ title }) => title));
    expect(titles("  total BANKER'S   cent ")).toEqual(["Round the Total"]);
    expect(titles("total")).toHaveLength(2);
    expect(titles("100%")).toEqual(["Round the Total"]);
    expect(titles("notebook")).toEqual([]);
    expect(titles("total missing")).toEqual([]);
    expect(projectOf(CART!, { search: "cent" }).counts.planned).toBe(2);
  });

  test("folds every Unicode letter, its case variants, and their decomposed forms together", () => {
    const exceptions: string[] = [];
    for (let codePoint = 0; codePoint <= 0x10ffff; codePoint += 1) {
      const letter = String.fromCodePoint(codePoint);
      if (!/\p{L}/u.test(letter)) continue;
      const forms = [letter, letter.toLowerCase(), letter.toUpperCase()];
      const decomposed = forms.map((form) => form.normalize("NFD"));
      if (new Set([...forms, ...decomposed].map(foldSearch)).size > 1) exceptions.push(letter);
    }
    expect(exceptions).toEqual([]);
  });

  test("folds letters joined to combining marks across case and normalization while keeping the letter searchable", () => {
    const exceptions: string[] = [];
    const withIotaSubscript = letters.filter((letter) => /\p{Script=Greek}/u.test(letter) && letter.normalize("NFD").includes("\u0345"));
    for (const letter of ["a", "α", "а", ...withIotaSubscript]) {
      const foldedLetter = foldSearch(letter);
      for (const mark of marks) {
        const joined = letter + mark;
        const folded = foldSearch(joined);
        if (!folded.includes(foldedLetter) || formsOf(joined).some((form) => foldSearch(form) !== folded)) exceptions.push(joined);
      }
    }
    expect(exceptions.slice(0, 10)).toEqual([]);
  });

  test("folds seeded texts and keeps their parts searchable", () => {
    let seed = 0x1fbc0345;
    const randomIndex = (length: number): number => {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      return (seed >>> 0) % length;
    };
    const exceptions: { text: string; part: string }[] = [];
    for (let trial = 0; trial < 30_000; trial += 1) {
      const characters: string[] = [];
      const length = 1 + randomIndex(8);
      for (let index = 0; index < length; index += 1) {
        characters.push(letters[randomIndex(letters.length)]!);
        const markCount = randomIndex(4);
        for (let mark = 0; mark < markCount; mark += 1) characters.push(marks[randomIndex(marks.length)]!);
      }
      const start = randomIndex(characters.length);
      const end = start + 1 + randomIndex(characters.length - start);
      const text = characters.join("");
      const part = characters.slice(start, end).join("");
      const folded = foldSearch(text);
      if (formsOf(text).some((form) => foldSearch(form) !== folded) || formsOf(part).some((form) => !folded.includes(foldSearch(form)))) {
        exceptions.push({ text, part });
      }
    }
    expect(exceptions.slice(0, 10)).toEqual([]);
  });

  test.each([
    ["İSTANBUL", "İSTANBUL".toLowerCase()],
    ["STRASSE", "straße"],
    ["STRAẞE", "strasse"],
    ["i\u0307stanbul", "i"],
    ["i\u0307stanbul", "i\u0307"],
    ["\u1fbc\u0342", "\u1fbc\u0342".toLowerCase()],
    ["\u1fb3\u1dc4λφα", "\u1fb3"],
    ["Échéance", "echeance"],
    ["Echeance", "échéance"],
  ])("finds %s with the search %s", (title, search) => {
    const id = issue(title);
    expect(read({ search }).projects.flatMap(({ planned }) => planned.map(({ issue_id }) => issue_id))).toEqual([id]);
  });

  test("a search consisting only of a combining acute accent lists everything", () => {
    issue("One");
    issue("Two", { labels: [DOCS!] });
    expect(read({ search: "\u0301" })).toEqual(read());
  });

  test("finds accented words across composed and decomposed issue titles, goals and decisions", () => {
    const id = issue("Réviser Échéance", { body: "## Goal\n\nRevoir le Délai" });
    store.appendComment(PLANNER, { issueId: id, kind: "decision", body: "Choisir l’Équipe" });
    issue("Another issue");
    for (const search of ["échéance", "ÉCHÉANCE", "délai", "équipe", "échéance délai équipe"]) {
      expect(read({ search }).projects.flatMap(({ planned }) => planned.map(({ issue_id }) => issue_id))).toEqual([id]);
    }
  });

  test("matches composed and decomposed search words against a decomposed title", () => {
    const id = issue("Réviser Échéance", { body: "Adresse STRASSE" });
    for (const search of ["échéance straße", "échéance straße"]) {
      expect(read({ search }).projects.flatMap(({ planned }) => planned.map(({ issue_id }) => issue_id))).toEqual([id]);
    }
  });

  test("finds accented project names, blockers and pull request titles", () => {
    const blocked = issue("Waiting");
    store.linkIssues(blocked, "blocked_by", issue("Débloquer", { labels: [PAY!] }), HUMAN);
    const current = issue("Under way");
    const featureId = branch("feat/current");
    task(current, "Done", { featureId, state: "done" });
    pullRequest("Préparer", { feature_id: featureId });
    merged("Livré", [CART!]);
    const inArea = issue("In the area", { labels: ["area/Équipe"] });
    expect(projectOf(CART!, { search: "DÉBLOQUER" }).blocked.map(({ issue_id }) => issue_id)).toEqual([blocked]);
    expect(projectOf(CART!, { search: "préparer" }).now.map(({ issue_id }) => issue_id)).toEqual([current]);
    expect(projectOf(CART!, { search: "LIVRÉ" }).finished.map(({ title }) => title)).toEqual(["Livré"]);
    expect(projectOf("area/Équipe", { search: "équipe" }).planned.map(({ issue_id }) => issue_id)).toEqual([inArea]);
  });

  test("keeps a pull request by its title or its issues', a project by its own words whole, and drops the rest", () => {
    issue("Served", { labels: [PAY!], state: "closed" });
    merged("Speed up", [CART!], { closes: JSON.stringify([1]), closes_read: 1 });
    issue("Anything", { labels: [PAY!] });
    for (const search of ["speed", "served"]) expect(read({ search }).projects.map(({ name, finished }) => [name, finished.length])).toEqual([[CART!, 1]]);
    expect(read({ search: "taking PAY" }).projects.map(({ name, planned }) => [name, planned.length])).toEqual([[PAY!, 1]]);
  });
});

test("the read uses as many statements for thirty issues, tasks and open branches as for one", () => {
  const grow = (from: number, to: number) => {
    for (let n = from; n <= to; n += 1) {
      const id = issue(`Issue ${n}`, { labels: n % 2 ? [CART!] : [PAY!] });
      task(id, `Done ${n}`, { featureId: branch(`feat/work-${n}`), state: "done" });
      task(id, `Failed ${n}`, { state: "failed" });
      merged(`Merged ${n}`, [], { closes: JSON.stringify([made]), closes_read: 1 });
    }
  };
  const statements = () => {
    const counted = new Database(record.path, { readonly: true });
    const query = counted.query.bind(counted);
    let count = 0;
    counted.query = ((sql: string) => ((count += 1), query(sql))) as typeof counted.query;
    new RecordQueries(counted, undefined, () => clock).projects.liveProjects(record.dir, { search: "issue" });
    counted.close();
    return count;
  };
  grow(1, 1);
  const few = statements();
  grow(2, 30);
  expect(read().projects.reduce((sum, { counts }) => sum + counts.now, 0)).toBe(30);
  expect(few).toBeGreaterThan(0);
  expect(statements()).toBe(few);
});

test("blocked reviews agree with the engine on verdicts, tips, waivers and panels", () => {
  const older = "a".repeat(40);
  const cases = ["none", "pass", "fail", "older", "fixed", "waived", "panel", "panel-only", "historical", "passed-elsewhere", "closed"];
  const features = new Map(cases.map((name) => [name, branch(`feat/${name}`)]));
  for (const [name, featureId] of features) {
    store.appendTask(PLANNER, { issueId: issue(name), title: name, state: "done", featureId, commitSha: TIP });
    if (name === "none" || name === "panel-only") continue;
    store.appendReview(PLANNER, { featureId, commitSha: name === "older" ? older : TIP, verdict: name === "pass" ? "pass" : "fail" });
    if (name === "fixed") store.appendReview(PLANNER, { featureId, commitSha: TIP, verdict: "pass" });
    if (name === "waived") store.recordWaiver(HUMAN, { featureId, commitSha: TIP, reason: "Trivial" });
    if (name === "passed-elsewhere") {
      store.appendReview(PLANNER, { featureId, commitSha: "b".repeat(40), verdict: "fail" });
      store.appendReview(PLANNER, { featureId, commitSha: older, verdict: "pass" });
    }
    if (name === "closed") store.updateFeature(PLANNER, featureId, { state: "closed" });
  }
  const reviewer: Actor = { kind: "agent", role: "reviewer", host: "codex" };
  for (const name of ["panel", "panel-only"]) {
    const featureId = features.get(name)!;
    store.updateFeature(PLANNER, featureId, { panel: { commit: TIP, hosts: ["codex", "claude-code"], approval: "Yes", at: new Date(clock + DAY).toISOString(), base: older } });
    store.appendReview(reviewer, { featureId, commitSha: TIP, verdict: "panel", runId: store.appendRun(reviewer, { role: "reviewer", featureId }) });
  }
  const tipOf = ({ name }: { name: string }) => name === "feat/historical" ? null : TIP;
  const queries = new RecordQueries(db, () => tipOf, () => clock);
  const expected = queries.attention.needsAttention("/work/shop").filter(({ cause }) => cause === "review_failed");
  expect(expected.map(({ work_name }) => work_name).sort()).toEqual(["feat/fail", "feat/historical", "feat/panel", "feat/passed-elsewhere"]);
  expect(expected.find(({ work_name }) => work_name === "feat/panel")?.resolved_by).toContain("panel review");
  const tipReads: string[] = [];
  const live = new RecordQueries(db, () => (feature) => {
    tipReads.push(feature.name);
    return tipOf(feature);
  }, () => clock);
  const { projects } = live.projects.liveProjects("/work/shop");
  const blocked = projects.flatMap((project) => project.blocked.flatMap((item) => item.reason === "review" ? [item.detail.feature_id] : []));
  expect(blocked.sort()).toEqual(expected.map(({ work_id }) => work_id).sort());
  expect(tipReads.sort()).toEqual(["feat/fail", "feat/historical", "feat/older", "feat/panel", "feat/passed-elsewhere"]);
});
