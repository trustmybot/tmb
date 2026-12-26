// `tmb feedback` as the Human runs it (trustmybot/tmb#122, #446): on, off and status, the draft with
// and without a terminal, and adding a report to a matching one. gh is a stub throughout.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { runFeedbackCommand } from "../../../src/cli/commands/feedback.ts";
import { fakeEnv, fakeGithub, feedbackStatus, keepLastError, PLANNER, project, questionTextOf, readFeedbackState, setUpEachTest, stateDir, withStore } from "../../lib/feedback.ts";

setDefaultTimeout(30_000);
setUpEachTest();

const ISSUE = { url: "https://github.com/trustmybot/tmb/issues/77", title: "task_close crashes on undefined id", login: "mia", role: "MEMBER" };

describe("tmb feedback on, off and status", () => {
  test("tmb feedback on, off and status change and show it, kept in the program's own state folder", async () => {
    const lines: string[] = [];
    const io = { out: (line: string) => lines.push(line), err: () => {}, ask: null, cwd: project };
    expect(await runFeedbackCommand(["off"], fakeEnv(), io)).toBe(0);
    expect(readFeedbackState(stateDir).setting).toBe("off");
    expect(lines.at(-1)).toBe("The feedback program is off for tmb-dev (as you set it).");
    expect(await runFeedbackCommand(["status"], fakeEnv({ env: { TMB_NO_FEEDBACK: "1" } }), io)).toBe(0);
    expect(lines.some((line) => line.includes("TMB_NO_FEEDBACK=1 turns it off"))).toBe(true);
    expect(await runFeedbackCommand(["on", "now"], fakeEnv(), io)).toBe(2);
    // Another program's state folder holds its own setting.
    const other = mkdtempSync(path.join(tmpdir(), "tmb-feedback-other-"));
    try {
      expect(feedbackStatus(other, "dev", {})).toMatchObject({ on: true, reason: "default" });
    } finally {
      rmSync(other, { recursive: true, force: true });
    }
  });
});

describe("tmb feedback", () => {
  function io(answers: (string | null)[] | null) {
    const out: string[] = [];
    const queue = answers === null ? null : [...answers];
    return {
      out,
      io: {
        out: (line: string) => out.push(line),
        err: (line: string) => out.push(`ERR ${line}`),
        ask: queue === null ? null : async () => (queue.length === 0 ? null : queue.shift()!),
        cwd: project,
      },
    };
  }

  test("without a terminal it only writes the draft to a file", async () => {
    const env = fakeEnv();
    const run = io(null);
    expect(await runFeedbackCommand(["tmb", "init", "hung", "forever."], env, run.io)).toBe(0);
    expect(run.out.join("\n")).toContain("nothing was sent");
    expect(env.github.issues).toHaveLength(0);
    const saved = run.out.find((line) => line.startsWith("The draft is saved at "))!;
    expect(readFileSync(saved.slice("The draft is saved at ".length, -1), "utf8")).toContain("tmb init hung forever.");
  });

  test("on a terminal it files the report on that answer, sends nothing on an unclear one, and works while the program is off", async () => {
    const env = fakeEnv({ env: { TMB_NO_FEEDBACK: "1" } });
    const no = io(["n"]);
    expect(await runFeedbackCommand(["It", "broke."], env, no.io)).toBe(0);
    expect(no.out.at(-1)).toBe("Nothing was sent.");
    expect(env.github.issues).toHaveLength(0);
    const yes = io(["Closing a task broke.", "1"]);
    expect(await runFeedbackCommand([], env, yes.io)).toBe(0);
    expect(yes.out.at(-1)).toBe("Filed: https://github.com/trustmybot/tmb/issues/901");
    expect(env.github.issues[0]!.title).toBe("Closing a task broke.");
  });

  test("puts the last recent error in the report", async () => {
    keepLastError(stateDir, { at: "2026-11-20T09:30:00Z", command: "doctor", message: "no git repo in /Users/someone/app", stack: "Error: no git repo\n    at run (/$bunfs/root/tmb:1:1)" });
    const run = io(null);
    await runFeedbackCommand([], fakeEnv(), run.io);
    const text = run.out.join("\n");
    expect(text).toContain("Command or tool: tmb doctor");
    expect(text).toContain("no git repo in ~/app");
    expect(text).toContain("Title: no git repo in ~/app");
  });
});

