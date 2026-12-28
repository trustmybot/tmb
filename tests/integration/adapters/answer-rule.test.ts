// The rule of reading an answer (docs/architecture/ADAPTERS.md): it is lossless or refused.
// Generated questions are laid out by each host's own adapter and as numbered text, and answered with the texts shown there,
// in every form, beside typed texts that hold commas, colons, brackets and marks: each option picked and each text typed is
// in what is read, and nothing else is, or the refusal names the question. The questions whose options tmb searches for are
// also asked and answered through the tools, with other options found when the answer is read than when the user saw them.
//
// Each case has a seed. `CASES=5000 SEED=1 bun test <this file>` plays that many from that seed on, and `CASES=1 SEED=<n>` one again.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { askQuestion, type AskQuestionLayout } from "../../../src/adapters/antigravity/ask-question.ts";
import { askUserQuestion, type AskUserQuestionLayout } from "../../../src/adapters/claude-code/ask-user-question.ts";
import { adapter as codex } from "../../../src/adapters/codex/index.ts";
import { AnswerError, checkOnboardAnswer, type FoundLocalServer, keepBackfillAccount, type Question, type QuestionForm, questionnaireText, type QuestionOption, type QuestionUi, readSettings, type RoleModel, type TextLayout, unsetSetting, writeSetting } from "../../../src/engine/index.ts";
import type { Actor, Store } from "../../../src/engine/record/index.ts";
import { accountQuestion } from "../../../src/engine/session/onboard-mode-questions.ts";
import { answersById } from "../../../src/engine/tools/handlers/asked-questions.ts";
import { ToolSession } from "../../../src/engine/tools/server.ts";
import { registerHostModels } from "../../../src/engine/workspace/index.ts";
import { randomFrom } from "../../lib/random.ts";
import { openCopiedProjectStore } from "../../lib/record.ts";
import { severalLogins, type Shown } from "../../lib/setup-questions.ts";

setDefaultTimeout(30_000);

const CASES = Number(process.env.CASES ?? 150);
const LIMIT_MS = Math.max(30_000, CASES * 200);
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
const TYPED = ["zax", "make verify", "eslint x,y", "tsc -p a, tsc -p b", "make: some", "old (recommended)", "old (stored now): Runs today", "(recommended) old", "a (b), c", "old (Recommended), make c", "x: y, z", "9. make d", "7z t a.zip"];
/** Commands whose commas stand before numbers, brackets and dots, as a check of a project's own may hold. */
const COMMANDS_WITH_NUMBERS = [
  "awk 'length(substr($0, 81)) > 0 {exit 1}' src",
  "awk 'length(substr($0, 1, 80)) > 0 {exit 1}' src",
  'python3 -c "import m; assert m.add(1, 2) == 3"',
  'python3 -c "import m; assert m.of([1, 2., 3]) == (4, 5)"',
  'python3 -c "f(1, 2)"',
  "python3 -c 'f(a, 1, b)'",
  "echo 'a, 1, b'",
  "cut -f1,2,3 x",
  "cut -f1,2",
  "sort -t, -k1,2 f",
  "seq 1,2",
];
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
    ...[option.label, `${option.label} (recommended)`, `(Recommended) (stored now) ${option.label}`, `${at + 1} (recommended)`, `${at + 1}) ${option.label}`, `(Recommended) ${at + 1}. ${option.label}`, `${option.label}${option.detail === "" ? "" : `: ${option.detail}`} (recommended)`, `${option.label} (stored now)${option.detail === "" ? "" : `: ${option.detail}`}`].map((text) => ({ text, isPlain: false })),
    ...(option.whole ? [] : [{ text: option.label.toUpperCase(), isPlain: false }]),
  ];
}

/** A call with arguments, each a number, a word, a list or a call again, so that a comma stands before any of them. */
function callFrom(random: Random, depth = 0): string {
  const argument = (): string => {
    const at = Math.floor(random() * (depth < 2 ? 6 : 4));
    if (at === 5) return callFrom(random, depth + 1);
    if (at === 4) return `[${argument()}, ${argument()}]`;
    return [String(Math.floor(random() * 12)), `${Math.floor(random() * 12)}.`, `${Math.floor(random() * 12)} + x`, "$0"][at]!;
  };
  const values = Array.from({ length: 1 + Math.floor(random() * 4) }, argument);
  return `${oneOf(random, ["f", "m.add", "substr"])}(${values.join(chance(random, 0.7) ? ", " : ",")})`;
}

