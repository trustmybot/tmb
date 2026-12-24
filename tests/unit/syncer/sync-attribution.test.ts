// The attribution line on a post the syncer folds: stored apart from the text for the project's own
// account only and read back by issue_get. On made-up answers.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import type { Store } from "../../../src/engine/index.ts";
import { type Changes, Folder } from "../../../src/syncer/index.ts";
import { runTool } from "../../lib/record.ts";
import { changes, dir, eventCount, set, settings, setUpEachTest, withStore } from "./sync-fixtures.ts";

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

const fold = (answer: Changes) => withStore((store) => new Folder(store, ".", false, settings()).fold(answer));
const held = (store: Store) => ({
  issue: store.mirror.findMirrored("issue", "I1")!,
  comment: store.mirror.findMirrored("comment", "C1")!,
  pullRequest: store.mirror.findMirrored("pull_request", "P2")!,
});
type Read = { issue: { body: string; author?: string }; comments: { body: string; author?: string }[] };
const get = async (store: Store) => (await runTool("issue_get", store, { kind: "human" }, { id: held(store).issue.id }, { projectDir: dir })) as Read;

describe("a post by the project's account", () => {
  test("is read as its own for each login of the account", () => {
    set("account", ["someone-else", "OctoCat"]);
    fold(posted(`Goal\n\n${HUMAN}`, `Note\n\n${PLANNER}`, `Change\n\n${PLANNER}`));
    expect(withStore((store) => held(store).issue)).toMatchObject({ body: "Goal", decided_by: "human" });
  });

  test("is stored without either line, with whose decision it is and the family, and a second poll writes no event", async () => {
    set("account", "OctoCat");
    const answer = posted(`Goal\n\n${HUMAN}`, `Note\n\n${PLANNER}`, `Change\n\n${PLANNER}`);
    fold(answer);
    await withStore(async (store) => {
      const rows = held(store);
      expect(rows.issue).toMatchObject({ body: "Goal", decided_by: "human", agent_family: null });
      expect(rows.comment).toMatchObject({ body: "Note", decided_by: "planner", agent_family: "Claude" });
      expect(rows.pullRequest).toMatchObject({ body: "Change", decided_by: "planner", agent_family: "Claude" });
      const read = await get(store);
      expect(read.issue).toMatchObject({ body: "Goal", author: "human" });
      expect(read.comments[0]).toMatchObject({ body: "Note", author: "planner (Claude)" });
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

  test("has its stored values follow a line added, changed or dropped on the remote", async () => {
    set("account", "octocat");
    fold(posted("Goal", "Note", "Change"));
    await withStore(async (store) => expect((await get(store)).issue).not.toHaveProperty("author"));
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

  test("is still stored without its line, with its author, while the attribution setting is off", () => {
    set("account", "octocat");
    set("attribution", false);
    fold(posted(`Goal\n\n${HUMAN}`, `Note\n\n${PLANNER}`, ""));
    withStore((store) => {
      expect(held(store).issue).toMatchObject({ body: "Goal", decided_by: "human" });
      expect(held(store).comment).toMatchObject({ body: "Note", decided_by: "planner", agent_family: "Claude" });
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

describe("a post with neither line", () => {
  test("is stored byte for byte with no author", async () => {
    set("account", "octocat");
    fold(posted("Goal  \r\n\r\n", "Note\n\n", ""));
    await withStore(async (store) => {
      expect(held(store).issue).toMatchObject({ body: "Goal  \r\n\r\n", decided_by: null, agent_family: null });
      expect(held(store).comment).toMatchObject({ body: "Note\n\n", decided_by: null, agent_family: null });
      const read = await get(store);
      expect(read.issue).not.toHaveProperty("author");
      expect(read.comments[0]).not.toHaveProperty("author");
    });
  });
});
