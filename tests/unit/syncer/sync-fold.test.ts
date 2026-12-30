// The syncer's folding half: the remote's changes folded into the record, on made-up answers.
import { beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import type { RemoteIssueWriter } from "../../../src/engine/index.ts";
import type { SyncSettings } from "../../../src/engine/workspace/index.ts";
import { Folder, syncProject, UNTITLED } from "../../../src/syncer/index.ts";
import { unsetSetting } from "../../lib/record.ts";
import { changes, dir, eventCount, item, nothingChanged, recordedAsk, set, settings, setUpEachTest, withStore } from "../../lib/sync-fixtures.ts";

setDefaultTimeout(30_000);
setUpEachTest();

describe("folding the remote into the record", () => {
  test("each item comes in once, as an event by tmb's syncer naming the account that wrote it", () => {
    const count = withStore((store) => new Folder(store, ".").fold(changes()));
    expect(count).toEqual({ created: 5, updated: 0, skipped: 0 });
    withStore((store) => {
      const [summary] = store.listIssues();
      const issue = store.getIssue(summary!.id)!;
      expect(issue).toMatchObject({ title: "Mirror the remote", milestone: "Level 1", labels: ["type/feature"], remoteUrl: "https://github.com/trustmybot/tmb/issues/1", remoteGoneAt: null });
      expect(store.history(issue.id).map((event) => event.actor)).toEqual([{ kind: "tmb", source: "syncer", remote: "octocat" }]);
      const [comment] = store.listComments(issue.id);
      expect(comment).toMatchObject({ kind: "comment", body: "first words", remoteAuthor: "octocat" });
      expect(store.search("words").map((hit) => hit.id)).toEqual([comment!.id]);
    });
  });

  test("an issue and a comment keep the remote's own opened time, and a row brought in without it gets it once", () => {
    const opened = "2025-03-01T12:00:00Z";
    const old = changes();
    old.issues[0] = { ...old.issues[0]!, createdAt: opened };
    old.comments[0] = { ...old.comments[0]!, createdAt: opened };
    withStore((store) => new Folder(store, ".").fold(old));
    withStore((store) => {
      expect(store.mirror.findMirrored("issue", "I1")).toMatchObject({ remote_created_at: opened });
      expect(store.mirror.findMirrored("comment", "C1")).toMatchObject({ remote_created_at: opened, updated_at: null });
    });
    // As a row the syncer brought in before the column was there.
    withStore((store) => {
      store.mirror.updateMirrored({ kind: "tmb", source: "upgrade" }, "issue", store.mirror.findMirrored("issue", "I1")!.id, { remote_created_at: null });
      store.mirror.updateMirrored({ kind: "tmb", source: "upgrade" }, "comment", store.mirror.findMirrored("comment", "C1")!.id, { remote_created_at: null });
    });
    const count = withStore((store) => new Folder(store, ".").fold(old));
    expect(count).toEqual({ created: 0, updated: 2, skipped: 0 });
    withStore((store) => {
      expect(store.mirror.findMirrored("issue", "I1")).toMatchObject({ remote_created_at: opened });
      // Filling in the opened time is not an edit of the comment.
      expect(store.mirror.findMirrored("comment", "C1")).toMatchObject({ remote_created_at: opened, updated_at: null });
    });
  });

  test("a close folded from the remote is not refused by an open task, and leaves the task open (trustmybot/tmb#438)", () => {
    withStore((store) => new Folder(store, ".").fold(changes()));
    const taskId = withStore((store) => {
      const [summary] = store.listIssues();
      return store.appendTask({ kind: "agent", role: "planner", host: "host-a" }, { issueId: summary!.id, title: "under way", state: "in_progress" });
    });
    const closed = changes();
    closed.issues[0] = { ...closed.issues[0]!, state: "closed", stateReason: "completed", remoteUpdatedAt: "2026-11-28T00:00:00Z" };
    withStore((store) => new Folder(store, ".").fold(closed));
    withStore((store) => {
      const [summary] = store.listIssues();
      expect(store.getIssue(summary!.id)!.state).toBe("closed");
      expect(store.getTask(taskId)!.state).toBe("in_progress");
    });
  });

  test("in open-only mode, a held open issue that comes back closed under a new id gets a new row linked to the old as duplicate_of", () => {
    withStore((store) => new Folder(store, ".", true).fold(changes()));
    const oldId = withStore((store) => store.mirror.findMirrored("issue", "I1")!.id);
    const moved = { ...changes().issues[0]!, remoteId: "I9", remote: "github.com/trustmybot/other", url: "https://github.com/trustmybot/other/issues/9", state: "closed" as const, stateReason: "completed" };
    withStore((store) => new Folder(store, ".", true).replaced("issue", oldId, moved, "2026-11-28T00:00:00Z"));
    withStore((store) => {
      expect(store.mirror.findMirrored("issue", "I1")).toMatchObject({ id: oldId, remote_gone_at: "2026-11-28T00:00:00Z" });
      const next = store.mirror.findMirrored("issue", "I9");
      expect(next).toMatchObject({ state: "closed", remote_gone_at: null });
      expect(store.getIssue(next!.id)!.links).toContainEqual(expect.objectContaining({ issueId: next!.id, kind: "duplicate_of", targetId: oldId }));
    });
    // A closed issue never held is still skipped in open-only mode.
    const stranger = { ...changes().issues[0]!, remoteId: "I10", number: 10, url: "https://github.com/trustmybot/tmb/issues/10", state: "closed" as const };
    const count = withStore((store) => new Folder(store, ".", true).fold(changes({ milestones: [], issues: [stranger], comments: [], pullRequests: [] })));
    expect(count.skipped).toBe(1);
  });

  test("a change on the remote writes only what changed, found by the remote's id after a move", () => {
    withStore((store) => new Folder(store, ".").fold(changes()));
    const moved = changes();
    moved.issues[0] = { ...moved.issues[0]!, title: "Renamed", state: "closed", stateReason: "completed", remote: "github.com/trustmybot/other", url: "https://github.com/trustmybot/other/issues/9", remoteUpdatedAt: "2026-11-27T00:00:00Z" };
    moved.comments[0] = { ...moved.comments[0]!, body: "edited words" };
    const count = withStore((store) => new Folder(store, ".").fold(moved));
    expect(count.updated).toBe(2);
    withStore((store) => {
      const [summary] = store.listIssues();
      expect(store.listIssues()).toHaveLength(1);
      const events = store.history(summary!.id);
      expect(events.at(-1)!.data).toEqual({
        title: "Renamed",
        state: "closed",
        state_reason: "completed",
        remote_url: "https://github.com/trustmybot/other/issues/9",
        // The event names the remote by its remotes row, which the mirror reads back as its text (trustmybot/tmb#467).
        remote: store.mirror.remoteOf({ kind: "tmb", source: "syncer" }, "github.com/trustmybot/other"),
        remote_updated_at: "2026-11-27T00:00:00Z",
      });
      expect(store.mirror.rowOf("issue", summary!.id)?.remote).toBe("github.com/trustmybot/other");
      expect(events.at(-1)!.actor).toEqual({ kind: "tmb", source: "syncer" });
      expect(store.listComments(summary!.id)[0]!.body).toBe("edited words");
    });
  });

  test("an issue mirrored for the first time names the repo the syncer polls, and one already held keeps its own (trustmybot/tmb#466)", () => {
    withStore((store) => new Folder(store, "web").fold(changes()));
    withStore((store) => {
      const web = store.mirror.repoId({ kind: "tmb", source: "syncer" }, "web");
      expect(store.getIssue(store.mirror.findMirrored("issue", "I1")!.id)?.repoId).toBe(web);
    });
    const issueEvents = () => withStore((store) => store.history(store.mirror.findMirrored("issue", "I1")!.id).length);
    const before = issueEvents();
    const count = withStore((store) => new Folder(store, "api").fold(changes()));
    expect(count).toEqual({ created: 0, updated: 0, skipped: 0 });
    expect(issueEvents()).toBe(before);
    withStore((store) => {
      const web = store.mirror.repoId({ kind: "tmb", source: "syncer" }, "web");
      expect(store.getIssue(store.mirror.findMirrored("issue", "I1")!.id)?.repoId).toBe(web);
    });
  });

  test("a local issue, a note and a decision are never touched", () => {
    const local = withStore((store) => {
      const id = store.createIssue({ kind: "human" }, { title: "Mirror the remote", body: "mine" });
      store.appendComment({ kind: "human" }, { issueId: id, kind: "decision", body: "keep it local" });
      return id;
    });
    withStore((store) => new Folder(store, ".").fold(changes()));
    withStore((store) => {
      expect(store.history(local)).toHaveLength(1);
      expect(store.listComments(local).map((one) => one.kind)).toEqual(["decision"]);
      expect(() => store.mirror.updateMirrored({ kind: "tmb", source: "syncer" }, "issue", local, { title: "x" })).toThrow(/local/);
      const decision = store.listComments(local)[0]!;
      expect(() => store.mirror.updateMirrored({ kind: "tmb", source: "syncer" }, "comment", decision.id, { body: "x" })).toThrow(/local/);
    });
  });

  test("a mirrored edit that settles the last outcome closes a merged issue on the remote; one that settles nothing does not", async () => {
    const settled = "## Required outcomes\n- [x] it works";
    const sync = async (body: string, day: number) => {
      const next = changes();
      next.issues[0] = { ...next.issues[0]!, body, remoteUpdatedAt: `2026-12-0${day}T00:00:00Z` };
      const writes: unknown[] = [];
      const writer: RemoteIssueWriter = async (_target, edit) => {
        writes.push(edit);
        return { ok: true, issue: { title: next.issues[0]!.title, body, state: "closed", stateReason: "completed", status: null, statusCategory: null, milestoneRemoteId: null, remoteUpdatedAt: `2026-12-0${day}T01:00:00Z` } };
      };
      await withStore(async (store) => {
        const folder = new Folder(store, ".");
        folder.fold(next);
        await folder.closeSettledIssues(writer);
      });
      return writes;
    };
    const held = () => withStore((store) => store.mirror.findMirrored("issue", "I1")!);
    await sync("## Required outcomes\n- [ ] it works", 1);
    withStore((store) => {
      const taskId = store.appendTask({ kind: "agent", role: "planner", host: "host-a" }, { issueId: held().id, title: "work", state: "in_progress" });
      store.updateTask({ kind: "human" }, taskId, { state: "done", move: { cause: "merged", causeRef: null } });
    });
    expect(await sync("## Required outcomes\n- [ ] it works\n\nA note.", 2)).toEqual([]);
    expect(await sync(settled, 3)).toEqual([{ state: "closed" }]);
    expect(held().state).toBe("closed");
    // Reopened on the remote, then edited without settling anything: it stays open.
    expect(await sync(`${settled}\n\nReopened.`, 4)).toEqual([]);
    expect(held().state).toBe("open");
  });

  test("a blank title still makes an issue, and a blank comment is skipped", () => {
    const blank = changes();
    blank.issues[0] = { ...blank.issues[0]!, title: "  " };
    blank.comments[0] = { ...blank.comments[0]!, body: "" };
    withStore((store) => new Folder(store, ".").fold(blank));
    withStore((store) => {
      expect(store.listIssues()[0]!.title).toBe(UNTITLED);
      expect(store.listComments(store.listIssues()[0]!.id)).toEqual([]);
    });
  });
});

describe("what comes in under each preset, in the order of the rules (trustmybot/tmb#1040)", () => {
  type Post = { author?: string | null; role?: string | null; body?: string; assignees?: string[]; reviewers?: string[]; state?: "open" | "closed"; head?: string };
  const URL_BASE = "https://github.com/trustmybot/tmb";
  const written = ({ author = "eve", role = "NONE", body = "" }: Post) => ({ author, authorAssociation: role, body });
  const issue = (number: number, post: Post = {}) => ({ ...changes().issues[0]!, ...item(`I${number}`, `${URL_BASE}/issues/${number}`), ...written(post), number, title: `issue ${number}`, state: post.state ?? "open", assignees: post.assignees ?? [], milestoneRemoteId: null });
  const pull = (number: number, post: Post = {}) => ({ ...changes().pullRequests[0]!, ...item(`P${number}`, `${URL_BASE}/pull/${number}`), ...written(post), number, title: `pull ${number}`, state: post.state ?? "open", assignees: post.assignees ?? [], requestedReviewers: post.reviewers ?? [], headBranch: post.head ?? `branch-${number}` });
  const comment = (id: number, kind: "issue" | "pull_request", number: number, post: Post = {}) => ({ ...item(`C${id}`, `${URL_BASE}/issues/${number}#issuecomment-${id}`), ...written({ body: `comment ${id}`, ...post }), on: { kind, number }, review: false });
  type Item = ReturnType<typeof issue> | ReturnType<typeof pull>;

  /** Folds the items and comments under `sync`, and gives what the record then holds and the items still to ask for. */
  const fold = (sync: SyncSettings | null, items: Item[], comments: ReturnType<typeof comment>[] = [], anyway: string[] = []) => {
    if (sync !== null) set("sync", sync);
    const folder = withStore((store) => new Folder(store, ".", false, settings()));
    for (const id of anyway) folder.takeAnyway(id);
    folder.fold({ milestones: [], issues: items.filter((one) => one.remoteId.startsWith("I")) as never, pullRequests: items.filter((one) => one.remoteId.startsWith("P")) as never, comments });
    const held = withStore((store) => [...items.map((one) => one.remoteId), ...comments.map((one) => one.remoteId)].filter((id) => store.mirror.findMirrored(id.startsWith("I") ? "issue" : id.startsWith("P") ? "pull_request" : "comment", id) !== null));
    return { held, asked: folder.itemsOwed.map((one) => one.number) };
  };
  const participating = { preset: "participating", issues: { state: "open" } } as const;
  const members = { ...participating, mentions_from: "members" } as const;

  const everyone = [issue(1), issue(2, { author: "zax" }), issue(3, { assignees: ["Zax"] }), issue(4, { body: "@zax?" }), pull(5), pull(6, { reviewers: ["ZAX"] }), pull(7, { author: "zax" }), pull(8, { assignees: ["zax"] }), pull(9, { body: "@zax?" })];
  beforeEach(() => set("account", "zax"));

  test("rule 1: a kind that is off stays out whatever it matches, and with sync off beside ignore everything does", () => {
    expect(fold({ ...participating, issues: { enabled: false } }, [issue(3, { assignees: ["zax"] }), pull(6, { reviewers: ["zax"] })], [comment(1, "issue", 3, { body: "@zax" })])).toEqual({ held: ["P6"], asked: [] });
    expect(fold({ preset: "ignore", enabled: false }, [pull(17, { author: "zax" }), issue(13, { assignees: ["zax"] }), pull(16, { reviewers: ["zax"] })], [comment(2, "issue", 13, { body: "@zax" })])).toEqual({ held: [], asked: [] });
  });

  test("rule 2: tmb's own pull request, and an issue taken by name or as a parent or blocker, come in whatever the state and the filter", () => {
    set("base_branch", "dev");
    withStore((store) => store.createFeature({ kind: "human" }, { name: "feat/own", baseBranch: "dev", baseCommit: "abc" }));
    expect(fold({ ...members, pull_requests: { state: "closed" } }, [pull(5, { head: "feat/own" }), pull(6), issue(1, { state: "closed" }), issue(2)], [], ["I1"]).held).toEqual(["P5", "I1"]);
  });

  test("rule 3: an item the state does not take stays out though it is assigned to the account", () => {
    expect(fold(participating, [issue(3, { assignees: ["zax"], state: "closed" }), issue(4, { assignees: ["zax"] })]).held).toEqual(["I4"]);
  });

  test("rule 4: with no filter everything comes in, by anyone, under all-activity, an empty custom and no preset, whoever mentions count from", () => {
    for (const [at, sync] of ([null, { preset: "all-activity" }, { preset: "custom" }, { preset: "all-activity", mentions_from: "members" }] as (SyncSettings | null)[]).entries()) {
      const items = [issue(10 * at + 101), pull(10 * at + 102), issue(10 * at + 103, { body: "@zax" })];
      expect(fold(sync, items).held).toEqual(items.map((one) => one.remoteId));
    }
  });

  test("rule 4, ignore: only a pull request the account opened comes in; nothing that mentions, is assigned to or asks the account does, nor is asked for", () => {
    const more = [issue(11, { assignees: ["zax"], body: "@zax", role: "OWNER" }), pull(12, { reviewers: ["zax"], assignees: ["zax"], body: "@zax", role: "OWNER" })];
    const comments = [comment(1, "issue", 1, { body: "@zax", role: "OWNER" }), comment(2, "pull_request", 5, { body: "@zax" }), comment(3, "pull_request", 7)];
    expect(fold({ preset: "ignore" }, [...everyone, ...more], comments)).toEqual({ held: ["P7", "C3"], asked: [] });
  });

  test("rules 2 and 3 before ignore: tmb's own pull request by another login and an issue asked for come in whatever the state; the account's closed one stays out when the state leaves it out", () => {
    set("base_branch", "dev");
    withStore((store) => store.createFeature({ kind: "human" }, { name: "feat/own", baseBranch: "dev", baseCommit: "abc" }));
    const sync = { preset: "ignore", pull_requests: { state: "open" } } as const;
    expect(fold(sync, [pull(5, { head: "feat/own" }), pull(7, { author: "zax", state: "closed" }), pull(8, { author: "zax" }), issue(1, { state: "closed" }), issue(2)], [], ["I1"]).held).toEqual(["P5", "P8", "I1"]);
    expect(fold({ preset: "ignore", pull_requests: { state: "closed" } }, [pull(15, { head: "feat/own" }), pull(16, { author: "zax" })]).held).toEqual(["P15"]);
  });

  test("under ignore with no account, tmb's own pull requests come in alone", () => {
    withStore((store) => store.createFeature({ kind: "human" }, { name: "feat/own", baseBranch: "dev", baseCommit: "abc" }));
    set("base_branch", "dev");
    withStore((store) => unsetSetting(store, { kind: "human" }, "account"));
    expect(fold({ preset: "ignore" }, [pull(5, { head: "feat/own" }), pull(7, { author: "zax" }), pull(8, { author: null }), issue(2, { author: "zax" })]).held).toEqual(["P5"]);
  });

  test("each preset takes all that the one below it takes", () => {
    const taken = (["ignore", "participating", "all-activity"] as const).map((preset, at) => fold({ preset }, everyone.map((one) => ({ ...one, remoteId: `${one.remoteId}${at}`, url: `${one.url}${at}` }) as Item)).held.map((id) => id.slice(0, -1)));
    expect(taken[0]).toEqual(["P7"]);
    expect(taken[1]).toEqual(expect.arrayContaining(taken[0]!));
    expect(taken[2]).toEqual(expect.arrayContaining(taken[1]!));
  });

  test("rule 6: authored, assigned and waiting for review come in under participating, whoever wrote them, with every comment", () => {
    const comments = [comment(1, "issue", 3), comment(2, "pull_request", 6, { body: "@zax" }), comment(3, "issue", 1)];
    expect(fold(members, everyone, comments)).toEqual({ held: ["I2", "I3", "P6", "P7", "P8", "C1", "C2"], asked: [] });
  });

  test("rule 6 before 8: a stranger's item that mentions the account and is assigned to it, or waits for its review, comes in under members", () => {
    expect(fold(members, [issue(3, { assignees: ["zax"], body: "@zax" }), pull(6, { reviewers: ["zax"], body: "@zax" })]).held).toEqual(["I3", "P6"]);
  });

  test("rule 8: a mention in an item's own text brings it in from anyone, or from a member alone under members", () => {
    const items = [issue(1, { body: "@zax" }), pull(2, { body: "@zax" }), ...["OWNER", "MEMBER", "COLLABORATOR"].map((role, at) => issue(at + 3, { body: "@zax", role })), issue(6, { body: "@zax", role: "CONTRIBUTOR" }), pull(7, { body: "@zax", role: null }), pull(8, { body: "@zax", role: "MEMBER" })];
    expect(fold(members, items).held).toEqual(["I3", "I4", "I5", "P8"]);
    expect(fold(participating, items).held).toEqual(items.map((one) => one.remoteId));
  });

  test("rule 8: a mention in a comment asks for its item from anyone, or from a member alone under members", () => {
    const comments = [comment(1, "issue", 1, { body: "@zax" }), comment(2, "issue", 2, { body: "@zax", role: null }), comment(3, "pull_request", 3, { body: "@zax", author: "mia", role: "MEMBER" })];
    expect(fold(members, [], comments).asked).toEqual([3]);
    expect(fold(participating, [], comments).asked).toEqual([1, 2, 3]);
  });

  test("rule 7: the account's own comment asks for its item under participating, whosever mentions count, but not for a kind that is off, under ignore, or a stranger's", () => {
    const comments = [comment(1, "issue", 1, { author: "Zax" }), comment(2, "pull_request", 5, { author: "zax" }), comment(3, "issue", 2)];
    expect(fold(members, [], comments).asked).toEqual([1, 5]);
    expect(fold({ ...members, issues: { enabled: false } }, [], comments).asked).toEqual([5]);
    expect(fold({ preset: "ignore" }, [], comments).asked).toEqual([]);
    expect(fold({ preset: "all-activity" }, [], comments).asked).toEqual([]);
  });

  test("rule 9: anything else stays out under participating", () => {
    expect(fold(participating, everyone).held).toEqual(["I2", "I3", "I4", "P6", "P7", "P8", "P9"]);
  });

  test("custom takes what each kind's own filter says, and mentions_from holds there too", () => {
    expect(fold({ preset: "custom", issues: { filter: ["mentioned"] }, pull_requests: { filter: ["authored"] } }, everyone).held).toEqual(["I4", "P7"]);
    expect(fold({ mentions_from: "members", issues: { filter: ["mentioned"] } }, [issue(11, { body: "@zax" }), issue(12, { body: "@zax", role: "OWNER" })]).held).toEqual(["I12"]);
  });

  test("a file without a preset takes what it took: a filter alone, and a kind turned off beside one", () => {
    expect(fold({ issues: { filter: ["assigned"] } }, everyone).held).toEqual(["I3", "P5", "P6", "P7", "P8", "P9"]);
    expect(fold({ issues: { filter: ["mentioned"] }, pull_requests: { enabled: false } }, [issue(24, { body: "@zax" }), issue(25)]).held).toEqual(["I24"]);
  });

  test("an item held keeps every comment under members, a stranger's mention marked as any", () => {
    fold(members, [issue(3, { assignees: ["zax"] })]);
    expect(fold(members, [], [comment(1, "issue", 3, { body: "@zax" }), comment(2, "issue", 3)])).toEqual({ held: ["C1", "C2"], asked: [] });
    expect(withStore((store) => store.mirror.findMirrored("comment", "C1"))!.mentioned).toBe(1);
  });
});

describe("an issue's priority, from GitHub's issue field Priority", () => {
  const SYNCER = { kind: "tmb", source: "syncer" } as const;
  let hour = 0;
  const foldFields = (fields: Record<string, string> | null) => {
    const answer = changes();
    answer.issues[0] = { ...answer.issues[0]!, fields, remoteUpdatedAt: new Date(Date.UTC(2026, 10, 27, hour++)).toISOString() };
    withStore((store) => new Folder(store, ".").fold(answer));
    return priority();
  };
  const priority = () => withStore((store) => store.mirror.findMirrored("issue", "I1")!.priority);
  const events = () => withStore((store) => store.history(store.mirror.findMirrored("issue", "I1")!.id));

  test.each([["Urgent", "urgent"], ["HIGH", "high"], ["medium", "medium"], ["Low", "low"], ["P0 - Critical", "P0 - Critical"]])("%s is stored as %s, on a new issue and on a held one", (given, stored) => {
    expect(foldFields({ Priority: given })).toBe(stored);
    foldFields({});
    expect(foldFields({ Priority: given, Effort: "5" })).toBe(stored);
  });

  test("only the field of that very name counts, never a Project's", () => {
    expect(foldFields({ priority: "High", "Priority level": "Low" })).toBeNull();
  });

  test("an answer with no fields leaves it alone, and one whose value was taken off clears it", () => {
    foldFields({ Priority: "High" });
    expect(foldFields(null)).toBe("high");
    expect(foldFields({ Effort: "5" })).toBeNull();
    expect(events().at(-1)!.data).toMatchObject({ priority: null, fields: { Effort: "5" } });
  });

  test("one set in tmb is kept by an issue that never had the field, and replaced once it has", () => {
    foldFields(null);
    withStore((store) => store.mirror.updateMirrored(SYNCER, "issue", store.mirror.findMirrored("issue", "I1")!.id, { priority: "urgent" }));
    expect(foldFields({})).toBe("urgent");
    expect(foldFields({ Effort: "5" })).toBe("urgent");
    expect(foldFields({ Priority: "Low" })).toBe("low");
  });

  test("issues held from before take it from the kept fields once, under no name, and only where it differs", () => {
    foldFields({ Priority: "High" });
    const take = () => withStore((store) => new Folder(store, ".").takeHeldPriorities("github.com/trustmybot/tmb"));
    const written = events().length;
    take();
    expect(events()).toHaveLength(written);
    withStore((store) => store.mirror.updateMirrored(SYNCER, "issue", store.mirror.findMirrored("issue", "I1")!.id, { priority: null }));
    withStore((store) => new Folder(store, ".").takeHeldPriorities("github.com/trustmybot/other"));
    expect(priority()).toBeNull();
    take();
    take();
    expect(priority()).toBe("high");
    expect(events()).toHaveLength(written + 2);
    expect(events().at(-1)).toMatchObject({ actor: SYNCER, data: { priority: "high" } });
    expect(events().at(-1)!.actor).not.toHaveProperty("remote");
    expect(Object.keys(events().at(-1)!.data)).toEqual(["priority"]);
  });

  test("the first sync after an upgrade gives a held issue its priority with no request more, and the next finds nothing to do", async () => {
    foldFields({ Priority: "High" });
    // The pull request's checks get no answer, so each wait before they are asked for again is as long as they have been asked
    // for: with these gaps they are due at every poll, and only the priority tells one poll from another.
    const poll = async (minute: 0 | 1 | 3 | 7) => {
      const asks = recordedAsk(nothingChanged());
      const before = eventCount();
      expect((await syncProject(dir, { askFor: () => asks.ask, force: true, now: () => new Date(Date.UTC(2026, 10, 30, 0, minute)) }))[0]).toMatchObject({ ok: true });
      return { asked: asks.asked.map(({ path }) => path), events: eventCount() - before };
    };
    await poll(0);
    const usual = await poll(1);
    expect(usual.events).toBe(0);
    withStore((store) => store.mirror.updateMirrored({ kind: "tmb", source: "upgrade" }, "issue", store.mirror.findMirrored("issue", "I1")!.id, { priority: null }));
    expect(await poll(3)).toEqual({ asked: usual.asked, events: 1 });
    expect(priority()).toBe("high");
    expect(await poll(7)).toEqual(usual);
  });

  test("the planner orders by an imported one as by one set in tmb, a value off the list last", () => {
    const answer = changes();
    const raised = (id: string, number: number, Priority: string) => ({ ...answer.issues[0]!, remoteId: id, number, url: `https://github.com/trustmybot/tmb/issues/${number}`, title: Priority, fields: { Priority } });
    answer.issues = [raised("I1", 1, "Someday"), raised("I3", 3, "Low"), raised("I4", 4, "Urgent")];
    withStore((store) => {
      new Folder(store, ".").fold(answer);
      store.createIssue({ kind: "human" }, { title: "tmb's own", priority: "high" });
      expect(store.listIssues({ order: "priority" }).map(({ title }) => title)).toEqual(["Urgent", "tmb's own", "Low", "Someday"]);
    });
  });
});
