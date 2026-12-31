// What a tool call answers when a newer tmb reshaped the record under it (docs/flows/1_INSTALL.md,
// "Hot update"): the refusal is marked for one more run on a newer build, unless the run may
// already have done something outside the record that a second run would do again.
import { Database } from "bun:sqlite";
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { RERUN_KEY, OPERATIONS, projectDbPath, SCHEMA_VERSION } from "../../../../src/engine/index.ts";
import { repeatsOutsideOf } from "../../../../src/engine/tools/handlers/index.ts";
import { ToolSession } from "../../../../src/engine/tools/server.ts";
import { DRAFT_INPUT, fakeEnv, fakeGithub, project, setUpEachTest, withStore } from "../feedback/feedback-fixtures.ts";

setDefaultTimeout(30_000);
setUpEachTest();

/** Leaves the record as a newer tmb's upgrade would: at a schema version this one does not read. */
function reshape(): void {
  const db = new Database(projectDbPath(project));
  db.run(`PRAGMA user_version = ${SCHEMA_VERSION + 1}`);
  db.close();
}

const textOf = (result: { content: unknown[] }) => (result.content[0] as { text: string }).text;

async function withSession(feedback: ReturnType<typeof fakeEnv>, use: (session: ToolSession) => Promise<void>): Promise<void> {
  await withStore(() => {});
  const session = new ToolSession(project, "test-host", false, feedback);
  try {
    await use(session);
  } finally {
    session.close();
  }
}

/** Drafts a report and gives the input that sends it. */
async function drafted(session: ToolSession, lookup: { github_query?: string } = {}): Promise<{ draft_id: string; human_answer: "yes" }> {
  const draft = JSON.parse(textOf(await session.call("feedback_draft", { ...DRAFT_INPUT, command: "task_close", error: "Error: boom", ...lookup }))) as { draft_id: string };
  return { draft_id: draft.draft_id, human_answer: "yes" };
}

describe("a call a newer record refuses", () => {
  test("at a write is marked to run again, and says only that write was refused", async () => {
    await withSession(fakeEnv(), async (session) => {
      expect((await session.call("issue_create", { title: "before" })).isError).toBeFalsy();
      reshape();
      const refused = await session.call("issue_create", { title: "after" });
      expect(refused.isError).toBe(true);
      expect(refused._meta).toEqual({ [RERUN_KEY]: true });
      expect(textOf(refused)).toContain("This write was refused; anything written before it stays. Call issue_create again once this session runs a tmb that reads the record");
      expect(textOf(refused)).not.toMatch(/Nothing was written|next tool call/);
    });
  });

  test("at the open of the record is marked too, whatever the tool: it never started", async () => {
    await withSession(fakeEnv(), async (session) => {
      reshape();
      const refused = await session.call("feedback_send", { draft_id: "20261120-100000-abcdef", human_answer: "yes" });
      expect(refused.isError).toBe(true);
      expect(refused._meta).toEqual({ [RERUN_KEY]: true });
    });
  });

  test("another refusal carries no mark", async () => {
    await withSession(fakeEnv(), async (session) => {
      const refused = await session.call("issue_create", { title: "" });
      expect(refused.isError).toBe(true);
      expect(refused._meta).toBeUndefined();
    });
  });

  test("after feedback_send sent the report is not marked, and says why it does not run again", async () => {
    const env = fakeEnv();
    const send = env.github.createIssue;
    env.github.createIssue = (...args) => {
      const url = send(...args);
      reshape();
      return url;
    };
    await withSession(env, async (session) => {
      const refused = await session.call("feedback_send", await drafted(session));
      expect(env.github.issues).toHaveLength(1);
      expect(refused.isError).toBe(true);
      expect(refused._meta).toBeUndefined();
      expect(textOf(refused)).toContain("tmb does not run feedback_send again by itself: this run may already have sent the report");
      expect(textOf(refused)).not.toContain("GitHub did not take");
    });
  });

  test("after feedback_send added to a match is not marked either", async () => {
    const match = "https://github.com/trustmybot/tmb/issues/12";
    const githubQuery = "boom";
    const env = fakeEnv({ github: fakeGithub(true, [{ url: match, title: "the same failure" }]) });
    const comment = env.github.commentIssue;
    env.github.commentIssue = (...args) => {
      const url = comment(...args);
      reshape();
      return url;
    };
    await withSession(env, async (session) => {
      const refused = await session.call("feedback_send", { ...(await drafted(session, { github_query: githubQuery })), add_to: match });
      expect(env.github.searches).toEqual([githubQuery]);
      expect(env.github.comments).toHaveLength(1);
      expect(refused.isError).toBe(true);
      expect(refused._meta).toBeUndefined();
      expect(textOf(refused)).toContain("may already have sent the report");
      expect(textOf(refused)).not.toContain("GitHub did not take");
    });
  });

  test("feedback_send is the only tool that is not run again, and it is open-world", () => {
    const names = Object.keys(OPERATIONS).filter((name) => repeatsOutsideOf(name) !== null);
    expect(names).toEqual(["feedback_send"]);
    expect(OPERATIONS.feedback_send.annotations.openWorldHint).toBe(true);
  });
});
