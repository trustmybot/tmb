// A tool's questions asked in forms the tool server has the client show, by MCP elicitation. A client of
// the 2025 protocol is sent each form while the call stays open. One of the 2026-07-28 protocol gets it as
// the call's result and calls again with what the user filled in: the state it hands back holds the whole
// answer the tool had made, so the second call completes that answer and never runs the tool again. The
// state is no memory of this process, as another build's engine may take the session over in between.
import { AnswerError, type FormStep, type FormUi, type FormValues, type QuestionForm } from "../session/index.ts";
import { type FormAsking, HandlerError, type ShownQuestions, withFormAnswers, withText } from "./handlers/index.ts";

/** What the user did with a form; `content` is what a client gave as filled in, not checked yet. */
export type FormResult = { action: "accept" | "decline" | "cancel"; content?: unknown };

/** What the connected client can do with a form in one tool call. */
export type FormClient = {
  /** Whether the client shows forms. */
  shows: boolean;
  /** Shows a form and waits, on the 2025 protocol; absent on the 2026-07-28 one. */
  ask?: (form: QuestionForm) => Promise<FormResult>;
  /** What a repeated call hands back: the state, and what the user did, or null when it does not say. */
  repeated?: { state: string; result: FormResult | null };
};

/** Thrown to end a call with a form for the client to show before it calls again with `state`. */
export class FormNeeded extends Error {
  override name = "FormNeeded";
  constructor(
    readonly form: QuestionForm,
    readonly state: string,
  ) {
    super("the user has a form to answer first");
  }
}

const STATE_FORMAT = 1;
/** The tool that asks, the answer it made, and each form filled in so far. */
type FormState = { format: typeof STATE_FORMAT; tool: string; asking: FormAsking; given: FormValues[] };

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stateOf(tool: string, text: string): FormState {
  let state: unknown = null;
  try {
    state = JSON.parse(text);
  } catch {
    // Refused below, as any state that is not one.
  }
  const known = isObject(state) && state.format === STATE_FORMAT && state.tool === tool && Array.isArray(state.given) && isObject(state.asking) && isObject(state.asking.questionnaire) && isObject(state.asking.form);
  if (!known) throw new HandlerError("invalid_input", `${tool}: this tmb cannot read the state of the form it is handed back, so the form's answers are not kept and nothing was stored. Call ${tool} again with as_text`);
  return state as FormState;
}

const NOT_ANSWERED = {
  decline: "it was declined",
  cancel: "it was cancelled",
  failed: "it could not be shown or read",
} as const;

/** The forms of one tool call. */
export class FormRounds {
  constructor(
    private readonly tool: string,
    private readonly ui: FormUi | undefined,
    private readonly client: FormClient,
    private readonly session: { shownQuestions: ShownQuestions },
  ) {}

  /** Asks a tool's questions, from its first form on. */
  ask(asking: FormAsking): Promise<unknown> {
    return this.goOn(asking, []);
  }

  /** Completes the answer of the call this one repeats. */
  async repeat({ state, result }: NonNullable<FormClient["repeated"]>): Promise<unknown> {
    const { asking, given } = stateOf(this.tool, state);
    return this.after(asking, given, result);
  }

  private async goOn(asking: FormAsking, given: FormValues[]): Promise<unknown> {
    if (this.ui === undefined) return this.asText(asking, "failed");
    let step: FormStep;
    try {
      step = this.ui.next(asking.questionnaire, given, asking.form.before);
    } catch (error) {
      if (error instanceof AnswerError) return this.asText(asking, "failed");
      throw error;
    }
    if ("answers" in step) return given.length === 0 ? withText(asking, this.session) : withFormAnswers(asking, this.session, step.answers, step.notAsked);
    if (this.client.ask === undefined) throw new FormNeeded(step.form, JSON.stringify({ format: STATE_FORMAT, tool: this.tool, asking, given } satisfies FormState));
    return this.after(asking, given, await this.client.ask(step.form).catch(() => null));
  }

  private after(asking: FormAsking, given: FormValues[], result: FormResult | null): Promise<unknown> | unknown {
    if (result?.action === "accept" && isObject(result.content)) return this.goOn(asking, [...given, result.content]);
    return this.asText(asking, result === null || result.action === "accept" ? "failed" : result.action);
  }

  private asText(asking: FormAsking, why: keyof typeof NOT_ANSWERED): unknown {
    return withText(asking, this.session, `The form with these questions was not answered: ${NOT_ANSWERED[why]}. Nothing from it is kept, so ask every question again as text. `);
  }
}
