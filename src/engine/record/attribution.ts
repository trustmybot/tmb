// The attribution line a post on the remote, and an entry recorded in tmb, ends with: whose decision
// it carries, the Human's or the planner's own. The Human and the planner share one GitHub account and
// agents post with any tool, so the record learns this from the text itself, read by the syncer and by
// the issue tools. This module owns the two lines, their address, and reading and writing them. A
// post's text comes from the remote and is untrusted: every pattern is anchored with bounded repeats, so matching stays linear.
import { vendorAndFamilyOf } from "./model-names.ts";
import { ValueError } from "./values.ts";

export const DECIDED_BY = ["human", "planner"] as const;
export type DecidedBy = (typeof DECIDED_BY)[number];

/** Whose decision a post carries; `family` names the planner's agent, and is null for the Human's. */
export type Attribution = { decidedBy: DecidedBy; family: string | null };

const LINK = "[Trust My Bot](https://trustmy.bot)";
const HUMAN_LINE = `Powered by ${LINK}`;
const FAMILY_MAX = 24;
const FAMILY = /^[A-Za-z][A-Za-z0-9-]{0,23}$/;
const LOCAL_FAMILY = "Local";
const PLANNER_LINE = /^Posted by ([A-Za-z][A-Za-z0-9-]{0,23}) via \[Trust My Bot\]\(https:\/\/trustmy\.bot\)$/;
/** The lines a host adds under a post by itself. */
const HOST_LINES: readonly RegExp[] = [
  /^_?(?:🤖 )?Generated (?:with|by) \[[^\]]{1,80}\]\([^)\s]{1,200}\)_?$/u,
  /^Co-Authored-By: [^<>]{1,80}<[^<>\s]{1,200}>$/i,
];
/** A line that opens or closes a fenced code block: up to three spaces, then three or more backticks or tildes, then the rest of the line. */
export const CODE_FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const QUOTE = /^ {0,3}>/;

function lineOf(line: string): Attribution | null {
  if (line === HUMAN_LINE) return { decidedBy: "human", family: null };
  const family = PLANNER_LINE.exec(line)?.[1];
  return family === undefined ? null : { decidedBy: "planner", family };
}

/** Whether the line at `index` is part of a code fence left open, or of a quote that runs on into it. */
function isQuoted(lines: readonly string[], index: number): boolean {
  let open: string | null = null;
  for (let at = 0; at < index; at += 1) {
    const [, marks, rest = ""] = CODE_FENCE.exec(lines[at]!) ?? [];
    if (marks === undefined) continue;
    if (open === null) {
      if (marks[0] === "~" || !rest.includes("`")) open = marks;
    } else if (marks[0] === open[0] && marks.length >= open.length && rest === "") open = null;
  }
  if (open !== null) return true;
  for (let at = index - 1; at >= 0 && lines[at] !== ""; at -= 1) if (QUOTE.test(lines[at]!)) return true;
  return false;
}

/**
 * The text without its attribution line, and whose decision the line says it is; null for a text
 * with no line, which the caller keeps as it is. The line counts only as the last line, or followed
 * only by blank lines and a host's own attribution lines, which stay in the text.
 */
export function readAttribution(text: string): (Attribution & { text: string }) | null {
  const written = text.split("\n");
  const lines = written.map((line) => line.trimEnd());
  const host: string[] = [];
  let at = lines.length - 1;
  for (; at >= 0; at -= 1) {
    const line = lines[at]!;
    if (HOST_LINES.some((pattern) => pattern.test(line))) host.unshift(line);
    else if (line !== "") break;
  }
  const found = at < 0 ? null : lineOf(lines[at]!);
  if (found === null || isQuoted(lines, at)) return null;
  // A second line stacked on the first goes with it, so the text never holds one at its end.
  while (at > 0 && (lines[at - 1] === "" || lineOf(lines[at - 1]!) !== null)) at -= 1;
  const before = written.slice(0, at).join("\n").trimEnd();
  return { ...found, text: [before, host.join("\n")].filter((part) => part !== "").join("\n\n") };
}

