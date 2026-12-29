// One table of answers to the checks question, read on every host after both ways of asking, as a card and
// as numbered text: each is read the same or refused, and the main forms are stored through settings_answer.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { adapter as antigravity } from "../../../src/adapters/antigravity/index.ts";
import { adapter as claudeCode } from "../../../src/adapters/claude-code/index.ts";
import { adapter as codex } from "../../../src/adapters/codex/index.ts";
import { AnswerError, checkOnboardAnswer, type Questionnaire, onboardQuestionnaire, type QuestionUi, readSettings, unsetSetting, writeSetting } from "../../../src/engine/index.ts";
import type { Actor, Store } from "../../../src/engine/record/index.ts";
import { answersById } from "../../../src/engine/tools/handlers/asked-questions.ts";
import { ToolSession } from "../../../src/engine/tools/server.ts";
import { openCopiedProjectStore } from "../../lib/record.ts";

setDefaultTimeout(30_000);

const CHECKS_QUESTION_LIMIT_MS = 120_000;
const HUMAN: Actor = { kind: "human" };
const LINT = "npm run lint";
const TEST = "npm run test";
const VERIFY = "make verify";
const DETAIL = "The project's own files name it";
const REFUSED = "refused";
type Row = readonly [answer: unknown, stored: readonly string[] | typeof REFUSED];

/** Every form tmb shows a label in, for an option it recommends. */
const SHOWN = [
  LINT,
  `${LINT} (recommended)`,
  `${LINT} (Recommended)`,
  `${LINT} (RECOMMENDED)`,
  `(Recommended) ${LINT}`,
  `(recommended) ${LINT}`,
  `${LINT} (stored now)`,
  `${LINT} (stored now, recommended)`,
  `(Recommended) (stored now) ${LINT}`,
  `${LINT}: ${DETAIL}`,
  `${LINT} (recommended): ${DETAIL}`,
  `(Recommended) ${LINT}: ${DETAIL}`,
  `1. ${LINT}`,
  `1. ${LINT} (recommended)`,
  `  1. ${LINT} (recommended): ${DETAIL}`,
  "NPM RUN LINT (Recommended)",
];

const ROWS: readonly Row[] = [
  ...SHOWN.flatMap((shown): Row[] => [
    [shown, [LINT]],
    [[shown], [LINT]],
    [`${shown}, ${VERIFY}`, [LINT, VERIFY]],
    [`${VERIFY}, ${shown}`, [VERIFY, LINT]],
    [[shown, VERIFY], [LINT, VERIFY]],
    [`${shown}, ${TEST} (recommended)`, [LINT, TEST]],
    [`${shown},${TEST}`, [LINT, TEST]],
    [[`${shown}, ${TEST}`], [LINT, TEST]],
    [[`${shown}, ${VERIFY}`], REFUSED],
    [[`${VERIFY}, ${shown}`, TEST], REFUSED],
    [`${shown}, eslint a,b, ${TEST}`, [LINT, "eslint a,b", TEST]],
  ]),
  ["No checks (recommended)", []],
  [`No checks (stored now), ${VERIFY}`, REFUSED],
  ["eslint a,b", ["eslint a,b"]],
  [["eslint a,b"], ["eslint a,b"]],
  [[`${LINT} (recommended)`, "eslint a, b"], [LINT, "eslint a, b"]],
  [`eslint a, ${LINT} (recommended), b`, REFUSED],
  [`eslint a,${TEST}`, REFUSED],
  [`${LINT}, ${LINT} (recommended), ${VERIFY}`, REFUSED],
  [`${LINT}, (recommended)`, REFUSED],
  [`${LINT}, `, REFUSED],
  [`${VERIFY} (recommended)`, [`${VERIFY} (recommended)`]],
  [[`${VERIFY} (recommended)`], [`${VERIFY} (recommended)`]],
  [`${VERIFY} (stored now, recommended)`, [`${VERIFY} (stored now, recommended)`]],
  [`(Recommended) ${VERIFY}`, [`(Recommended) ${VERIFY}`]],
  ["(recommended)", REFUSED],
  [`${LINT} (recommended), ${VERIFY} (recommended)`, [LINT, `${VERIFY} (recommended)`]],
  [`${LINT} (recommended by me)`, [`${LINT} (recommended by me)`]],
  [`${VERIFY} (recommended), make b`, REFUSED],
  [[`${VERIFY} (stored now, recommended): Runs today, make b`], REFUSED],
  [`1. ${VERIFY}`, REFUSED],
  [`${LINT}: ${DETAIL} (recommended)`, REFUSED],
  [`${LINT}: The project's`, REFUSED],
  [DETAIL, REFUSED],
  ["1.", REFUSED],
  [`1) ${LINT}`, REFUSED],
  [`1 ${LINT}`, REFUSED],
  ["1 and 2", REFUSED],
  ["1, 2 and 3", REFUSED],
  [`(Recommended) 1. ${LINT}`, REFUSED],
  [`${VERIFY}, 1) ${LINT}`, REFUSED],
  ["7z t a.zip", ["7z t a.zip"]],
  [`${VERIFY},1`, [`${VERIFY},1`]],
  [`${VERIFY}, 2, x`, REFUSED],
  [`${LINT}:fix`, [`${LINT}:fix`]],
];

