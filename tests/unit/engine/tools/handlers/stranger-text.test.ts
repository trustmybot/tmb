// No issue tool, nor any other tool that names an issue or a pull request, gives a stranger's words: it gives
// the writer's login and role, the link and the note, while a member's and the project account's posts read whole.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { type Actor, OPERATIONS, runTool, type Store, writeSetting } from "../../../../../src/engine/index.ts";
import { TEXT_WITHHELD } from "../../../../../src/engine/session/index.ts";
import { mirrorReview, mirrorRow } from "../../../../lib/mirrored-rows.ts";
import { openRecord, type TestRecord } from "../../../../lib/record.ts";

setDefaultTimeout(30_000);

const PLANNER: Actor = { kind: "agent", role: "planner", host: "h" };
const HUMAN: Actor = { kind: "human" };
const SYNCER: Actor = { kind: "tmb", source: "syncer" };
const REMOTE = "github.com/o/r";
/** In every text a stranger writes here, so no answer may hold it. */
const WORD = "quokka";
const SAM = { remoteAuthor: "sam", authorAssociation: "NONE", textWithheld: TEXT_WITHHELD };

let record: TestRecord;
let store: Store;

beforeEach(() => {
  record = openRecord();
  store = record.store;
  writeSetting(store, HUMAN, "account", "carol");
});
afterEach(() => record.close());

const by = (login: string | null, role: string | null) => ({ remote_author: login, author_association: role });
const issue = (number: number, writer = by("sam", "NONE"), data: Record<string, unknown> = {}) =>
  mirrorRow(store, REMOTE, "issue", `I${number}`, { title: `${WORD} title`, body: `${WORD} body\n\n## Required outcomes\n\n- [x] ${WORD} evidence\n- [ ] ${WORD} more\n`, linked_branches: [`${number}-${WORD}`], remote_url: `https://${REMOTE}/issues/${number}`, ...writer, ...data });
const comment = (on: Record<string, string>, id: string, writer = by("sam", "NONE")) => mirrorRow(store, REMOTE, "comment", id, { ...on, body: `${WORD} comment`, path: `${WORD}.ts`, url: `https://${REMOTE}/c/${id}`, ...writer });
const pullRequest = (number: number, author = "sam", role = "NONE", data: Record<string, unknown> = {}) =>
  mirrorRow(store, REMOTE, "pull_request", `P${number}`, { url: `https://${REMOTE}/pull/${number}`, state: "open", title: `${WORD} pull`, body: `${WORD} pull body`, head_branch: `${WORD}-branch`, author, author_association: role, ...data });
const call = async (tool: Parameters<typeof runTool>[0], input: Record<string, unknown>): Promise<any> => runTool(tool, store, PLANNER, input, { projectDir: record.dir });
const holdsWord = (answer: unknown): boolean => JSON.stringify(answer).includes(WORD);

