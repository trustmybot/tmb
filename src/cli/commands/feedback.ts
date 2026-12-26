// `tmb feedback`: the Human drafts a bug report about tmb itself, reads it whole, and answers the
// one question on what to do with it; `tmb feedback on|off|status` changes or shows the setting. Without a
// terminal a report is only written to a file. The command works whether the program is on or
// off: off only stops the planner from offering one.
import {
  addToMatch,
  AnswerError,
  BareIdError,
  channelFor,
  checkAnswer,
  type Draft,
  draftReport,
  draftText,
  type FeedbackEnv,
  feedbackExplanation,
  feedbackQuestionnaire,
  matchLine,
  numbersAsValues,
  openProjectStore,
  projectRootOf,
  questionnaireText,
  recentLastError,
  SEND_NEW,
  SEND_NOTHING,
  sendDraft,
  setFeedback,
  skippedLine,
  statusOf,
  type Store,
  withoutKeys,
} from "../../engine/index.ts";
import { asksHelp, type Command, HUMAN, listed, type Runtime } from "../program/index.ts";

export const FEEDBACK_USAGE = `  tmb feedback [<text>]     Draft a bug report about tmb itself, show it whole and ask before
                            sending it to tmb's repo as a public issue; <text> says what you
                            were doing. Without a terminal, only writes the draft to a file
  tmb feedback on|off|status
                            Join or leave the feedback program, or show whether it is on`;

export type FeedbackIo = {
  out: (line: string) => void;
  err: (line: string) => void;
  /** Asks on the terminal; null when there is none. */
  ask: ((prompt: string) => Promise<string | null>) | null;
  cwd: string;
};

const SUMMARY_MAX = 120;

function statusLine(env: FeedbackEnv): string {
  const status = statusOf(env);
  const state = status.on ? "on" : "off";
  const why =
    status.reason === "setting"
      ? "as you set it"
      : status.reason === "default"
        ? `the ${status.channel} channel's default`
        : `${status.reason}=1 turns it off${status.state.setting === "on" ? ", though the setting is on" : ""}`;
  return `The feedback program is ${state} for ${env.program.name} (${why}).`;
}

/** The first sentence of `text`, cut short when long. */
function summaryOf(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  const sentence = /^(.+?[.!?])(?:\s|$)/.exec(line)?.[1] ?? line;
  return sentence.length <= SUMMARY_MAX ? sentence : `${sentence.slice(0, SUMMARY_MAX - 1)}…`;
}

function openRecord(projectDir: string): Store | null {
  try {
    const opened = openProjectStore(projectDir, { create: false });
    return opened.ok ? opened.store : null;
  } catch {
    return null;
  }
}

export async function runFeedbackCommand(args: string[], env: FeedbackEnv, io: FeedbackIo): Promise<number> {
  const flags = args.filter((arg) => arg.startsWith("-"));
  if (flags.length > 0) {
    io.err(`${env.program.name} feedback takes no flags, got ${flags.join(" ")}`);
    return 2;
  }
  const [first, ...rest] = args;
  if (first === "on" || first === "off" || first === "status") {
    if (rest.length > 0) {
      io.err(`${env.program.name} feedback ${first} takes no arguments, got ${rest.join(" ")}`);
      return 2;
    }
    if (first !== "status") setFeedback(env.stateDir, channelFor(env), first, env.now());
    io.out(statusLine(env));
    if (first === "status") for (const line of feedbackExplanation(env)) io.out(line);
    return 0;
  }
  return draftAndAsk(args.join(" ").trim(), env, io);
}

