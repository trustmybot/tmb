// What rests on a decision before it is changed: only rows of the record confirm an entry, each with the row that is its reason, and
// a mention in text stays apart as a possible connection, with where it is.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import type { Actor, DecisionLinkKind, Store } from "../../../../src/engine/record/index.ts";
import { PACKED_MARK } from "../../../../src/engine/record/packed-entries.ts";
import { capAnswer, TOOL_ANSWER_CAP } from "../../../../src/engine/tools/answer-cap.ts";
import { type ChangeTraceAnswer, changeTraceRead, UNTRUSTED_COMMENTS_NOTE } from "../../../../src/engine/tools/handlers/index.ts";
import { mirrorRow } from "../../../lib/mirrored-rows.ts";
import { openRecord, type TestRecord } from "../../../lib/record.ts";

setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const SYNCER: Actor = { kind: "tmb", source: "syncer" };
const REMOTE = "github.com/o/r";

let record: TestRecord;
let store: Store;

beforeEach(() => {
  record = openRecord();
  store = record.store;
});
afterEach(() => record.close());

const trace = (id: string): ChangeTraceAnswer => changeTraceRead(store, HUMAN, { id });
const affected = (id: string) => trace(id).affected!;
/** The ids of each list. */
const listed = (id: string) => Object.fromEntries(Object.entries(affected(id)).map(([list, entries]) => [list, entries.map((each) => each.id)]));
const NOTHING = { openWork: [], merged: [], followUps: [], possible: [] };

const openIssue = (title = "An issue", body = ""): string => store.createIssue(HUMAN, { title, body });
/** An issue on the remote, by its number there. */
const onRemote = (number: number, data: Record<string, unknown> = {}): string =>
  mirrorRow(store, REMOTE, "issue", `I${number}`, { title: `Issue ${number}`, body: "", state: "open", remote_url: `https://${REMOTE}/issues/${number}`, ...data });
const write = (kind: "decision" | "note", issueId: string, body = "Settled"): string => store.appendComment(HUMAN, { issueId, kind, body });
const decide = (issueId: string, body?: string): string => write("decision", issueId, body);
const link = (entry: string, kind: DecisionLinkKind, targetId: string): string => store.decisionLinks.add(HUMAN, entry, { kind, targetId, reason: `why ${kind}` });
const startTask = (issueId: string, given: { spec?: string; featureId?: string } = {}): string => store.appendTask(HUMAN, { issueId, title: "A task", state: "in_progress", ...given });
const finish = (task: string): void => store.updateTask(HUMAN, task, { state: "done", move: { cause: "merged", causeRef: null } });
const close = (issue: string): void => store.updateIssue(HUMAN, issue, { state: "closed" });