describe("a stranger's words in the issue tools", () => {
  test("issue_get leaves out the issue's, its comments', its pull requests' and its outcomes' text, and keeps the facts and tmb's own notes", async () => {
    const id = issue(7, by("sam", "NONE"), { labels: ["bug"] });
    comment({ issue_id: id }, "C1");
    const note = store.appendComment(HUMAN, { issueId: id, kind: "decision", body: "ours" });
    const pull = pullRequest(8, "sam", "NONE", { closes: [7] });
    comment({ pull_request_id: pull }, "C2");
    mirrorReview(store, pull, { body: `${WORD} review`, author: "sam", authorAssociation: "NONE" });
    const answer = await call("issue_get", { id: "o/r#7" });
    expect(holdsWord(answer)).toBe(false);
    expect(answer).toMatchObject({
      issue: { id, ref: "o/r#7", state: "open", labels: ["bug"], title: "", body: "", remoteUrl: `https://${REMOTE}/issues/7`, ...SAM },
      comments: [{ body: "", url: `https://${REMOTE}/c/C1`, ...SAM }, { id: note, body: "ours" }],
      newestDecision: { body: "ours" },
      progress: { outcomes: [{ status: "met", evidence: "" }, { status: "unmet", evidence: "" }] },
      pullRequests: [{ id: pull, url: `https://${REMOTE}/pull/8`, ...SAM }],
      pullRequestComments: [{ body: "", ...SAM }],
      pullRequestReviews: [{ state: "approved", ...SAM }],
    });
    expect(answer.pullRequests[0]).not.toHaveProperty("headBranch");
  });

  test("issue_get leaves out a stranger's parent, and a login or a role the remote did not give is said", async () => {
    const child = store.createIssue(HUMAN, { title: "Child" });
    store.linkIssues(child, "parent", issue(7), HUMAN);
    const answer = await call("issue_get", { id: child });
    expect(holdsWord(answer)).toBe(false);
    expect(answer.intent.parents).toMatchObject([{ ref: "o/r#7", title: "", body: "", remoteUrl: `https://${REMOTE}/issues/7`, ...SAM }]);
    expect((await call("issue_get", { id: issue(8, by("gone", null)) })).issue).toMatchObject({ title: "", remoteAuthor: "gone", authorAssociation: "unknown" });
    expect((await call("issue_get", { id: issue(9, by(null, "OWNER")) })).issue).toMatchObject({ title: "", remoteAuthor: null, authorAssociation: "OWNER" });
  });

  test("issue_list and issue_update's answer leave them out", async () => {
    const id = issue(7);
    const parent = store.createIssue(HUMAN, { title: "Parent" });
    const listed = await call("issue_list", {});
    expect(holdsWord(listed)).toBe(false);
    expect(listed.issues).toContainEqual(expect.objectContaining({ id, ref: "o/r#7", title: "", snippet: "", remoteUrl: `https://${REMOTE}/issues/7`, ...SAM }));
    const updated = await call("issue_update", { id, link: [{ kind: "parent", target: parent }] });
    expect(holdsWord(updated)).toBe(false);
    expect(updated).toMatchObject({ issue: { id, title: "", ...SAM }, changed: ["links"] });
  });

  test("issue_search leaves out an issue's and a comment's text, and the title of a stranger's issue from a member's comment and a task", async () => {
    const writer = { remoteAuthor: "sam", authorAssociation: "NONE", remoteUrl: `https://${REMOTE}/issues/7` };
    const theirs = issue(7);
    expect(await call("issue_search", { query: WORD })).toEqual([expect.objectContaining({ kind: "issue", id: theirs, title: "", snippet: "", ...writer, textWithheld: TEXT_WITHHELD })]);
    mirrorRow(store, REMOTE, "comment", "C1", { issue_id: theirs, body: "a walrus", ...by("mia", "MEMBER") });
    expect(await call("issue_search", { query: "walrus" })).toEqual([expect.objectContaining({ kind: "comment", title: "", snippet: "a walrus", issueWriter: writer, textWithheld: TEXT_WITHHELD })]);
    store.appendTask(PLANNER, { issueId: theirs, title: "Heron work", spec: "heron" });
    const [task] = await call("issue_search", { query: "heron" });
    expect(task).toMatchObject({ kind: "task", title: "", issueWriter: writer });
    expect(task.snippet.toLowerCase()).toContain("heron");
    const local = store.createIssue(HUMAN, { title: "Local" });
    const said = mirrorRow(store, REMOTE, "comment", "C2", { issue_id: local, body: "a pangolin", url: "https://x/c2", ...by("sam", "NONE") });
    const [hit] = await call("issue_search", { query: "pangolin" });
    expect(hit).toMatchObject({ kind: "comment", id: said, title: "Local", snippet: "", url: "https://x/c2", ...SAM });
    expect(hit).not.toHaveProperty("issueWriter");
  });

  test("issue_history leaves them out of old events and of a later retitle, and names the fields left out", async () => {
    const id = issue(7, { remote_author: null, author_association: null });
    store.mirror.updateMirrored(SYNCER, "issue", id, { title: `${WORD} retitled` });
    store.mirror.updateMirrored(SYNCER, "issue", id, { ...by("sam", "NONE"), locked: true });
    const events = await call("issue_history", { id });
    expect(holdsWord(events)).toBe(false);
    expect(events).toHaveLength(3);
    expect(events[0]).toMatchObject({ withheld: ["title", "body", "linked_branches"], url: `https://${REMOTE}/issues/7`, ...SAM });
    expect(events[1]).toMatchObject({ withheld: ["title"], data: {} });
    expect(events[2]).not.toHaveProperty("withheld");
    const pull = pullRequest(8);
    mirrorReview(store, pull, { body: `${WORD} review`, author: "sam", authorAssociation: "NONE" });
    for (const other of [comment({ issue_id: id }, "C1"), pull, store.pullRequestReviews.list(pull)[0]!.id]) {
      const history = await call("issue_history", { id: other });
      expect(holdsWord(history)).toBe(false);
      expect(history[0]).toMatchObject(SAM);
    }
  });

  test.each([["a member's", "mia", "MEMBER"], ["the project account's", "carol", "NONE"]])("%s posts read whole in every one", async (_whose, login, role) => {
    const id = issue(7, by(login, role));
    comment({ issue_id: id }, "C1", by(login, role));
    pullRequest(8, login, role, { closes: [7] });
    const detail = await call("issue_get", { id });
    expect(detail).toMatchObject({ issue: { title: `${WORD} title`, linkedBranches: [`7-${WORD}`] }, comments: [{ body: `${WORD} comment`, path: `${WORD}.ts` }], pullRequests: [{ title: `${WORD} pull`, headBranch: `${WORD}-branch` }], progress: { outcomes: [{ evidence: `${WORD} evidence` }, {}] } });
    const answers = [detail, await call("issue_list", {}), await call("issue_search", { query: WORD }), await call("issue_history", { id }), await call("issue_update", { id, link: [{ kind: "parent", target: store.createIssue(HUMAN, { title: "P" }) }] })];
    for (const answer of answers) {
      expect(holdsWord(answer)).toBe(true);
      expect(JSON.stringify(answer)).not.toContain("textWithheld");
    }
  });
});

