// The rule of reading an answer (docs/architecture/ADAPTERS.md): it is lossless or refused.
// Generated questions are laid out by each host's own adapter and as numbered text, and answered with the texts shown there,
// in every form, beside typed texts that hold commas, colons, brackets and marks: each option picked and each text typed is
// in what is read, and nothing else is, or the refusal names the question.
//
// Each case has a seed. `CASES=5000 SEED=1 bun test <this file>` plays that many from that seed on, and `CASES=1 SEED=<n>` one again.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { askQuestion, type AskQuestionLayout } from "../../../src/adapters/antigravity/ask-question.ts";
import { askUserQuestion, type AskUserQuestionLayout } from "../../../src/adapters/claude-code/ask-user-question.ts";
import { AnswerError, checkOnboardAnswer, type Question, questionnaireText, type QuestionOption, type QuestionUi } from "../../../src/engine/index.ts";
import { accountQuestion } from "../../../src/engine/session/onboard-mode-questions.ts";
import { answersById } from "../../../src/engine/tools/handlers/asked-questions.ts";
import { randomFrom } from "../../lib/random.ts";

setDefaultTimeout(Number(process.env.CASES ?? 0) > 1_000 ? 600_000 : 30_000);

const CASES = Number(process.env.CASES ?? 150);
const SEED = Number(process.env.SEED ?? 1);
const NOT_HERE = "None of these";

/** The options a question shows on a host, each as the card has it. */
type ShownOn = (question: Question) => Map<QuestionOption, string>;
const HOSTS: readonly { host: string; ui: QuestionUi | undefined; shownOn: ShownOn }[] = [
  {
    host: "claude-code",
    ui: askUserQuestion,
    shownOn: (question) => {
      const labels = (askUserQuestion.layOut({ name: "test", questions: [question] }) as AskUserQuestionLayout).cards.flatMap(({ questions }) => questions.flatMap(({ options }) => options.map(({ label }) => label))).filter((label) => label !== NOT_HERE);
      const onCard = labels.length === question.options.length ? question.options : question.options.filter(({ clears }) => clears !== true);
      return new Map(onCard.map((option, at) => [option, labels[at]!]));
    },
  },
  {
    host: "antigravity",
    ui: askQuestion,
    shownOn: (question) => {
      const { options } = (askQuestion.layOut({ name: "test", questions: [question] }) as AskQuestionLayout).questions[0]!;
      const inOrder = [...question.options.filter(({ recommended }) => recommended), ...question.options.filter(({ recommended }) => !recommended)];
      return new Map(inOrder.map((option, at) => [option, options[at]!]));
    },
  },
  { host: "codex", ui: undefined, shownOn: () => new Map() },
];
const WAYS = [{ way: "a card", asText: false }, { way: "numbered text", asText: true }];

type Random = ReturnType<typeof randomFrom>;
const oneOf = <Item>(random: Random, items: readonly Item[]): Item => items[Math.floor(random() * items.length)]!;
const chance = (random: Random, share: number): boolean => random() < share;

const LONG = "npm run a-check-with-a-name-far-too-long-for-the-label-of-a-card";
const LABELS = ["npm run lint", "npm test", "main", "Opus, high effort", "eslint a,b", "Qwen3 at s", "qwen3 at s", "make: all", "npm test (recommended)", `${LONG}-one`, `${LONG}-two`];
const DETAILS = ["", "Runs today", "The login gh is signed in as", "What it gives, and costs", "Note: slower, free"];
const TYPED = ["zax", "make verify", "eslint x,y", "tsc -p a, tsc -p b", "make: some", "old (recommended)", "old (stored now): Runs today", "(recommended) old", "a (b), c", "old (Recommended), make c", "x: y, z", "9. make d"];
const LOGINS = ["zax", "octo-2", "mia, kim"];
const MARK = "\\((?:stored now|recommended)(?:, (?:stored now|recommended))*\\)";
const withoutEndMarks = (text: string): string => text.trim().replace(new RegExp(`^(?:${MARK}\\s*)+|(?:\\s*${MARK})+$`, "gi"), "").trim();

function questionFrom(random: Random): Question {
  const kind = oneOf(random, ["pick_one", "pick_several"] as const);
  const drawn = LABELS.map((label) => ({ label, at: random() })).sort((a, b) => a.at - b.at).slice(0, 1 + Math.floor(random() * 6)).map(({ label }) => label);
  // One whose own text ends as a mark does wins over the marked label of another (the answer table has the two).
  const labels = drawn.filter((label) => withoutEndMarks(label) === label || !drawn.includes(withoutEndMarks(label)));
  const options = labels.map((label, at): QuestionOption => ({
    label,
    value: chance(random, 0.5) ? label : `value-${at}`,
    detail: oneOf(random, DETAILS),
    ...(chance(random, 0.4) ? { recommended: true as const } : {}),
    ...(chance(random, 0.3) ? { stored: true as const } : {}),
    ...(chance(random, 0.2) ? { whole: true as const } : {}),
  }));
  if (kind === "pick_several" && chance(random, 0.5)) options.push({ value: "none", label: "No checks", detail: "Nothing runs", clears: true });
  return { id: "q", topic: "Topic", leadIn: "", question: "Which?", kind, options, found: [], other: chance(random, 0.8) ? "another" : null, humanOnly: false, asked: "everywhere" };
}

