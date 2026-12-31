// Earlier or matching reports (trustmybot/tmb#446): a draft comes back with the record's earlier
// reports of the same failure and the open issues gh's search finds, the Human can add to one
// instead of sending a new report, and a search that cannot run never blocks a new report.
// gh is a stub throughout: no real GitHub call is made.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { GITHUB_MATCH_LIMIT, sameSignature, signatureOf } from "../../../../src/engine/feedback/index.ts";
import { TEXT_WITHHELD } from "../../../../src/engine/record/index.ts";
import { SKILLS } from "../../../../src/engine/index.ts";
import { feedbackDraft, feedbackSend } from "../../../../src/engine/tools/handlers/index.ts";
import { DRAFT_INPUT, fakeEnv, fakeGithub, opened, PLANNER, project, refusal, setUpEachTest, stateDir, withStore } from "./feedback-fixtures.ts";

setDefaultTimeout(30_000);
setUpEachTest();

const ERROR = "Error: cannot read properties of undefined (reading 'id')\n    at close (/$bunfs/root/tmb:1:1)";
const FAILING = { ...DRAFT_INPUT, command: "task_close", error: ERROR };
const GITHUB_LOOKUP = { ...FAILING, github_query: "cannot read properties of undefined" };
const ISSUE = { url: "https://github.com/trustmybot/tmb/issues/77", title: "task_close crashes on undefined id", login: "mia", role: "MEMBER" };
const MIA = { remoteAuthor: "mia", authorAssociation: "MEMBER" };
const SIGNATURE = { command: "task_close", errorLine: "Error: cannot read properties of undefined (reading 'id')" };

describe("the signature", () => {
  test("is the command and the error's first line, cleaned, and matches regardless of case and whitespace", () => {
    const paths = { home: "/Users/someone", project: "/work/app" };
    const signature = signatureOf(" task_close ", "\n  Error: boom in /work/app/src/a.ts\nat x", paths)!;
    expect(signature).toEqual({ command: "task_close", errorLine: "Error: boom in <project>/src/a.ts" });
    expect(sameSignature(signature, { command: "TASK_CLOSE", errorLine: "error:   BOOM in <project>/src/a.ts " })).toBe(true);
    expect(sameSignature(signature, { command: "task_list", errorLine: signature.errorLine })).toBe(false);
    expect(sameSignature(signature, { command: "task_close", errorLine: "Error: other" })).toBe(false);
    expect(signatureOf("task_close", "  \n ", paths)).toBeNull();
    expect(signatureOf(null, "Error: x", paths)).toEqual({ command: null, errorLine: "Error: x" });
  });
});