test("tmb's own pull request reads whole whoever its author is, and one an agent did not record goes by its author", async () => {
  const feature = store.createFeature(PLANNER, { name: "feat/own", baseBranch: "main", baseCommit: "abc1234" });
  const url = `https://${REMOTE}/pull/20`;
  store.updateFeature(PLANNER, feature, { state: "pr_open", prUrl: url });
  const own = store.mirror.pullRequestAt(url)!.id;
  store.mirror.updateMirrored(SYNCER, "pull_request", own, { remote: REMOTE, remote_id: "P20", title: `${WORD} pull`, author: "sam", author_association: "NONE" });
  const answer = await call("issue_get", { id: "o/r#20" });
  expect(answer.pullRequest).toMatchObject({ id: own, title: `${WORD} pull` });
  expect(answer.pullRequest).not.toHaveProperty("remoteAuthor");
  expect(answer).not.toHaveProperty("untrusted");
  expect(holdsWord(await call("issue_history", { id: own }))).toBe(true);

  const theirs = pullRequest(21, "sam", "NONE", { feature_id: feature, link_source: "tmb" });
  const withheld = await call("issue_get", { id: "o/r#21" });
  expect(holdsWord(withheld)).toBe(false);
  expect(withheld.pullRequest).toMatchObject({ id: theirs, ...SAM });
  expect(holdsWord(await call("issue_history", { id: theirs }))).toBe(false);
});

