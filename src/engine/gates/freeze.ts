// The freeze's refusals (trustmybot/tmb#64): while the Human has frozen the project, no worker or
// reviewer starts, and no task starts, closes or opens a pull request, nor does a feature branch's.
// Every refusal says the same thing, built here, so the gate and the tools never drift apart.
import { HandlerError, runningName } from "../platform/index.ts";
import type { Actor, Store } from "../record/index.ts";

export type ActiveFreeze = NonNullable<ReturnType<Store["activeFreeze"]>>;

function who(actor: Actor): string {
  if (actor.kind === "human") return "the Human";
  return actor.kind === "tmb" ? `tmb (${actor.source})` : `${actor.role} on ${actor.host}`;
}

/** Why `doing` is refused while `freeze` is in force: who froze the project, when and why, and how it is lifted. */
export function frozenRefusal(freeze: ActiveFreeze, doing: string): string {
  const reason = freeze.reason.replace(/\s+/g, " ").trim();
  return (
    `the project is frozen, so ${doing} is refused and nothing was done: ${who(freeze.createdBy)} froze it at ${freeze.createdAt} (${freeze.id}), because: ${reason}. ` +
    `Only the Human lifts the freeze, with \`${runningName()} unfreeze\`; then try again.`
  );
}

/** Throws a refusal naming the freeze when the project is frozen; `doing` names what was asked, as "task_start". */
export function requireNotFrozen(store: Store, doing: string): void {
  const freeze = store.activeFreeze();
  if (freeze !== null) throw new HandlerError("refused", frozenRefusal(freeze, doing));
}
