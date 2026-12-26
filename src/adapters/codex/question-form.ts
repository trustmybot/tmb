// "Ask the Human" on Codex: a questionnaire as the forms tmb's tool server has Codex show, by MCP
// elicitation, and the forms' answers read back by question. Every form has text and pick-one fields only,
// and its fields' names keep the order, as Codex shows them in the order of their names.
import { type Answers, checkAnswer, type FormField, type FormUi, type FormValues, foundSentence, NO, type Question, type QuestionForm, type Questionnaire, type QuestionOption, refusedAnswer, YES } from "../../engine/index.ts";
import { answersOf, questionText } from "../common/index.ts";
import { FORM } from "./host.ts";

/** What a field holds when the user picks to type the answer: no option's value. */
const TYPED = "tmb:typed";

/** One field of the first form: a whole question, or one yes or no of a question that takes several answers, about an option or about typing one. */
type Field = { name: string; question: Question; about: QuestionOption | typeof TYPED | null; title: string; description: string };

const typedOption = (question: Question): string => `Something else: type ${question.other}`;

function optionText({ label, detail, stored, recommended }: QuestionOption): string {
  const marks = [...(stored ? ["stored now"] : []), ...(recommended ? [stored ? "recommended" : "Recommended"] : [])];
  return `${label}${marks.length === 0 ? "" : ` (${marks.join(", ")})`}${detail === "" ? "" : `: ${detail}`}`;
}

/** What each yes or no of a question that takes several answers is about; its own "none" is every one of them answered no. */
function yesNosOf({ options, other }: Question): (QuestionOption | typeof TYPED)[] {
  return [...options.filter((option) => !option.clears), ...(other === null ? [] : [TYPED] as const)];
}

const isYesNos = ({ kind, options }: Question): boolean => kind === "pick_several" && options.length > 0;

function fits(question: Question): boolean {
  if (!isYesNos(question)) return true;
  return yesNosOf(question).length > 0 && question.options.filter((option) => !option.clears).length <= FORM.maxYesNo;
}

/** Whether the user may leave a question as it is: a value is stored now, or its one option is no choice without that. */
function canBeLeft({ kind, options }: Question): boolean {
  return kind !== "pick_several" && (options.length === 1 || options.some((option) => option.stored));
}

function fieldsOf(questions: readonly Question[]): Field[] {
  const fields = questions.flatMap((question): Omit<Field, "name">[] => {
    const whole = questionText(question, foundSentence(question));
    if (!isYesNos(question)) return [{ question, about: null, title: question.topic, description: question.options.length > 0 ? whole : `${whole} Type ${question.other ?? "your answer"}.` }];
    const parts = yesNosOf(question);
    return parts.map((about, at) => ({
      question,
      about,
      title: parts.length === 1 ? question.topic : `${question.topic} ${at + 1}/${parts.length}`,
      description: `${at === 0 ? whole : question.question} ${about === TYPED ? typedOption(question) : optionText(about)}`,
    }));
  });
  const digits = Math.max(2, String(fields.length).length);
  return fields.map((field, at) => ({ name: `q${String(at + 1).padStart(digits, "0")}`, ...field }));
}

function picksOf({ question, about }: Field): FormField["oneOf"] {
  if (about !== null) return [{ const: YES, title: "Yes" }, { const: NO, title: "No" }];
  if (question.options.length === 0) return undefined;
  const options = question.options.map((option) => ({ const: option.value, title: optionText(option) }));
  return question.other === null ? options : [...options, { const: TYPED, title: typedOption(question) }];
}

function formOf(message: string, fields: readonly (Field & { required: boolean })[], picks: (field: Field) => FormField["oneOf"]): QuestionForm {
  const properties = Object.fromEntries(
    fields.map((field): [string, FormField] => {
      const oneOf = picks(field);
      return [field.name, { type: "string", title: field.title, description: field.description, ...(oneOf === undefined ? {} : { oneOf }) }];
    }),
  );
  return { message, requestedSchema: { type: "object", properties, required: fields.filter(({ required }) => required).map(({ name }) => name) } };
}

function firstForm(fields: readonly Field[], questions: number, before: string): QuestionForm {
  const message = `${before === "" ? "" : `${before}\n\n`}tmb has ${questions === 1 ? "one question" : `${questions} questions`} for you.`;
  return formOf(message, fields.map((field) => ({ ...field, required: !canBeLeft(field.question) })), picksOf);
}

/** Whether the message is short enough for Codex to show all of it. */
function isShownWhole({ message }: QuestionForm): boolean {
  return Bun.wrapAnsi(message, FORM.messageColumns, { hard: true, trim: false }).split("\n").length <= FORM.maxMessageLines;
}

function typedForm(fields: readonly Field[]): QuestionForm {
  const asked = fields.map((field) => ({ ...field, title: field.question.topic, description: `${field.question.question} Type ${field.question.other}.`, required: true }));
  return formOf("Type each answer that you chose to write yourself.", asked, () => undefined);
}

function typedText({ name, question }: Field, given: FormValues): string {
  const text = given[name];
  if (typeof text !== "string" || text.trim() === "") throw refusedAnswer(question);
  // A typed text that names an option is that option.
  return checkAnswer({ ...question, kind: "pick_one" }, text) as string;
}

/** What one field of the first form answers: a value, TYPED where the text comes in the second form, or null for none. */
function pickOf(field: Field, given: FormValues): string | null {
  const { question, about, name } = field;
  const value = given[name];
  if ((value === undefined || value === null || value === "") && canBeLeft(question)) return null;
  const picks = picksOf(field);
  if (picks === undefined) return typedText(field, given);
  if (typeof value !== "string" || !picks.some((pick) => pick.const === value)) throw refusedAnswer(question);
  if (about === null) return value;
  if (value === NO) return null;
  return about === TYPED ? TYPED : about.value;
}

export const questionForms: FormUi = {
  next(questionnaire: Questionnaire, given: readonly FormValues[], before: string) {
    const asked = questionnaire.questions.filter(fits);
    const notAsked = questionnaire.questions.filter((question) => !fits(question));
    if (asked.length === 0) return { answers: {}, notAsked };
    const fields = fieldsOf(asked);
    const [first, second] = given;
    if (first === undefined) {
      const form = firstForm(fields, asked.length, before);
      return isShownWhole(form) ? { form } : { answers: {}, notAsked: questionnaire.questions };
    }
    const picks = fields.map((field) => ({ field, pick: pickOf(field, first) }));
    const typed = picks.filter(({ pick }) => pick === TYPED).map(({ field }) => field);
    if (typed.length > 0 && second === undefined) return { form: typedForm(typed) };
    const read = new Map(asked.filter(isYesNos).map(({ id }): [string, string[]] => [id, []]));
    for (const { field, pick } of picks) {
      if (pick !== null) read.set(field.question.id, [...(read.get(field.question.id) ?? []), pick === TYPED ? typedText(field, second!) : pick]);
    }
    const answers: Answers = answersOf(questionnaire, read);
    return { answers, notAsked };
  },
};