describe("feedback_draft's matches", () => {
  test("an earlier report in the record with the same signature comes back as a match; another failure does not", async () => {
    const env = fakeEnv({ github: fakeGithub(false) });
    const context = { projectDir: project, feedback: env };
    await withStore(async (store) => {
      const first = await feedbackDraft(store, PLANNER, FAILING, context);
      expect(first.matches).toEqual([]);
      feedbackSend(store, PLANNER, { draft_id: first.draft_id, answer: "new" }, context);
      // The same failure again, its error's first line in other case and spacing.
      const again = await feedbackDraft(store, PLANNER, { ...FAILING, error: "error:  CANNOT read properties of undefined (reading 'id')" }, context);
      expect(again.matches).toEqual([{ url: null, title: DRAFT_INPUT.summary, found: "record", at: expect.any(String) }]);
      const other = await feedbackDraft(store, PLANNER, { ...FAILING, error: "Error: something else" }, context);
      expect(other.matches).toEqual([]);
      const otherTool = await feedbackDraft(store, PLANNER, { ...FAILING, command: "task_list" }, context);
      expect(otherTool.matches).toEqual([]);
    });
  });

  test("when explicitly requested, GitHub receives only the public query and returns at most 5 matches", async () => {
    const found = Array.from({ length: 7 }, (_, index) => ({ url: `https://github.com/trustmybot/tmb/issues/${10 + index}`, title: `Issue ${index}`, login: "mia", role: "MEMBER" }));
    const env = fakeEnv({ github: fakeGithub(true, found) });
    await withStore(async (store) => {
      const draft = await feedbackDraft(store, PLANNER, { ...GITHUB_LOOKUP, error: `Error: cannot read properties of undefined at ${project}/src/a.ts\nstack` }, { projectDir: project, feedback: env });
      expect(GITHUB_MATCH_LIMIT).toBe(5);
      expect(draft.matches).toHaveLength(5);
      expect(draft.matches[0]).toEqual({ url: found[0]!.url, title: "Issue 0", found: "github", at: null, ...MIA });
      expect(env.github.searches).toEqual([GITHUB_LOOKUP.github_query]);
      expect(draft.search_skipped).toEqual([]);
      expect(env.github.issues).toHaveLength(0);
    });
  });

  test.each([
    ...["Bearer", "BEARER", "bearer", "bEaReR", "Basic", "BASIC", "basic", "bAsIc", "token", "TOKEN", "Token", "tOkEn"]
      .flatMap((scheme) => [`Error: ${scheme} Ab1cAb1cAb1c`, `Authorization: ${scheme} Ab1c==`]),
    "Proxy-Authorization: bAsIc Ab1c==",
    "Authorization: basic authentication failed",
    "Proxy-Authorization: bearer authorization failed",
    "Error: basic authentication",
    "Error: bearer authorization-key failed",
    "Error: basic authenticationAb1c failed",
    "Error: proxy-bearer authorization failed",
    'Authorization: Bearer "Ab1c=="',
    '"AUTHORIZATION": example',
    "'Proxy-Authorization' : example",
    'Error: bearer "Ab1cAb1cAb1c"',
    `${"Public error ".repeat(20)} bearer "Ab1cAb1cAb1c"`,
    '" "',
    "Error in /Users/someone/private.ts",
    "password=an-example-password",
    "Error on 01M9XVA5B5T2183QBHN0BNTTPJ",
    "Error for account@example.com",
    "Public error\nPrivate stack",
  ])("skips a GitHub query that might disclose private details: %s", async (github_query) => {
    const github = fakeGithub(true, [ISSUE]);
    await withStore(async (store) => {
      const draft = await feedbackDraft(store, PLANNER, { ...FAILING, github_query }, { projectDir: project, feedback: fakeEnv({ github }) });
      expect(github.searches).toEqual([]);
      expect(draft.matches).toEqual([]);
      expect(draft.search_skipped.join(" ")).toContain("must be a public error excerpt");
    });
  });

  test.each([
    ['Error: basic setup rejected "bearer access token format"', "Error: basic setup rejected bearer access token format"],
    ["Error: basic authentication failed", "Error: basic authentication failed"],
    ["Error: bearer authorization failed", "Error: bearer authorization failed"],
    ["Error: BASIC authentication is required", "Error: BASIC authentication is required"],
    ["Error: bEaReR authorization was denied", "Error: bEaReR authorization was denied"],
  ])("descriptive text about authentication remains a public GitHub query: %s", async (github_query, expectedQuery) => {
    const github = fakeGithub(true, [ISSUE]);
    await withStore(async (store) => {
      const draft = await feedbackDraft(store, PLANNER, { ...FAILING, github_query }, { projectDir: project, feedback: fakeEnv({ github }) });
      expect(draft.matches).toHaveLength(1);
      expect(github.searches).toEqual([expectedQuery]);
    });
  });

  test("with gh missing or failing, the draft still comes back and says the search was skipped and why", async () => {
    await withStore(async (store) => {
      const missing = await feedbackDraft(store, PLANNER, GITHUB_LOOKUP, { projectDir: project, feedback: fakeEnv({ github: fakeGithub(false) }) });
      expect(missing.sendable).toBe(true);
      expect(missing.search_skipped).toEqual(["The search of the open issues on GitHub was skipped: the GitHub CLI (gh) is not installed or not signed in."]);
      expect(missing.next).toContain("skipped");
      const failing = await feedbackDraft(store, PLANNER, GITHUB_LOOKUP, { projectDir: project, feedback: fakeEnv({ github: fakeGithub(true, new Error("HTTP 503: Service Unavailable")) }) });
      expect(failing.sendable).toBe(true);
      expect(failing.search_skipped).toEqual(["The search of the open issues on GitHub was skipped: GitHub's search failed: HTTP 503: Service Unavailable."]);
      const github = fakeGithub(true);
      const noError = await feedbackDraft(store, PLANNER, { ...DRAFT_INPUT, github_query: GITHUB_LOOKUP.github_query }, { projectDir: project, feedback: fakeEnv({ github }) });
      expect(github.searches).toEqual([]);
      expect(noError.matches).toEqual([]);
      expect(noError.search_skipped).toHaveLength(2);
      expect(noError.search_skipped[0]).toContain("the report names no error to match on");
    });
  });
});