test("a linked pull request the syncer made is judged by the login that opened it, its role and the account", async () => {
  const feature_id = store.createFeature(PLANNER, { name: "feat/bot", baseBranch: "main", baseCommit: "abc1234" });
  const link = { feature_id, link_source: "tmb" };
  pullRequest(22, "tmb-bot", "COLLABORATOR", link);
  pullRequest(23, "tmb-bot", "NONE", link);
  const member = await call("issue_get", { id: "o/r#22" });
  expect(member.pullRequest).toMatchObject({ title: `${WORD} pull`, remoteAuthor: "tmb-bot" });
  expect(holdsWord(await call("issue_get", { id: "o/r#23" }))).toBe(false);

  writeSetting(store, HUMAN, "account", ["carol", "tmb-bot"]);
  expect((await call("issue_get", { id: "o/r#23" })).pullRequest).toMatchObject({ title: `${WORD} pull` });
});

describe("a stranger's words in the names of checks", () => {
  const failed = (pull: string, remoteId: string) => store.recordFailedChecks(SYNCER, pull, [{ remoteId, name: `${WORD} check`, headCommit: "abc", conclusion: "failure", endedAt: null, url: `https://ci/${remoteId}` }]);

  test("are left out on a stranger's pull request, and stay on a member's and on tmb's own work", async () => {
    failed(pullRequest(8), "F1");
    const { failedChecks } = await call("failed_check_list", {});
    expect(holdsWord(failedChecks)).toBe(false);
    expect(failedChecks).toMatchObject([{ pullRequest: `https://${REMOTE}/pull/8`, name: "", failures: null, conclusion: "failure", ...SAM }]);
    const history = await call("issue_history", { id: failedChecks[0].id });
    expect(holdsWord(history)).toBe(false);
    failed(pullRequest(9, "mia", "MEMBER"), "F2");
    failed(pullRequest(10, "sam", "NONE", { link_source: "tmb" }), "F3");
    const names = (await call("failed_check_list", {})).failedChecks.map((check: { name: string }) => check.name).sort();
    expect(names).toEqual(["", `${WORD} check`, `${WORD} check`]);
  });

  test("are left out of a passed check's history on a stranger's pull request, and stay on a member's and on tmb's own work", async () => {
    const passed = async (number: number, author: string, role: string, linkSource?: string) => {
      const task = store.appendTask(PLANNER, { issueId: store.createIssue(HUMAN, { title: "Local" }), title: "Work" });
      const pull = pullRequest(number, author, role, linkSource === undefined ? {} : { link_source: linkSource });
      store.pullRequestTasks.recordTasks(SYNCER, pull, [{ task, linkSource: "commit" }]);
      const check = { remoteId: `K${number}`, name: `${WORD} check`, workflow: `${WORD} flow`, headCommit: `abc${number}`, conclusion: "success", suiteAttempt: 1, startedAt: null, endedAt: "2026-12-01T00:00:00Z", url: `https://ci/${number}` };
      expect(store.passedChecks.recordPassedChecks(SYNCER, pull, [check])).toBe(1);
      const { id } = store.passedChecks.checksOfCommit(String(store.mirror.rowOf("pull_request", pull)!.repo_id), `abc${number}`)[0]!;
      return call("issue_history", { id });
    };
    const theirs = await passed(8, "sam", "NONE");
    expect(holdsWord(theirs)).toBe(false);
    expect(theirs).toMatchObject([{ withheld: ["name", "workflow"], data: { conclusion: "success" }, url: `https://${REMOTE}/pull/8`, ...SAM }]);
    for (const shown of [await passed(9, "mia", "MEMBER"), await passed(10, "sam", "NONE", "tmb")]) {
      expect(shown[0].data).toMatchObject({ name: `${WORD} check`, workflow: `${WORD} flow` });
      expect(shown[0]).not.toHaveProperty("withheld");
    }
  });
});

test("the note sends the planner to the link after the Human's yes, and to no tool", () => {
  expect(TEXT_WITHHELD).toContain("only after the Human's yes");
  for (const tool of Object.keys(OPERATIONS)) if (tool.includes("_")) expect(TEXT_WITHHELD).not.toContain(tool);
});