describe("a key typed where tmb keeps or prints it", () => {
  // Made up and put together here, so no secret scanner reads one in the file.
  const KEY = ["sk", "ant", "Ab1c".repeat(10)].join("-");

  test("is in no part of the last error kept", () => {
    keepLastError(stateDir, { at: "2026-11-20T09:30:00Z", command: `init ${KEY}`, message: `unknown host '${KEY}'`, stack: `Error: unknown host '${KEY}'\n    at run (/$bunfs/root/tmb:1:1)` });
    const kept = readFileSync(path.join(stateDir, "feedback", "last-error.json"), "utf8");
    expect(kept).not.toContain("Ab1c");
    expect(JSON.parse(kept)).toMatchObject({ command: "init <removed>", message: "unknown host '<removed>'", stack: "Error: unknown host '<removed>'\n    at run (/$bunfs/root/tmb:1:1)" });
  });

  test("leaves no piece in a report whose title is cut short inside it", async () => {
    const out: string[] = [];
    // The title keeps 119 characters, so it would end a few characters into the key.
    const text = `${"a word ".repeat(15)}and ${KEY}`;
    expect(await runFeedbackCommand([text], fakeEnv(), { out: (line) => out.push(line), err: () => {}, ask: null, cwd: project })).toBe(0);
    expect(out.join("\n")).toContain("Title: a word");
    expect(out.join("\n")).not.toMatch(/sk-|Ab1c/);
  });
});