describe("what confirms an entry", () => {
  test("applies_to lists the open issue and each of its tasks, whenever they started, by whether their work is merged", () => {
    const work = openIssue("The work");
    const [done, open, abandoned] = [startTask(work), startTask(work), startTask(work)];
    finish(done);
    store.updateTask(HUMAN, abandoned, { state: "abandoned", move: { cause: "abandoned", causeRef: null, note: "not needed" } });
    const decision = decide(openIssue());
    expect(affected(decision)).toEqual({ openWork: [], merged: [], followUps: [], possible: [] });
    link(decision, "applies_to", work);
    const because = [{ relation: "applies_to" as const, from: decision, to: work, reason: "why applies_to" }];
    const issue = { id: work, ref: null, title: "The work", state: "open" as const };
    expect(affected(decision)).toEqual({
      openWork: [
        { kind: "task", id: open, title: "A task", state: "in_progress", issue, pullRequests: [], because },
        { kind: "issue", ...issue, because },
      ],
      merged: [{ kind: "task", id: done, title: "A task", state: "done", issue, pullRequests: [], because }],
      followUps: [],
      possible: [],
    });
    close(work);
    expect(listed(decision)).toEqual({ ...NOTHING, openWork: [open], merged: [done] });
  });

  test("applies_to a task lists that task alone; to a pull request, its tasks, or the pull request itself when it has none", () => {
    const work = openIssue();
    const feature = store.createFeature(HUMAN, { name: "feat/x", baseBranch: "main", baseCommit: "b0" });
    const [one, two] = [startTask(work, { featureId: feature }), startTask(work)];
    store.updateFeature(HUMAN, feature, { prUrl: `https://${REMOTE}/pull/8`, prHeadCommit: "c1" });
    const pullRequest = store.mirror.currentPullRequestOf(feature)!.id;
    const loose = mirrorRow(store, REMOTE, "pull_request", "P9", { url: `https://${REMOTE}/pull/9`, state: "merged", closes: [], assignees: [] });
    const [byTask, byPullRequest, byLoose] = [decide(openIssue()), decide(openIssue()), decide(openIssue())];
    link(byTask, "applies_to", two);
    expect(listed(byTask)).toEqual({ ...NOTHING, openWork: [two] });
    link(byPullRequest, "applies_to", pullRequest);
    expect(affected(byPullRequest).openWork).toMatchObject([{ id: one, pullRequests: [{ id: pullRequest, url: `https://${REMOTE}/pull/8`, state: "open" }], because: [{ relation: "applies_to", to: pullRequest }] }]);
    link(byLoose, "applies_to", loose);
    expect(affected(byLoose)).toMatchObject({ openWork: [], merged: [{ kind: "pull_request", id: loose, because: [{ relation: "applies_to", to: loose }] }] });
  });

  test("a finished task is open work while a merged pull request holds only its earlier fold or went into another branch", () => {
    const work = openIssue();
    const feature = store.createFeature(HUMAN, { name: "feat/x", baseBranch: "main", baseCommit: "b0" });
    const task = startTask(work, { featureId: feature });
    const fold = (commitSha: string) => store.updateTask(HUMAN, task, { state: "done", commitSha, move: { cause: "folded", causeRef: null } });
    fold("c1");
    store.updateTask(HUMAN, task, { state: "in_progress", move: { cause: "reopened", causeRef: null, note: "once more" } });
    fold("c2");
    const merge = (number: number, head: string, base: string) =>
      mirrorRow(store, REMOTE, "pull_request", `P${number}`, { url: `https://${REMOTE}/pull/${number}`, state: "merged", closes: [], assignees: [], remote_merged_at: "2100-01-01T00:00:00Z", feature_id: feature, link_source: "commit", head_commit: head, base_branch: base });
    const decision = decide(openIssue());
    link(decision, "applies_to", task);
    merge(8, "c1", "main");
    merge(9, "c2", "release");
    expect(listed(decision)).toEqual({ ...NOTHING, openWork: [task] });
    merge(10, "c2", "main");
    expect(listed(decision)).toEqual({ ...NOTHING, merged: [task] });
  });

  test("a finished task that a merged pull request holds is merged work, and open work once done again after that merge", () => {
    const work = openIssue("From before feature branches");
    const [held, again, loose] = [startTask(work), startTask(work), startTask(work)];
    const done = (task: string) => store.updateTask(HUMAN, task, { state: "done", move: { cause: "passed_no_remote", causeRef: null } });
    for (const task of [held, again, loose]) done(task);
    for (const [number, task] of [[8, held], [9, again]] as const) {
      mirrorRow(store, REMOTE, "pull_request", `P${number}`, { url: `https://${REMOTE}/pull/${number}`, state: "merged", closes: [], assignees: [], remote_merged_at: "2020-01-01T00:00:00Z", task_id: task, link_source: "tmb" });
    }
    const decision = decide(openIssue());
    for (const task of [held, again, loose]) link(decision, "applies_to", task);
    expect(listed(decision)).toEqual({ ...NOTHING, openWork: [loose], merged: [again, held] });
    expect(affected(decision).merged).toMatchObject([{ id: again, pullRequests: [{ state: "merged" }] }, { id: held, pullRequests: [{ state: "merged" }] }]);
    store.updateTask(HUMAN, again, { state: "in_progress", move: { cause: "reopened", causeRef: null, note: "once more" } });
    done(again);
    expect(listed(decision)).toEqual({ ...NOTHING, openWork: [loose, again], merged: [held] });
  });

  test("the decision's own issue and its sub-issues, at any depth, give what started after the decision", () => {
    const own = openIssue();
    const below = openIssue("Opened before");
    store.linkIssues(below, "parent", own, HUMAN);
    const earlier = [startTask(own), startTask(below)];
    const decision = decide(own);
    const later = startTask(own);
    const laterBelow = startTask(below);
    const deeper = openIssue("Opened after");
    store.linkIssues(deeper, "parent", below, HUMAN);
    const found = affected(decision).openWork;
    expect(found.map(({ id, because }) => [id, because])).toEqual([
      [deeper, [{ relation: "parent", from: deeper, to: below }]],
      [laterBelow, [{ relation: "parent", from: below, to: own }]],
      [later, [{ relation: "own_issue", from: decision, to: own }]],
    ]);
    expect(JSON.stringify(affected(decision))).not.toContain(earlier[0]!);
    store.unlinkIssues(below, "parent", own, HUMAN);
    expect(listed(decision)).toEqual({ ...NOTHING, openWork: [later] });
  });

  test("a sub-issue the record read late counts by when it was opened on the remote", () => {
    const own = onRemote(1);
    const decision = decide(own);
    const [old, recent] = [onRemote(2, { remote_created_at: "2020-01-01T00:00:00Z" }), onRemote(3, { remote_created_at: "2100-01-01T00:00:00Z" })];
    for (const id of [old, recent]) store.linkIssues(id, "parent", own, HUMAN);
    expect(listed(decision)).toEqual({ ...NOTHING, openWork: [recent] });
  });

  test("follow-ups are the entries a link joins to the decision, either way, or that wait on its issue, and no replaced one", () => {
    const [own, other] = [openIssue(), openIssue("Other")];
    const decision = decide(own);
    const entries = { narrows: decide(other), conflicts_with: decide(other), replaces: decide(other), waits_on: write("note", other) };
    link(entries.narrows, "narrows", decision);
    link(entries.conflicts_with, "conflicts_with", decision);
    link(entries.waits_on, "waits_on", own);
    const narrowed = decide(other);
    link(decision, "narrows", narrowed);
    const names = () => affected(decision).followUps.map(({ id, kind, because }) => [id, kind, because.map(({ relation, from, to }) => [relation, from, to])]);
    expect(names()).toEqual([
      [narrowed, "decision", [["narrows", decision, narrowed]]],
      [entries.waits_on, "note", [["waits_on", entries.waits_on, own]]],
      [entries.conflicts_with, "decision", [["conflicts_with", entries.conflicts_with, decision]]],
      [entries.narrows, "decision", [["narrows", entries.narrows, decision]]],
    ]);
    link(decide(other), "replaces", entries.narrows);
    expect(listed(decision).followUps).not.toContain(entries.narrows);
    // Once it is replaced, what it applies to is still the work the change concerns.
    const work = openIssue("The work");
    link(decision, "applies_to", work);
    link(entries.replaces, "replaces", decision);
    expect(listed(decision)).toMatchObject({ openWork: [work], followUps: [entries.waits_on, entries.replaces] });
  });

  test("an open issue blocked by one whose work is listed is a follow-up; a closed one, and one joined another way, is not", () => {
    const work = openIssue("The work");
    const decision = decide(openIssue());
    link(decision, "applies_to", work);
    const [blocked, closed, duplicate, blocker] = [openIssue("Blocked"), openIssue("Closed"), openIssue("Duplicate"), openIssue("Blocker")];
    store.linkIssues(blocked, "blocked_by", work, HUMAN);
    store.linkIssues(closed, "blocked_by", work, HUMAN);
    store.linkIssues(duplicate, "duplicate_of", work, HUMAN);
    store.linkIssues(work, "blocked_by", blocker, HUMAN);
    close(closed);
    expect(affected(decision).followUps).toEqual([{ kind: "issue", id: blocked, ref: null, title: "Blocked", state: "open", because: [{ relation: "blocked_by", from: blocked, to: work }] }]);
  });
});