/** A typed command with commas, numbers and brackets, in quotes or not. */
function commandFrom(random: Random): string {
  const quote = oneOf(random, ["'", '"', ""]);
  return `${oneOf(random, ["awk", "python3 -c", "7z"])} ${quote}${callFrom(random)} == ${callFrom(random)}${quote}${oneOf(random, ["", " src", " 2"])}`;
}

/** A typed command with a list of numbers that has no space after its commas, at its end or before more. */
function numberListFrom(random: Random): string {
  const numbers = Array.from({ length: 2 + Math.floor(random() * 4) }, () => 1 + Math.floor(random() * 9));
  return `${oneOf(random, ["cut -f", "sort -t, -k", "seq ", "sed -n "])}${numbers.join(",")}${oneOf(random, ["", " x", " a,b", " -d, y"])}`;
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
  // A number right after a typed text's comma is that text's own, so no option is picked by it.
  const firstTyped = parts.findIndex(({ option }) => option === null);
  const holdsNumberAfterTyped = firstTyped >= 0 && texts.slice(firstTyped).some((text) => /^\d+$/.test(text));
  const joined = texts.join(chance(random, 0.8) || holdsNumberAfterTyped ? ", " : ",");
  return { question, parts, answer: chance(random, 0.6) ? joined : chance(random, 0.7) ? texts : [joined] };
}

const REFUSED = Symbol("refused");

