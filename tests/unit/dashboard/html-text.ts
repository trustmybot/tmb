// Text helpers the dashboard's tests share: an element's text from rendered markup, a literal for a
// regular expression, and a page's inline script.

/** `html` with every tag replaced by `separator`, repeated until no tag is left. */
export function textOf(html: string, separator = ""): string {
  let previous: string;
  let text = html;
  do {
    previous = text;
    text = text.replace(/<[^>]+>/g, separator);
  } while (text !== previous);
  return text;
}

/** `text` with every regular-expression metacharacter escaped, so it matches only itself. */
export const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The body of the first `<script>` in `page` that has no attributes. */
export function inlineScript(page: string): string {
  const script = /<script\s*>([\s\S]*?)<\/script\b[^>]*>/i.exec(page)?.[1];
  if (script === undefined) throw new Error("the page has no inline <script> block");
  return script;
}
