// `tmb sync pending`: the Human's changes to mirrored issues that GitHub did not take, and, on a terminal, their answer to each.
// It lists the issues, notes and decisions queued for GitHub too, and asks nothing about them.
// An answer is the same issue_update the dashboard sends, as the Human. With no terminal nothing is asked, so an agent changes nothing.
import { changeLabel, ConflictError, type FieldValue, HandlerError, type IssueUpdateResult, type ListedPendingChange, listPending, listPosts, type PendingItem, type PendingPostItem, type RemoteIssueWriter, runningName, runTool, type Store } from "../../engine/index.ts";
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

/** The whole list as data, without a stranger's words: each entry holds a `change` to an issue or a `post`. */
export const pendingJson = (store: Store): string => JSON.stringify([...listPending(store, { withhold: true }), ...listPosts(store, { withhold: true })], null, 2);

/** Lists each change and, on a terminal, asks about it; 1 when an answer could not be carried out. */
export async function runPending(io: PendingAnswers): Promise<number> {
  const { store, output, ask } = io;
  // Only the Human at a terminal is shown a stranger's words.
  const items = listPending(store, { withhold: ask === null });
  const posts = listPosts(store, { withhold: ask === null });
  if (posts.length > 0) {
    const refused = posts.filter(({ post }) => post.state === "refused").length;
    output.out(`Posts refused: ${refused}. Waiting to be posted on GitHub: ${posts.length - refused}.`);
    for (const item of posts) output.out(`\n${postText(item)}`);
    if (items.length === 0) return 0;
    output.out("");
  }
  if (items.length === 0) {
    output.out("No change waits for your answer or for GitHub.");
    return 0;
  }
  const conflicts = items.filter(({ change }) => change.state === "conflict").length;
  output.out(`Changes waiting for your answer: ${conflicts}. Waiting for GitHub: ${items.length - conflicts}.`);
  if (ask === null) {
    for (const item of items) output.out(`\n${itemText(item)}`);
    output.out(`\nNo terminal to ask on, so nothing was changed. Only the user answers: run \`${runningName()} sync pending\` in your own terminal.`);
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
      if (await this.carryOut(item, choice)) return true;
    }
  }

  /** The change of that value as the record holds it now, a newer one in its place among them; undefined once none is left. */
  private now({ issue, change }: PendingItem): PendingItem | undefined {
    return listPending(this.io.store, { withhold: false }).find((item) => item.issue.id === issue.id && item.change.field === change.field);
  }

  private async choose({ issue, change }: PendingItem): Promise<Choice> {
    if (change.state === "waiting" || issue.gone) {
      const answer = await this.ask(change.inDoubt ? "Take back your change, though GitHub may already hold it? [y/N] " : "Take back your change, so GitHub's value stays? [y/N] ");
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
  private async carryOut({ issue, change }: PendingItem, choice: "mine" | "github" | "drop"): Promise<boolean> {
    const { store, projectDir, remoteIssues, output } = this.io;
    const { field, value, token } = change;
    const mine = field === "state" ? (value as object) : { [field]: value ?? "" };
    const input = choice === "mine" ? { id: issue.id, ...mine, ...(token === undefined ? {} : { replace_remote: { [field]: token } }) } : { id: issue.id, take_remote: [field] };
    try {
      const result = (await runTool("issue_update", store, HUMAN, input, { projectDir, remoteIssues })) as IssueUpdateResult;
      output.out(choice === "mine" ? sentText(change, result) : change.inDoubt ? result.dropped! : `Your change to its ${changeLabel(change)} is dropped, and GitHub's value stays.`);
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

/** What became of keeping one's own: sent, or kept again as GitHub could not be asked. */
function sentText({ field, value }: ListedPendingChange, { pending = [] }: IssueUpdateResult): string {
  const label = changeLabel({ field, value });
  const kept = pending.find((change) => change.field === field);
  if (kept === undefined) return `GitHub now holds your ${label}.`;
  return `Your change to its ${label} is kept and waits for ${kept.state === "conflict" ? "your answer" : "GitHub"}: ${kept.why ?? "GitHub did not take it"}.`;
}

/** An issue by its title, or by who wrote it where that is withheld, and its link. */
function issueLine(issue: PendingItem["issue"]): string {
  const title = issue.textWithheld === undefined ? oneLine(issue.title) : leftOut("title", issue, null);
  return `${title}${issue.url === null ? "" : `  ${issue.url}`}`;
}

/** What each live state of a post means to the Human. */
const POST_STATES: Partial<Record<PendingPostItem["post"]["state"], string>> = { refused: "refused", waiting: "waits to be posted", sending: "being posted, or its answer never came" };

function postText({ issue, post }: PendingPostItem): string {
  const what = post.kind === "issue" ? "the issue itself" : `a ${post.kind} on it`;
  return [issueLine(issue), `  ${what} (issue ${issue.id}), since ${post.askedAt}: ${POST_STATES[post.state] ?? post.state}`, `    why: ${printable(post.why ?? "the next sync posts it")}`].join("\n");
}

/** A change as the Human reads it: the issue and its link, then the field with both values, since when it waits and why. */
function itemText({ issue, change }: PendingItem): string {
  const waits = change.state === "waiting" ? "waits for GitHub" : issue.gone ? "cannot be sent, as the issue is gone from GitHub" : "waits for your answer";
  return [issueLine(issue), ...changeLines(change, waits, issue)].join("\n");
}

function changeLines(change: ListedPendingChange, waits: string, issue: PendingItem["issue"]): string[] {
  const { field, value, held, theirs, theirsChangedAt, theirsChangedBy, askedAt, why } = change;
  const withheld = issue.textWithheld !== undefined && (field === "title" || field === "body");
  const reason = why ?? (change.state === "conflict" ? "GitHub's value is not the one tmb last read" : undefined);
  const when = theirsChangedAt === undefined ? ", as last synced" : `, changed ${theirsChangedBy ? `at ${theirsChangedAt} by ${theirsChangedBy}` : `at ${theirsChangedAt} or before`}`;
  return [
    `  ${changeLabel(change)}, since ${askedAt}: ${waits}`,
    ...(withheld ? ["    yours: (text left out: it may repeat GitHub's)", `    GitHub's: ${leftOut("text", issue, null)}`] : [...valueLines("yours", value ?? null), ...valueLines(`GitHub's${when}`, theirsChangedAt === undefined ? (held ?? null) : (theirs ?? null))]),
    ...(reason === undefined ? [] : [`    why: ${printable(reason)}`]),
  ];
}

/** A value under its label: a text of several lines whole, as two bodies may differ in any line. */
function valueLines(label: string, value: FieldValue): string[] {
  const words = typeof value === "string" ? [value] : value === null ? [] : "state" in value ? [value.state, value.status].filter((word) => word != null) : (value as readonly string[]);
  if (words.length === 0 || value === "") return [`    ${label}: none`];
  if (typeof value !== "string") return [`    ${label}: ${words.map(oneLine).join(", ")}`];
  const lines = value.split(/\r?\n/);
  return lines.length === 1 ? [`    ${label}: ${oneLine(value)}`] : [`    ${label}:`, ...lines.map((line) => `      | ${printable(line)}`)];
}

const oneLine = (text: string): string => JSON.stringify(printable(text));

/** Text from GitHub without what could move the cursor, recolour the screen or reorder the line. */
const printable = (text: string): string => text.replace(/[^\P{Cc}\t]|[\u202a-\u202e\u2066-\u2069]/gu, "");