/** The answers of the table that are also stored through the tools. */
const STORED: readonly Row[] = [
  [`${LINT} (recommended)`, [LINT]],
  [`${LINT} (recommended), ${VERIFY}`, [LINT, VERIFY]],
  [[`${LINT} (recommended)`, VERIFY], [LINT, VERIFY]],
  [`(Recommended) ${LINT}: ${DETAIL}, ${VERIFY}`, [LINT, VERIFY]],
  [[`${LINT} (Recommended), ${VERIFY}`], REFUSED],
  [`${VERIFY} (recommended)`, [`${VERIFY} (recommended)`]],
  ...[`${LINT}: ${DETAIL} (recommended)`, "1.", `1) ${LINT}`, "1 and 2", `(Recommended) 1. ${LINT}`, `1, ${VERIFY}`, `1,${VERIFY}`, `${VERIFY}, 1`].map((text): Row => [text, REFUSED]),
  ["7z t a.zip", ["7z t a.zip"]],
];

/** Checks whose commas stand before numbers, stored as they stand. */
const WITH_NUMBERS = ["awk 'length(substr($0, 81)) > 0 {exit 1}' src", "awk 'length(substr($0, 1, 80)) > 0 {exit 1}' src", 'python3 -c "import m; assert m.add(1, 2) == 3"', "cut -f1,2,3 x", "sort -t, -k1,2 f", "cut -f1,2"].flatMap((command): Row[] => [
  [command, [command]],
  [[command], [command]],
  [`${LINT}, ${command}`, [LINT, command]],
  [`${command}, ${LINT}`, [command, LINT]],
  [[LINT, command], [LINT, command]],
]);

const HOSTS: readonly { host: string; ui: QuestionUi | undefined }[] = [
  { host: "claude-code", ui: claudeCode.askHuman },
  { host: "antigravity", ui: antigravity.askHuman },
  { host: "codex", ui: codex.askHuman },
  { host: "a host with no question tool", ui: undefined },
];
const WAYS = [{ way: "a card", as_text: false }, { way: "numbered text", as_text: true }];

