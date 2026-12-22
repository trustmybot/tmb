// The view every graph tool reads through: the answer type, the input fields the tools share,
// and the area filter. withView brings the graph forward first and answers in one transaction.
import { type Actor as GraphActor, areaFilter, type AreaFilters, recordMiss, symbolAreaFilter, TESTS_AREA, UnknownAreaError, UNTRUSTED_NOTE } from "../../graph/index.ts";
import { type Freshness, type GraphView, openView, readFault, type ViewTarget } from "../../workspace/index.ts";
import type { Actor, Store } from "../../record/index.ts";
import { type OperationContext } from "./common.ts";
import { HandlerError } from "../errors.ts";
import { type FieldSchema, NOT_BLANK, RECORD_ID } from "../input.ts";

/**
 * The actor as the code graph names who wrote a row: tmb itself is the graph's program. The graph
 * stores it as opaque JSON in its actor columns and never reads it back.
 */
export function graphActor(actor: Actor): GraphActor {
  return actor.kind === "tmb" ? { kind: "program", source: actor.source, ...(actor.remote === undefined ? {} : { remote: actor.remote }) } : actor;
}

/** Every graph answer says what it was answered from and that its text is data. */
export type GraphAnswer<T> = T & { freshness: Freshness; untrusted: string };

export const TASK_ID: FieldSchema = {
  type: "string",
  description: "The code as this task sees it.",
  pattern: RECORD_ID,
};

export const FEATURE: FieldSchema = {
  type: "string",
  description: "A feature branch's tip; not with task_id.",
  pattern: NOT_BLANK,
};

export const REPO: FieldSchema = {
  type: "string",
  description: "The repo, in a workspace.",
  pattern: NOT_BLANK,
};

export const AREA: FieldSchema = {
  type: "string",
  description: "Only this area and those nested in it.",
  pattern: NOT_BLANK,
};

export const SKIP_AREAS: FieldSchema = {
  type: "array",
  description: `Leave out these areas, such as ["${TESTS_AREA}"].`,
  items: { type: "string", pattern: NOT_BLANK },
};

/**
 * The filters the area fields ask for, or null: a file by its file's areas, a function or a class
 * by its own. An area the graph does not have is refused with the names it has.
 */
export function filterFor(view: GraphView, area: string | undefined, skip: string[] | undefined): AreaFilters | null {
  try {
    const path = areaFilter(view.db, view.layer, { area, skip });
    const symbol = symbolAreaFilter(view.db, view.layer, { area, skip });
    return path === null || symbol === null ? null : { path, symbol };
  } catch (error) {
    if (error instanceof UnknownAreaError) throw new HandlerError("not_found", error.message);
    throw error;
  }
}


export type Miss = (lookup: string, query: string, detail?: string) => void;

/**
 * Answers one read from a graph brought forward first. The read runs in one transaction, so
 * every statement of an answer sees the same build even while another process brings the
 * graph forward; misses it notes are recorded after it. Pass `writes` when the read writes.
 */
export async function withView<T>(
  store: Store,
  actor: Actor,
  context: OperationContext,
  target: ViewTarget,
  read: (view: GraphView, miss: Miss) => T,
  writes = false,
): Promise<GraphAnswer<T>> {
  return withViewAsync(store, actor, context, target, async (view, miss) => {
    // A write takes the lock up front: a read transaction that later writes fails when another process committed in between.
    const transaction = view.db.transaction(() => read(view, miss));
    return writes ? transaction.immediate() : transaction.deferred();
  });
}

/**
 * withView for a read that takes its own transaction, such as code-graph's GraphSession.call, which
 * answers each call in one: the graph is brought forward, read, its misses recorded, then closed.
 */
export async function withViewAsync<T>(store: Store, actor: Actor, context: OperationContext, target: ViewTarget, read: (view: GraphView, miss: Miss) => Promise<T>): Promise<GraphAnswer<T>> {
  const view = await openView(context.projectDir, store, target);
  try {
    const misses: Parameters<Miss>[] = [];
    const answer = await read(view, (...miss) => misses.push(miss));
    for (const [lookup, query, detail] of misses) recordMiss(view.db, graphActor(actor), lookup, query, detail);
    // Freshness goes first: its warning is to be met before the results.
    return { freshness: view.freshness, ...answer, untrusted: UNTRUSTED_NOTE };
  } catch (error) {
    // Damage past what opening the graph read shows only when a lookup reaches it.
    throw readFault(context.projectDir, view.repo.name, error) ?? error;
  } finally {
    view.db.close();
  }
}
