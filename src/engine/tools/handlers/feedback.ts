// The planner's two feedback tools (trustmybot/tmb#122): one drafts a bug report about tmb
// itself, one sends a draft. The send is refused unless the Human said yes to that draft, and
// in a run where no one can answer nothing is drafted for sending.
import { runningName } from "../../platform/index.ts";
import { addToMatch, BareIdError, channelFor, type Draft, draftReport, draftReportFile, draftText, type FeedbackEnv, readDraft, type ReportMatch, routeLine, sendDraft, sentLine, skippedLine, statusOf } from "../../feedback/index.ts";
import { type Actor, NewerRecordError, type Store } from "../../record/index.ts";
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
  throw new HandlerError("refused", `${operation}: the feedback program is off: ${why}. Do not offer a report; the Human can still run \`${env.program.name} feedback\` themselves.`);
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
  },
  required: ["summary", "what_happened"],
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
  next: string;
};

/** What the planner says about the matches, before it asks to send. */
function matchesNext(draft: Draft): string {
  const skipped = draft.searchSkipped.length === 0 ? "" : `Tell the Human the search for earlier reports was skipped (${draft.searchSkipped.map((one) => one.reason).join("; ")}); a new report can still be sent. `;
  const addable = draft.matches.filter((match) => match.url !== null);
  if (addable.length === 0) return skipped;
  return (
    skipped +
    "Show the Human each match, its title and link, before asking to send: it may be the same failure. For a match with textWithheld, give its writer and role in place of the title. Ask whether to add this report to one of them instead of sending a new one. " +
    "On their yes to a match, call feedback_send with add_to set to that match's url; on their yes to a new report, call feedback_send without add_to. "
  );
}

// --- feedback_send --------------------------------------------------------------------

export const feedbackSendSchema: InputSchema = {
  type: "object",
  properties: {
    draft_id: { type: "string", description: "The draft the Human read.", pattern: NOT_BLANK },
    human_answer: {
      type: "string",
      description: "Only `yes`, once the Human read the whole draft and said yes; never your choice.",
      enum: ["yes"],
    },
    add_to: {
      type: "string",
      description: "The url of the match the Human chose to add this report to.",
      pattern: NOT_BLANK,
    },
  },
  required: ["draft_id", "human_answer"],
  additionalProperties: false,
};

export type FeedbackSendResult =
  | { route: "issue"; url: string; next: string }
  | { route: "form"; url: string; opened: boolean; next: string }
  | { route: "comment"; url: string; issue: string; next: string }
  | { route: "match"; url: string; opened: boolean; next: string };

/** The feedback program's tools for one caller: draft a report, and send one the Human said yes to. */
export class FeedbackService {
  constructor(
    private readonly store: Store,
    private readonly actor: Actor,
    private readonly context: OperationContext,
  ) {}

  async draft(input: unknown): Promise<FeedbackDraftResult> {
    const values = validateInput<{ summary: string; what_happened: string; command?: string; error?: string }>("feedback_draft", feedbackDraftSchema, input);
    const env = feedbackOf(this.context);
    requireOn(env, "feedback_draft");
    const draft = await draftReport(
      env,
      { summary: values.summary, whatHappened: values.what_happened, command: values.command ?? null, error: values.error ?? null },
      { store: this.store, projectDir: this.context.projectDir },
    );
    const form =
      draft.form.source === "default branch"
        ? `It follows ${env.repo.owner}/${env.repo.name}'s bug form as it stands on the default branch.`
        : `tmb could not read ${env.repo.owner}/${env.repo.name}'s bug form (${draft.form.fallbackReason}); it used the copy built into it. Tell the Human so.`;
    const search_skipped = draft.searchSkipped.map(skippedLine);
    if (this.context.unattended === true) {
      return {
        draft_id: draft.id,
        report: draftText(draft),
        file: draft.file,
        route: "none: no one can answer in this run",
        form,
        sendable: false,
        matches: draft.matches,
        search_skipped,
        next: `No one can answer in this run, so this draft is only kept as a file and is never sent. Name the file in your answer; the Human can send a report later with \`${env.program.name} feedback\`.`,
      };
    }
    return {
      draft_id: draft.id,
      report: draftText(draft),
      file: draft.file,
      route: routeLine(env).line,
      form,
      sendable: true,
      matches: draft.matches,
      search_skipped,
      next:
        "Show the Human the whole report, word for word, and where it goes; it becomes public. " +
        matchesNext(draft) +
        "Ask whether to send it. " +
        "Offer to change the sentence on what happened, and draft again with their change. Call feedback_send only after their yes to this draft; on a no, send nothing.",
    };
  }

