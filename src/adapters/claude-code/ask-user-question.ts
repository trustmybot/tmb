// "Ask the Human" on Claude Code: a questionnaire laid out as the cards its AskUserQuestion tool
// takes, and that tool's answers read back by question. The tool's limits live in host.ts.
import { type Answers, foundSentence, type Question, type Questionnaire, type QuestionOption, type QuestionUi } from "../../engine/index.ts";
import { answersOf, idAsked, isNotHere, LEAVE_AS_IS, NOT_HERE, notHereAlone, optionNamed, pickedTexts, questionText, type ShownOption, typedTexts, unknownKey } from "../common/index.ts";
import { ASK_TOOL } from "./host.ts";

/** One option of a card's question, as AskUserQuestion takes it. */
export type CardOption = { label: string; description: string };
/** One question of a card, as AskUserQuestion takes it. */
export type CardQuestion = { question: string; header: string; multiSelect: boolean; options: CardOption[] };
/** One AskUserQuestion call. */
export type Card = { questions: CardQuestion[] };
/** A whole questionnaire for Claude Code: the cards in order, and the questions no card can hold. */
export type AskUserQuestionLayout = {
  tool: string;
  how: string;
  cards: Card[];
  /** Questions with no option to offer: asked in a plain message, each answered with what the Human types. */
  in_a_message: { question: string }[];
  /** Each question's text on the cards or in the message, and its stable id, which keys its answer even when the text changes. */
  ids: Record<string, string>;
};

/** A card question with the option each of its labels stands for in the questionnaire. */
type Part = { id: string; card: CardQuestion; labelled: ShownOption[] };

function clip(text: string, length: number): string {
  return text.length <= length ? text : `${text.slice(0, length - 1).trimEnd()}…`;
}

const MARKS = { both: " (stored now, recommended)", stored: " (stored now)", recommended: " (Recommended)" } as const;

function labelOf(option: QuestionOption): string {
  const mark = option.stored && option.recommended ? MARKS.both : option.stored ? MARKS.stored : option.recommended ? MARKS.recommended : "";
  return `${option.whole ? option.label : clip(option.label, ASK_TOOL.labelLength - mark.length)}${mark}`;
}

/** A picked label without the mark labelOf put on it: the options may have changed since the cards were laid out. */
function unmarked(label: string): string {
  const mark = Object.values(MARKS).find((each) => label.toLowerCase().endsWith(each.toLowerCase()));
  return mark === undefined ? label : label.slice(0, -mark.length);
}

function header(topic: string, part: number, parts: number): string {
  if (parts === 1) return clip(topic, ASK_TOOL.headerLength);
  const count = ` ${part}/${parts}`;
  return `${clip(topic, ASK_TOOL.headerLength - count.length)}${count}`;
}

/** The question as one text: what tmb does here, what it found, then the decision. A split question says what it found in its first part alone, as each text is in the answer twice for every part. */
function textOf(question: Question, part: number, parts: number): string {
  const text = questionText(question, part === 1 ? foundSentence(question) : "");
  const typed = question.other === null ? "" : ` Pick Other to type ${question.other}.`;
  return parts === 1 ? `${text}${typed}` : `${text}${typed} (Part ${part} of ${parts}: the options do not fit one card.)`;
}

/** A question as card questions: one, or several when it has more options than a card question holds. */
function partsOf(question: Question): Part[] {
  const { maxOptions, minOptions } = ASK_TOOL;
  const split = question.options.length > maxOptions;
  const clearing = split && question.options.some((option) => option.clears);
  // A part of a split pick-one question, or of one whose own "none" could be on one part only, and a question with one option, carries the "none of these" option.
  const padded = clearing || (split && question.kind !== "pick_several") || question.options.length < minOptions;
  const size = padded ? maxOptions - 1 : maxOptions;
  const offered = clearing ? question.options.filter((option) => !option.clears) : question.options;
  const groups: QuestionOption[][] = [];
  for (let at = 0; at < offered.length; at += size) groups.push(offered.slice(at, at + size));
  return groups.map((group, at) => {
    const labelled = group.map((option) => ({ label: labelOf(option), unmarked: option.label, option }));
    const options = labelled.map(({ label, option }) => ({ label, description: option.detail }));
    if (padded) options.push({ label: NOT_HERE, description: clearing ? "Leave these as they are." : split ? "The answer is in another part of this question, or is not listed." : LEAVE_AS_IS });
    return {
      id: question.id,
      card: { question: textOf(question, at + 1, groups.length), header: header(question.topic, at + 1, groups.length), multiSelect: question.kind === "pick_several", options },
      labelled,
    };
  });
}

