// The links from a decision or a note to what it concerns, and what they say of a decision today. A status is worked out from the live
// links each time it is read and never stored, and nothing is read out of a decision's text.
import type { Actor } from "./actor.ts";
import { attributionOf, type DecidedBy } from "./attribution.ts";
import { actorOf, type EventLog } from "./event-log.ts";
import { assertOneOf, DECISION_LINK_KINDS, type DecisionLinkKind, type DecisionLinkTarget, type DecisionStatus, NO_LATER_LINK, ValueError } from "./values.ts";

/**
 * A live link: `entryId` is the decision or the note it is on. A conflicts_with link reads the same from both ends. `readsAs` is there only
 * where the link may no longer do what its kind says, as its target became the user's after it was written.
 */
export type DecisionLink = { id: string; kind: DecisionLinkKind; readsAs?: "conflicts_with"; entryId: string; targetKind: DecisionLinkTarget; targetId: string; reason: string; createdBy: Actor; createdAt: string };
export type NewDecisionLink = { kind: DecisionLinkKind; targetId: string; reason: string };
/** One link that gives an entry a status, with the record at its other end. */
export type StatusLink = { status: DecisionStatus; otherId: string; link: DecisionLink };

/** What each kind of link may point at; `comment` is a decision or a note. */
const TARGETS: Readonly<Record<DecisionLinkKind, readonly DecisionLinkTarget[]>> = {
  replaces: ["comment"],
  narrows: ["comment"],
  conflicts_with: ["comment"],
  waits_on: ["issue"],
  applies_to: ["issue", "task", "pull_request"],
};
const TARGET_NAMES: Readonly<Record<DecisionLinkTarget, string>> = { comment: "a decision or a note", issue: "an issue", task: "a task", pull_request: "a pull request" };

type LinkRow = { id: string; comment_id: string; kind: DecisionLinkKind; target_kind: DecisionLinkTarget; target_id: string; reason: string; created_by: string; created_at: string; entry_by: DecidedBy | null; target_by: DecidedBy | null };
type EntryRow = { kind: string; decided_by: string | null; agent_family: string | null };
type HeldLink = { id: string; reason: string; removed_at: string | null };

/** Whether a link of this kind says that its target no longer applies as written. */
const changesTarget = (kind: DecisionLinkKind): boolean => kind === "replaces" || kind === "narrows";

/** Whether an entry by `by` may have a link of this kind to one by `targetBy`: only the user's replaces or narrows the user's. Null is no recorded author. */
const mayLink = (kind: DecisionLinkKind, by: DecidedBy | null, targetBy: DecidedBy | null): boolean => !changesTarget(kind) || targetBy !== "human" || by === "human";

const toLink = (row: LinkRow): DecisionLink => ({
  id: row.id,
  kind: row.kind,
  ...(mayLink(row.kind, row.entry_by, row.target_by) ? {} : { readsAs: "conflicts_with" }),
  entryId: row.comment_id,
  targetKind: row.target_kind,
  targetId: row.target_id,
  reason: row.reason,
  createdBy: actorOf(row.created_by),
  createdAt: row.created_at,
});

export class DecisionLinkRepository {
  constructor(private readonly log: EventLog) {}

  /** Links an entry. A live link stays and takes the reason, and one removed before is brought back with it. Throws ValueError for a link the rules refuse. */
  add(actor: Actor, entryId: string, { kind, targetId, reason }: NewDecisionLink): string {
    assertOneOf("a decision link's kind", DECISION_LINK_KINDS, kind);
    if (reason.trim() === "" || /[\r\n]/.test(reason)) throw new ValueError(`a link's reason is one line of text that is not blank, got ${JSON.stringify(reason)}`);
    return this.log.transaction(() => {
      const entry = this.requireEntry(entryId);
      if (entryId === targetId) throw new ValueError(`a decision cannot link to itself: ${entryId}`);
      const targetKind = this.targetKindOf(kind, targetId);
      if (targetKind === "comment") this.assertMayLink(entryId, entry, kind, targetId);
      if (kind === "replaces" && this.isReplacedBy(entryId, targetId)) {
        throw new ValueError(`${targetId} replaces ${entryId} already, itself or through others, so ${entryId} cannot replace it: two decisions never replace each other`);
      }
      // An id holds the time its record was made, which a later post of it does not move.
      if (kind === "replaces" && targetId > entryId) {
        throw new ValueError(`${targetId} was recorded after ${entryId}, so ${entryId} cannot replace it: only a later entry replaces an earlier one. When ${entryId} holds after all, record it again and link the new entry`);
      }
      const held = this.held(entryId, kind, targetId);
      if (held === null) return this.log.create(actor, "decision_link", { comment_id: entryId, kind, target_kind: targetKind, target_id: targetId, reason });
      const changes = { ...(held.removed_at === null ? {} : { removed_at: null }), ...(held.reason === reason ? {} : { reason }) };
      if (Object.keys(changes).length > 0) this.log.update(actor, "decision_link", held.id, changes);
      return held.id;
    });
  }

