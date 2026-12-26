// The planner's two feedback tools (trustmybot/tmb#122): one drafts a bug report about tmb
// itself and asks what to do with it, one carries out the Human's answer. Nothing goes out without
// that answer, and in a run where no one can answer nothing is drafted for sending.
import { runningName } from "../../platform/index.ts";
import { addToMatch, BareIdError, channelFor, type Draft, draftReport, draftReportFile, draftText, type FeedbackEnv, readDraft, type ReportMatch, routeLine, sendDraft, sentLine, skippedLine, statusOf } from "../../feedback/index.ts";
import { type Actor, NewerRecordError, type Store } from "../../record/index.ts";
import { AnswerError, type Answers, checkAnswer, feedbackQuestionnaire, refusedAnswer, SEND_NEW, SEND_NOTHING } from "../../session/index.ts";
import { answersById, AS_TEXT_FIELD, withQuestions } from "./asked-questions.ts";
import { type OperationContext } from "./common.ts";
import { HandlerError } from "../errors.ts";
import { type InputSchema, NOT_BLANK, validateInput } from "../input.ts";

function feedbackOf(context: OperationContext): FeedbackEnv {
  if (context.feedback === undefined) throw new HandlerError("refused", "the feedback program is not available in this run");
  return context.feedback;
}