function layOutParts(questionnaire: Questionnaire): { parts: Part[]; typed: { id: string; question: string }[] } {
  const parts: Part[] = [];
  const typed: { id: string; question: string }[] = [];
  for (const question of questionnaire.questions) {
    if (question.options.length === 0) typed.push({ id: question.id, question: textOf(question, 1, 1) });
    else parts.push(...partsOf(question));
  }
  return { parts, typed };
}

function optionOf({ labelled }: Part, given: string): QuestionOption | undefined {
  const text = given.trim();
  return optionNamed(labelled, text, unmarked(text));
}

/** What the Human picked or typed in one part of `question`, as the tool gives it: one text, or a list. */
function picked(question: Question, part: Part, given: unknown): string[] {
  return pickedTexts(question, given, (text) => (isNotHere(text) ? NOT_HERE : optionOf(part, text)), (text) => unmarked(text.trim()) !== text.trim());
}

/** What a picked label or a typed text answers: the value of the option it names, else the text itself without a mark. */
function valueOf(part: Part, given: string): string {
  return optionOf(part, given)?.value ?? unmarked(given.trim());
}

/**
 * The card question an answer's key names: by its text, or by its question's id, which still
 * matches when the text changed since the cards were laid out. The labels of a split question are read
 * across all of its parts, those of the part named by its text first.
 */
function cardPartFor(parts: Part[], key: string): Part | undefined {
  const byText = parts.find((candidate) => candidate.card.question === key);
  if (byText !== undefined) return { ...byText, labelled: [byText, ...parts.filter((candidate) => candidate.id === byText.id && candidate !== byText)].flatMap(({ labelled }) => labelled) };
  const byId = parts.filter((candidate) => candidate.id === key);
  if (byId.length === 0) return undefined;
  return { id: key, card: byId[0]!.card, labelled: byId.flatMap((candidate) => candidate.labelled) };
}

export const askUserQuestion: QuestionUi = {
  layOut(questionnaire: Questionnaire): AskUserQuestionLayout {
    const { parts, typed } = layOutParts(questionnaire);
    const cards: Card[] = [];
    for (let at = 0; at < parts.length; at += ASK_TOOL.maxQuestions) cards.push({ questions: parts.slice(at, at + ASK_TOOL.maxQuestions).map((part) => part.card) });
    return {
      tool: ASK_TOOL.name,
      how: `Call ${ASK_TOOL.name} once per card, in order, with the card's questions exactly as they are. Its answers come back by question text; pass each under that text or under the question's id in ids.`,
      cards,
      in_a_message: typed.map(({ question }) => ({ question })),
      ids: Object.fromEntries([...parts.map((part) => [part.card.question, part.id]), ...typed.map(({ id, question }) => [question, id])]),
    };
  },

  readAnswers(questionnaire: Questionnaire, given: Record<string, unknown>): Answers {
    const { parts, typed } = layOutParts(questionnaire);
    const questions = new Map(questionnaire.questions.map((question) => [question.id, question]));
    const lists = new Map<string, string[]>();
    const exact = new Set([...questions.keys(), ...parts.map((part) => part.card.question), ...typed.map(({ question }) => question)]);
    for (const [under, answer] of Object.entries(given)) {
      const key = exact.has(under) ? under : (idAsked(questionnaire, under) ?? under);
      const part = cardPartFor(parts, key);
      if (part !== undefined) {
        const question = questions.get(part.id)!;
        const labels = picked(question, part, answer);
        const values = labels
          .filter((label) => !isNotHere(label))
          .map((label) => valueOf(part, label));
        if (key === part.card.question && values.length > 0 && values.length < labels.length && question.options.some((option) => option.clears)) {
          throw notHereAlone(question);
        }
        lists.set(part.id, [...(lists.get(part.id) ?? []), ...values]);
        continue;
      }
      const id = typed.find((candidate) => candidate.question === key)?.id ?? (questions.has(key) ? key : undefined);
      if (id === undefined) throw unknownKey(questionnaire);
      // The question may have had options, and so marks and "none of these", when its card was laid out.
      lists.set(id, [...(lists.get(id) ?? []), ...typedTexts(answer).filter((text) => !isNotHere(text)).map(unmarked)]);
    }
    // Every part answered with "none of these" is the question's own "none".
    return answersOf(questionnaire, lists);
  },
};

/** Whether this tmb runs inside a Claude Code session: Claude Code sets the variable for every command it runs. */
export function inSession(env: NodeJS.ProcessEnv): boolean {
  return env[ASK_TOOL.sessionVariable] === "1";
}