/** One part of an answer: an option by a text shown for it, or a typed text. `isPlain` is one the host shows, so it is read wherever it is one option's alone. */
type Part = { text: string; option: QuestionOption | null; isPlain: boolean };

function shownForms(question: Question, option: QuestionOption, card: string | undefined, asText: boolean): Omit<Part, "option">[] {
  const at = question.options.indexOf(option);
  const line = questionnaireText({ name: "test", questions: [question] }).split("\n").find((one) => one.startsWith(`  ${at + 1}. `))!;
  return [
    ...(card === undefined ? [] : [{ text: card, isPlain: true }]),
    ...[line, line.trim().slice(`${at + 1}. `.length), option.value].map((text) => ({ text, isPlain: true })),
    ...(asText ? [{ text: String(at + 1), isPlain: true }] : []),
    ...[option.label, `${option.label} (recommended)`, `(Recommended) (stored now) ${option.label}`, `${at + 1} (recommended)`, `${option.label} (stored now)${option.detail === "" ? "" : `: ${option.detail}`}`].map((text) => ({ text, isPlain: false })),
    ...(option.whole ? [] : [{ text: option.label.toUpperCase(), isPlain: false }]),
  ];
}

type Case = { question: Question; parts: Part[]; answer: string | string[] };

function caseFrom(random: Random, question: Question, shown: Map<QuestionOption, string>, asText: boolean, typed: readonly string[]): Case {
  const wrongNumber = `${question.options.length + 2}. ${question.options[0]!.label}`;
  const parts = Array.from({ length: 1 + Math.floor(random() * 3) }, (): Part => {
    if (chance(random, 0.4)) return { text: chance(random, 0.1) ? wrongNumber : oneOf(random, typed), option: null, isPlain: false };
    const option = oneOf(random, question.options);
    return { ...oneOf(random, shownForms(question, option, shown.get(option), asText)), option };
  });
  const texts = parts.map(({ text }) => text);
  const joined = texts.join(chance(random, 0.8) ? ", " : ",");
  return { question, parts, answer: chance(random, 0.6) ? joined : chance(random, 0.7) ? texts : [joined] };
}

const REFUSED = Symbol("refused");

function read({ question, answer }: Case, ui: QuestionUi | undefined, asText: boolean): unknown {
  const numbered = new Map(asText ? [[question.id, question.options.map(({ value }) => value)]] : []);
  const context = { projectDir: "/nowhere", questionUi: ui, shownQuestions: new Map([["test", { asText, numbered }]]) };
  try {
    return checkOnboardAnswer(question, answersById({ name: "test", questions: [question] }, { [question.id]: answer }, context)[question.id]);
  } catch (error) {
    if (error instanceof AnswerError && error.message.startsWith(`${question.topic}: `)) return REFUSED;
    throw error;
  }
}

/** Why what was read breaks the rule, or null. */
function broken({ question, parts, answer }: Case, got: unknown, shown: Map<QuestionOption, string>): string | null {
  const [only] = parts;
  const isOne = parts.length === 1;
  if (got === REFUSED) {
    const isShownTwice = (text: string) => [...shown.values()].filter((one) => one === text).length > 1;
    const isRead = parts.every(({ option, isPlain, text }) => option !== null && isPlain && !isShownTwice(text)) && (isOne || (question.kind === "pick_several" && Array.isArray(answer) && answer.length === parts.length && !parts.some(({ option }) => option!.clears)));
    return isRead ? "a shown option is refused" : null;
  }
  if (question.kind === "pick_one") {
    if (isOne && only!.option !== null) return got === only!.option.value ? null : "the picked option is not what is read";
    return parts.every(({ text }) => (got as string).includes(withoutEndMarks(text))) ? null : "a part is lost";
  }
  const values = got as string[];
  // A list keeps answers apart, so a label amid the commas of a typed item is that item's own.
  const isTypedItem = !isOne && Array.isArray(answer) && answer.length === 1 && only!.option === null && parts.at(-1)!.option === null;
  if (isTypedItem && Bun.deepEquals(values, [answer[0]!.trim()])) return null;
  if (parts.some(({ option }) => option?.clears)) return values.length === 0 && parts.every(({ option }) => option?.clears) ? null : "the option that clears is read beside another";
  const left = values.filter((value) => !parts.some(({ option }) => option?.value === value));
  if (parts.some(({ option }) => option !== null && !values.includes(option.value))) return "a picked option is lost";
  const typed = parts.filter(({ option }) => option === null);
  if (typed.some(({ text }) => !left.some((value) => value.includes(text)))) return "a typed text is lost";
  return left.every((value) => typed.some(({ text }) => value.includes(text))) ? null : "a text no one gave is read";
}