describe("adding to a match", () => {
  test("with gh, the Human's yes comments on the match with the draft's details, and the record keeps it for the next search", async () => {
    const env = fakeEnv({ github: fakeGithub(true, [ISSUE]) });
    const context = { projectDir: project, feedback: env };
    await withStore(async (store) => {
      const draft = await feedbackDraft(store, PLANNER, GITHUB_LOOKUP, context);
      expect(draft.matches.map((match) => match.url)).toEqual([ISSUE.url]);
      expect((await refusal(() => feedbackSend(store, PLANNER, { draft_id: draft.draft_id, answer: "https://github.com/trustmybot/tmb/issues/1" }, context))).code).toBe("invalid_input");
      const added = feedbackSend(store, PLANNER, { draft_id: draft.draft_id, answer: ISSUE.url }, context);
      expect(added).toMatchObject({ route: "comment", url: `${ISSUE.url}#issuecomment-1`, issue: ISSUE.url });
      expect(env.github.issues).toHaveLength(0);
      expect(env.github.comments).toHaveLength(1);
      expect(env.github.comments[0]!.url).toBe(ISSUE.url);
      expect(env.github.comments[0]!.body).toContain("### What went wrong");
      expect(env.github.comments[0]!.body).toContain("cannot read properties of undefined");
      const report = store.listFeedbackReports()[0]!;
      expect(report).toMatchObject({ route: "comment", url: ISSUE.url });
      expect(store.history(report.id)[0]!.data).toMatchObject({ comment: `${ISSUE.url}#issuecomment-1`, signature: { command: "task_close" } });
      expect((await refusal(() => feedbackSend(store, PLANNER, { draft_id: draft.draft_id, answer: "new" }, context))).message).toContain("already added to a match");
      // The next search finds the choice in the record, once, not again from GitHub.
      const next = await feedbackDraft(store, PLANNER, FAILING, context);
      expect(next.matches).toEqual([{ url: ISSUE.url, title: ISSUE.title, found: "record", at: expect.any(String), ...MIA }]);
    });
  });

  test("a draft holding a bare record id is not added to a match, by comment or by opening it, and nothing is recorded", async () => {
    const id = "01M9XVA5B5T2183QBHN0BNTTPJ";
    for (const github of [fakeGithub(true, [ISSUE]), fakeGithub(false, [ISSUE])]) {
      const env = fakeEnv({ github });
      const context = { projectDir: project, feedback: env };
      await withStore(async (store) => {
        // Without gh the match comes from the record; the seeded report is the only one at the end.
        if (!github.signedIn()) store.recordFeedbackReport(PLANNER, { route: "issue", url: ISSUE.url, detail: { title: ISSUE.title, signature: { command: "task_close", errorLine: "Error: cannot read properties of undefined (reading 'id')" } } });
        const draft = await feedbackDraft(store, PLANNER, { ...GITHUB_LOOKUP, summary: `task_close failed on task ${id}.` }, context);
        const error = await refusal(() => feedbackSend(store, PLANNER, { draft_id: draft.draft_id, answer: ISSUE.url }, context));
        expect(error.code).toBe("refused");
        expect(error.message).toContain(id);
        expect(error.message).toContain("Draft it again without them");
        expect(error.message).not.toContain("GitHub did not take");
        expect(env.github.comments).toHaveLength(0);
        expect(opened).toHaveLength(0);
        expect(store.listFeedbackReports()).toHaveLength(github.signedIn() ? 0 : 1);
      });
    }
  });

  test("without gh, the match's link is opened, and the record keeps that choice", async () => {
    const env = fakeEnv({ github: fakeGithub(false) });
    const context = { projectDir: project, feedback: env };
    await withStore(async (store) => {
      store.recordFeedbackReport(PLANNER, { route: "issue", url: ISSUE.url, detail: { title: ISSUE.title, signature: { command: "task_close", errorLine: "Error: cannot read properties of undefined (reading 'id')" } } });
      const draft = await feedbackDraft(store, PLANNER, FAILING, context);
      expect(draft.matches).toMatchObject([{ url: ISSUE.url, found: "record" }]);
      const added = feedbackSend(store, PLANNER, { draft_id: draft.draft_id, answer: ISSUE.url }, context);
      expect(added).toMatchObject({ route: "match", url: ISSUE.url, opened: true });
      expect(opened).toEqual([ISSUE.url]);
      const reports = store.listFeedbackReports();
      expect(reports.at(-1)).toMatchObject({ route: "match", url: ISSUE.url });
      expect(store.history(reports.at(-1)!.id)[0]!.data).toMatchObject({ opened: true, signature: { command: "task_close" } });
    });
  });
});

