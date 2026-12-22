// The planner's feedback tools (trustmybot/tmb#122): feedback_draft and feedback_send, their
// refusals, and the Human's yes before anything is sent.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { feedbackDraft, feedbackSend, OPERATIONS } from "../../../../src/engine/tools/handlers/index.ts";
import { DRAFT_INPUT, fakeEnv, fakeGithub, opened, PLANNER, project, refusal, setUpEachTest, withStore, WORKER } from "./feedback-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);
setUpEachTest();

describe("the planner's tools", () => {
  test("are for the planner only, and drafting is refused when the program is off", async () => {
    expect(OPERATIONS.feedback_draft).toBeDefined();
    expect(OPERATIONS.feedback_send).toBeDefined();
    await withStore(async (store) => {
      expect((await refusal(() => OPERATIONS.feedback_draft.run(store, WORKER, DRAFT_INPUT, { projectDir: project, feedback: fakeEnv() }))).message).toContain("the worker may not draft and send feedback to tmb (feedback.send)");
      const off = await refusal(() => feedbackDraft(store, PLANNER, DRAFT_INPUT, { projectDir: project, feedback: fakeEnv({ env: { TMB_NO_FEEDBACK: "1" } }) }));
      expect(off.message).toContain("the feedback program is off");
      expect(off.message).toContain("tmb-dev feedback");
    });
  });

  test("a draft is shown whole and sent only with the Human's yes; the record keeps the issue's link", async () => {
    const env = fakeEnv();
    await withStore(async (store) => {
      const draft = await feedbackDraft(store, PLANNER, { ...DRAFT_INPUT, command: "task_close", error: `Error: boom at ${project}/src/a.ts` }, { projectDir: project, feedback: env });
      expect(draft.sendable).toBe(true);
      expect(draft.report).toContain("### What went wrong");
      expect(draft.report).toContain("<project>/src/a.ts");
      expect(draft.report).not.toContain(project);
      expect(readFileSync(draft.file, "utf8")).toContain("### What happened");
      expect(env.github.issues).toHaveLength(0);
      const context = { projectDir: project, feedback: env };
      expect((await refusal(() => feedbackSend(store, PLANNER, { draft_id: draft.draft_id, human_answer: "no" }, context))).code).toBe("invalid_input");
      expect((await refusal(() => feedbackSend(store, PLANNER, { draft_id: draft.draft_id }, context))).code).toBe("invalid_input");
      expect((await refusal(() => feedbackSend(store, PLANNER, { draft_id: "20261120-100000-abcdef", human_answer: "yes" }, context))).code).toBe("not_found");
      expect((await refusal(() => feedbackSend(store, PLANNER, { draft_id: draft.draft_id, human_answer: "yes" }, { ...context, unattended: true }))).code).toBe("refused");
      const sent = feedbackSend(store, PLANNER, { draft_id: draft.draft_id, human_answer: "yes" }, context);
      expect(sent).toMatchObject({ route: "issue", url: "https://github.com/trustmybot/tmb/issues/901" });
      expect(env.github.issues[0]!.title).toBe("task_close failed on a clean worktree.");
      expect(draft.report).toContain(env.github.issues[0]!.body.trimEnd().split("\n")[0]!);
      const reports = store.listFeedbackReports();
      expect(reports).toHaveLength(1);
      expect(reports[0]).toMatchObject({ route: "issue", url: "https://github.com/trustmybot/tmb/issues/901", issueId: null, createdBy: PLANNER });
      expect(store.history(reports[0]!.id)[0]!.data).toMatchObject({ title: "task_close failed on a clean worktree." });
      expect((await refusal(() => feedbackSend(store, PLANNER, { draft_id: draft.draft_id, human_answer: "yes" }, context))).message).toContain("already filed");
    });
  });

  test("without gh signed in the filled-in form is opened, and the record says opened, not sent", async () => {
    const env = fakeEnv({ github: fakeGithub(false) });
    await withStore(async (store) => {
      const draft = await feedbackDraft(store, PLANNER, DRAFT_INPUT, { projectDir: project, feedback: env });
      expect(draft.route).toContain("bug form");
      const sent = feedbackSend(store, PLANNER, { draft_id: draft.draft_id, human_answer: "yes" }, { projectDir: project, feedback: env });
      expect(sent).toMatchObject({ route: "form", opened: true });
      expect(opened).toHaveLength(1);
      expect(new URL(opened[0]!).searchParams.get("summary")).toBe(DRAFT_INPUT.summary);
      const report = store.listFeedbackReports()[0]!;
      expect(report).toMatchObject({ route: "form", url: null });
      expect(store.history(report.id)[0]!.data).toMatchObject({ opened: true });
    });
  });

  test("a draft whose title or body holds a bare record id is not sent, by gh or by the form, and the refusal names the id", async () => {
    const id = "01M9XVA5B5T2183QBHN0BNTTPJ";
    for (const [github, input] of [
      [fakeGithub(true), { ...DRAFT_INPUT, summary: `task_close failed on task ${id}.` }],
      [fakeGithub(false), { ...DRAFT_INPUT, what_happened: `I closed task ${id.toLowerCase()} after its worker committed.` }],
    ] as const) {
      const env = fakeEnv({ github });
      await withStore(async (store) => {
        const draft = await feedbackDraft(store, PLANNER, input, { projectDir: project, feedback: env });
        const error = await refusal(() => feedbackSend(store, PLANNER, { draft_id: draft.draft_id, human_answer: "yes" }, { projectDir: project, feedback: env }));
        expect(error.code).toBe("refused");
        expect(error.message).toContain(id);
        expect(error.message).not.toContain("GitHub did not take");
        expect(error.message).toContain("Draft it again without them");
        expect(error.message).toContain("name it by its title, with its GitHub link once it is on GitHub, or its dashboard link marked local only");
        expect(env.github.issues).toHaveLength(0);
        expect(opened).toHaveLength(0);
        expect(store.listFeedbackReports()).toHaveLength(0);
      });
    }
  });

  test("in an unattended run a draft is only kept as a file", async () => {
    await withStore(async (store) => {
      const draft = await feedbackDraft(store, PLANNER, DRAFT_INPUT, { projectDir: project, feedback: fakeEnv(), unattended: true });
      expect(draft.sendable).toBe(false);
      expect(draft.next).toContain("never sent");
    });
  });
});