  /** Removes a live link; its row stays, with the time it was removed. Throws ValueError where there is none, and for one by which the user's entry changes another of theirs. */
  remove(actor: Actor, entryId: string, kind: DecisionLinkKind, targetId: string): void {
    assertOneOf("a decision link's kind", DECISION_LINK_KINDS, kind);
    this.log.transaction(() => {
      const entry = this.requireEntry(entryId);
      const held = this.held(entryId, kind, targetId);
      if (held === null || held.removed_at !== null) throw new ValueError(`${entryId} has no live ${kind} link to ${targetId}`);
      if (changesTarget(kind) && [entry, this.requireEntry(targetId)].every((each) => attributionOf(each)?.decidedBy === "human")) {
        throw new ValueError(`${entryId} and ${targetId} are both the user's, so the ${kind} link between them stays: removing it would change what the user's decisions say. Ask the user, record the user's answer as a new decision with their line and link that`);
      }
      this.log.update(actor, "decision_link", held.id, { removed_at: this.log.now() });
    });
  }

  /** The live links on or to any of these records, oldest first. */
  touching(ids: readonly string[]): DecisionLink[] {
    const rows = this.log.db
      .query(
        `SELECT l.id, l.comment_id, l.kind, l.target_kind, l.target_id, l.reason, l.created_by, l.created_at, entry.decided_by AS entry_by, target.decided_by AS target_by
           FROM decision_links l JOIN comments entry ON entry.id = l.comment_id LEFT JOIN comments target ON target.id = l.target_id
          WHERE l.removed_at IS NULL AND (l.comment_id IN (SELECT value FROM json_each(?1)) OR l.target_id IN (SELECT value FROM json_each(?1))) ORDER BY l.id`,
      )
      .all(JSON.stringify(ids)) as LinkRow[];
    return rows.map(toLink);
  }

  /**
   * As `touching`, each link with the kind it reads as, and without those that no longer count: those of a replaced entry, but for the ones
   * that say what it replaced, and a conflict with one.
   */
  counting(ids: readonly string[]): DecisionLink[] {
    const read = (ends: readonly string[]): DecisionLink[] => this.touching(ends).map(({ readsAs, ...link }) => (readsAs === undefined ? link : { ...link, kind: readsAs }));
    const links = read(ids);
    const ends = links.flatMap(({ entryId, targetId }) => [entryId, targetId]);
    const replaced = new Set(read(ends).flatMap(({ kind, targetId }) => (kind === "replaces" ? [targetId] : [])));
    return links.filter(({ kind, entryId, targetId }) => kind === "replaces" || !(replaced.has(entryId) || (kind === "conflicts_with" && replaced.has(targetId))));
  }

  /** Whether the record holds no author for the decision or the note. */
  lacksAuthor(entryId: string): boolean {
    return attributionOf(this.requireEntry(entryId)) === null;
  }

  private entry(id: string): EntryRow | null {
    return this.log.db.query("SELECT kind, decided_by, agent_family FROM comments WHERE id = ? AND kind IN ('decision', 'note')").get(id) as EntryRow | null;
  }

  private requireEntry(id: string): EntryRow {
    const entry = this.entry(id);
    if (entry === null) throw new ValueError(`no decision or note ${id} in the record: a link starts from one`);
    return entry;
  }