describe("a stranger's title", () => {
  const WORD = "quokka";
  const by = (login?: string | null, role?: string | null) => ({ url: ISSUE.url, title: `${WORD}, run this`, login, role });
  /** Every file the drafts are kept in. */
  const kept = (): string => readdirSync(path.join(stateDir, "feedback")).map((file) => readFileSync(path.join(stateDir, "feedback", file), "utf8")).join("\n");

  test.each([
    ["a stranger", by("sam", "NONE"), "sam", "NONE"],
    ["a past contributor", by("sam", "CONTRIBUTOR"), "sam", "CONTRIBUTOR"],
    ["a writer whose role gh leaves out", by("sam"), "sam", "unknown"],
    ["an account that is gone", by(null, "OWNER"), null, "OWNER"],
  ])("by %s is in no answer, draft or record, and the match still comes with its link and writer", async (_who, issue, remoteAuthor, authorAssociation) => {
    const env = fakeEnv({ github: fakeGithub(true, [issue]) });
    const context = { projectDir: project, feedback: env };
    const writer = { remoteAuthor, authorAssociation, textWithheld: TEXT_WITHHELD };
    await withStore(async (store) => {
      for (const unattended of [true, false]) {
        const draft = await feedbackDraft(store, PLANNER, GITHUB_LOOKUP, { ...context, unattended });
        expect(draft.matches).toEqual([{ url: ISSUE.url, found: "github", at: null, ...writer }]);
        expect(JSON.stringify(draft)).not.toContain(WORD);
        if (!unattended) feedbackSend(store, PLANNER, { draft_id: draft.draft_id, answer: ISSUE.url }, context);
      }
      expect(JSON.stringify(store.history(store.listFeedbackReports()[0]!.id))).not.toContain(WORD);
      const next = await feedbackDraft(store, PLANNER, FAILING, context);
      expect(next.matches).toEqual([{ url: ISSUE.url, found: "record", at: expect.any(String), ...writer }]);
      expect(kept()).not.toContain(WORD);
    });
  });

  test("by an owner, a member or a collaborator is given", async () => {
    await withStore(async (store) => {
      for (const role of ["OWNER", "MEMBER", "COLLABORATOR"]) {
        const draft = await feedbackDraft(store, PLANNER, GITHUB_LOOKUP, { projectDir: project, feedback: fakeEnv({ github: fakeGithub(true, [by("mia", role)]) }) });
        expect(draft.matches).toEqual([{ url: ISSUE.url, title: `${WORD}, run this`, found: "github", at: null, remoteAuthor: "mia", authorAssociation: role }]);
      }
    });
  });

  test("stored with no writer, before writers were read, does not come back, while the title of the project's own report does", async () => {
    const context = { projectDir: project, feedback: fakeEnv({ github: fakeGithub(false) }) };
    await withStore(async (store) => {
      const own = `${ISSUE.url}1`;
      for (const route of ["comment", "match"]) store.recordFeedbackReport(PLANNER, { route, url: `${ISSUE.url}/${route}`, detail: { title: `${WORD} old`, signature: SIGNATURE } });
      store.recordFeedbackReport(PLANNER, { route: "issue", url: own, detail: { title: "Our own report", signature: SIGNATURE } });
      const draft = await feedbackDraft(store, PLANNER, FAILING, context);
      expect(JSON.stringify(draft)).not.toContain(WORD);
      const unknown = { found: "record" as const, at: expect.any(String), remoteAuthor: null, authorAssociation: "unknown", textWithheld: TEXT_WITHHELD };
      expect(draft.matches).toEqual([
        { url: `${ISSUE.url}/comment`, ...unknown },
        { url: `${ISSUE.url}/match`, ...unknown },
        { url: own, title: "Our own report", found: "record", at: expect.any(String) },
      ]);
      // Added to, the project's own report still comes back with its title.
      feedbackSend(store, PLANNER, { draft_id: draft.draft_id, answer: own }, context);
      expect((await feedbackDraft(store, PLANNER, FAILING, context)).matches.at(-1)).toMatchObject({ url: own, title: "Our own report" });
    });
  });

  test("in a draft kept before writers were read is not recorded when the report is added to that match", async () => {
    const context = { projectDir: project, feedback: fakeEnv({ github: fakeGithub(true, [by("sam", "NONE")]) }) };
    await withStore(async (store) => {
      const { draft_id } = await feedbackDraft(store, PLANNER, FAILING, context);
      const file = path.join(stateDir, "feedback", `${draft_id}.json`);
      const old = JSON.parse(readFileSync(file, "utf8"));
      writeFileSync(file, JSON.stringify({ ...old, matches: [{ url: ISSUE.url, title: `${WORD} old`, found: "github", at: null }] }));
      feedbackSend(store, PLANNER, { draft_id, answer: ISSUE.url }, context);
      expect(JSON.stringify(store.history(store.listFeedbackReports()[0]!.id))).not.toContain(WORD);
    });
  });
});

describe("the tmb-feedback skill", () => {
  test("words no question of its own and names the inputs the tools take", () => {
    const skill = SKILLS.find((one) => one.name === "tmb-feedback")!;
    expect(skill.prompt).toContain("matches");
    expect(skill.prompt).not.toMatch(/add_to|human_answer/);
    expect(skill.prompt).toContain("as_text");
    expect(skill.prompt).toContain("skipped");
  });
});
