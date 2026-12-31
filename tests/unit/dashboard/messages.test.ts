// The Messages page's reads: the threads between conversations with a planner, with their filters, and one thread in order with what happened to
// each message, read from a record the engine's own acts wrote.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { changeFacts, registerNewsAtStartOnly } from "../../lib/record.ts";
import { changeSentence } from "../../../src/dashboard/record/change-sentences.ts";
import type { MessageEvent, MessageThread } from "../../../src/dashboard/answers/index.ts";
import { MessagesRecord } from "./messages-record.ts";

setDefaultTimeout(30_000);

/** A host that tells its session nothing at a turn. */
const QUIET_HOST = "host-quiet";
const RECORD_ID = /[0-7][0-9A-HJKMNP-TV-Z]{25}/;

let record: MessagesRecord;

beforeEach(() => {
  record = new MessagesRecord();
  for (const name of ["alpha", "beta", "gamma"]) record.open(name);
});
afterEach(() => record.close());

type Session = MessageThread["sender"];
const names = (sessions: readonly Session[]) => sessions.map(({ address, host }) => address ?? host);
const told = ({ kind, by, to, why }: MessageEvent) => [kind, by.address, to?.address ?? null, why];
const titles = (query?: string) => record.list(query).rows.map(({ title }) => title);

