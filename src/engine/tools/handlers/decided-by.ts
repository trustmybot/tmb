// Whose decision an issue's body, a note or a decision recorded in tmb carries: its text ends with one
// of the two attribution lines, as a post on the remote does (docs/architecture/ISSUES.md, "Whose
// decision a post carries"). With no line, what the Human typed is the Human's, and what an agent wrote is the planner's own.
import { type Actor, agentFamilyOf, type Attribution, LOCAL_PROVIDER, localAgentFamilyOf, readAttribution, type Store } from "../../record/index.ts";
import type { LocalSession } from "../../team/index.ts";
import { HandlerError } from "../errors.ts";
import type { LocalRoleStart } from "./common.ts";

/** An entry's text without its line, and whose decision it is; `signed` says a line named it. Null for tmb's own writing. */
export type Entry = { text: string; attribution: Attribution | null; signed: boolean };

/** What the tool server knows of the host and any local model serving the call. */
export type EntryContext = { readonly hostFamily?: string; readonly localSession?: LocalSession; readonly localRoleStart?: LocalRoleStart };

/** Said with the decision `id` an agent recorded with no line. */
export const unsignedDecision = (id: string): string =>
  `It has no attribution line, so it is stored as the planner's own, not the user's. If the user agreed it, record it again ending with their line, and name this one, ${id}, as the one it replaces.`;

/** Said with an issue whose body was the user's until an agent changed it with no line. */
export const UNSIGNED_BODY =
  "The new body has no attribution line, so it is stored as the planner's own, no longer the user's. If the user agreed the text, send the same body again ending with their line.";

/** Reads an entry as `actor` wrote it; `what` names it for the refusal of one that is nothing but its line. */
export function readEntry(store: Store, actor: Actor, what: string, written: string, context: EntryContext = {}): Entry {
  const read = readAttribution(written);
  if (read !== null) {
    if (read.text.trim() === "") throw new HandlerError("invalid_input", `the ${what} holds only its attribution line; write its text above the line. Nothing was written.`);
    const { text, ...attribution } = read;
    return { text, attribution, signed: true };
  }
  return { text: written, attribution: writerOf(store, actor, context), signed: false };
}

function writerOf(store: Store, actor: Actor, { hostFamily, localSession, localRoleStart }: EntryContext): Attribution | null {
  if (actor.kind === "tmb") return null;
  if (actor.kind === "human") return { decidedBy: "human", family: null };
  const { model, local } = agentModelOf(store, actor, localSession, localRoleStart);
  return { decidedBy: "planner", family: local ? localAgentFamilyOf(model) : agentFamilyOf(model, hostFamily ?? null) };
}

/** The model an agent runs on and whether a local server serves it: its run's, its local start's or local session's, else its session's last model. */
function agentModelOf(
  store: Store,
  { role, session }: Extract<Actor, { kind: "agent" }>,
  localSession?: LocalSession,
  localRoleStart?: LocalRoleStart,
): { model: string | null; local: boolean } {
  const held = session === undefined ? null : store.sessions.getFacts(session);
  const claimed = session === undefined ? null : store.claimedRun(session);
  const open = session === undefined ? null : store.openSessionRun(role, session);
  const run = claimed ?? (open === null ? null : store.getRun(open));
  const startClaimed = localRoleStart === undefined ? null : store.runOfStart(localRoleStart.id);
  const ownStartModel =
    localRoleStart !== undefined && (session === undefined || (startClaimed === null ? claimed === null : startClaimed.id === claimed?.id))
      ? localRoleStart.model
      : null;
  const runModel = run?.model ?? run?.requestedModel ?? null;
  // Summed only when nothing else names the model, as it takes time that grows with the session's requests.
  const sessionModel = (): string | null => {
    const used = held === null ? null : store.modelRequests.usageOf({ of: "session", id: held.id });
    return used?.toSorted((a, b) => (a.lastUsedAt ?? "").localeCompare(b.lastUsedAt ?? "")).at(-1)?.model ?? null;
  };
  const local =
    localSession !== undefined ||
    ownStartModel !== null ||
    (run?.provider ?? held?.provider) === LOCAL_PROVIDER;
  const model = runModel ?? ownStartModel ?? localSession?.model ?? sessionModel();
  return { model, local };
}