describe("what stands for an issue the decision applies to, and what waits on its work", () => {
  test("a closed issue with no task stands under merged itself, with its pull requests", () => {
    const decision = decide(openIssue());
    const work = onRemote(7);
    const pullRequest = mirrorRow(store, REMOTE, "pull_request", "P8", { url: `https://${REMOTE}/pull/8`, state: "merged", closes: [7], assignees: [] });
    link(decision, "applies_to", work);
    expect(affected(decision).openWork).toMatchObject([{ kind: "issue", id: work }]);
    store.mirror.updateMirrored(SYNCER, "issue", work, { state: "closed" });
    const because = [{ relation: "applies_to" as const, from: decision, to: work, reason: "why applies_to" }];
    const closed = { kind: "issue" as const, id: work, ref: "o/r#7", title: "Issue 7", state: "closed" as const, pullRequests: [{ id: pullRequest, url: `https://${REMOTE}/pull/8`, state: "merged" }], because };
    expect(affected(decision)).toMatchObject({ openWork: [], merged: [closed] });
    store.appendTask(HUMAN, { issueId: work, title: "Dropped", state: "abandoned" });
    expect(listed(decision)).toEqual({ ...NOTHING, merged: [work] });
    const task = startTask(work);
    expect(listed(decision)).toEqual({ ...NOTHING, openWork: [task] });
  });

  test("an entry that waits on an issue whose work is listed is a follow-up; one that waits apart from it is not", () => {
    const [work, apart] = [openIssue("The work"), openIssue("Apart")];
    const decision = decide(openIssue());
    const [waiting, elsewhere] = [write("note", apart), write("note", apart)];
    link(waiting, "waits_on", work);
    link(elsewhere, "waits_on", openIssue("Another"));
    expect(listed(decision)).toEqual(NOTHING);
    link(decision, "applies_to", work);
    expect(affected(decision).followUps).toMatchObject([{ kind: "note", id: waiting, issue: { id: apart }, because: [{ relation: "waits_on", from: waiting, to: work, reason: "why waits_on" }] }]);
  });
});

