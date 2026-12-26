// "Ask the Human" on Claude Code: a questionnaire laid out as the cards its AskUserQuestion tool
// takes, and that tool's answers read back by question. The tool's limits live in host.ts.
import { AnswerError, type Answers, foundSentence, type Question, type Questionnaire, type QuestionOption, type QuestionUi, refusedAnswer } from "../../engine/index.ts";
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

/** The option a part of a split question adds, for an answer that is in another part or not on the card. */
const NOT_HERE = "None of these";

/** A card question with the option each of its labels stands for in the questionnaire. */
type Part = { id: string; card: CardQuestion; labelled: { label: string; option: QuestionOption }[] };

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
  const text = [question.leadIn, part === 1 ? foundSentence(question) : "", question.question].filter((piece) => piece !== "").join(" ");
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
    const labelled = group.map((option) => ({ label: labelOf(option), option }));
    const options = labelled.map(({ label, option }) => ({ label, description: option.detail }));
    if (padded) options.push({ label: NOT_HERE, description: clearing ? "Leave these as they are." : split ? "The answer is in another part of this question, or is not listed." : "Leave this as it is." });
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

/** What the Human picked in one part of `question`: the labels, as the tool gives them or as a list. */
function picked(question: Question, part: Part, given: unknown): string[] {
  const texts = Array.isArray(given) ? given : [given];
  return texts.flatMap((text) => {
    if (typeof text !== "string") throw refusedAnswer(question);
    const known = (label: string) => part.labelled.some((each) => each.label.toLowerCase() === label.trim().toLowerCase()) || label.trim().toLowerCase() === NOT_HERE.toLowerCase();
    return part.card.multiSelect && !known(text) ? (joinedLabels(text, known) ?? [text]) : [text];
  });
}

/** The labels a text joins, as the tool joins those picked in a pick-several question with commas, though a label may hold a comma too; null when it is no such text. */
function joinedLabels(text: string, known: (label: string) => boolean): string[] | null {
  if (known(text)) return [text];
  for (let comma = text.lastIndexOf(","); comma > 0; comma = text.lastIndexOf(",", comma - 1)) {
    if (!known(text.slice(0, comma))) continue;
    const rest = joinedLabels(text.slice(comma + 1), known);
    if (rest !== null) return [text.slice(0, comma), ...rest];
  }
  return null;
}

/**
 * What a picked label or a typed text answers: the value of the option it names exactly, by its label on
 * the card or without its mark, else of one whose label it matches in another case, else the text itself.
 */
function valueOf({ labelled }: Part, given: string): string {
  const text = given.trim();
  const bare = unmarked(text);
  const named =
    labelled.find(({ label }) => label === text) ??
    labelled.find(({ option }) => option.value === bare || option.label === bare) ??
    labelled.find(({ label, option }) => !option.whole && label.toLowerCase() === text.toLowerCase());
  return named?.option.value ?? bare;
}

/**
 * The card question an answer's key names: by its text, or by its question's id, which still
 * matches when the text changed since the cards were laid out. An id names every part of a split
 * question, so its labels are read across all of them.
 */
function cardPartFor(parts: Part[], key: string): Part | undefined {
  const byText = parts.find((candidate) => candidate.card.question === key);
  if (byText !== undefined) return byText;
  const byId = parts.filter((candidate) => candidate.id === key);
  if (byId.length === 0) return undefined;
  return { id: key, card: byId[0]!.card, labelled: byId.flatMap((candidate) => candidate.labelled) };
}

/**
 * The id of the one question whose own sentence `key` holds: what tmb found and the number of parts,
 * which a card's text also says, may differ by the time its answer comes.
 */
function idAsked(questionnaire: Questionnaire, key: string): string | undefined {
  const asked = questionnaire.questions.filter((question) => key.includes(question.question));
  return asked.length === 1 ? asked[0]!.id : undefined;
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
          .filter((label) => label.trim().toLowerCase() !== NOT_HERE.toLowerCase())
          .map((label) => valueOf(part, label));
        if (key === part.card.question && values.length > 0 && values.length < labels.length && question.options.some((option) => option.clears)) {
          throw new AnswerError(`${question.topic}: "${NOT_HERE}" is picked alone, not with another answer.`);
        }
        lists.set(part.id, [...(lists.get(part.id) ?? []), ...values]);
        continue;
      }
      const id = typed.find((candidate) => candidate.question === key)?.id ?? (questions.has(key) ? key : undefined);
      if (id === undefined) throw new AnswerError(`an answer is under neither the text nor the id of a question on the cards; pass each answer under its question's text, exactly as the card had it, or under its id: ${[...questions.keys()].join(", ")}. What it was under is not repeated here, as it may be a key pasted by mistake.`);
      const texts = Array.isArray(answer) ? answer : [answer];
      lists.set(id, [...(lists.get(id) ?? []), ...texts.map((text) => (typeof text === "string" ? text : JSON.stringify(text)))]);
    }
    const answers: Answers = {};
    for (const [id, values] of lists) {
      const question = questions.get(id)!;
      if (question.kind === "pick_several") {
        // Every part answered with "none of these" is the question's own "none".
        const none = question.options.find((option) => option.clears);
        if (values.length > 0) answers[id] = values;
        else if (none !== undefined) answers[id] = [none.value];
      } else if (values.length > 1) {
        throw refusedAnswer(question, "the question takes one answer, and several were given to");
      } else if (values.length === 1) {
        answers[id] = values[0]!;
      }
    }
    return answers;
  },
};

/** Whether this tmb runs inside a Claude Code session: Claude Code sets the variable for every command it runs. */
export function inSession(env: NodeJS.ProcessEnv): boolean {
  return env[ASK_TOOL.sessionVariable] === "1";
}
