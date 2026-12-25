// `tmb sync pending`: the Human's changes to mirrored issues that GitHub did not take, and, on a terminal, their answer to each.
// An answer is the same issue_update the dashboard sends, as the Human. With no terminal nothing is asked, so an agent changes nothing.
import { ConflictError, HandlerError, type IssueUpdateResult, type ListedPendingChange, listPending, type PendingItem, type RemoteIssueWriter, runningName, runTool, type Store } from "../../engine/index.ts";
import { type Ask, HUMAN, type Output } from "../program/index.ts";
import { leftOut } from "./issue.ts";

export type PendingAnswers = {
  readonly store: Store;
  readonly projectDir: string;
  readonly remoteIssues: RemoteIssueWriter;
  readonly output: Pick<Output, "out" | "err">;
  /** Asks the Human; null with no terminal. */
  readonly ask: Ask | null;
};

/** The whole list as data, without a stranger's words. */
export const pendingJson = (store: Store): string => JSON.stringify(listPending(store, { withhold: true }), null, 2);

/** Lists each change and, on a terminal, asks about it; 1 when an answer could not be carried out. */
export async function runPending(io: PendingAnswers): Promise<number> {
  const { store, output, ask } = io;
  // Only the Human at a terminal is shown a stranger's words.
  const items = listPending(store, { withhold: ask === null });
  if (items.length === 0) {
    output.out("No change waits for your answer or for GitHub.");
    return 0;
  }
  const conflicts = items.filter(({ state }) => state === "conflict").length;
  output.out(`Changes waiting for your answer: ${conflicts}. Waiting for GitHub: ${items.length - conflicts}.`);
  if (ask === null) {
    for (const item of items) output.out(`\n${itemText(item)}`);
    output.out(`\nNo terminal to ask on, so nothing was changed. Only the Human answers: run \`${runningName()} sync pending\` in your own terminal.`);
    return 0;
  }
  const answers = new Answers(io, ask);
  for (const item of items) if (!(await answers.settle(item))) break;
  return answers.failed ? 1 : 0;
}

/** What the Human did with a question: `mine` and `github` settle a conflict, `drop` takes a change back, `later` leaves it; null once input ended. */
type Choice = "mine" | "github" | "drop" | "later" | null;

class Answers {
  failed = false;

  constructor(
    private readonly io: PendingAnswers,
    private readonly ask: Ask,
  ) {}

  /** Shows a change and carries out the Human's answer, asking again when it changed meanwhile; false once input ended. */
  async settle(listed: PendingItem): Promise<boolean> {
    const { out } = this.io.output;
    // The tokens of the values shown so far: a second conflict may be in the status alone, and the state's token still counts.
    let tokens: Record<string, string> = {};
    for (;;) {
      const item = this.now(listed);
      if (item === undefined) return true;
      out(`\n${itemText(item)}`);
      const choice = await this.choose(item);
      if (choice === null) {
        out("No answer: stopped asking. What is left waits as it was.");
        return false;
      }
      if (choice === "later") return true;
      const current = this.now(listed);
      if (current === undefined || JSON.stringify(current) !== JSON.stringify(item)) {
        out("It changed while you were asked, so nothing was done.");
        continue;
      }
      tokens = { ...tokens, ...Object.fromEntries(item.changes.flatMap(({ field, token }) => (token === undefined ? [] : [[field, token]]))) };
      if (await this.carryOut(item, choice, tokens)) return true;
    }
  }

  /** The change as the record holds it now; undefined once it is settled. */
  private now({ issue, changes }: PendingItem): PendingItem | undefined {
    const ids = new Set(changes.map(({ id }) => id));
    const items = listPending(this.io.store, { withhold: false }).filter((item) => item.issue.id === issue.id);
    return items.find((item) => item.changes.some(({ id }) => ids.has(id)));
  }

  private async choose({ issue, state, changes }: PendingItem): Promise<Choice> {
    if (state === "waiting" || issue.gone) {
      const answer = await this.ask(changes.some(({ inDoubt }) => inDoubt) ? "Take back your change, though GitHub may already hold it? [y/N] " : "Take back your change, so GitHub's value stays? [y/N] ");
      return answer === null ? null : /^\s*y(es)?\s*$/i.test(answer) ? "drop" : "later";
    }
    for (;;) {
      const answer = (await this.ask("Keep mine (m), keep GitHub's (g), or decide later (l)? [m/g/L] "))?.trim().toLowerCase();
      if (answer === undefined) return null;
      if (answer === "m" || answer === "mine") return "mine";
      if (answer === "g" || answer === "github" || answer === "github's") return "github";
      if (answer === "" || answer === "l" || answer === "later") return "later";
      this.io.output.out("Type m, g or l.");
    }
  }