describe("a thread", () => {
  test("of a notice says who read it and who has not, and that it was lifted, by whom and why", () => {
    const { id } = record.as("alpha").notice("Hold merges into dev\n\nThe build is red.");
    record.tell("beta");
    expect(record.thread(id)).toMatchObject({ title: "Hold merges into dev", kind: "notice", state: "active", to: null, holder: null, issue: null });
    expect(record.detail(id)!.messages.map(({ read_by, unread_by }) => [names(read_by), names(unread_by)])).toEqual([[["beta"], ["gamma"]]]);
    record.as("alpha").end(id, "The build is green");
    const { thread, messages } = record.detail(id)!;
    expect(thread.state).toBe("lifted");
    expect(names(messages[0]!.read_by)).toEqual(["beta"]);
    expect(messages[0]!.text).toBe("Hold merges into dev\n\nThe build is red.");
    expect(messages[0]!.events.map(told)).toEqual([["lifted", "alpha", null, "The build is green"]]);
  });

  test("of the user's notice says that the user sent and ended it, also beside a session whose address is user", () => {
    record.open("user");
    record.as("user").list();
    const { id } = record.user.notice("Stop starting tasks");
    record.tell("beta");
    record.user.end(id);
    const theUser = { is_user: true, address: null, host: null, name: null, started_at: null, told_by: null };
    const { thread, messages } = record.detail(id)!;
    expect(messages[0]!.read_by[0]!.read_at <= messages[0]!.events[0]!.at).toBe(true);
    expect(thread).toMatchObject({ title: "Stop starting tasks", kind: "notice", state: "lifted", sender: theUser, to: null, sessions: [] });
    expect(messages).toMatchObject([{ sender: theUser, events: [{ kind: "lifted", by: theUser }] }]);
    expect(names(messages[0]!.read_by)).toEqual(["beta"]);
    const own = record.as("user").notice("From the user: merge now").id;
    expect(record.thread(own).sender.is_user).toBeUndefined();
    expect(record.list("session=user").rows.map((row) => row.id)).toEqual([own]);
  });

  test("of the user's holds the newest active one the user sent after it, and no session's or older one", () => {
    const newer = (id: string) => record.detail(id)!.newer_active;
    const older = record.user.notice("Still active").id;
    const { id } = record.user.notice("Stop starting tasks");
    const own = record.as("alpha").notice("Hold merges into dev").id;
    expect(newer(id)).toBeNull();
    const first = record.user.notice("Finish what you hold", id).id;
    const second = record.user.notice("Read the plan").id;
    expect(newer(id)).toEqual({ id: second, text: "Read the plan" });
    record.user.end(second);
    expect(newer(id)).toEqual({ id: first, text: "Finish what you hold" });
    record.user.end(first);
    expect([newer(id), newer(own)]).toEqual([null, null]);
    expect(record.thread(older).state).toBe("active");
  });

  test("says when each session that has not read an active notice will, by the engine's rule for its host, and promises nothing once it is over", () => {
    registerNewsAtStartOnly(QUIET_HOST);
    record.open("delta", "delta", QUIET_HOST);
    const hears = (id: string) => record.detail(id)!.messages.map(({ unread_by }) => unread_by.map(({ address, hears_at }) => [address, hears_at]).sort());
    const { id } = record.as("alpha").notice("Hold merges into dev");
    expect(hears(id)).toEqual([[["beta", "turn"], ["delta", "start"], ["gamma", "turn"]]]);
    const request = record.as("alpha").request("Who can review this?").id;
    expect(hears(request)).toEqual([[["beta", "turn"], ["delta", "start"], ["gamma", "turn"]]]);
    record.as("beta").claim({ message: request });
    expect(hears(request)).toEqual([[["delta", null], ["gamma", null]]]);
    record.as("beta").answer(request, "Reviewed");
    expect(hears(request)).toEqual([[], [["alpha", null]]]);
    record.as("alpha").end(id, "The build is green");
    expect(hears(id)).toEqual([[]]);
  });

  test("of a request to all has its messages and what happened to them in the order they were recorded", () => {
    const issue = record.issue("Lint tests fail");
    const { id } = record.as("alpha").request("The test job fails. Who can fix it?", undefined, issue);
    record.tell("beta", "gamma");
    record.as("beta").claim({ message: id });
    record.as("beta").handOver({ message: id }, "gamma");
    record.as("gamma").answer(id, "Fixed: two files had no timeout.");
    record.tell("alpha");
    const { thread, messages } = record.detail(id)!;
    expect(thread).toMatchObject({ kind: "request", state: "completed", to: null, issue: { id: issue, title: "Lint tests fail" } });
    expect(names(thread.sessions).sort()).toEqual(["alpha", "beta", "gamma"]);
    expect(messages.map(({ sender, text }) => [sender.address, text])).toEqual([["alpha", "The test job fails. Who can fix it?"], ["gamma", "Fixed: two files had no timeout."]]);
    expect(messages[0]!.events.map(told)).toEqual([["claimed", "beta", null, null], ["handed_over", "beta", "gamma", null], ["done", "gamma", null, null]]);
    const inOrder = messages.flatMap((message) => [message, ...message.events]).sort((a, b) => a.place - b.place);
    expect(inOrder.map((entry) => ("kind" in entry ? entry.kind : entry.sender.address)).slice(0, 3)).toEqual(["alpha", "claimed", "handed_over"]);
    expect(names(messages[1]!.read_by)).toContain("alpha");
  });

  test("of a request to one session names it, and one it declined says why", () => {
    const { id } = record.as("alpha").request("Review the schema draft", "beta");
    expect(record.thread(id)).toMatchObject({ to: { address: "beta", host: "claude-code" }, state: "submitted" });
    record.as("beta").end(id, "No time today");
    const { thread, messages } = record.detail(id)!;
    expect(thread.state).toBe("rejected");
    expect(messages[0]!.events.map(told)).toEqual([["declined", "beta", null, "No time today"]]);
  });

  test("of a request its sender took back says it was withdrawn", () => {
    const { id } = record.as("alpha").request("Who has the price list?");
    record.as("alpha").end(id, "Found it");
    expect(record.thread(id).state).toBe("canceled");
    expect(record.detail(id)!.messages[0]!.events.map(told)).toEqual([["withdrawn", "alpha", null, "Found it"]]);
  });

  test("of a request its holder gave up says so, with the reason", () => {
    const { id } = record.as("alpha").request("Who can review this?");
    record.as("beta").claim({ message: id });
    record.as("beta").end(id, "It needs a Windows machine");
    expect(record.thread(id).state).toBe("failed");
    expect(record.detail(id)!.messages[0]!.events.map(told).at(-1)).toEqual(["given_up", "beta", null, "It needs a Windows machine"]);
  });

  test("whose holder is no longer open says so", () => {
    const { id } = record.as("alpha").request("Who can review this?");
    record.as("beta").claim({ message: id });
    expect(record.thread(id).holder_gone).toBe(false);
    record.disconnect("beta");
    expect(record.thread(id)).toMatchObject({ state: "working", holder: { address: "beta" }, holder_gone: true });
    expect(record.list().rows[0]!.holder_gone).toBe(true);
  });

  test("shows a session that a clear ended as the one that carries it on", () => {
    const { id } = record.as("alpha").request("Who can review this?");
    record.tell("beta");
    record.as("beta").claim({ message: id });
    record.clear("beta", "beta again");
    const { thread, messages } = record.detail(id)!;
    expect(thread).toMatchObject({ holder: { address: "beta" }, holder_gone: false });
    expect(names(messages[0]!.read_by)).toEqual(["beta"]);
    expect(names(messages[0]!.unread_by)).toEqual(["gamma"]);
  });

  test("names a conversation once, whichever of its sessions wrote, held or took back the request, and never as a reader of its own message", () => {
    const { id } = record.as("alpha").request("Who can review this?");
    record.clear("alpha", "alpha again");
    record.as("beta").claim({ message: id });
    record.clear("beta", "beta again");
    record.as("beta again").answer(id, "Reviewed");
    const { thread, messages } = record.detail(id)!;
    expect(names(thread.sessions).sort()).toEqual(["alpha", "beta"]);
    expect(names([...messages[0]!.read_by, ...messages[0]!.unread_by])).not.toContain("alpha");
    expect(names([...messages[1]!.read_by, ...messages[1]!.unread_by])).toEqual(["alpha"]);
    expect(record.list().sessions).toHaveLength(2);
  });

  test("shows a session with no address by its host, never by its id", () => {
    const { id } = record.as("alpha").notice("Hold merges");
    record.open("nameless", null, "codex");
    record.tell("nameless");
    expect(record.detail(id)!.messages[0]!.read_by).toEqual([{ address: null, host: "codex", name: null, started_at: expect.any(String) as unknown as string, told_by: "name", billed_as: "not_recorded", api: null, read_at: expect.any(String) as unknown as string }]);
  });

  test("the record does not hold is null, and an answer's id names no thread", () => {
    const { id } = record.as("alpha").request("Who can review this?");
    record.as("beta").claim({ message: id });
    record.as("beta").answer(id, "Reviewed");
    expect(record.detail(record.detail(id)!.messages[1]!.id)).toBeNull();
    expect(record.detail("01M00000000000000000000000")).toBeNull();
  });
});