function read({ question, answer }: Case, ui: QuestionUi | undefined, asText: boolean): unknown {
  const context = { projectDir: "/nowhere", questionUi: ui, shownQuestions: new Map([["test", { asText, questions: new Map([[question.id, { question, asText }]]) }]]) };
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
/** Each asks and answers many times through the tools, which is slower. */
const searchedSeeds = seeds.filter((_, at) => at % 30 === 0);

describe.each(HOSTS)("an answer on $host", ({ ui, shownOn }) => {
  test.each(WAYS)("asked as $way holds every option picked and every text typed, or is refused by name", ({ asText }) => {
    const wrong = seeds.flatMap((seed) => {
      const random = randomFrom(seed);
      const question = questionFrom(random);
      const shown = shownOn(question);
      const typed = [...TYPED, ...COMMANDS_WITH_NUMBERS, ...Array.from({ length: 6 }, () => commandFrom(random)), numberListFrom(random), numberListFrom(random)];
      return Array.from({ length: 20 }, () => caseFrom(random, question, shown, asText, typed)).flatMap((one) => {
        const got = read(one, ui, asText);
        const why = broken(one, got, shown);
        return why === null ? [] : [{ seed, why, answer: one.answer, got: got === REFUSED ? "refused" : got, options: question.options, kind: question.kind }];
      });
    });
    expect(wrong.slice(0, 5)).toEqual([]);
  }, LIMIT_MS);

  test.each(WAYS)("asked as $way takes a typed command that holds numbers as it stands, alone, in a list and beside a pick", ({ asText }) => {
    const wrong = seeds.flatMap((seed) => {
      const random = randomFrom(seed);
      const question = { ...questionFrom(random), other: "another" };
      const { label, value } = question.options[0]!;
      const isSeveral = question.kind === "pick_several";
      return [...COMMANDS_WITH_NUMBERS, commandFrom(random), commandFrom(random), numberListFrom(random), numberListFrom(random)].flatMap((command) => {
        const alone = isSeveral ? [command] : command;
        const answers: [string | string[], unknown][] = [[command, alone], [[command], alone]];
        if (isSeveral) answers.push([`${label}, ${command}`, [value, command]], [`${command}, ${label}`, [command, value]], [[label, command], [value, command]]);
        return answers.flatMap(([answer, expected]) => {
          const got = read({ question, parts: [], answer }, ui, asText);
          return Bun.deepEquals(got, expected) ? [] : [{ seed, answer, got: got === REFUSED ? "refused" : got, options: question.options }];
        });
      });
    });
    expect(wrong.slice(0, 5)).toEqual([]);
  }, LIMIT_MS);

  test.each(WAYS)("asked as $way refuses a text that is an attempt to name an option", ({ asText }) => {
    const option = (label: string): QuestionOption => ({ value: label, label, detail: "Runs today" });
    const question: Question = { ...questionFrom(randomFrom(1)), kind: "pick_several", other: "another", options: [option("npm run lint"), option("eslint a,b")], toType: [option("cargo test")] };
    for (const answer of ["9", "1.", "(1)", "1 and 2", "1, 2 and 3", "9 & 10", "1) npm run lint", "make verify, 1) npm run lint", "make verify, 1) eslint a,b", "make verify, (Recommended) 1. npm run lint (stored now)", "0. cargo test", "1. cargo test", "make verify, 0. cargo test", "1. make verify", "1, make verify", "1,make verify", "make verify, 1", "make verify, 2, x", "cut -f1,2, 1", "f(1, 2), 2"]) {
      for (const given of [answer, [answer]]) expect(read({ question, parts: [], answer: given }, ui, asText), answer).toBe(REFUSED);
    }
    expect(read({ question, parts: [], answer: "cargo test" }, ui, asText)).toEqual(["cargo test"]);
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
  }, LIMIT_MS);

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

/** An option as a tool's answer showed it: its line of the numbered text in parts, and its text on the host's card. */
type ShownOption = { at: number; line: string; label: string; detail: string; card?: string };

/** A question tmb searches the options of, asked by its id: what a search finds, and the setting its answer becomes. */
type Searched = {
  id: string;
  /** Has the next search find other options, and stores another value or none; with `toAsk`, so that tmb may ask the question. */
  change(random: Random, toAsk?: boolean): void;
  /** The labels a search may find, beside those that are always there. */
  labels: readonly string[];
  stored(): unknown;
  /** The setting once the option is picked alone. */
  asStored(label: string): unknown;
};

const HUMAN: Actor = { kind: "human" };
const HOST = "host-a";
const SERVERS = ["http://127.0.0.1:11434", "http://localhost:1234"];
const MODELS = ["m-0", "m-1", "qwen3:8b", "Qwen3:8b", "hf.co/org/name-GGUF:Q4_K_M"];
const SCRIPTS = ["lint", "typecheck", "test"];
const GH_LOGINS = ["api-login", "web-login", "ci-bot"];

const some = <Item>(random: Random, items: readonly Item[]): Item[] => items.filter(() => chance(random, 0.5));

/** The texts an option is given in: each form it is shown in, which is read, and those tmb never shows whole, which are read or refused. */
function formsOf({ at, line, label, detail, card }: ShownOption, asText: boolean): { text: string; isPlain: boolean }[] {
  const marked = line.slice(0, line.length - (detail === "" ? 0 : `: ${detail}`.length));
  return [
    ...[line, `  ${line}`, marked, line.slice(`${at}. `.length), label, ...(card === undefined ? [] : [card]), ...(asText ? [String(at)] : [])].map((text) => ({ text, isPlain: true })),
    ...[
      `${at}.`,
      `${at}) ${label}`,
      `${at} ${label}`,
      `${at} and ${at + 1}`,
      `${at}. ${detail}`,
      `(Recommended) ${at}. ${label}`,
      `${at} (recommended)`,
      `${at + 7}. ${label}`,
      `${label} (stored now): ${detail}`,
      `${label}: ${detail} (recommended)`,
      `${label}: ${detail.slice(0, 9)}`,
      detail,
      "(recommended)",
      ...(asText ? [] : [String(at)]),
    ].map((text) => ({ text, isPlain: false })),
  ];
}

describe.each(HOSTS)("a question whose options are searched for, asked and answered through the tools on $host", ({ ui }) => {
  let project: string;
  let store: Store;
  let session: ToolSession;
  let found: FoundLocalServer[];
  let questions: Searched[];

  beforeAll(() => {
    registerHostModels(HOST, { takesServer: true });
    project = mkdtempSync(path.join(tmpdir(), "tmb-answer-rule-"));
    const opened = openCopiedProjectStore(project);
    if (!opened.ok) throw opened.error;
    store = opened.store;
    severalLogins(store, project);
    const none = undefined;
    session = new ToolSession(project, HOST, false, none, none, none, none, none, ui, none, none, null, none, none, none, none, none, none, none, none, none, none, none, none, async () => found, none, none, none, none, codex.askInForms);

    const pairOf = (label: string): RoleModel => ({ model: label.slice(0, label.lastIndexOf(" at ")), server: label.slice(label.lastIndexOf(" at ") + 4) });
    const localLabels = SERVERS.flatMap((server) => MODELS.map((model) => `${model} at ${server}`));
    const checkLabels = [...SCRIPTS.map((script) => `npm run ${script}`), "make old"];
    const setChecks = (checks: string[] | undefined) => {
      const repos = readSettings(store).repos!;
      const { checks: _, ...api } = repos.api!;
      writeSetting(store, HUMAN, "repos", { ...repos, api: { ...api, ...(checks === undefined ? {} : { checks }) } });
    };
    questions = [
      {
        id: "local_model:worker",
        change: (random, toAsk = false) => {
          found = some(random, SERVERS).map((url) => ({ name: "Ollama", url, models: some(random, MODELS).map((model) => ({ model, toolsKnown: chance(random, 0.5) })), excluded: [] }));
          if (toAsk && found.every(({ models }) => models.length === 0)) found = [{ name: "Ollama", url: SERVERS[0]!, models: [{ model: "m-0", toolsKnown: true }], excluded: [] }];
          if (chance(random, 0.5)) unsetSetting(store, HUMAN, "role_models");
          else writeSetting(store, HUMAN, "role_models", { [HOST]: { worker: pairOf(oneOf(random, localLabels)) } });
        },
        labels: localLabels,
        stored: () => readSettings(store).role_models?.[HOST]?.worker,
        asStored: pairOf,
      },
      {
        id: "checks:api",
        change: (random, toAsk = false) => {
          writeFileSync(path.join(project, "api", "package.json"), JSON.stringify({ scripts: Object.fromEntries(some(random, SCRIPTS).map((script) => [script, "x"])) }));
          setChecks(toAsk || chance(random, 0.5) ? undefined : some(random, checkLabels));
        },
        labels: [...checkLabels, "No checks"],
        stored: () => readSettings(store).repos!.api!.checks,
        asStored: (label) => (label === "No checks" ? [] : [label]),
      },
      {
        id: "account",
        change: (random, toAsk = false) => {
          const first = oneOf(random, GH_LOGINS);
          keepBackfillAccount(store, "github.com/octo/api", first);
          keepBackfillAccount(store, "github.com/octo/web", oneOf(random, GH_LOGINS.filter((login) => !toAsk || login !== first)));
          unsetSetting(store, HUMAN, "account");
        },
        labels: [...GH_LOGINS, "Leave it unset"],
        stored: () => readSettings(store).account,
        asStored: (label) => (label === "Leave it unset" ? null : [label]),
      },
    ];
  });
  afterAll(() => {
    session.close();
    store.close();
    rmSync(project, { recursive: true, force: true });
    registerHostModels(HOST, {});
  });

  const call = async (tool: string, args: Record<string, unknown>) => {
    const { isError, content } = await session.call(tool, { ...args, role: "planner" });
    return { isError: isError === true, text: (content[0] as { text: string }).text };
  };

  /** Answers several questions in one call; the ids of those refused. */
  async function refusedOf(answers: Record<string, unknown>): Promise<string[]> {
    const { isError, text } = await call("settings_answer", { answers });
    return isError ? Object.keys(answers) : ((JSON.parse(text) as { refused?: { id: string }[] }).refused ?? []).map(({ id }) => id);
  }

  /** Has the questions shown, and gives the options of each as the user sees them. */
  async function shown(as_text: boolean): Promise<Map<string, ShownOption[]>> {
    const asked = async (asText: boolean) => {
      const { isError, text } = await call("settings_questions", { ask: questions.map(({ id }) => id), as_text: asText });
      if (isError) throw new Error(text);
      return (JSON.parse(text) as { ask: Shown<TextLayout & Partial<AskUserQuestionLayout & AskQuestionLayout>> }).ask.map(({ show }) => show);
    };
    const texts = await asked(true);
    const cards = new Map((as_text ? [] : await asked(false)).flatMap(({ ids, cards = [], questions: onCard = [] }) => [
      ...cards.flatMap((card) => card.questions.map(({ question, options }) => [ids[question], options.map(({ label }) => label)] as const)),
      ...onCard.map(({ question, options }) => [ids[question], options] as const),
    ]));
    return new Map(texts.flatMap(({ text, ids }) => text.split("\n\n").map((block): [string, ShownOption[]] => {
      const id = ids[block.split("\n").find((line) => ids[line] !== undefined)!]!;
      const { labels } = questions.find((question) => question.id === id)!;
      const lines = block.split("\n").filter((line) => /^ {2}\d+\. /.test(line)).map((line) => line.trim());
      return [id, lines.map((line, index) => {
        const at = index + 1;
        const label = labels.find((one) => new RegExp(`^${at}\\. ${RegExp.escape(one)}(?: \\(|: |$)`).test(line))!;
        const detail = /^(?: \([a-z, ]+\))?: (.*)$/.exec(line.slice(`${at}. ${label}`.length))?.[1] ?? "";
        return { at, line, label, detail, card: cards.get(id)?.find((card) => card.replace(/^(?:\([^)]*\) )+/, "").startsWith(label)) };
      })];
    })));
  }

  test.each(WAYS)("asked as $way stores the option each shown text names, or refuses the text, whatever a search finds by then", async ({ asText }) => {
    const wrong: unknown[] = [];
    for (const seed of searchedSeeds) {
      const random = randomFrom(seed);
      for (const question of questions) question.change(random, true);
      const optionsOf = await shown(asText);
      for (let round = 0; round < 6; round++) {
        const given = questions.map((question) => {
          question.change(random);
          const option = oneOf(random, optionsOf.get(question.id)!);
          const { text, isPlain } = oneOf(random, formsOf(option, asText));
          return { question, option, text, isPlain, before: question.stored() };
        });
        const refused = await refusedOf(Object.fromEntries(given.map(({ question, text }) => [question.id, chance(random, 0.3) ? [text] : text])));
        for (const { question, option, text, isPlain, before } of given) {
          const got = question.stored();
          const isRefused = refused.includes(question.id);
          const isRight = isRefused ? !isPlain && Bun.deepEquals(got, before) : Bun.deepEquals(got, question.asStored(option.label));
          if (!isRight) wrong.push({ seed, id: question.id, text, got: isRefused ? "refused" : got, options: optionsOf.get(question.id)!.map(({ line }) => line) });
        }
      }
    }
    expect(wrong.slice(0, 5)).toEqual([]);
  }, LIMIT_MS);

  test("with none shown in the session, stores a plain label and refuses a text that starts as an option's number", async () => {
    const wrong: unknown[] = [];
    for (const seed of searchedSeeds) {
      const random = randomFrom(seed);
      const label = oneOf(random, questions[0]!.labels);
      session.shownQuestions.clear();
      questions[0]!.change(random);
      for (const text of [label, `1. ${label}`, `1. ${label}: On this machine, through Ollama; free, slower`, `2) ${label}`, "1.", "1"]) {
        unsetSetting(store, HUMAN, "role_models");
        const isRefused = (await refusedOf({ "local_model:worker": text })).length > 0;
        const got = questions[0]!.stored();
        if (text === label ? !Bun.deepEquals(got, questions[0]!.asStored(label)) : !isRefused || got !== undefined) wrong.push({ seed, text, got });
      }
    }
    expect(wrong.slice(0, 5)).toEqual([]);
  }, LIMIT_MS);

  test("stores the one option a form's answer names, whatever a search finds by then", async () => {
    if (ui !== undefined) return;
    const wrong: unknown[] = [];
    for (const seed of searchedSeeds) {
      const random = randomFrom(seed);
      const [question] = questions;
      const label = oneOf(random, MODELS);
      question!.change(random);
      found = [{ name: "Ollama", url: SERVERS[0]!, models: MODELS.slice(0, 3).map((model) => ({ model, toolsKnown: true })), excluded: [] }];
      unsetSetting(store, HUMAN, "role_models");
      const picked: string[] = [];
      const ask = async (form: QuestionForm) => {
        const [name, field] = Object.entries(form.requestedSchema.properties)[0]!;
        const option = field.oneOf!.find(({ title }) => title.startsWith(label)) ?? field.oneOf![0]!;
        picked.push(option.title);
        return { action: "accept" as const, content: { [name]: option.const } };
      };
      const { content } = await session.call("settings_questions", { ask: [question!.id], role: "planner" }, undefined, { shows: true, ask });
      const { answers } = JSON.parse((content as { text: string }[])[0]!.text) as { answers: Record<string, string> };
      question!.change(random);
      await call("settings_answer", { answers });
      const got = question!.stored() as RoleModel;
      if (!picked[0]!.startsWith(`${got.model} at ${got.server}`)) wrong.push({ seed, picked, got });
    }
    expect(wrong.slice(0, 5)).toEqual([]);
  }, LIMIT_MS);
});