  /** Runs the answer; false when GitHub's value changed again, so the Human is shown the new one and asked again. */
  private async carryOut(item: PendingItem, choice: "mine" | "github" | "drop", tokens: Record<string, string>): Promise<boolean> {
    const { store, projectDir, remoteIssues, output } = this.io;
    const fields = item.changes.map(({ field }) => field);
    const mine = Object.fromEntries(item.changes.map(({ field, value }) => [field, value ?? ""]));
    const input = choice === "mine" ? { id: item.issue.id, ...mine, ...(Object.keys(tokens).length === 0 ? {} : { replace_remote: tokens }) } : { id: item.issue.id, take_remote: fields };
    try {
      const result = (await runTool("issue_update", store, HUMAN, input, { projectDir, remoteIssues })) as IssueUpdateResult;
      const inDoubt = item.changes.some((change) => change.inDoubt);
      output.out(choice === "mine" ? sentText(fields, result) : inDoubt ? result.dropped! : `Your change to its ${fields.join(", ")} is dropped, and GitHub's value stays.`);
      return true;
    } catch (error) {
      if (!(error instanceof HandlerError)) throw error;
      if (error instanceof ConflictError) {
        output.out("GitHub's value is not the one shown here, so nothing was sent.");
        return false;
      }
      output.err(`${runningName()} sync pending: ${error.message}`);
      this.failed = true;
      return true;
    }
  }
}

/** What became of keeping one's own: sent, kept again as GitHub could not be asked, or both. */
function sentText(fields: readonly string[], { pending = [] }: IssueUpdateResult): string {
  const kept = pending.filter(({ field }) => fields.includes(field));
  const taken = fields.filter((field) => !kept.some((change) => change.field === field));
  return [
    ...(taken.length === 0 ? [] : [`GitHub now holds your ${taken.join(", ")}.`]),
    ...(kept.length === 0 ? [] : [`Your change to its ${kept.map(({ field }) => field).join(", ")} is kept and waits for ${kept.some(({ state }) => state === "conflict") ? "your answer" : "GitHub"}: ${kept[0]!.why ?? "GitHub did not take it"}.`]),
  ].join(" ");
}

/** A change as the Human reads it: the issue and its link, then each field with both values, since when it waits and why. */
function itemText({ issue, state, changes }: PendingItem): string {
  const title = issue.textWithheld === undefined ? oneLine(issue.title) : leftOut("title", issue, null);
  const waits = state === "waiting" ? "waits for GitHub" : issue.gone ? "cannot be sent, as the issue is gone from GitHub" : "waits for your answer";
  return [`${title}${issue.url === null ? "" : `  ${issue.url}`}`, ...changes.flatMap((change) => changeLines(change, waits, issue))].join("\n");
}

function changeLines(change: ListedPendingChange, waits: string, issue: PendingItem["issue"]): string[] {
  const { field, value, held, theirs, theirsChangedAt, theirsChangedBy, askedAt, why } = change;
  const withheld = issue.textWithheld !== undefined && (field === "title" || field === "body");
  const reason = why ?? (change.state === "conflict" ? "GitHub's value is not the one tmb last read" : undefined);
  const when = theirsChangedAt === undefined ? ", as last synced" : `, changed ${theirsChangedBy ? `at ${theirsChangedAt} by ${theirsChangedBy}` : `at ${theirsChangedAt} or before`}`;
  return [
    `  ${field}, since ${askedAt}: ${waits}`,
    ...valueLines("yours", value),
    ...(withheld ? [`    GitHub's: ${leftOut("text", issue, null)}`] : valueLines(`GitHub's${when}`, theirsChangedAt === undefined ? (held ?? null) : (theirs ?? null))),
    ...(reason === undefined ? [] : [`    why: ${printable(reason)}`]),
  ];
}

/** A value under its label: a text of several lines whole, as two bodies may differ in any line. */
function valueLines(label: string, value: ListedPendingChange["value"]): string[] {
  if (value === null || value.length === 0) return [`    ${label}: none`];
  if (typeof value !== "string") return [`    ${label}: ${value.map(oneLine).join(", ")}`];
  const lines = value.split(/\r?\n/);
  return lines.length === 1 ? [`    ${label}: ${oneLine(value)}`] : [`    ${label}:`, ...lines.map((line) => `      | ${printable(line)}`)];
}

const oneLine = (text: string): string => JSON.stringify(printable(text));

/** Text from GitHub without what could move the cursor, recolour the screen or reorder the line. */
const printable = (text: string): string => text.replace(/[^\P{Cc}\t]|[\u202a-\u202e\u2066-\u2069]/gu, "");
