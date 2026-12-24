// Whether a post on the remote mentions the project's account (trustmybot/tmb#952): one of the
// `account` setting's logins after an at sign, read as GitHub reads a mention. Only that account
// counts: a team such as `@org/team` is no mention of it. The text is only ever searched, never
// followed: what it asks for is data.

/** A fence that opens or closes a code block: up to three spaces, then three or more backticks or tildes. */
const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
/** An inline code span: a run of backticks, closed by the next run of the same length. */
const CODE_SPAN = /(?<!`)(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)/g;
/** A name after an at sign; GitHub's logins are letters, digits and hyphens, so the name ends where they do. */
const AT_NAME = /@([a-z0-9][a-z0-9-]*)/gi;
/** What may follow a mentioned login: the text's end, full stops that end a sentence, or a character no name or domain goes on with. */
const AFTER_LOGIN = /^(?:$|\.+(?:$|[^a-z0-9_])|[^a-z0-9_./])/i;
const WORD_CHARACTER = /\w/;

/** The text outside fenced code blocks and inline code spans. A fence left open runs to the end, and a span never crosses a blank line. */
function withoutCode(text: string): string {
  const paragraphs: string[][] = [[]];
  let fence: { mark: string; length: number } | null = null;
  for (const line of text.split(/\r?\n/)) {
    const found = FENCE.exec(line);
    const [run, rest] = [found?.[1] ?? "", found?.[2] ?? ""];
    if (fence !== null) {
      if (run[0] === fence.mark && run.length >= fence.length && rest.trim() === "") fence = null;
      continue;
    }
    // A backtick fence's info string holds no backtick: such a line is a code span.
    if (found !== null && !(run[0] === "`" && rest.includes("`"))) {
      fence = { mark: run[0]!, length: run.length };
      paragraphs.push([]);
    } else if (line.trim() === "") paragraphs.push([]);
    else paragraphs.at(-1)!.push(line);
  }
  return paragraphs.map((lines) => lines.join("\n").replace(CODE_SPAN, " ")).join("\n\n");
}

/**
 * Whether `text` mentions one of `logins`, whatever the case: the login after an at sign that no
 * letter, digit or underscore comes before, and not inside a longer name, so `@bob-smith`,
 * `a@bob.com` and the team `@bob/team` do not mention `bob`. Text in a fenced code block or an inline
 * code span is skipped. With no login, nothing is a mention.
 */
export function mentionsAccount(text: string, logins: ReadonlySet<string> | null): boolean {
  if (logins === null || logins.size === 0 || !text.includes("@")) return false;
  const wanted = new Set([...logins].map((login) => login.toLowerCase()));
  const prose = withoutCode(text);
  for (const found of prose.matchAll(AT_NAME)) {
    if (!wanted.has(found[1]!.toLowerCase())) continue;
    const before = prose[found.index - 1];
    if (before !== undefined && WORD_CHARACTER.test(before)) continue;
    if (AFTER_LOGIN.test(prose.slice(found.index + found[0].length))) return true;
  }
  return false;
}

/** Whether a post mentions the project's account: its text does, and the account did not write it. */
export function isMention(post: { body: string; author: string | null }, logins: ReadonlySet<string> | null): boolean {
  if (!mentionsAccount(post.body, logins)) return false;
  const author = post.author?.toLowerCase();
  return author === undefined || ![...(logins ?? [])].some((login) => login.toLowerCase() === author);
}