describe("no applies_to link ends in nothing", () => {
  const abandon = (task: string): void => store.updateTask(HUMAN, task, { state: "abandoned", move: { cause: "abandoned", causeRef: null, note: "not needed" } });
  const pullRequest = (data: Record<string, unknown>): string => mirrorRow(store, REMOTE, "pull_request", "P8", { url: `https://${REMOTE}/pull/8`, state: "open", closes: [], assignees: [], ...data });
  /** The three ways a task is tied to a pull request. */
  const TIES: Record<string, (task: string, feature: string) => Record<string, unknown>> = {
    "its own task": (task) => ({ task_id: task }),
    "its feature branch's task": (_, feature) => ({ feature_id: feature }),
    "a task linked one by one": () => ({}),
  };
  const tied = (tie: string, state: string) => {
    const work = openIssue("The work");
    const feature = store.createFeature(HUMAN, { name: "feat/x", baseBranch: "main", baseCommit: "b0" });
    const task = startTask(work, tie === "its feature branch's task" ? { featureId: feature } : {});
    const id = pullRequest({ state, ...TIES[tie]!(task, feature) });
    if (tie === "a task linked one by one") store.pullRequestTasks.recordTasks(SYNCER, id, [{ task, linkSource: "commit" }]);
    const decision = decide(openIssue());
    link(decision, "applies_to", id);
    return { work, task, id, decision };
  };

  test.each(Object.keys(TIES))("a pull request stands for itself once %s is abandoned, by its state and, closed without a merge, by its issue's", (tie) => {
    const { work, task, id, decision } = tied(tie, "open");
    expect(listed(decision)).toEqual({ ...NOTHING, openWork: [task] });
    abandon(task);
    expect(affected(decision)).toMatchObject({ openWork: [{ kind: "pull_request", id, state: "open", because: [{ relation: "applies_to", to: id }] }], merged: [] });
    store.mirror.updateMirrored(SYNCER, "pull_request", id, { state: "closed" });
    expect(affected(decision)).toMatchObject({ openWork: [{ kind: "pull_request", id, state: "closed" }], merged: [] });
    close(work);
    expect(affected(decision)).toMatchObject({ openWork: [], merged: [{ kind: "pull_request", id, state: "closed" }] });
    store.mirror.updateMirrored(SYNCER, "pull_request", id, { state: "merged" });
    expect(affected(decision)).toMatchObject({ openWork: [], merged: [{ id, state: "merged" }] });
  });

  test("a pull request closed without a merge and with no task goes by the issue it closes, and with no issue stands under merged", () => {
    const work = onRemote(7);
    const id = pullRequest({ state: "closed", closes: [7] });
    const loose = mirrorRow(store, REMOTE, "pull_request", "P9", { url: `https://${REMOTE}/pull/9`, state: "closed", closes: [], assignees: [] });
    const decision = decide(openIssue());
    for (const target of [id, loose]) link(decision, "applies_to", target);
    expect(listed(decision)).toEqual({ ...NOTHING, openWork: [id], merged: [loose] });
    store.mirror.updateMirrored(SYNCER, "issue", work, { state: "closed" });
    expect(listed(decision)).toEqual({ ...NOTHING, merged: [loose, id] });
  });

  test("an abandoned task the decision applies to is listed with its state, by whether its issue is open", () => {
    const work = openIssue("The work");
    const task = startTask(work);
    abandon(task);
    const decision = decide(openIssue());
    link(decision, "applies_to", task);
    expect(affected(decision)).toMatchObject({ openWork: [{ kind: "task", id: task, state: "abandoned", issue: { id: work }, because: [{ relation: "applies_to", to: task }] }], merged: [] });
    close(work);
    expect(affected(decision)).toMatchObject({ openWork: [], merged: [{ kind: "task", id: task, state: "abandoned" }] });
  });
});