/**
 * The attribution line of a post on the remote, read only from a post by the project's own
 * account, whose `logins` are in lower case: anyone may write those words on a public repository, so on any other post, or with no
 * account set, they stay plain text and this answers null.
 */
export function readOwnAttribution({ author, body }: { author?: string | null; body: string }, logins: ReadonlySet<string> | null): ReturnType<typeof readAttribution> {
  return author != null && logins?.has(author.toLowerCase()) ? readAttribution(body) : null;
}

/** The text ending with one attribution line, replacing any it ended with. Throws ValueError for a planner with no one-word family. */
export function writeAttribution(text: string, { decidedBy, family }: Attribution): string {
  if (decidedBy === "planner" && (family === null || !FAMILY.test(family))) {
    throw new ValueError(`the planner's attribution names its family as one short word, such as Claude, got ${JSON.stringify(family)}`);
  }
  const line = decidedBy === "human" ? HUMAN_LINE : `Posted by ${family} via ${LINK}`;
  const body = (readAttribution(text)?.text ?? text).trimEnd();
  return body === "" ? line : `${body}\n\n${line}`;
}

/** The family a planner's line names for each vendor's models. */
const FAMILY_BY_VENDOR: Readonly<Record<string, string>> = { Anthropic: "Claude", OpenAI: "Codex", Google: "Gemini" };

/** A reseller's prefix on a model's name: a path such as `anthropic/`, or Bedrock's `us.anthropic.`. */
const RESELLER_PREFIX = /^(?:.*\/|(?:[a-z-]{1,12}\.)?anthropic\.)/i;

/** The family of an agent's model, else `hostFamily` when no model is named or its name tells no vendor. */
export function agentFamilyOf<Host extends string | null>(model: string | null | undefined, hostFamily: Host): string | Host {
  const { vendor } = vendorAndFamilyOf(model?.replace(RESELLER_PREFIX, "") ?? null);
  return FAMILY_BY_VENDOR[vendor] ?? hostFamily;
}

/**
 * The short family name for a model on a local server: the part after the last `/` and before `:`,
 * each character `FAMILY` does not take turned into `-`, cut to its length with no trailing `-`,
 * or `Local` when nothing valid is left. Never maps to a hosted vendor's family.
 */
export function localAgentFamilyOf(model: string | null | undefined): string {
  if (model == null) return LOCAL_FAMILY;
  const afterSlash = model.slice(model.lastIndexOf("/") + 1);
  const colon = afterSlash.indexOf(":");
  const base = (colon === -1 ? afterSlash : afterSlash.slice(0, colon)).trim();
  const cleaned = base.replace(/[^A-Za-z0-9-]/g, "-").slice(0, FAMILY_MAX).replace(/-+$/, "");
  return FAMILY.test(cleaned) ? cleaned : LOCAL_FAMILY;
}

/** The two lines a planner session posts with: the Human's, and its own naming the family of `model`. */
export function attributionLines(model: string | undefined, hostFamily: string, local = false): { human: string; planner: string } {
  const family = local ? localAgentFamilyOf(model) : agentFamilyOf(model, hostFamily);
  return {
    human: writeAttribution("", { decidedBy: "human", family: null }),
    planner: writeAttribution("", { decidedBy: "planner", family }),
  };
}

/** The two columns a row keeps of whose decision it carries; both NULL when nothing says it. */
export type AttributionColumns = { decided_by: DecidedBy | null; agent_family: string | null };

export const attributionColumns = (read: Attribution | null): AttributionColumns => ({ decided_by: read?.decidedBy ?? null, agent_family: read?.family ?? null });

/** What a row's two columns say; null when they are empty. */
export function attributionOf({ decided_by, agent_family }: Record<string, unknown>): Attribution | null {
  return decided_by === "human" || decided_by === "planner" ? { decidedBy: decided_by, family: typeof agent_family === "string" ? agent_family : null } : null;
}

/** The author as a reader is told it: `human`, or `planner (Claude)`. */
export const authorName = ({ decidedBy, family }: Attribution): string => (family === null ? decidedBy : `${decidedBy} (${family})`);
