// A questionnaire on a terminal: one question at a time as numbered choices, the recommended or
// stored answer as 1, which Enter takes (trustmybot/tmb#535).
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { PassThrough } from "node:stream";
import { walkQuestions } from "../../../src/cli/commands/setup/questions.ts";
import { type Ask, TerminalPrompt } from "../../../src/cli/program/terminal.ts";
import { NO, type Question, type QuestionOption, YES } from "../../../src/engine/index.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const option = (value: string, more: Partial<QuestionOption> = {}): QuestionOption => ({ value, label: value, detail: `What ${value} gives and costs.`, ...more });

const MODE: Question = {
  id: "mode",
  topic: "Mode",
  leadIn: "tmb reviews changes.",
  question: "How often?",
  kind: "pick_one",
  options: [option("once", { recommended: true, reason: "it costs less" }), option("always")],
  found: [],
  other: null,
  humanOnly: true,
  asked: "everywhere",
};
const BRANCH: Question = { ...MODE, id: "branch", topic: "Branch", question: "Which branch?", options: [option("main", { recommended: true, reason: "git names it" }), option("dev")], found: ["the branch main"], other: "another branch's name", humanOnly: false };
const CHECKS: Question = {
  ...MODE,
  id: "checks",
  topic: "Checks",
  question: "Which commands?",
  kind: "pick_several",
  options: [option("lint", { recommended: true, reason: "the project runs it" }), option("test", { recommended: true, reason: "the project runs it" }), option("build"), option("none", { label: "No checks", clears: true })],
  other: "another command",
  humanOnly: false,
};
const CONSENT: Question = { ...MODE, id: "consent", topic: "Hook", question: "Add the line?", kind: "consent", options: [option(YES), option(NO)] };

/** An asker that gives the scripted answers in turn, then ends input, keeping each prompt. */
function scripted(answers: string[]): Ask & { prompts: string[] } {
  const prompts: string[] = [];
  return Object.assign(async (prompt: string) => (prompts.push(prompt), answers.length > 0 ? answers.shift()! : null), { prompts });
}

async function walk(questions: Question[], answers: string[] | null) {
  const output: string[] = [];
  const ask = answers === null ? null : scripted(answers);
  const given = await walkQuestions(ask, questions, (line) => output.push(line));
  return { given, output, prompts: ask?.prompts ?? [] };
}