describe("a mention in text", () => {
  test("is a possible connection with the field, the line and the words, and no list confirms it", () => {
    const decision = decide(openIssue());
    const body = openIssue("In a body", `First line\n\`\`\`\nsee ${decision.toLowerCase()}\n\`\`\``);
    const other = openIssue("Other");
    const note = write("note", other, `Rests on ${decision}.`);
    const task = startTask(other, { spec: JSON.stringify({ intent: "x", criteria: ["a", `b\nhttp://localhost:7477/#/issues/${decision}`] }) });
    const plain = startTask(other, { spec: `# Old spec\n${decision}` });
    store.appendComment(HUMAN, { issueId: other, kind: "note", body: `${decision}X is another id` });
    const { possible, ...confirmed } = affected(decision);
    expect(confirmed).toEqual({ openWork: [], merged: [], followUps: [] });
    const relation = "possible connection" as const;
    const issue = { id: other, ref: null, title: "Other", state: "open" as const };
    expect(possible).toEqual([
      { kind: "task", id: plain, title: "A task", state: "in_progress", issue, relation, where: { names: "decision", field: "spec", line: 2, mention: decision } },
      { kind: "task", id: task, title: "A task", state: "in_progress", issue, relation, where: { names: "decision", field: "spec.criteria[1]", line: 2, mention: decision } },
      { kind: "note", id: note, issue, relation, where: { names: "decision", field: "body", line: 1, mention: decision } },
      { kind: "issue", id: body, ref: null, title: "In a body", state: "open", relation, where: { names: "decision", field: "body", line: 3, mention: decision.toLowerCase() } },
    ]);
  });

  test("of the decision's issue counts by its address, its reference, and a bare #N in the same repo only", () => {
    const own = onRemote(12);
    const decision = decide(own);
    const elsewhere = store.mirror.createMirrored(SYNCER, "issue", { repo_id: store.mirror.repoId(SYNCER, "other"), remote: "github.com/o/other", remote_id: "X1", title: "Elsewhere", body: "", state: "open", remote_url: "https://github.com/o/other/issues/1" });
    const held = ["#12", "(#12)", "_#12_", "o/r#12", "O/R#12", `https://${REMOTE}/issues/12`, `https://${REMOTE}/issues/12#issuecomment-5`, "1. #12: x"];
    const others = ["#123", "o/other#12", "my-o/r#12", "x/#12", "&#12;", "a#12", `https://${REMOTE}/issues/123`, `https://${REMOTE}2/issues/12`, "12"];
    const same = onRemote(40);
    const [found, missed] = [held, others].map((bodies) => bodies.map((body) => write("note", same, body))) as [string[], string[]];
    write("note", elsewhere, "#12");
    const full = write("note", elsewhere, "o/r#12");
    const { possible } = listed(decision);
    expect(possible!.toSorted()).toEqual([...found, full].toSorted());
    expect(missed.filter((id) => possible!.includes(id))).toEqual([]);
  });

  test("is listed once, as confirmed, when a link is recorded too; an abandoned task's is left out", () => {
    const decision = decide(openIssue());
    const work = openIssue("The work", `After ${decision}`);
    const task = startTask(work, { spec: decision });
    const abandoned = startTask(openIssue(), { spec: decision });
    store.updateTask(HUMAN, abandoned, { state: "abandoned", move: { cause: "abandoned", causeRef: null, note: "not needed" } });
    const note = write("note", openIssue(), decision);
    expect(listed(decision)).toEqual({ ...NOTHING, possible: [note, task, work] });
    link(decision, "applies_to", work);
    link(note, "narrows", decision);
    expect(listed(decision)).toEqual({ ...NOTHING, openWork: [task, work], followUps: [note] });
  });

  test("counts only in a text written, or changed as the record says, after the decision", () => {
    const own = onRemote(12);
    const early = { task: startTask(openIssue(), { spec: "o/r#12" }), note: write("note", openIssue(), "o/r#12"), issue: openIssue("Early", "o/r#12"), other: openIssue("Early too", "o/r#12") };
    const decision = decide(own);
    // Read from the remote only now, but opened there long before.
    const readLate = onRemote(13, { body: "#12", remote_created_at: "2020-01-01T00:00:00Z" });
    expect(listed(decision)).toEqual(NOTHING);
    store.updateIssue(HUMAN, early.other, { priority: "high" });
    store.updateTask(HUMAN, early.task, { title: "Another title" });
    expect(listed(decision)).toEqual(NOTHING);
    store.updateTask(HUMAN, early.task, { spec: "after o/r#12" });
    store.updateIssue(HUMAN, early.issue, { body: "after o/r#12" });
    store.updateIssue(HUMAN, readLate, { title: "Changed" });
    expect(listed(decision)).toEqual({ ...NOTHING, possible: [readLate, early.issue, early.task] });
  });

  test("counts in a long body changed after the decision, whose entry in the log is packed", () => {
    const filler = "A line of a long body.\n".repeat(40);
    const [changed, untouched] = [openIssue("Changed", `${filler}o/r#12`), openIssue("Untouched", `${filler}o/r#12`)];
    const decision = decide(onRemote(12));
    expect(listed(decision)).toEqual(NOTHING);
    store.updateIssue(HUMAN, changed, { body: `${filler}after o/r#12` });
    store.updateIssue(HUMAN, untouched, { priority: "high" });
    const db = new Database(record.path, { readonly: true });
    try {
      const entry = db.query("SELECT data, packed IS NOT NULL AS packed FROM events WHERE record_id = ? AND type = 'updated' ORDER BY id DESC LIMIT 1").get(changed);
      expect(entry).toEqual({ data: JSON.stringify({ body: PACKED_MARK }), packed: 1 });
    } finally {
      db.close();
    }
    expect(listed(decision)).toEqual({ ...NOTHING, possible: [changed] });
  });

  test("of the decision comes before one of its issue alone, each says which, and none is on the decision's own issue", () => {
    const own = onRemote(12);
    const decision = decide(own);
    const other = openIssue("Other");
    const both = write("note", other, `o/r#12 and ${decision}`);
    const issueOnly = write("note", other, "o/r#12");
    for (const body of ["#12", decision]) write("note", own, body);
    store.appendTask(HUMAN, { issueId: own, title: "Dropped", state: "abandoned", spec: decision });
    expect(affected(decision).possible.map(({ id, where }) => [id, where.names, where.mention])).toEqual([[both, "decision", decision], [issueOnly, "issue", "o/r#12"]]);
  });

  test("is found in a long text without reading it over and over", () => {
    const decision = decide(onRemote(12));
    const long = openIssue("Long", `${"https://github.com/o/r/issues/1 o/r#1 #1 ".repeat(50_000)}\n${decision}`);
    const started = performance.now();
    expect(affected(decision).possible).toMatchObject([{ id: long, where: { line: 2 } }]);
    expect(performance.now() - started).toBeLessThan(5_000);
  });

  test("in a stranger's issue names it without its title", () => {
    const decision = decide(openIssue());
    const theirs = onRemote(5, { title: "quokka", body: `quokka ${decision}`, remote_author: "mallory", author_association: "NONE" });
    const answer = trace(decision);
    expect(answer.affected!.possible).toMatchObject([{ id: theirs, title: "", remoteAuthor: "mallory", textWithheld: expect.any(String), where: { mention: decision } }]);
    expect(JSON.stringify(answer)).not.toContain("quokka");
    expect(answer.untrusted).toBe(UNTRUSTED_COMMENTS_NOTE);
  });
});

