const MARKDOWN_PUNCTUATION = /[!-/:-@[-\x60{-~]/u;

function destinationEnd(text: string, start: number, angle: boolean): number | undefined {
  let depth = 0;
  for (let at = start; at < text.length; at++) {
    const character = text[at]!;
    if (character === "\\" && MARKDOWN_PUNCTUATION.test(text[at + 1] ?? "")) {
      at++;
    } else if (angle) {
      if (character === ">") return at;
      if (character === "<" || character === "\r" || character === "\n") return undefined;
    } else if (character === "(") {
      depth++;
    } else if (character === ")") {
      if (depth === 0) return at;
      depth--;
    } else if (/[\t\n\r ]/u.test(character)) {
      return depth === 0 ? at : undefined;
    }
  }
  return !angle && depth === 0 ? text.length : undefined;
}

function nextBackticks(text: string): Map<number, number> {
  const next = new Map<number, number>();
  const latest = new Map<number, number>();
  for (const match of [...text.matchAll(/\x60+/gu)].reverse()) {
    const length = match[0].length;
    const end = latest.get(length);
    if (end !== undefined) next.set(match.index!, end);
    latest.set(length, match.index!);
  }
  return next;
}

/** Rewrite whole Markdown destinations and code spans separately from the surrounding role instructions. */
export function rewriteRoleLinks(
  text: string,
  prose: (value: string) => string,
  destination: (value: string) => string,
  code: (value: string) => string,
): string {
  const backticks = nextBackticks(text);
  const tokens = /^ {0,3}\[(?:\\[^\r\n]|[^\[\]\\\r\n])+\]:|\\[!-/:-@[-\x60{-~]|\x60+|\[|\]/gmu;
  const whitespace = /[ \t]*(?:\r?\n[ \t]*)?/yu;
  const inlineEnd = /(?:[ \t\r\n]+(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\((?:\\.|[^()\\])*\)))?[ \t\r\n]*\)/yu;
  let brackets = 0;
  let offset = 0;
  const parts: string[] = [];
  for (let token = tokens.exec(text); token !== null; token = tokens.exec(text)) {
    const { index } = token;
    const value = token[0];
    if (value === "[") {
      brackets++;
    } else if (value.startsWith("\x60")) {
      const end = backticks.get(index);
      if (end === undefined) continue;
      parts.push(prose(text.slice(offset, tokens.lastIndex)), code(text.slice(tokens.lastIndex, end)));
      offset = end;
      tokens.lastIndex = end + value.length;
    } else if (value === "]" || value.endsWith("]:")) {
      const inline = value === "]";
      if (inline) {
        if (brackets === 0) continue;
        brackets--;
        if (text[index + 1] !== "(") continue;
      }
      whitespace.lastIndex = inline ? index + 2 : tokens.lastIndex;
      whitespace.exec(text);
      const angle = text[whitespace.lastIndex] === "<";
      const start = angle ? whitespace.lastIndex + 1 : whitespace.lastIndex;
      const end = destinationEnd(text, start, angle);
      if (end === undefined || end === start) continue;
      const after = angle ? end + 1 : end;
      inlineEnd.lastIndex = after;
      if (inline ? inlineEnd.exec(text) === null : after < text.length && !/[\t\n\r ]/u.test(text[after]!)) continue;
      parts.push(prose(text.slice(offset, start)), destination(text.slice(start, end)));
      offset = end;
      tokens.lastIndex = after;
    }
  }
  parts.push(prose(text.slice(offset)));
  return parts.join("");
}
