import { parse, postprocess, preprocess } from "micromark";

/** Rewrite whole Markdown destinations and code spans separately from the surrounding role instructions. */
export function rewriteRoleLinks(
  text: string,
  prose: (value: string) => string,
  destination: (value: string) => string,
  code: (value: string) => string,
): string {
  const events = postprocess(parse().document().write(preprocess()(text, undefined, true)));
  const bom = text.startsWith("\uFEFF") ? 1 : 0;
  let offset = 0;
  let codeStart: number | undefined;
  const parts: string[] = [];
  for (const [event, token] of events) {
    if (event !== "enter") continue;
    const start = token.start.offset + bom;
    const end = token.end.offset + bom;
    if (token.type === "definitionDestinationString" || token.type === "resourceDestinationString") {
      parts.push(prose(text.slice(offset, start)), destination(text.slice(start, end)));
      offset = end;
    } else if (token.type === "codeTextSequence") {
      if (codeStart === undefined) {
        codeStart = end;
      } else {
        parts.push(prose(text.slice(offset, codeStart)), code(text.slice(codeStart, start)));
        offset = start;
        codeStart = undefined;
      }
    }
  }
  parts.push(prose(text.slice(offset)));
  return parts.join("");
}