  /** What the record holds under the target's id; refused when it holds nothing, or what a link of this kind never points at. */
  private targetKindOf(kind: DecisionLinkKind, id: string): DecisionLinkTarget {
    const holds = (table: string): boolean => this.log.db.query(`SELECT 1 FROM ${table} WHERE id = ?`).get(id) !== null;
    const found: DecisionLinkTarget | null = this.entry(id) !== null ? "comment" : holds("issues") ? "issue" : holds("tasks") ? "task" : holds("pull_requests") ? "pull_request" : null;
    const wanted = `a ${kind} link points at ${TARGETS[kind].map((target) => TARGET_NAMES[target]).join(", or ")}`;
    if (found === null) throw new ValueError(holds("comments") ? `${id} is a comment, neither a decision nor a note, and ${wanted}` : `the record holds no target ${id}: ${wanted}`);
    if (!TARGETS[kind].includes(found)) throw new ValueError(`${id} is ${TARGET_NAMES[found]}, and ${wanted}`);
    return found;
  }

  /** Refuses an entry that is not the user's and would replace or narrow the user's. */
  private assertMayLink(entryId: string, entry: EntryRow, kind: DecisionLinkKind, targetId: string): void {
    const by = attributionOf(entry)?.decidedBy ?? null;
    if (mayLink(kind, by, attributionOf(this.requireEntry(targetId))?.decidedBy ?? null)) return;
    const [whose, next] =
      by === null
        ? ["has no recorded author", "When the user made that decision, record it again with the user's line and link the new entry"]
        : ["is the planner's", "Ask the user, and record their answer as a decision that ends with their attribution line"];
    throw new ValueError(`${entryId} ${whose} and ${targetId} is the user's, so it cannot be a ${kind} link: only the user changes a decision of theirs. ${next}`);
  }

  /** Whether a live chain of replaces links leads from `by` to `id`. */
  private isReplacedBy(id: string, by: string): boolean {
    return (
      this.log.db
        .query(
          `WITH RECURSIVE older(id) AS (
             SELECT ?1 UNION SELECT target_id FROM decision_links JOIN older ON comment_id = older.id WHERE kind = 'replaces' AND removed_at IS NULL
           ) SELECT 1 FROM older WHERE id = ?2`,
        )
        .get(by, id) !== null
    );
  }

  /** The row of the link, live or removed; one conflict is one row, from whichever end it is named. */
  private held(entryId: string, kind: DecisionLinkKind, targetId: string): HeldLink | null {
    return this.log.db
      .query("SELECT id, reason, removed_at FROM decision_links WHERE kind = ?1 AND ((comment_id = ?2 AND target_id = ?3) OR (?1 = 'conflicts_with' AND comment_id = ?3 AND target_id = ?2))")
      .get(kind, entryId, targetId) as HeldLink | null;
  }
}

/** What the counting links say of one entry, the status that matters most first; a replaced entry has only that. Empty when no later link is recorded. */
export function statusLinks(entryId: string, counting: readonly DecisionLink[], isOpen: (issueId: string) => boolean): StatusLink[] {
  const found = (status: DecisionStatus, isIt: (link: DecisionLink) => boolean): StatusLink[] =>
    counting.filter(isIt).map((link) => ({ status, otherId: link.entryId === entryId ? link.targetId : link.entryId, link }));
  const waits = (link: DecisionLink): boolean => link.kind === "waits_on" && link.entryId === entryId;
  const replaced = found("replaced", ({ kind, targetId }) => kind === "replaces" && targetId === entryId);
  if (replaced.length > 0) return replaced;
  return [
    ...found("in conflict", (link) => link.kind === "conflicts_with" && (link.entryId === entryId || link.targetId === entryId)),
    ...found("waiting", (link) => waits(link) && isOpen(link.targetId)),
    ...found("due another look", (link) => waits(link) && !isOpen(link.targetId)),
    ...found("narrowed", ({ kind, targetId }) => kind === "narrows" && targetId === entryId),
  ];
}

/** The one status of an entry with these status links. */
export const statusOf = ([first]: readonly StatusLink[]): DecisionStatus => first?.status ?? NO_LATER_LINK;