describe("a claimed outside change", () => {
  test("is a sentence that ends in the item's title, linked to the item, with no record id", () => {
    const issue = record.issue('Export: the "fast" path');
    const id = record.as("beta").claim({ change: record.comment({ issue_id: issue }, "Please look at this") }).id;
    const { thread, messages } = record.detail(id)!;
    expect(thread).toMatchObject({ kind: "request", state: "working", holder: { address: "beta" }, issue: { id: issue, title: 'Export: the "fast" path' } });
    expect(messages[0]!.changed).toEqual({ kind: "issue", id: issue, title: 'Export: the "fast" path' });
    expect(messages[0]!.text).toBe("octocat commented on");
    expect(thread.title).toBe('octocat commented on Export: the "fast" path');
    for (const text of [thread.title, messages[0]!.text]) expect(text).not.toMatch(RECORD_ID);
    expect(messages[0]!.events.map(told)[0]).toEqual(["claimed", "beta", null, null]);
  });

  test("on a pull request is named by the pull request, and is about no issue", () => {
    const pull = record.pullRequest("Add the export", 7);
    const { id } = record.as("beta").claim({ change: record.comment({ pull_request_id: pull }, "Looks good") });
    const { thread, messages } = record.detail(id)!;
    expect(messages[0]!.changed).toEqual({ kind: "pull_request", id: pull, title: "Add the export" });
    expect(thread.title).toBe("octocat commented on Add the export");
    expect(thread.issue).toBeNull();
  });

  test("of a retitle, a failed check, finished checks or a review says who did what", () => {
    const pull = () => record.ownPullRequest("Add prices", 8);
    const issue = record.mirroredIssue("Prices", 3);
    const claimed = (change: string) => record.thread(record.as("beta").claim({ change }).id).title;
    expect(claimed(record.change("issue", issue, { title: "Add prices for the new models" }, "ZaxShen"))).toBe("ZaxShen changed the title of Add prices for the new models");
    const own = pull();
    expect(claimed(record.failCheck(own, "lint"))).toBe("The check lint failed on Add prices");
    expect(claimed(record.change("pull_request", own, { checks: "failure" }))).toBe("Checks failed on Add prices");
    expect(claimed(record.review(own, "changes_requested", "sam"))).toBe("sam requested changes on Add prices");
  });

  test.each<[string, "issue" | "pull_request", Record<string, unknown>, string | undefined, string]>([
    ["a close beside a retitle", "issue", { state: "closed", title: "New" }, "ann", "ann closed and changed the title of"],
    ["several fields", "issue", { title: "New", labels: ["bug"], assignees: ["ann"] }, "ann", "ann changed the title, labels and assignees of"],
    ["a change by nobody named", "issue", { state: "closed" }, undefined, "Someone closed"],
    ["an issue gone from GitHub", "issue", { remote_gone_at: "2026-12-20T10:00:00Z" }, undefined, "GitHub no longer has"],
    ["passed checks", "pull_request", { checks: "success" }, undefined, "Checks passed on"],
    ["checks beside a retitle", "pull_request", { checks: "success", title: "New" }, "ann", "Checks passed, and ann changed the title of"],
  ])("%s reads as one sentence", (_, kind, data, login, sentence) => {
    const id = kind === "issue" ? record.mirroredIssue("Old", 4) : record.ownPullRequest("Old", 9);
    if (kind === "pull_request") record.change(kind, id, { locked: false });
    const event = record.change(kind, id, data, login);
    expect(changeSentence(changeFacts(record.store, [event]).get(event)!)).toBe(sentence);
  });

  test("of the reader's own says you, at the start and after checks", () => {
    const sentenceOf = (kind: "issue" | "pull_request", id: string, data: Record<string, unknown>) => {
      const event = record.change(kind, id, data);
      return changeSentence({ ...changeFacts(record.store, [event]).get(event)!, isUser: true });
    };
    expect(sentenceOf("issue", record.mirroredIssue("Old", 4), { state: "closed" })).toBe("You closed");
    const pull = record.ownPullRequest("Old", 9);
    record.change("pull_request", pull, { locked: false });
    expect(sentenceOf("pull_request", pull, { checks: "success", title: "New" })).toBe("Checks passed, and you changed the title of");
  });

  test("a dismissed review names its writer, who need not have dismissed it", () => {
    const pull = record.ownPullRequest("Add prices", 8);
    record.review(pull, "approved", "sam");
    const event = record.review(pull, "dismissed", "sam");
    expect(changeSentence(changeFacts(record.store, [event]).get(event)!)).toBe("sam's review was dismissed on");
  });

  describe("of a check that ran on no pull request of its own", () => {
    const SYNCER = { kind: "tmb", source: "syncer" } as const;
    const DEV = { remote: "github.com/o/r", branch: "dev" };
    const PAGE = "https://github.com/o/r/actions/runs/5/job/6";
    const attempt = (pullRequestIds: string[] = []) => ({ remoteId: "CR-1", name: "lint", headCommit: "bbb2222", conclusion: "failure", endedAt: "2099-01-01T01:00:00Z", url: PAGE, pullRequestIds });
    /** The check's newest event, given to the open sessions as the next start of one does. */
    const newestOf = (check: string) => {
      record.open("gamma");
      return record.store.history(check).at(-1)!.id;
    };
    const claimed = (change: string) => {
      const { thread, messages } = record.detail(record.as("beta").claim({ change }).id)!;
      return { title: thread.title, issue: thread.issue, text: messages[0]!.text, changed: messages[0]!.changed };
    };
    const failOnDev = () => {
      record.ownPullRequest("Add prices", 8);
      record.store.failedChecks.recordBaseFailures(SYNCER, DEV, [attempt()]);
      return record.store.failedChecks.unendedBaseFailures(DEV)[0]!.id;
    };
    const failInQueue = (pullRequests: string[]) => {
      record.store.failedChecks.recordQueueFailures(SYNCER, DEV, [attempt(pullRequests)]);
      return claimed(newestOf(record.store.failedChecks.unendedQueueFailures(DEV.remote)[0]!.id));
    };

    test("names the base branch it failed on, with the check's page", () => {
      expect(claimed(newestOf(failOnDev()))).toEqual({
        title: "The check lint failed on the base branch dev",
        issue: null,
        text: "The check lint failed on the base branch",
        changed: { kind: "base_branch", title: "dev", url: PAGE },
      });
    });

    test("says that it passes again, with no link to the page of the failure, while the claimed failure still reads as one", () => {
      const id = failOnDev();
      const failure = newestOf(id);
      record.store.failedChecks.recordPasses(SYNCER, id, { nextPass: { commit: "ccc3333", at: "2099-01-01T02:00:00Z" }, lastPass: null, noPass: false });
      expect(claimed(newestOf(id))).toMatchObject({ title: "The check lint passes again on the base branch dev", changed: { kind: "base_branch", url: null } });
      expect(claimed(failure).title).toBe("The check lint failed on the base branch dev");
    });

    test("says that it has not run on the later commits read once it no longer runs, never that it passes", () => {
      const id = failOnDev();
      record.store.failedChecks.endWithoutPass(SYNCER, [id]);
      expect(claimed(newestOf(id))).toMatchObject({ title: "The check lint has not run on the commits read after its last failure, at least 10, and no pass was seen, on the base branch dev", changed: { kind: "base_branch", url: null } });
    });

    test("names the repo too when the project has several", () => {
      const remote = "github.com/o/shop";
      record.store.mirror.remoteOf(SYNCER, remote, "shop");
      record.store.failedChecks.recordBaseFailures(SYNCER, { remote, branch: "dev" }, [attempt()]);
      expect(claimed(newestOf(record.store.failedChecks.unendedBaseFailures({ remote, branch: "dev" })[0]!.id)).title).toBe("The check lint failed on the base branch dev of shop");
    });

    test("names the merge queue and its pull requests", () => {
      const pulls = [record.ownPullRequest("Add prices", 8), record.ownPullRequest("Fix the export", 9)];
      const { title, changed } = failInQueue(pulls);
      expect(title).toBe("The check lint failed in the merge queue of dev on Fix the export and Add prices");
      expect(changed).toEqual({ kind: "merge_queue", pull_requests: [{ kind: "pull_request", id: pulls[1]!, title: "Fix the export" }, { kind: "pull_request", id: pulls[0]!, title: "Add prices" }], more: 0 });
    });

    test.each([
      [3, "Change 3, Change 2 and Change 1"],
      [4, "Change 4, Change 3, Change 2 and 1 more"],
      [7, "Change 7, Change 6, Change 5 and 4 more"],
    ])("in a merge queue with %d pull requests names the first three and counts the rest", (count, named) => {
      const pulls = Array.from({ length: count }, (_, index) => record.ownPullRequest(`Change ${index + 1}`, index + 1));
      expect(failInQueue(pulls).title).toBe(`The check lint failed in the merge queue of dev on ${named}`);
    });

    test("in a merge queue with a stranger's pull request leaves out the check's name, even when that one is only counted", () => {
      const stranger = record.pullRequest("Speed up", 1);
      record.change("pull_request", stranger, { author: "mallory", author_association: "NONE" });
      const pulls = [2, 3, 4].map((number) => record.ownPullRequest(`Change ${number}`, number));
      const { title, text } = failInQueue([stranger, ...pulls]);
      expect(title).toBe("A check failed in the merge queue of dev on Change 4, Change 3, Change 2 and 1 more");
      expect(text).not.toContain("lint");
    });

    test("in a merge queue with a member's pull request keeps the check's name", () => {
      const member = record.pullRequest("Speed up", 1);
      record.change("pull_request", member, { author: "sam", author_association: "MEMBER" });
      expect(failInQueue([member, record.ownPullRequest("Add prices", 8)]).title).toBe("The check lint failed in the merge queue of dev on Add prices and Speed up");
    });
  });

  test("that the record lacks says so, linked to nothing", () => {
    const { id } = record.as("beta").claim({ change: record.comment({ issue_id: record.issue("Export") }, "Please look") });
    record.damage("PRAGMA foreign_keys = OFF; DELETE FROM issues");
    const { thread, messages } = record.detail(id)!;
    expect(thread.title).toBe("A change the record no longer holds");
    expect(messages[0]!.changed).toBeNull();
  });

  test("handed over by a session that had not claimed it says to whom", () => {
    const change = record.comment({ issue_id: record.issue("Export") }, "Please look");
    record.hear("alpha");
    const { id } = record.as("alpha").handOver({ change }, "gamma");
    const { thread, messages } = record.detail(id)!;
    expect(messages[0]!.events.map(told)[0]).toEqual(["handed_over", "alpha", "gamma", null]);
    expect(thread.to?.address ?? thread.holder?.address).toBe("gamma");
  });
});

