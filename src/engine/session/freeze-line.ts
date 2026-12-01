// The session start's one line while the project is frozen (trustmybot/tmb#64): the planner learns
// at once that starts, closes and pull requests are refused, and that only the Human lifts it.
import { runningName } from "../platform/index.ts";
import type { Actor, Store } from "../record/index.ts";
import { oneLineText } from "./project-map.ts";

function who(actor: Actor): string {
  if (actor.kind === "human") return "the Human";
  return actor.kind === "tmb" ? `tmb (${actor.source})` : `${actor.role} on ${actor.host}`;
}

/** The line naming the freeze in force, or "" when the project is not frozen. */
export function frozenLine(store: Store): string {
  const freeze = store.activeFreeze();
  if (freeze === null) return "";
  return (
    `The project is frozen: ${who(freeze.createdBy)} froze it at ${freeze.createdAt}, because: ${oneLineText(freeze.reason)}. ` +
    `Starting a task, closing one and opening a pull request are refused until the Human lifts the freeze with \`${runningName()} unfreeze\`.`
  );
}