  send(input: unknown): FeedbackSendResult {
    const values = validateInput<{ draft_id: string; human_answer: "yes"; add_to?: string }>("feedback_send", feedbackSendSchema, input);
    const env = feedbackOf(this.context);
    if (this.context.unattended === true) throw new HandlerError("refused", `feedback_send: no one can answer in this run, so no report is sent; the Human can send one later with \`${runningName()} feedback\``);
    requireOn(env, "feedback_send");
    const draft = readDraft(env.stateDir, values.draft_id.trim());
    if (draft === null) throw new HandlerError("not_found", `feedback_send: no draft ${values.draft_id}; draft the report with feedback_draft and show it to the Human first`);
    if (draft.sent !== null) throw new HandlerError("refused", `feedback_send: report ${draft.id} was already ${sentLine(draft.sent)}`);
    if (values.add_to !== undefined) return this.addTo(env, draft, values.add_to);
    let result;
    try {
      result = sendDraft(env, draft, { store: this.store, actor: this.actor });
    } catch (error) {
      // The report is out, and only the record's note of it was refused: never told as GitHub's refusal.
      if (error instanceof NewerRecordError) throw error;
      if (error instanceof BareIdError) throw new HandlerError("refused", `feedback_send: ${error.message} The draft is kept at ${draft.id}.`);
      throw new HandlerError("refused", `feedback_send: GitHub did not take the report: ${error instanceof Error ? error.message : String(error)}. The draft is kept at ${draft.id}.`);
    }
    if (result.route === "issue") return { route: "issue", url: result.url, next: "Give the Human the issue's link." };
    return {
      route: "form",
      url: result.url,
      opened: result.opened,
      next:
        (result.opened ? "The filled-in form is open in the Human's browser: they press submit there. " : "No browser could be opened: give the Human this link to open; they press submit there. ") +
        (result.shortened ? `The report was too long for a link: ask the Human to attach the file ${result.file} to the form. ` : "") +
        "tmb cannot know whether they submitted it.",
    };
  }

  /** Adds the draft to the match the Human chose, instead of sending a new report. */
  private addTo(env: FeedbackEnv, draft: Draft, url: string): FeedbackSendResult {
    const target = url.trim();
    if (!draft.matches.some((match) => match.url === target)) {
      const links = draft.matches.flatMap((match) => (match.url === null ? [] : [match.url]));
      throw new HandlerError(
        "invalid_input",
        `feedback_send: add_to ${target} is not one of draft ${draft.id}'s matches; ${links.length === 0 ? "it has none to add to, so leave add_to out to send a new report" : `pass one of ${links.join(", ")}`}`,
      );
    }
    let result;
    try {
      result = addToMatch(env, draft, target, { store: this.store, actor: this.actor });
    } catch (error) {
      // The report is out, and only the record's note of it was refused: never told as GitHub's refusal.
      if (error instanceof NewerRecordError) throw error;
      if (error instanceof BareIdError) throw new HandlerError("refused", `feedback_send: ${error.message} The draft is kept at ${draft.id}.`);
      throw new HandlerError("refused", `feedback_send: GitHub did not take the comment: ${error instanceof Error ? error.message : String(error)}. The draft is kept at ${draft.id}.`);
    }
    if (result.route === "comment") return { route: "comment", url: result.url, issue: result.issue, next: "Give the Human the comment's link." };
    return {
      route: "match",
      url: result.url,
      opened: result.opened,
      next:
        (result.opened ? "The match is open in the Human's browser: they add to it there. " : "No browser could be opened: give the Human this link to open and add to. ") +
        `The draft ${draftReportFile(env.stateDir, draft.id)} holds the details to add. tmb cannot know whether they added them.`,
    };
  }
}

// The operations as the operation table and the command line call them.
export const feedbackDraft = (store: Store, actor: Actor, input: unknown, context: OperationContext): Promise<FeedbackDraftResult> => new FeedbackService(store, actor, context).draft(input);
export const feedbackSend = (store: Store, actor: Actor, input: unknown, context: OperationContext): FeedbackSendResult => new FeedbackService(store, actor, context).send(input);