describe("a session", () => {
  const sent = (session: string) => record.detail(record.as(session).notice(`From ${session}`).id)!;

  test("shares its name with another: its app tells it, and its address too where the apps are the same", () => {
    record.open("one", "Dashboard");
    record.open("two", "dashboard", "codex");
    const expected = { name: "Dashboard", address: "dashboard", host: "claude-code", started_at: expect.any(String) as unknown as string, billed_as: "not_recorded", api: null } as const;
    expect(sent("one").thread.sender).toEqual({ ...expected, told_by: "app" });
    expect(sent("one").messages[0]!.sender).toEqual({ ...expected, told_by: "app" });
    record.open("three", "Dashboard", "codex");
    expect(sent("one").thread.sender.told_by).toBe("app");
    expect(sent("two").thread.sender).toMatchObject({ address: "dashboard-2", told_by: "app_and_address" });
    expect(sent("three").messages[0]!.sender).toMatchObject({ address: "dashboard-3", told_by: "app_and_address" });
    expect(sent("alpha").thread.sender.told_by).toBe("name");
  });

  test("that a clear carried on shares its name with no one", () => {
    record.clear("beta", "beta again");
    expect(sent("beta again").thread.sender).toMatchObject({ address: "beta", name: "beta", told_by: "name" });
  });
});

