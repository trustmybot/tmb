// The Theme menu's read and write: the project's Theme settings in force, and the Human's change of
// one, written through the engine's own setting write. It writes the `dashboard` setting and no other.
// The page itself is served with the settings in force, so that its first paint shows them.
import { type Actor, readSettings, type Store, themeOf, writeSetting } from "../../engine/index.ts";
import { HttpError, type Json } from "../http/index.ts";
import { inEnginesWords } from "./setting-refusal.ts";

export const themeInForce = (store: Store) => inEnginesWords(() => themeOf(readSettings(store)));

/** `html` with `values` in its `tmb-theme` data block: JSON whose every `<` is escaped, so that no value can end the block or open a tag. */
export const withThemeValues = (html: string, values: Readonly<Record<string, string>>): string =>
  new HTMLRewriter()
    .on("script#tmb-theme", { element: (block) => void block.setInnerContent(JSON.stringify(values).replaceAll("<", "\\u003c"), { html: true }) })
    .transform(html);

/** The page with the project's Theme settings in force; as it is when they cannot be read, which the page then learns from its own read of them. */
export function themedPage(store: Store, html: string): string {
  let values: ReturnType<typeof themeInForce>;
  try {
    values = themeInForce(store);
  } catch {
    return html;
  }
  return withThemeValues(html, values);
}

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