const seeds = Array.from({ length: CASES }, (_, at) => SEED + at);

describe.each(HOSTS)("an answer on $host", ({ ui, shownOn }) => {
  test.each(WAYS)("asked as $way holds every option picked and every text typed, or is refused by name", ({ asText }) => {
    const wrong = seeds.flatMap((seed) => {
      const random = randomFrom(seed);
      const question = questionFrom(random);
      const shown = shownOn(question);
      return Array.from({ length: 20 }, () => caseFrom(random, question, shown, asText, TYPED)).flatMap((one) => {
        const got = read(one, ui, asText);
        const why = broken(one, got, shown);
        return why === null ? [] : [{ seed, why, answer: one.answer, got: got === REFUSED ? "refused" : got, options: question.options, kind: question.kind }];
      });
    });
    expect(wrong.slice(0, 5)).toEqual([]);
  });

  test.each(WAYS)("asked as $way for the account holds exactly the logins picked and typed, or is refused by name", ({ asText }) => {
    const wrong = seeds.flatMap((seed) => {
      const random = randomFrom(seed);
      const question = accountQuestion(chance(random, 0.5) ? ["ci-bot"] : ["ci-bot", "web-bot"])!;
      const shown = shownOn(question);
      const one = caseFrom(random, question, shown, asText, LOGINS);
      const got = read(one, ui, asText);
      const [only] = one.parts;
      const isTypedLogins = only!.option === null && LOGINS.includes(only!.text);
      const mustRead = one.parts.length === 1 && (only!.isPlain || isTypedLogins);
      const picksNone = one.parts.some(({ option }) => option?.value === "none");
      const logins = one.parts.flatMap(({ option, text }) => (option === null ? text.split(", ") : option.value === "none" ? [] : [option.value]));
      const inOne = (list: readonly string[]) => [...new Set(list.map((login) => login.toLowerCase()))].sort();
      const isRight = got === REFUSED ? !mustRead : !(picksNone && logins.length > 0) && Bun.deepEquals(inOne(got as string[]), inOne(logins));
      return isRight ? [] : [{ seed, answer: one.answer, got: got === REFUSED ? "refused" : got }];
    });
    expect(wrong.slice(0, 5)).toEqual([]);
  });

  test("reads both logins of the marked login with its detail and another, or refuses them", () => {
    const question = accountQuestion(["ci-bot"])!;
    for (const [given, isRead] of [["ci-bot, zax", true], ["ci-bot (recommended): The login gh is signed in as, zax", false], ["ci-bot (stored now): The login gh is signed in as, zax", false], ["(Recommended) ci-bot: The login gh is signed in as, zax", false], ["ci-bot (recommended), zax", false], ["none, zax", false]] as const) {
      for (const { asText } of WAYS) expect(read({ question, parts: [], answer: given }, ui, asText), given).toEqual(isRead ? ["ci-bot", "zax"] : REFUSED);
    }
  });

  test("never takes a marked number for a typed text", () => {
    const question = questionFrom(randomFrom(1));
    const typed = { ...question, kind: "pick_several" as const, other: "another command" };
    for (const { asText } of WAYS) for (const answer of ["1 (recommended)", ["1 (recommended)"], "(stored now) 1", "1 (recommended), make verify"]) expect(read({ question: typed, parts: [], answer }, ui, asText), String(answer)).toBe(REFUSED);
  });
});

describe("two options whose labels a Claude Code card cuts to the same text", () => {
  const option = (end: string, more: Partial<QuestionOption> = {}): QuestionOption => ({ value: end, label: `${LONG}-${end}`, detail: "", ...more });
  const asked = (options: QuestionOption[]): Question => ({ ...questionFrom(randomFrom(1)), kind: "pick_one", other: "another", options });
  const { shownOn } = HOSTS[0]!;
  const pick = (question: Question, answer: string) => read({ question, parts: [], answer }, askUserQuestion, false);

  test("are told apart by the exact label shown", () => {
    const question = asked([option("one", { recommended: true }), option("two")]);
    for (const [{ value }, label] of shownOn(question)) expect(pick(question, label)).toBe(value);
  });

  test("are refused where the labels shown are the same, and read by the whole label", () => {
    const question = asked([option("one"), option("two")]);
    const [first, second] = [...shownOn(question).values()];
    expect(first).toBe(second!);
    expect(pick(question, first!)).toBe(REFUSED);
    expect(pick(question, `${LONG}-two`)).toBe("two");
  });
});