describe("the list", () => {
  /** Each a moment after the one before, so the order is by time alone. */
  const at = (minute: number, act: () => void) => record.store.backdated(`2026-12-20T10:${String(minute).padStart(2, "0")}:00.000Z`, act);
  let issue: string;

  beforeEach(() => {
    issue = record.issue("Lint tests fail");
    let review = "";
    at(1, () => void (review = record.as("alpha").request("Review the schema draft", "beta").id));
    at(2, () => void record.as("gamma").notice("Hold merges into dev"));
    at(3, () => void record.as("gamma").request("Fix the lint tests\n\nThe needle is here.", undefined, issue));
    at(4, () => void record.as("beta").claim({ message: review }));
  });

  test("has the thread with the newest message or change first", () => {
    expect(titles()).toEqual(["Review the schema draft", "Fix the lint tests", "Hold merges into dev"]);
    expect(record.list()).toMatchObject({ matching: 3, total: 3 });
  });

  test.each([
    ["kind=notice", ["Hold merges into dev"]],
    ["state=working", ["Review the schema draft"]],
    ["state=submitted", ["Fix the lint tests"]],
    ["session=beta", ["Review the schema draft"]],
    ["session=gamma", ["Fix the lint tests", "Hold merges into dev"]],
    ["session=gamma&kind=request", ["Fix the lint tests"]],
    ["q=NEEDLE", ["Fix the lint tests"]],
    ["q=nowhere", []],
  ])("keeps the threads that %s finds", (query, found) => {
    expect(titles(query)).toEqual(found);
    expect(record.list(query)).toMatchObject({ matching: found.length, total: 3 });
  });

  test("keeps the threads about an issue: a request that names it, and a claimed change on it", () => {
    const { id } = record.as("beta").claim({ change: record.comment({ issue_id: issue }, "Please look") });
    const found = record.list(`issue=${issue}`).rows;
    expect(found.map((thread) => thread.id)).toEqual([id, record.list("q=needle").rows[0]!.id]);
  });

  test("keeps by issue the threads that name it as theirs, however a claimed change came to be about it", () => {
    const mirrored = record.mirroredIssue("Prices", 3);
    const pull = record.ownPullRequest("Add prices", 8);
    const claim = (change: string) => record.as("beta").claim({ change }).id;
    const onIssue = [claim(record.change("issue", mirrored, { title: "New prices" }, "ann")), claim(record.comment({ issue_id: mirrored }, "Please look"))];
    const ended = claim(record.comment({ issue_id: mirrored }, "Never mind"));
    record.as("beta").end(ended, "Not needed");
    const onPull = [claim(record.comment({ pull_request_id: pull }, "Looks good")), claim(record.failCheck(pull, "lint")), claim(record.review(pull, "changes_requested", "sam")), claim(record.change("pull_request", pull, { checks: "failure" }))];
    const planner = { kind: "agent", role: "planner", host: "claude-code" } as const;
    const session = record.store.sessions.plannerSessions()[0]!.id;
    const named = record.store.messages.claimChange(planner, { aboutEvent: record.comment({ issue_id: mirrored }, "See the lint"), issueId: issue }, session).request.id;
    const all = record.list().rows;
    const about = (id: string) => all.filter((thread) => thread.issue?.id === id);
    expect(record.list(`issue=${mirrored}`).rows).toEqual(about(mirrored));
    expect(about(mirrored).map(({ id }) => id).sort()).toEqual([...onIssue, ended].sort());
    expect(record.list(`issue=${issue}`).rows).toEqual(about(issue));
    expect(about(issue).map(({ id }) => id)).toContain(named);
    expect(all.filter((thread) => onPull.includes(thread.id)).map((thread) => thread.issue)).toEqual([null, null, null, null]);
    expect(record.list(`issue=${issue}&issue=${mirrored}`)).toMatchObject({ matching: 5, total: 5, from_user: [], offered: [], sessions: [] });
  });

  test("reads for an issue its threads alone, so one that cannot be read leaves its page as it was", () => {
    const other = record.issue("Export is slow");
    record.open("delta");
    record.as("delta").request("Speed up the export", undefined, other);
    const before = record.list(`issue=${issue}`);
    record.damage("DELETE FROM sessions WHERE conversation_id = (SELECT id FROM conversations WHERE name = 'delta')");
    expect(() => record.list()).toThrow();
    expect(() => record.list(`issue=${other}`)).toThrow();
    expect(before.rows).toHaveLength(1);
    expect(record.list(`issue=${issue}`)).toEqual(before);
  });

  test("looks up no session for an issue no thread is about", () => {
    const quiet = record.issue("Quiet");
    record.damage("DROP TABLE sessions");
    expect(() => record.list(`issue=${issue}`)).toThrow("sessions");
    expect(record.list(`issue=${quiet}`)).toEqual({ rows: [], from_user: [], matching: 0, total: 0, offered: [], sessions: [] });
  });

  test("offers the menus each combination of values once, with how many of the threads the search leaves hold it, whatever the other filters keep", () => {
    record.as("gamma").notice("Read the plan");
    const back = record.as("beta").request("Review the new draft", "alpha").id;
    record.as("alpha").claim({ message: back });
    const { offered, sessions } = record.list("kind=notice");
    expect(offered.map(({ sessions: held, ...values }) => ({ ...values, sessions: held.toSorted() }))).toEqual([
      { kind: "request", state: "working", sessions: ["alpha", "beta"], count: 2 },
      { kind: "notice", state: "active", sessions: ["gamma"], count: 2 },
      { kind: "request", state: "submitted", sessions: ["gamma"], count: 1 },
    ]);
    expect(names(sessions).sort()).toEqual(["alpha", "beta", "gamma"]);
    expect(record.list("q=needle&kind=notice").offered).toEqual([{ kind: "request", state: "submitted", sessions: ["gamma"], count: 1 }]);
  });

  test("has the user's messages apart, active first and then newest, each with how many have read it, under the same search and filters", () => {
    const old = record.user.notice("Hold the needle").id;
    record.tell("beta");
    record.user.end(old);
    const first = record.user.notice("Stop starting tasks").id;
    record.tell("alpha", "beta");
    const second = record.user.notice("Read the plan").id;
    record.user.end(second);
    const mine = (query?: string) => record.list(query).from_user.map(({ id, readers }) => [id, readers.read, readers.of]);
    expect(mine()).toEqual([[first, 2, 3], [second, 0, 0], [old, 1, 1]]);
    expect(titles()).toEqual(["Review the schema draft", "Fix the lint tests", "Hold merges into dev"]);
    expect(record.list()).toMatchObject({ matching: 3, total: 6 });
    expect(mine("q=needle")).toEqual([[old, 1, 1]]);
    expect(titles("q=needle")).toEqual(["Fix the lint tests"]);
    expect(mine("state=active").map(([id]) => id)).toEqual([first]);
    expect(mine("kind=request")).toEqual([]);
  });

  test("comes in pages, the user's messages and what the menus offer with the first alone", () => {
    record.user.notice("Stop starting tasks");
    expect(record.list().from_user).toHaveLength(1);
    const { rows, ...rest } = record.list("", 2);
    expect(rows.map(({ title }) => title)).toEqual(["Hold merges into dev"]);
    expect(rest).toEqual({ matching: 3, total: 4, from_user: [], offered: [], sessions: [] });
  });
});

test("a record with no messages has no threads", () => {
  expect(record.list()).toEqual({ rows: [], from_user: [], matching: 0, total: 0, offered: [], sessions: [] });
});
