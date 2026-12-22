// The Theme menu's read and write: the project's Theme settings in force, and the Human's change of
// one, written through the engine's own setting write. It writes the `dashboard` setting and no other.
import { type Actor, readSettings, type Store, themeOf, writeSetting } from "../../engine/index.ts";
import { HttpError, type Json } from "../http/index.ts";
import { inEnginesWords } from "./setting-refusal.ts";

export const themeInForce = (store: Store) => inEnginesWords(() => themeOf(readSettings(store)));

/** Sets the one Theme setting `body.key` names to `body.value`, keeping the others, and answers those in force. */
export function saveTheme(store: Store, actor: Actor, body: Json) {
  const { key, value, ...others } = body;
  if (typeof key !== "string" || value === undefined || Object.keys(others).length > 0) {
    throw new HttpError(400, "invalid_input", "send one Theme setting's name as key and its value as value, and nothing else");
  }
  return inEnginesWords(() =>
    store.transaction(() => {
      writeSetting(store, actor, "dashboard", { ...readSettings(store).dashboard, [key]: value });
      return themeOf(readSettings(store));
    }),
  );
}
