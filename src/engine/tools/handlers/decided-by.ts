// Whose decision an issue's body, a note or a decision recorded in tmb carries: its text ends with one
// of the two attribution lines, as a post on the remote does (docs/architecture/ISSUES.md, "Whose
// decision a post carries"). With no line, what the Human typed is the Human's, and what an agent wrote is the planner's own.
import { type Actor, agentFamilyOf, type Attribution, readAttribution, type Store } from "../../record/index.ts";
import { HandlerError } from "../errors.ts";

/** An entry's text without its line, and whose decision it is; `signed` says a line named it. Null for tmb's own writing. */
export type Entry = { text: string; attribution: Attribution | null; signed: boolean };

/** Said with the decision `id` an agent recorded with no line. */
export const unsignedDecision = (id: string): string =>
  `It has no attribution line, so it is stored as the planner's own, not the Human's. If the Human agreed it, record it again ending with their line, and name this one, ${id}, as the one it replaces.`;

/** Said with an issue whose body was the Human's until an agent changed it with no line. */
export const UNSIGNED_BODY =
  "The new body has no attribution line, so it is stored as the planner's own, no longer the Human's. If the Human agreed the text, send the same body again ending with their line.";

/** Reads an entry as `actor` wrote it; `what` names it for the refusal of one that is nothing but its line. */
export function readEntry(store: Store, actor: Actor, what: string, written: string, hostFamily: string | undefined): Entry {
  const read = readAttribution(written);
  if (read !== null) {
    if (read.text.trim() === "") throw new HandlerError("invalid_input", `the ${what} holds only its attribution line; write its text above the line. Nothing was written.`);
    const { text, ...attribution } = read;
    return { text, attribution, signed: true };
  }
  return { text: written, attribution: writerOf(store, actor, hostFamily ?? null), signed: false };
}

function writerOf(store: Store, actor: Actor, hostFamily: string | null): Attribution | null {
  if (actor.kind === "tmb") return null;
  if (actor.kind === "human") return { decidedBy: "human", family: null };
  return { decidedBy: "planner", family: agentFamilyOf(modelOf(store, actor), hostFamily) };
}

/** The model an agent runs on: its run's, as it ran or was asked for, else the one its session used last; null when the record holds none. */
function modelOf(store: Store, { role, session }: Extract<Actor, { kind: "agent" }>): string | null {
  if (session === undefined) return null;
  const open = store.openSessionRun(role, session);
  const run = store.claimedRun(session) ?? (open === null ? null : store.getRun(open));
  const used = (store.getSession(session)?.cost ?? []).toSorted((a, b) => (a.lastUsedAt ?? "").localeCompare(b.lastUsedAt ?? ""));
  return run?.model ?? run?.requestedModel ?? used.at(-1)?.model ?? null;
}