test("the vendor case: the filter and the assumption that waited are found from the decision, and from the issue that closed", () => {
  const meaning = openIssue("What vendor means");
  const data = openIssue("Record the vendor");
  const filter = openIssue("Filter by vendor");
  const decision = decide(meaning, "A vendor is who makes the model");
  const assumption = write("note", filter, "We assume the vendor is the host's, until the record holds it");
  link(assumption, "waits_on", data);
  const built = startTask(filter, { spec: JSON.stringify({ intent: `Filter by vendor, as ${decision} says` }) });
  finish(built);
  close(filter);

  expect(affected(decision)).toMatchObject({ openWork: [], merged: [], followUps: [], possible: [{ id: built, issue: { id: filter }, where: { field: "spec.intent" } }] });
  expect(trace(data).linkedEntries).toMatchObject([{ id: assumption, status: "waiting" }]);
  link(decision, "applies_to", filter);
  close(data);
  expect(affected(decision)).toMatchObject({ openWork: [], merged: [{ id: built, issue: { id: filter }, because: [{ relation: "applies_to", from: decision, to: filter, reason: "why applies_to" }] }], possible: [] });
  expect(affected(decision).followUps).toMatchObject([{ kind: "note", id: assumption, issue: { id: filter }, because: [{ relation: "waits_on", from: assumption, to: data, reason: "why waits_on" }] }]);
  const fromData = trace(data);
  expect(fromData.linkedEntries).toMatchObject([{ id: assumption, kind: "note", status: "due another look", issue: { id: filter, title: "Filter by vendor" }, link: { kind: "waits_on", targetId: data, reason: "why waits_on" } }]);
  expect(fromData).not.toHaveProperty("affected");
});

