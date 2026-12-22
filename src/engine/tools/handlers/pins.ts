// The Human's pins on the dashboard's lists: one operation pins a row and one unpins it, acting as
// the Human, beside the issue operations the dashboard calls. They are no agent tool, so they are
// not in the operation table.
import { type Actor, isPinKind, isPinList, type Pin, type PinKind, type PinList, pinRow, type Store, unpinRow, ValueError } from "../../record/index.ts";
import { HandlerError } from "../errors.ts";

/** The repo a row belongs to as tools name it, null for none or the project folder, undefined when the record holds no such row. */
export type PinnedRowRepo = (kind: PinKind, id: string) => string | null | undefined;

export type PinChange = { list: PinList; changed: boolean; pins: Pin[] };

function targetOf(list: unknown, input: { kind?: unknown; id?: unknown }, repoOf: PinnedRowRepo) {
  if (!isPinList(list)) throw new HandlerError("not_found", `no list ${JSON.stringify(list)} to pin rows on`);
  if (!isPinKind(list, input.kind)) throw new HandlerError("invalid_input", `send kind, one of the kinds of row ${list} lists, got ${JSON.stringify(input.kind)}`);
  if (typeof input.id !== "string" || input.id === "") throw new HandlerError("invalid_input", "send id, the pinned row's id");
  const repo = repoOf(input.kind, input.id);
  if (repo === undefined) throw new HandlerError("not_found", `no ${input.kind} ${input.id} in the record`);
  return { list, kind: input.kind, id: input.id, repo };
}

function asRefusal<T>(change: () => T): T {
  try {
    return change();
  } catch (error) {
    if (error instanceof ValueError) throw new HandlerError("refused", error.message);
    throw error;
  }
}

/** Pins a row of `list`: refused past the cap, a no-op when it is pinned already. */
export function pinListRow(store: Store, actor: Actor, list: unknown, input: { kind?: unknown; id?: unknown }, repoOf: PinnedRowRepo): PinChange {
  const target = targetOf(list, input, repoOf);
  return { list: target.list, ...asRefusal(() => pinRow(store, actor, target, (pin) => repoOf(pin.kind, pin.id) !== undefined)) };
}

/** Unpins a row of `list`: a no-op when it is not pinned. */
export function unpinListRow(store: Store, actor: Actor, list: unknown, input: { kind?: unknown; id?: unknown }, repoOf: PinnedRowRepo): PinChange {
  const target = targetOf(list, input, repoOf);
  return { list: target.list, ...asRefusal(() => unpinRow(store, actor, target)) };
}
