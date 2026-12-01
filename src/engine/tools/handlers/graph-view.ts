// The view every graph tool reads through: the answer type, the input fields the tools share,
// and the area filter. withView brings the graph forward first and answers in one transaction.
import { areaFilter, type PathFilter, recordMiss, TESTS_AREA, UnknownAreaError, UNTRUSTED_NOTE } from "../../graph/index.ts";
import { type Freshness, type GraphView, openView, type ViewTarget } from "../../workspace/index.ts";
import type { Actor, Store } from "../../record/index.ts";
import { type OperationContext } from "./common.ts";
import { HandlerError } from "../errors.ts";
import { type FieldSchema, NOT_BLANK, RECORD_ID } from "../input.ts";

/** Every graph answer says what it was answered from and that its text is data. */
export type GraphAnswer<T> = T & { freshness: Freshness; untrusted: string };

export const TASK_ID: FieldSchema = {
  type: "string",
  description: "Read the code as this task sees it.",
  pattern: RECORD_ID,
};

export const FEATURE: FieldSchema = {
  type: "string",
  description: "Read this feature branch's tip; not with task_id.",
  pattern: NOT_BLANK,
};

export const REPO: FieldSchema = {
  type: "string",
  description: "The repo, in a workspace of several.",
  pattern: NOT_BLANK,
};

export const AREA: FieldSchema = {
  type: "string",
  description: "Only this area and the areas nested in it.",
  pattern: NOT_BLANK,
};

export const SKIP_AREAS: FieldSchema = {
  type: "array",
  description: `Leave out these areas, such as ["${TESTS_AREA}"].`,
  items: { type: "string", pattern: NOT_BLANK },
};

/** The filter the area fields ask for, or null; an area the graph does not have is refused with the names it has. */
export function filterFor(view: GraphView, area: string | undefined, skip: string[] | undefined): PathFilter | null {
  try {
    return areaFilter(view.db, view.layer, { area, skip });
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
  const view = await openView(context.projectDir, store, target);
  try {
    const misses: Parameters<Miss>[] = [];
    // A write takes the lock up front: a read transaction that later writes fails when another process committed in between.
    const transaction = view.db.transaction(() => read(view, (...miss) => misses.push(miss)));
    const answer = writes ? transaction.immediate() : transaction.deferred();
    for (const [lookup, query, detail] of misses) recordMiss(view.db, actor, lookup, query, detail);
    return { ...answer, freshness: view.freshness, untrusted: UNTRUSTED_NOTE };
  } finally {
    view.db.close();
  }
}