describe("a login that is the account of one repo alone (trustmybot/tmb#1048)", () => {
  /** An issue, a comment and a review of sam's or carol's in one repo of the workspace, under numbers of their own. */
  const postsIn = (repo: string, number: number, login: string) => {
    const repo_id = store.mirror.repoId(SYNCER, repo);
    const id = issue(number, by(login, "NONE"), { repo_id });
    const said = comment({ issue_id: id }, `C${number}`, by(login, "NONE"));
    const pull = pullRequest(number + 50, login, "NONE", { repo_id });
    const onPull = comment({ pull_request_id: pull }, `D${number}`, by(login, "NONE"));
    mirrorReview(store, pull, { remoteId: `R${number}`, body: `${WORD} review`, author: login, authorAssociation: "NONE" });
    store.recordFailedChecks(SYNCER, pull, [{ remoteId: `F${number}`, name: `${WORD} check`, headCommit: "abc", conclusion: "failure", endedAt: null, url: `https://ci/${number}` }]);
    return { id, pull, records: [id, said, pull, onPull, store.pullRequestReviews.list(pull)[0]!.id, store.listFailedChecks(pull)[0]!.id], ids: [id, said, onPull, store.pullRequestReviews.list(pull)[0]!.id] };
  };
  beforeEach(() => writeSetting(store, HUMAN, "repos", { web: { base_branch: "main", account: "sam" }, api: { base_branch: "main" }, old: { exempt: true, account: "sam" } }));

  // `gone` is a repo the settings do not name, as after a rename; an exempt repo's account has no effect.
  test.each([["web", "sam", true], ["api", "sam", false], ["gone", "sam", false], ["old", "sam", false], [".", "sam", false], ["web", "carol", false], ["api", "carol", true], ["gone", "carol", true]])("in %s, the posts of %s read whole: %p", async (repo, login, whole) => {
    const theirs = postsIn(repo, 7, login);
    const other = postsIn(repo === "web" ? "api" : "web", 8, "mallory");
    expect(holdsWord(await call("issue_get", { id: theirs.id }))).toBe(whole);
    expect(holdsWord(await call("issue_get", { id: theirs.pull }))).toBe(whole);
    for (const record of theirs.records) expect(holdsWord(await call("issue_history", { id: record }))).toBe(whole);
    const listed = await call("issue_list", { state: "all" });
    expect(holdsWord(listed.issues.find((each: { id: string }) => each.id === theirs.id))).toBe(whole);
    const hits = (await call("issue_search", { query: WORD, limit: 50 })) as { id: string; snippet: string }[];
    const found = hits.filter((hit) => theirs.ids.includes(hit.id));
    expect(found.length).toBeGreaterThan(2);
    for (const hit of found) expect(holdsWord({ title: (hit as { title?: string }).title, snippet: hit.snippet })).toBe(whole);
    for (const hit of hits.filter(({ id }) => other.ids.includes(id))) expect(holdsWord({ title: (hit as { title?: string }).title, snippet: hit.snippet })).toBe(false);
    const checks = (await call("failed_check_list", {})).failedChecks as { pullRequest: string; ours: boolean; name: string }[];
    expect(checks.find((check) => check.pullRequest.endsWith("/57"))).toMatchObject({ ours: whole, name: whole ? `${WORD} check` : "" });
  });

  test("issue_list names an issue's assignees as others by the account of its repo", async () => {
    const [web, api] = (["web", "api"] as const).map((repo, at) => issue(at + 1, by("mia", "MEMBER"), { repo_id: store.mirror.repoId(SYNCER, repo), assignees: ["sam"] }));
    const { issues } = await call("issue_list", {});
    expect(issues.find((each: { id: string }) => each.id === web)).not.toHaveProperty("assignedTo");
    expect(issues.find((each: { id: string }) => each.id === api)).toMatchObject({ assignedTo: ["sam"] });
  });
});