/** Refuses when the program is off on this machine: the planner then does not offer a report. */
function requireOn(env: FeedbackEnv, operation: string): void {
  const status = statusOf(env);
  if (status.on) return;
  const why =
    status.reason === "setting" || status.reason === "default"
      ? `it is off for ${env.program.name} on this machine${status.reason === "default" ? ` (the ${channelFor(env)} channel's default)` : ""}`
      : `${status.reason}=1 turns it off`;
  throw new HandlerError("refused", `${operation}: the feedback program is off: ${why}. Do not offer a report; the user can still run \`${env.program.name} feedback\` themselves.`);
}

// --- feedback_draft -------------------------------------------------------------------

export const feedbackDraftSchema: InputSchema = {
  type: "object",
  properties: {
    summary: { type: "string", description: "One sentence: what went wrong in tmb.", pattern: NOT_BLANK },
    what_happened: {
      type: "string",
      description: "What was being done when tmb broke, plainly; no source code, file contents, prompts or messages.",
      pattern: NOT_BLANK,
    },
    command: { type: "string", description: "The failing tmb command or tool, as `task_close` or `tmb init`." },
    error: { type: "string", description: "tmb's error, exactly, with any stack it showed." },
    draft_id: { type: "string", description: "A draft already written, to ask its question again: give it with as_text alone. Without it, summary and what_happened are needed.", pattern: NOT_BLANK },
    as_text: AS_TEXT_FIELD,
  },
  required: [],
  additionalProperties: false,
};

export type FeedbackDraftResult = {
  draft_id: string;
  /** The whole report, as it will be sent: show all of it to the Human. */
  report: string;
  file: string;
  route: string;
  form: string;
  sendable: boolean;
  /** Earlier reports and open issues that may be the same failure: show them to the Human before asking to send. */
  matches: ReportMatch[];
  /** Each search for matches that did not run, and why; empty when both ran. */
  search_skipped: string[];
  /** The question on what to do with the report, laid out to show the Human; left out where no one can answer. */
  ask?: unknown;
  /** What the user answered in a form that showed the report; only where a form asked. */
  answers?: Answers;
  next: string;
};

type DraftInput = { summary?: string; what_happened?: string; command?: string; error?: string; draft_id?: string; as_text?: boolean };

/** The searches that did not run, as the question does not name them. */
function skippedNext(draft: Draft): string {
  return draft.searchSkipped.length === 0 ? "" : `Tell the user the search for earlier reports was skipped (${draft.searchSkipped.map((one) => one.reason).join("; ")}). `;
}

function openDraft(env: FeedbackEnv, operation: string, id: string): Draft {
  const draft = readDraft(env.stateDir, id.trim());
  if (draft === null) throw new HandlerError("not_found", `${operation}: no draft ${id}; draft the report with feedback_draft and show it to the user first`);
  if (draft.sent !== null) throw new HandlerError("refused", `${operation}: report ${draft.id} was already ${sentLine(draft.sent)}`);
  return draft;
}

// --- feedback_send --------------------------------------------------------------------

export const feedbackSendSchema: InputSchema = {
  type: "object",
  properties: {
    draft_id: { type: "string", description: "The draft the user read.", pattern: NOT_BLANK },
    answer: {
      type: ["object", "string"],
      description: "The user's own answer to the draft's question, never your choice: its value or label, its number only from the numbered text, or the question tool's answers by question text.",
      additionalProperties: {},
    },
  },
  required: ["draft_id", "answer"],
  additionalProperties: false,
};

export type FeedbackSendResult =
  | { route: "issue"; url: string; next: string }
  | { route: "form"; url: string; opened: boolean; next: string }
  | { route: "comment"; url: string; issue: string; next: string }
  | { route: "match"; url: string; opened: boolean; next: string }
  | { route: "none"; next: string };

/**
 * What the Human chose for the draft: SEND_NEW, a match's url or SEND_NOTHING. Throws a refusal for
 * anything that is not one clear pick. A number is read by the numbered text this draft's question was
 * last shown as, never by another draft's.
 */
function choiceOf(env: FeedbackEnv, draft: Draft, given: string | Record<string, unknown>, context: OperationContext): string {
  const questionnaire = feedbackQuestionnaire(env, draft);
  const question = questionnaire.questions[0]!;
  try {
    const entries = Object.entries(typeof given === "string" ? { [question.id]: given } : given).map(([key, answer]) => [key === question.question ? question.id : key, answer] as const);
    if (new Set(entries.map(([key]) => key)).size < entries.length) throw refusedAnswer(question, "the question takes one answer, and several were given to");
    const { [question.id]: answer, ...others } = answersById(questionnaire, Object.fromEntries(entries), context);
    if (Object.keys(others).length > 0) throw refusedAnswer(question, "an answer is under neither the text nor the id of");
    return checkAnswer(question, answer) as string;
  } catch (error) {
    if (!(error instanceof AnswerError)) throw error;
    throw new HandlerError("invalid_input", `feedback_send: ${error.message} By value: ${question.options.map((option) => option.value).join(", ")}. Nothing was sent.`);
  }
}

/** The feedback program's tools for one caller: draft a report, and do with it what the Human answered. */
export class FeedbackService {
  constructor(
    private readonly store: Store,
    private readonly actor: Actor,
    private readonly context: OperationContext,
  ) {}

  async draft(input: unknown): Promise<FeedbackDraftResult> {
    const values = validateInput<DraftInput>("feedback_draft", feedbackDraftSchema, input);
    const env = feedbackOf(this.context);
    requireOn(env, "feedback_draft");
    const { draft_id, as_text, ...report } = values;
    if (draft_id === undefined) return this.shown(env, await this.written(env, report), as_text);
    if (Object.keys(report).length > 0) throw new HandlerError("invalid_input", `feedback_draft: draft_id asks a written draft's question again and changes nothing in it, so it takes no ${Object.keys(report).join(", ")}; leave draft_id out to draft again`);
    return this.shown(env, openDraft(env, "feedback_draft", draft_id), as_text);
  }

  private async written(env: FeedbackEnv, { summary, what_happened, command, error }: DraftInput): Promise<Draft> {
    if (summary === undefined || what_happened === undefined) {
      throw new HandlerError("invalid_input", `feedback_draft needs ${[...(summary === undefined ? ["summary"] : []), ...(what_happened === undefined ? ["what_happened"] : [])].join(", ")}`);
    }
    return draftReport(env, { summary, whatHappened: what_happened, command: command ?? null, error: error ?? null }, { store: this.store, projectDir: this.context.projectDir });
  }

  private async shown(env: FeedbackEnv, draft: Draft, asText: boolean | undefined): Promise<FeedbackDraftResult> {
    const form =
      draft.form.source === "default branch"
        ? `It follows ${env.repo.owner}/${env.repo.name}'s bug form as it stands on the default branch.`
        : `tmb could not read ${env.repo.owner}/${env.repo.name}'s bug form (${draft.form.fallbackReason}); it used the copy built into it. Tell the user so.`;
    const search_skipped = draft.searchSkipped.map(skippedLine);
    if (this.context.unattended === true) {
      return {
        draft_id: draft.id,
        report: draftText(draft),
        file: draftReportFile(env.stateDir, draft.id),
        route: "none: no one can answer in this run",
        form,
        sendable: false,
        matches: draft.matches,
        search_skipped,
        next: `No one can answer in this run, so this draft is only kept as a file and is never sent. Name the file in your answer; the user can send a report later with \`${env.program.name} feedback\`.`,
      };
    }
    const next =
      "Show the user the whole report first, word for word, in your message, and offer to change the sentence on what happened: on a change, draft again with their words. " +
      skippedNext(draft) +
      "Then ask the question in ask as it is written, and pass the user's answer to feedback_send; never answer for them.";
    return withQuestions<FeedbackDraftResult>(
      {
        questionnaire: feedbackQuestionnaire(env, draft),
        answer: {
          draft_id: draft.id,
          report: draftText(draft),
          file: draftReportFile(env.stateDir, draft.id),
          route: routeLine(env).line,
          form,
          sendable: true,
          matches: draft.matches,
          search_skipped,
          ask: null,
          next: "",
        },
        step: {
          field: "next",
          ui: next,
          text: next,
          answered:
            `A form showed the user the whole report and asked what to do with it; answers holds what they picked. ${skippedNext(draft)}Pass answers to feedback_send as its answer, as it is, with this draft_id; never change it. ` +
            "When they sent nothing, offer to change the sentence on what happened: on a change, draft again with their words.",
        },
        before: ["The report, as it would be sent:", draftText(draft), ...search_skipped, "To change it, pick Send nothing and say what to change."].join("\n\n"),
      },
      this.context,
      asText,
    );
  }

  send(input: unknown): FeedbackSendResult {
    const values = validateInput<{ draft_id: string; answer: string | Record<string, unknown> }>("feedback_send", feedbackSendSchema, input, {
      answer: "feedback_send: answer must be the user's answer as text, or the question tool's answers by question text",
    });
    const env = feedbackOf(this.context);
    if (this.context.unattended === true) throw new HandlerError("refused", `feedback_send: no one can answer in this run, so no report is sent; the user can send one later with \`${runningName()} feedback\``);
    requireOn(env, "feedback_send");
    const draft = openDraft(env, "feedback_send", values.draft_id);
    const choice = choiceOf(env, draft, values.answer, this.context);
    if (choice === SEND_NOTHING) return { route: "none", next: `Nothing was sent: tell the user so. The draft stays at ${draftReportFile(env.stateDir, draft.id)}.` };
    if (choice !== SEND_NEW) return this.addTo(env, draft, choice);
    let result;
    try {
      result = sendDraft(env, draft, { store: this.store, actor: this.actor });
    } catch (error) {
      // The report is out, and only the record's note of it was refused: never told as GitHub's refusal.
      if (error instanceof NewerRecordError) throw error;
      if (error instanceof BareIdError) throw new HandlerError("refused", `feedback_send: ${error.message} The draft is kept at ${draft.id}.`);
      throw new HandlerError("refused", `feedback_send: GitHub did not take the report: ${error instanceof Error ? error.message : String(error)}. The draft is kept at ${draft.id}.`);
    }
    if (result.route === "issue") return { route: "issue", url: result.url, next: "Give the user the issue's link." };
    return {
      route: "form",
      url: result.url,
      opened: result.opened,
      next:
        (result.opened ? "The filled-in form is open in the user's browser: they press submit there. " : "No browser could be opened: give the user this link to open; they press submit there. ") +
        (result.shortened ? `The report was too long for a link: ask the user to attach the file ${result.file} to the form. ` : "") +
        "tmb cannot know whether they submitted it.",
    };
  }

  /** Adds the draft to the match the Human chose, instead of sending a new report. */
  private addTo(env: FeedbackEnv, draft: Draft, url: string): FeedbackSendResult {
    let result;
    try {
      result = addToMatch(env, draft, url, { store: this.store, actor: this.actor });
    } catch (error) {
      // The report is out, and only the record's note of it was refused: never told as GitHub's refusal.
      if (error instanceof NewerRecordError) throw error;
      if (error instanceof BareIdError) throw new HandlerError("refused", `feedback_send: ${error.message} The draft is kept at ${draft.id}.`);
      throw new HandlerError("refused", `feedback_send: GitHub did not take the comment: ${error instanceof Error ? error.message : String(error)}. The draft is kept at ${draft.id}.`);
    }
    if (result.route === "comment") return { route: "comment", url: result.url, issue: result.issue, next: "Give the user the comment's link." };
    return {
      route: "match",
      url: result.url,
      opened: result.opened,
      next:
        (result.opened ? "The match is open in the user's browser: they add to it there. " : "No browser could be opened: give the user this link to open and add to. ") +
        `The draft ${draftReportFile(env.stateDir, draft.id)} holds the details to add. tmb cannot know whether they added them.`,
    };
  }
}

// The operations as the operation table and the command line call them.
export const feedbackDraft = (store: Store, actor: Actor, input: unknown, context: OperationContext): Promise<FeedbackDraftResult> => new FeedbackService(store, actor, context).draft(input);
export const feedbackSend = (store: Store, actor: Actor, input: unknown, context: OperationContext): FeedbackSendResult => new FeedbackService(store, actor, context).send(input);