async function draftAndAsk(given: string, env: FeedbackEnv, io: FeedbackIo): Promise<number> {
  let text = given;
  if (text === "" && io.ask !== null) text = ((await io.ask("What were you doing when tmb went wrong? ")) ?? "").trim();
  // Before the title is cut short, which could leave a piece of a key no shape tells.
  text = withoutKeys(text);
  const lastError = recentLastError(env.stateDir, env.now());
  const summary = text !== "" ? summaryOf(text) : lastError !== null ? summaryOf(lastError.message.split("\n")[0] ?? "") : "tmb went wrong";
  const projectDir = projectRootOf(io.cwd);
  const store = openRecord(projectDir);
  try {
    const draft = await draftReport(
      env,
      {
        summary,
        whatHappened: text !== "" ? text : "Not given.",
        command: lastError === null ? null : `tmb ${lastError.command}`,
        error: lastError === null ? null : [`The last error tmb gave on this machine, at ${lastError.at}:`, lastError.message, lastError.stack ?? ""].filter((part) => part !== "").join("\n"),
      },
      { store, projectDir, signatureFrom: lastError === null ? undefined : { command: `tmb ${lastError.command}`, error: lastError.message } },
    );
    io.out(draftText(draft));
    io.out("");
    if (draft.form.source === "built-in copy") io.out(`tmb could not read the bug form from ${env.repo.owner}/${env.repo.name} (${draft.form.fallbackReason}); it used the copy built into it.`);
    io.out(`The draft is saved at ${draft.file}.`);
    if (io.ask === null) {
      printMatches(draft, draft.matches, io);
      io.out(`No terminal to ask on, so nothing was sent. Run ${env.program.name} feedback on a terminal to send a report.`);
      return 0;
    }
    // The question names each match with a link.
    printMatches(draft, draft.matches.filter((match) => match.url === null), io);
    const choice = await askChoice(draft, env, { ...io, ask: io.ask });
    if (choice === SEND_NOTHING) {
      io.out("Nothing was sent.");
      return 0;
    }
    const record = store === null ? null : { store, actor: HUMAN };
    const isNew = choice === SEND_NEW;
    try {
      if (isNew) tellSent(sendDraft(env, draft, record), io);
      else tellAdded(addToMatch(env, draft, choice, record), draft.file, io);
      return 0;
    } catch (error) {
      const why = error instanceof BareIdError ? error.message : `GitHub did not take the ${isNew ? "report" : "comment"}: ${error instanceof Error ? error.message : String(error)}.`;
      io.err(`${why} The draft is kept at ${draft.file}.`);
      return 1;
    }
  } finally {
    store?.close();
  }
}

/** The earlier or matching reports the search found, and the searches that were skipped. */
function printMatches(draft: Draft, matches: Draft["matches"], io: FeedbackIo): void {
  if (matches.length > 0) {
    io.out("");
    io.out(`This may already be reported (${matches.length} match${matches.length === 1 ? "" : "es"}):`);
    for (const match of matches) io.out(`  - ${matchLine(match)}`);
  }
  for (const skipped of draft.searchSkipped) io.out(skippedLine(skipped));
}

/** The Human's answer to the draft's question, by its value; anything but a clear pick is SEND_NOTHING. */
async function askChoice(draft: Draft, env: FeedbackEnv, io: FeedbackIo & { ask: NonNullable<FeedbackIo["ask"]> }): Promise<string> {
  const questionnaire = feedbackQuestionnaire(env, draft);
  const question = questionnaire.questions[0]!;
  io.out("");
  io.out(questionnaireText(questionnaire));
  const typed = ((await io.ask("Your answer, or Enter to send nothing: ")) ?? "").trim();
  if (typed === "") return SEND_NOTHING;
  try {
    return checkAnswer(question, numbersAsValues(question, typed)) as string;
  } catch (error) {
    if (!(error instanceof AnswerError)) throw error;
    io.out(error.message);
    return SEND_NOTHING;
  }
}

function tellSent(result: ReturnType<typeof sendDraft>, io: FeedbackIo): void {
  if (result.route === "issue") {
    io.out(`Filed: ${result.url}`);
    return;
  }
  io.out(result.opened ? "The filled-in form is open in your browser: press submit there to file it." : `Open this link to file the report, and press submit there:\n${result.url}`);
  if (result.shortened) io.out(`The report is too long for a link: attach ${result.file} to the form.`);
}

function tellAdded(result: ReturnType<typeof addToMatch>, file: string, io: FeedbackIo): void {
  if (result.route === "comment") io.out(`Added: ${result.url}`);
  else io.out(result.opened ? `The match is open in your browser: add the report's details there, from ${file}.` : `Open this link and add the report's details there, from ${file}:\n${result.url}`);
}

/** `tmb feedback`: asks only when a person is at both ends. */
export class FeedbackCommand implements Command {
  readonly name = "feedback";
  readonly summary = "Report a bug in tmb itself";
  readonly listing = listed("Program");

  constructor(private readonly runtime: Runtime) {}

  usage(): string {
    return FEEDBACK_USAGE;
  }

  asksHelp(args: readonly string[]): boolean {
    return asksHelp([...args]);
  }

  async run(args: readonly string[]): Promise<number> {
    const { runtime } = this;
    const terminal = runtime.terminal();
    try {
      return await runFeedbackCommand([...args], runtime.feedbackEnvironment(), { out: runtime.out, err: runtime.err, ask: terminal?.ask ?? null, cwd: runtime.cwd() });
    } finally {
      terminal?.close();
    }
  }
}