test("work of the same session, area and milestone that no row joins appears in no list", () => {
  const session: Actor = { kind: "agent", role: "planner", host: "host-a", session: store.openSession({ host: "host-a", hostSessionId: "s", role: "planner" }) };
  const shared = { labels: ["area/record"], milestone: "v1" };
  const own = store.createIssue(session, { title: "Own", ...shared });
  const decision = store.appendComment(session, { issueId: own, kind: "decision", body: "Settled" });
  const mine = store.appendTask(session, { issueId: own, title: "Mine", state: "in_progress" });
  const unrelated = store.createIssue(session, { title: "Unrelated", ...shared });
  store.appendTask(session, { issueId: unrelated, title: "Unrelated too", state: "in_progress" });
  store.appendComment(session, { issueId: unrelated, kind: "decision", body: "Settled as well" });
  expect(listed(decision)).toEqual({ ...NOTHING, openWork: [mine] });
  expect(JSON.stringify(trace(decision))).not.toContain(unrelated);
});

test("only a decision, or a note with a link, gets the lists", () => {
  const issue = openIssue();
  const [decision, note] = [decide(issue), write("note", issue)];
  const task = startTask(issue);
  for (const start of [issue, task]) expect(trace(start)).not.toHaveProperty("affected");
  expect(() => trace(note)).toThrow(issue);
  link(note, "applies_to", task);
  expect(trace(note).start).toMatchObject({ kind: "note", id: note });
  expect(listed(note)).toEqual({ ...NOTHING, openWork: [task] });
  expect(listed(decision)).toEqual({ ...NOTHING, openWork: [task] });
});

test("an answer over the cap loses possible connections first", () => {
  const own = openIssue();
  const decision = decide(own);
  const mentioning = openIssue("Mentions it");
  const tasks = Array.from({ length: 5 }, () => startTask(own));
  for (let index = 0; index < 120; index++) write("note", mentioning, `${index} ${decision}`);
  const cut = capAnswer(JSON.stringify(trace(decision)), ["id"]);
  expect(cut.length).toBeLessThanOrEqual(TOOL_ANSWER_CAP);
  const answer = JSON.parse(cut) as ChangeTraceAnswer & { answer_cut: string };
  expect(answer.affected!.openWork.map(({ id }) => id)).toEqual(tasks.toReversed());
  expect(answer.affected!.possible.length).toBeGreaterThan(0);
  expect(answer.answer_cut).toContain('of 120 items of "affected.possible"');
});
