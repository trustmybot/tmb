// The record commands: the Human's way into the record. Each one parses its call into one
// operation, the same an agent's tool call runs, and runs it as the Human.
import { type Actor, HandlerError, type OperationName, openProjectStore, projectElsewhereLine, projectRootOf, runningName, runTool, type Store } from "../../engine/index.ts";
import { remoteIssueReader, remoteIssueWriter } from "../../syncer/index.ts";
import { HUMAN, type Output, ParsedCommand } from "../program/index.ts";

/** A parsed record call: the operation, its input, and how its result is printed. */
export type RecordRequest = {
  readonly operation: OperationName;
  readonly input: Record<string, unknown>;
  readonly json: boolean;
  readonly format: (result: never) => string;
};

/** The help's note that every record command takes `--json`. */
export const JSON_NOTE = "  Add --json for JSON output.";

/** What a record command works with: where it writes, and the folder it was typed in. */
export type RecordContext = { readonly output: Output; cwd(): string };

export abstract class RecordCommand extends ParsedCommand<RecordRequest> {
  constructor(protected readonly context: RecordContext) {
    super();
  }

  protected async execute(request: RecordRequest): Promise<number> {
    return inRecord(this.context, this.name, async ({ store, projectDir, run }) => {
      const result = await run(request.operation, request.input);
      this.context.output.out(request.json ? JSON.stringify(result, null, 2) : request.format(result as never));
      this.afterRun(store, projectDir, request, result);
    });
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
export async function inRecord(context: RecordContext, command: string, use: (record: OpenedRecord) => Promise<void>): Promise<number> {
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
    output.err(`tmb ${command}: ${asTyped(error.message)}`);
    return 1;
  } finally {
    store.close();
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
  if (actor.kind === "human") return "the Human";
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