describe("walking a questionnaire on a terminal", () => {
  test("shows one question at a time: lead-in, what tmb found, the question, then numbered choices with the recommended one as 1", async () => {
    const { output, prompts } = await walk([BRANCH], [""]);
    expect(output).toEqual([
      "",
      "Branch. tmb reviews changes.",
      "tmb found: the branch main.",
      "Which branch?",
      "  1. main (recommended): What main gives and costs. Recommended because git names it.",
      "  2. dev: What dev gives and costs.",
    ]);
    expect(prompts).toEqual(["Type a number, or type another branch's name, or press Enter for 1: "]);
  });

  test("Enter takes the recommended answer", async () => {
    expect((await walk([MODE, BRANCH, CHECKS], ["", "", ""])).given).toEqual({ mode: "once", branch: "main", checks: ["lint", "test"] });
  });

  test("a number takes that choice", async () => {
    expect((await walk([MODE, BRANCH], ["2", "2"])).given).toEqual({ mode: "always", branch: "dev" });
  });

  test("a pick-several question takes a comma list of numbers, and its none choice alone", async () => {
    const picked = await walk([CHECKS], ["1, 3"]);
    expect(picked.given).toEqual({ checks: ["lint", "build"] });
    expect(picked.prompts).toEqual(["Type the numbers, separated by commas, or type another command, or press Enter for 1, 2: "]);
    expect((await walk([CHECKS], ["4"])).given).toEqual({ checks: [] });
    const both = await walk([CHECKS], ["1,4", "2"]);
    expect(both.output).toContain('Checks: "No checks" is picked alone, not with another answer.');
    expect(both.given).toEqual({ checks: ["test"] });
  });

  test("a typed value that is no choice is taken where the question takes one, and a list takes more until an empty line", async () => {
    expect((await walk([BRANCH], ["release/2"])).given).toEqual({ branch: "release/2" });
    const typed = await walk([CHECKS], ["eslint --ext .js,.ts", "2", "make docs", ""]);
    expect(typed.given).toEqual({ checks: ["eslint --ext .js,.ts", "test", "make docs"] });
    expect(typed.prompts.slice(1)).toEqual(Array(3).fill("Type another, or its number, or press Enter to finish: "));
    // Where only the choices answer, typed text is refused and the question asked again.
    const refused = await walk([MODE], ["often", "7", "2"]);
    expect(refused.output).toContain("Answer with a number from the list, 1 to 2.");
    expect(refused.output).toContain("7 is not a number in the list; the numbers are 1 to 2.");
    expect(refused.given).toEqual({ mode: "always" });
  });

  test("a consent question has no answer Enter takes", async () => {
    const asked = await walk([CONSENT], ["", "1"]);
    expect(asked.prompts).toEqual(["Type a number: ", "Type a number: "]);
    expect(asked.output).toContain("This question has no answer Enter takes.");
    expect(asked.given).toEqual({ consent: YES });
  });

  test("input closed mid-question: it and the rest take their defaults, the Human's own stay as they are, and nothing more is asked", async () => {
    const closed = await walk([BRANCH, MODE, CHECKS, CONSENT], ["2"]);
    expect(closed.given).toEqual({ branch: "dev", checks: ["lint", "test"] });
    expect(closed.prompts).toHaveLength(2);
    expect(closed.output.at(-1)).toBe("Input ended, so this question and the ones after it take their defaults; the ones only you may answer stay as they are.");
    expect(closed.output.some((line) => line.startsWith("Checks."))).toBe(false);
  });

  test("a question passed over by the answers before it is not asked and has no answer", async () => {
    const output: string[] = [];
    const ask = scripted(["2", "1", "1"]);
    const afterDev = (question: Question, answers: Record<string, unknown>) => question.id === "mode" && answers.branch === "dev";
    expect(await walkQuestions(ask, [BRANCH, MODE, CONSENT], (line) => output.push(line), undefined, afterDev)).toEqual({ branch: "dev", consent: YES });
    expect(ask.prompts).toHaveLength(2);
    expect(output.some((line) => line.startsWith("Mode."))).toBe(false);
    const asked = scripted(["1", "2", "1"]);
    expect(await walkQuestions(asked, [BRANCH, MODE, CONSENT], () => {}, undefined, afterDev)).toEqual({ branch: "main", mode: "always", consent: YES });
  });

  test("with no terminal, asks nothing and takes each default", async () => {
    const none = await walk([BRANCH, MODE, CHECKS, CONSENT], null);
    expect(none.given).toEqual({ branch: "main", checks: ["lint", "test"] });
    expect(none.output).toEqual([]);
  });
});

describe("the terminal prompt", () => {
  // trustmybot/tmb#535: the next question used to land on the prompt's own line, then readline threw "readline was closed".
  test("once input has ended, ends the prompt's line and answers null to every later question without throwing", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const written: string[] = [];
    output.on("data", (chunk) => written.push(String(chunk)));
    const terminal = new TerminalPrompt(input, output);
    input.write("first\n");
    expect(await terminal.ask("One: ")).toBe("first");
    input.end();
    expect(await terminal.ask("Two: ")).toBeNull();
    expect(await terminal.ask("Three: ")).toBeNull();
    terminal.close();
    const text = written.join("");
    expect(text).toContain("Two: ");
    expect(text.endsWith("\n")).toBe(true);
    expect(text).not.toContain("Three: ");
  });

  test("a walk over a closed terminal takes the defaults", async () => {
    const input = new PassThrough();
    const terminal = new TerminalPrompt(input, new PassThrough());
    input.end("2\n");
    const output: string[] = [];
    expect(await walkQuestions(terminal.ask, [BRANCH, MODE, CHECKS], (line) => output.push(line))).toEqual({ branch: "dev", checks: ["lint", "test"] });
    terminal.close();
  });
});
