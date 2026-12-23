// The attribution line on a post the syncer folds: stored apart from the text for the project's own
// account only, told to the planner when missing, and read back by issue_get. On made-up answers.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readSettings, type Store, takeOutsideChanges } from "../../../src/engine/index.ts";
import { OPERATIONS } from "../../../src/engine/tools/handlers/index.ts";
import { Folder } from "../../../src/syncer/index.ts";
import type { Changes } from "../../../src/syncer/index.ts";
import { changes, eventCount, set, setUpEachTest, withStore } from "./sync-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);
setUpEachTest();

const HUMAN = "Powered by [Trust My Bot](https://trustmy.bot)";
const PLANNER = "Posted by Claude via [Trust My Bot](https://trustmy.bot)";

/** The answer's issue, first comment and pull request with these texts, each changed at `at`. */
function posted(issue: string, comment: string, pullRequest: string, at = "2026-11-26T00:00:00Z"): Changes {
  const all = changes();
  all.issues[0] = { ...all.issues[0]!, body: issue, remoteUpdatedAt: at };
  all.comments[0] = { ...all.comments[0]!, body: comment, remoteUpdatedAt: at };
  all.pullRequests[0] = { ...all.pullRequests[0]!, body: pullRequest, remoteUpdatedAt: at };
  return all;
}

const fold = (answer: Changes) => withStore((store) => new Folder(store, ".", false, readSettings(store)).fold(answer));
const held = (store: Store) => ({
  issue: store.mirror.findMirrored("issue", "I1")!,
  comment: store.mirror.findMirrored("comment", "C1")!,
  pullRequest: store.mirror.findMirrored("pull_request", "P2")!,
});
const get = (store: Store) => OPERATIONS.issue_get.run(store, { kind: "human" }, { id: held(store).issue.id }) as { issue: { body: string; author?: string }; comments: { body: string; author?: string }[] };

describe("a post by the project's account", () => {
  test("is stored without either line, with whose decision it is and the family, and a second poll writes no event", () => {
    set("account", "OctoCat");
    const answer = posted(`Goal\n\n${HUMAN}`, `Note\n\n${PLANNER}`, `Change\n\n${PLANNER}`);
    fold(answer);
    withStore((store) => {
      const rows = held(store);
      expect(rows.issue).toMatchObject({ body: "Goal", decided_by: "human", agent_family: null });
      expect(rows.comment).toMatchObject({ body: "Note", decided_by: "planner", agent_family: "Claude" });
      expect(rows.pullRequest).toMatchObject({ decided_by: "planner", agent_family: "Claude" });
      expect(get(store).issue).toMatchObject({ body: "Goal", author: "human" });
      expect(get(store).comments[0]).toMatchObject({ body: "Note", author: "planner (Claude)" });
    });
    const before = eventCount();
    expect(fold(answer)).toMatchObject({ created: 0, updated: 0 });
    expect(eventCount()).toBe(before);
    withStore((store) => {
      const rows = held(store);
      store.rebuildProjections();
      expect(held(store)).toEqual(rows);
    });
  });

  test("has its stored values follow a line added, changed or dropped on the remote", () => {
    set("account", "octocat");
    fold(posted("Goal", "Note", "Change"));
    withStore((store) => expect(get(store).issue).not.toHaveProperty("author"));
    fold(posted(`Goal\n\n${PLANNER}`, `Note\n\n${PLANNER}`, PLANNER, "2026-11-27T00:00:00Z"));
    withStore((store) => {
      expect(held(store).issue).toMatchObject({ body: "Goal", decided_by: "planner", agent_family: "Claude" });
      expect(held(store).comment).toMatchObject({ body: "Note", decided_by: "planner" });
      expect(held(store).pullRequest).toMatchObject({ decided_by: "planner" });
    });
    fold(posted(`Goal\n\n${HUMAN}`, `Note\n\n${HUMAN}`, HUMAN, "2026-11-28T00:00:00Z"));
    withStore((store) => expect(held(store).issue).toMatchObject({ decided_by: "human", agent_family: null }));
    fold(posted("Goal", "Note", "Change", "2026-11-29T00:00:00Z"));
    withStore((store) => {
      for (const row of Object.values(held(store))) expect(row).toMatchObject({ decided_by: null, agent_family: null });
      expect(held(store).issue.body).toBe("Goal");
    });
  });

  test("a comment that is only its line is skipped, as a blank one is", () => {
    set("account", "octocat");
    fold(posted("Goal", PLANNER, ""));
    withStore((store) => expect(store.mirror.findMirrored("comment", "C1")).toBeNull());
  });
});

describe("the same words anywhere else", () => {
  test("on another account's post, or with no account set, stay in the text and store no author", () => {
    for (const account of [null, "someone-else"]) {
      if (account !== null) set("account", account);
      fold(posted(`Goal\n\n${HUMAN}`, `Note\n\n${HUMAN}`, `Change\n\n${HUMAN}`));
      withStore((store) => {
        expect(held(store).issue).toMatchObject({ body: `Goal\n\n${HUMAN}`, decided_by: null });
        expect(held(store).comment).toMatchObject({ body: `Note\n\n${HUMAN}`, decided_by: null });
        expect(held(store).pullRequest).toMatchObject({ decided_by: null });
      });
    }
  });

  test("in the middle or a code fence of the account's post stay in the text and store no author", () => {
    set("account", "octocat");
    fold(posted(`${HUMAN}\n\nGoal`, `\`\`\`\n${PLANNER}\n\`\`\``, ""));
    withStore((store) => {
      expect(held(store).issue).toMatchObject({ body: `${HUMAN}\n\nGoal`, decided_by: null });
      expect(held(store).comment).toMatchObject({ body: `\`\`\`\n${PLANNER}\n\`\`\``, decided_by: null });
    });
  });
});

describe("the planner's outside changes", () => {
  const told = () => withStore((store) => takeOutsideChanges(store)).split("\n").filter((line) => line.startsWith("- "));
  const UNSIGNED = "your account's post with no attribution line";

  test("name a new issue or comment by the account that has no line", () => {
    set("account", "octocat");
    withStore((store) => takeOutsideChanges(store));
    fold(posted("Goal", "Note", ""));
    const lines = told();
    expect(lines.find((line) => line.includes("recorded"))).toContain(UNSIGNED);
    expect(lines.find((line) => line.includes('comment added: "Note"') || line.includes('added: "Note"'))).toContain(UNSIGNED);
  });

  test("say nothing of it for a signed post or another account's", () => {
    set("account", "octocat");
    withStore((store) => takeOutsideChanges(store));
    fold(posted(`Goal\n\n${HUMAN}`, `Note\n\n${PLANNER}`, ""));
    expect(told().filter((line) => line.includes("Mirror the remote") && !line.includes("pull request")).join("\n")).not.toContain(UNSIGNED);
    set("account", "someone-else");
    const later = changes();
    later.issues = [{ ...later.issues[0]!, remoteId: "I9", number: 9, url: "https://github.com/trustmybot/tmb/issues/9" }];
    later.comments = [];
    later.pullRequests = [];
    fold(later);
    expect(told().join("\n")).not.toContain(UNSIGNED);
  });
});