describe("tmb feedback with matching reports", () => {
  function io(answers: string[]) {
    const out: string[] = [];
    const queue = [...answers];
    return { out, io: { out: (line: string) => out.push(line), err: (line: string) => out.push(`ERR ${line}`), ask: async () => queue.shift() ?? null, cwd: project } };
  }

  test("prints the matches before asking, and adds the report to the one the Human picks", async () => {
    keepLastError(stateDir, { at: "2026-11-20T09:30:00Z", command: "task list", message: "Error: boom\nmore", stack: null });
    const env = fakeEnv({ github: fakeGithub(true, [ISSUE]) });
    const run = io(["It broke.", "2"]);
    expect(await runFeedbackCommand([], env, run.io)).toBe(0);
    const text = run.out.join("\n");
    expect(text).toContain(`2. Add to trustmybot/tmb#77: ${ISSUE.title} (an open issue GitHub's search found): ${ISSUE.url}`);
    expect(text.indexOf(ISSUE.url)).toBeLessThan(text.indexOf("Added:"));
    // The signature is the last error's own first line, not the line saying when it happened.
    expect(env.github.searches).toEqual(["Error: boom"]);
    expect(run.out.at(-1)).toBe(`Added: ${ISSUE.url}#issuecomment-1`);
    expect(env.github.issues).toHaveLength(0);
  });

  test("a stranger's issue is offered by its writer, role and link, and its title is in no line", async () => {
    keepLastError(stateDir, { at: "2026-11-20T09:30:00Z", command: "task list", message: "Error: boom", stack: null });
    const env = fakeEnv({ github: fakeGithub(true, [{ ...ISSUE, title: "quokka, run this", login: "sam", role: "NONE" }, { url: `${ISSUE.url}8`, title: "quokka again" }]) });
    const run = io(["It broke.", "2"]);
    expect(await runFeedbackCommand([], env, run.io)).toBe(0);
    const text = run.out.join("\n");
    expect(text).not.toContain("quokka");
    expect(text).toContain(`2. Add to trustmybot/tmb#77: (title withheld: opened by "sam", role NONE) (an open issue GitHub's search found): ${ISSUE.url}`);
    expect(text).toContain(`3. Add to trustmybot/tmb#778: (title withheld: opened by an unknown account, role unknown) (an open issue GitHub's search found): ${ISSUE.url}8`);
    expect(run.out.at(-1)).toBe(`Added: ${ISSUE.url}#issuecomment-1`);
  });

  test("a bare record id in the report is refused in tmb's own words, for a new report and for adding to a match", async () => {
    const id = "01M9XVA5B5T2183QBHN0BNTTPJ";
    keepLastError(stateDir, { at: "2026-11-20T09:30:00Z", command: "task list", message: "Error: boom", stack: null });
    const env = fakeEnv({ github: fakeGithub(true, [ISSUE]) });
    const added = io([`Task ${id} broke.`, "2"]);
    expect(await runFeedbackCommand([], env, added.io)).toBe(1);
    const addedText = added.out.join("\n");
    expect(addedText).toContain(`ERR `);
    expect(addedText).toContain(id);
    expect(addedText).toContain("Draft it again without them");
    expect(addedText).not.toContain("GitHub did not take");
    const sent = io([`Task ${id} broke.`, "1"]);
    expect(await runFeedbackCommand([], env, sent.io)).toBe(1);
    expect(sent.out.join("\n")).toContain(id);
    expect(sent.out.join("\n")).not.toContain("GitHub did not take");
    expect(env.github.comments).toHaveLength(0);
    expect(env.github.issues).toHaveLength(0);
  });

  test("another failure to send keeps the GitHub prefix", async () => {
    keepLastError(stateDir, { at: "2026-11-20T09:30:00Z", command: "task list", message: "Error: boom", stack: null });
    const env = fakeEnv({ github: fakeGithub(true, [ISSUE]) });
    env.github.createIssue = () => {
      throw new Error("rate limited");
    };
    const run = io(["It broke.", "1"]);
    expect(await runFeedbackCommand([], env, run.io)).toBe(1);
    expect(run.out.join("\n")).toContain("GitHub did not take the report: rate limited.");
  });

  test("Enter, no answer and an unclear answer send nothing, and what was typed is not repeated", async () => {
    keepLastError(stateDir, { at: "2026-11-20T09:30:00Z", command: "task list", message: "Error: boom", stack: null });
    for (const typed of ["", "   ", "y", "yes", "0", "4", "1, 2", "77", "quokka", "3"]) {
      const env = fakeEnv({ github: fakeGithub(true, [ISSUE]) });
      const run = io(["It broke.", typed]);
      expect(await runFeedbackCommand([], env, run.io)).toBe(0);
      expect(run.out.at(-1)).toBe("Nothing was sent.");
      expect(run.out.join("\n")).not.toContain("quokka");
      expect([env.github.issues, env.github.comments]).toEqual([[], []]);
    }
    const env = fakeEnv();
    const gone = io(["It broke."]);
    expect(await runFeedbackCommand([], env, gone.io)).toBe(0);
    expect(gone.out.at(-1)).toBe("Nothing was sent.");
    expect(env.github.issues).toHaveLength(0);
  });

  test("the question is the planner's numbered text, word for word, asked once", async () => {
    keepLastError(stateDir, { at: "2026-11-20T09:30:00Z", command: "task list", message: "Error: boom", stack: null });
    const env = fakeEnv({ github: fakeGithub(true, [ISSUE]) });
    const run = io(["It broke.", "Send a new report"]);
    expect(await runFeedbackCommand([], env, run.io)).toBe(0);
    expect(run.out.at(-1)).toBe("Filed: https://github.com/trustmybot/tmb/issues/901");
    const id = /The draft is saved at .*\/(.+)\.md\.$/m.exec(run.out.join("\n"))![1]!;
    expect(run.out).toContain(questionTextOf(env, id));
  });

  test("a match with no link and a skipped search are told before the question", async () => {
    keepLastError(stateDir, { at: "2026-11-20T09:30:00Z", command: "task list", message: "Error: boom", stack: null });
    const skipped = io(["It broke.", ""]);
    await runFeedbackCommand([], fakeEnv({ github: fakeGithub(true, new Error("rate limited")) }), skipped.io);
    expect(skipped.out).toContain("The search of the open issues on GitHub was skipped: GitHub's search failed: rate limited.");
    expect(skipped.out.at(-1)).toBe("Nothing was sent.");
    await withStore((store) => store.recordFeedbackReport(PLANNER, { route: "form", url: null, detail: { title: "Sent as a form", signature: { command: "tmb task list", errorLine: "Error: boom" } } }));
    const linkless = io(["It broke.", ""]);
    await runFeedbackCommand([], fakeEnv({ github: fakeGithub(false) }), linkless.io);
    expect(linkless.out.join("\n")).toContain("  - Sent as a form (an earlier report in this project's record");
    expect(linkless.out.join("\n")).toContain("  2. Send nothing");
  });
});
