// The record commands: the Human's way into the record. Each one parses its call into one
// operation, the same an agent's tool call runs, and runs it as the Human.
import { type Actor, HandlerError, type OperationName, oneLineText, openProjectStore, projectElsewhereLine, projectRootOf, runningName, runTool, type Store } from "../../engine/index.ts";
import { remoteIssueReader, remoteIssueWriter } from "../../syncer/index.ts";
import { HUMAN, type Output, ParsedCommand } from "../program/index.ts";

/** A parsed record call: the operation, its input, and how its result is printed. */
export type RecordRequest = {
  readonly operation: OperationName;
  readonly input: Record<string, unknown>;
  readonly json: boolean;
  readonly format: (result: never, store: Store) => string;
};

/** The help's note that every record command takes `--json`. */
export const JSON_NOTE = "  Add --json for JSON output, including record IDs.";

export function displayTitle(title: string | undefined, fallback: string): string {
  return oneLineText((title ?? "").replace(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu, "")) || fallback;
}

export function taskTitle(store: Store, id: string): string {
  return displayTitle(store.getTask(id)?.title, "untitled task");
}

export function issueReference(store: Store, id: string): string {
  const issue = store.getIssue(id);
  return issue?.remoteUrl ?? displayTitle(issue?.title, "untitled issue");
}

/** What a record command works with: where it writes, and the folder it was typed in. */
export type RecordContext = { readonly output: Output; cwd(): string };

export abstract class RecordCommand extends ParsedCommand<RecordRequest> {
  constructor(protected readonly context: RecordContext) {
    super();
  }

  protected async execute(request: RecordRequest): Promise<number> {
    return inRecord(this.context, this.name, async ({ store, projectDir, run }) => {
      const result = await run(request.operation, request.input);
      this.context.output.out(request.json ? JSON.stringify(result, null, 2) : request.format(result as never, store));
      this.afterRun(store, projectDir, request, result);
    }, request.json ? undefined : (error) => recordRefusal(error, request));
  }

  /** What a command does once its operation is recorded and its result printed; nothing unless a command adds to it. */
  protected afterRun(_store: Store, _projectDir: string, _request: RecordRequest, _result: unknown): void {}
}

/** A project's record while a command works with it; `run` runs one operation as the Human. */
export type OpenedRecord = { readonly store: Store; readonly projectDir: string; readonly cwd: string; run(operation: OperationName, input: Record<string, unknown>): Promise<unknown> };

/**
 * Runs `use` on the record of the project holding the folder the command was typed in, which may be
 * below the project folder, such as one repo of a workspace. Resolves to the exit code: 1 for a record
 * that cannot be opened or a refusal, whose reason is written.
 */
export async function inRecord(context: RecordContext, command: string, use: (record: OpenedRecord) => Promise<void>, formatError = (error: HandlerError) => asTyped(error.message)): Promise<number> {
  const { output } = context;
  const cwd = context.cwd();
  const projectDir = projectRootOf(cwd);
  const opened = openProjectStore(projectDir, { create: false });
  if (!opened.ok) {
    output.err(cannotOpenLine(projectDir, opened.error));
    return 1;
  }
  const { store } = opened;
  try {
    await use({ store, projectDir, cwd, run: (operation, input) => runTool(operation, store, HUMAN, input, { projectDir, remoteIssues: remoteIssueWriter(projectDir), readRemoteIssue: remoteIssueReader() }) });
    return 0;
  } catch (error) {
    if (!(error instanceof HandlerError)) throw error;
    output.err(`${runningName()} ${command}: ${formatError(error)}`);
    return 1;
  } finally {
    store.close();
  }
}

function recordRefusal(error: HandlerError, { operation, input }: RecordRequest): string {
  const id = input.id;
  if (error.code !== "not_found" || typeof id !== "string" || !/^[0-7][0-9A-HJKMNP-TV-Z]{25}$/i.test(id)) return asTyped(error.message);

  switch (operation) {
    case "task_brief":
      return `No task matches that ID. Run ${runningName()} task list --state all --json to see task IDs.`;
    case "issue_get":
      return `No issue or pull request matches that ID. Run ${runningName()} issue list --state all --json to see issue IDs.`;
    case "issue_history":
      return `No history matches that ID. Run ${runningName()} issue list --state all --json to see issue IDs.`;
    default:
      return asTyped(error.message);
  }
}

/** A refusal as the command line words it: the handlers name the tool's `repo` input, which is the --repo option here. */
export const asTyped = (message: string): string => message.replace(/ with repo$/, " with --repo");

/** Why the record cannot be used: none was made here, or it cannot be opened. */
export function cannotOpenLine(projectDir: string, error: { readonly failure: string; readonly message: string }): string {
  if (error.failure !== "missing") return `tmb: cannot use the record: ${error.message}`;
  const elsewhere = projectElsewhereLine(projectDir);
  return elsewhere === null ? `tmb: no tmb record in ${projectDir}; run \`${runningName()} init\` there first.` : `tmb: no tmb record in ${projectDir}. ${elsewhere}`;
}

/** Who an entry names as its author. */
export function who(actor: Actor): string {
  if (actor.kind === "human") return "the user";
  return actor.kind === "tmb" ? `tmb (${actor.source})` : `${actor.role} on ${actor.host}`;
}

type Review = { verdict: string; commit: string | null; by: Actor; at: string; findings: readonly { blocking: boolean; text: string }[] };

/** A review list's lines, or `(none)`. */
export function reviewLines(reviews: readonly Review[]): string[] {
  if (reviews.length === 0) return ["  (none)"];
  return reviews.flatMap((review) => [
    `  ${review.verdict.padEnd(4)}  at ${(review.commit ?? "?").slice(0, 12)}  by ${who(review.by)}  ${review.at}`,
    ...review.findings.map((finding) => `    ${finding.blocking ? "blocking" : "note"}: ${finding.text}`),
  ]);
}