describe.each(HOSTS)("the checks question on $host", ({ host, ui }) => {
  let project: string;
  let store: Store;
  let session: ToolSession;

  beforeAll(() => {
    project = mkdtempSync(path.join(tmpdir(), "tmb-answer-forms-"));
    writeFileSync(path.join(project, "package.json"), JSON.stringify({ scripts: { lint: "x", test: "x" } }));
    const opened = openCopiedProjectStore(project);
    if (!opened.ok) throw opened.error;
    store = opened.store;
    const none = undefined;
    session = new ToolSession(project, host, false, none, none, none, none, none, ui);
  });
  afterAll(() => {
    session.close();
    store.close();
    rmSync(project, { recursive: true, force: true });
  });

  const call = async (tool: string, args: Record<string, unknown>) => {
    const { isError, content } = await session.call(tool, { ...args, role: "planner" });
    const { text } = content[0] as { text: string };
    return { refused: isError === true, text };
  };
  const answered = async (checks: unknown): Promise<unknown> => {
    unsetSetting(store, HUMAN, "checks");
    const { refused, text } = await call("settings_answer", { answers: { checks } });
    if (!refused) return readSettings(store).checks;
    expect(text).toContain("Checks: ");
    expect(text).toContain("Nothing was stored.");
    expect(readSettings(store).checks).toBeNull();
    return REFUSED;
  };
  const ask = async (as_text: boolean) => {
    unsetSetting(store, HUMAN, "checks");
    const { refused, text } = await call("settings_questions", { ask: ["checks"], as_text });
    expect(refused, text).toBe(false);
    return text;
  };

  test.each(WAYS)("asked as $way, stores an answer without tmb's mark, or refuses it by name", async ({ as_text }) => {
    const asked = await ask(as_text);
    expect(asked).toMatch(/npm run lint \(recommended\)|npm run lint \(Recommended\)|\(Recommended\) npm run lint/);
    for (const [answer, expected] of [...STORED, ...WITH_NUMBERS]) expect(await answered(answer), JSON.stringify(answer)).toEqual(expected);
  }, CHECKS_QUESTION_LIMIT_MS);

  test.each(WAYS)("asked as $way, reads every answer of the table", ({ as_text }) => {
    unsetSetting(store, HUMAN, "checks");
    const questionnaire: Questionnaire = onboardQuestionnaire(project, readSettings(store));
    const question = questionnaire.questions.find(({ id }) => id === "checks")!;
    const context = { projectDir: project, questionUi: ui, shownQuestions: new Map([[questionnaire.name, { asText: as_text, questions: new Map([[question.id, { question, asText: as_text }]]) }]]) };
    const read = (answer: unknown): unknown => {
      try {
        return checkOnboardAnswer(question, answersById(questionnaire, { checks: answer }, context).checks);
      } catch (error) {
        if (error instanceof AnswerError && error.message.startsWith("Checks: ")) return REFUSED;
        throw error;
      }
    };
    const wrong = ROWS.map(([answer, expected]) => ({ answer, got: read(answer), expected })).filter(({ got, expected }) => !Bun.deepEquals(got, expected));
    expect(wrong).toEqual([]);
  }, CHECKS_QUESTION_LIMIT_MS);

  test("reads numbers of the numbered text beside marked labels", async () => {
    await ask(true);
    expect(await answered(`1, ${TEST} (recommended)`)).toEqual([LINT, TEST]);
    expect(await answered([`${LINT} (recommended)`, 2])).toEqual([LINT, TEST]);
    expect(await answered([`1, ${TEST} (recommended)`])).toEqual([LINT, TEST]);
    expect(await answered(`1, ${VERIFY}`)).toBe(REFUSED);
  }, CHECKS_QUESTION_LIMIT_MS);

  test("refuses by name an answer with 1,000 commas, in one text or in a list", async () => {
    await ask(false);
    const long = `${LINT}${", a".repeat(1000)}`;
    expect(await answered(long)).toBe(REFUSED);
    expect(await answered([long])).toBe(REFUSED);
  }, CHECKS_QUESTION_LIMIT_MS);

  test("a check whose own text ends as a mark does is itself, and the one without it stays another", async () => {
    session.shownQuestions.clear();
    writeSetting(store, HUMAN, "checks", [`${LINT} (recommended)`]);
    await call("settings_answer", { answers: { checks: [`${LINT} (recommended)`, LINT] } });
    expect(readSettings(store).checks).toEqual([`${LINT} (recommended)`, LINT]);
  }, CHECKS_QUESTION_LIMIT_MS);
});
