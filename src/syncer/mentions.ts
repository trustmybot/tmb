// Whether a post on the remote mentions the project's account (trustmybot/tmb#952): one of the
// `account` setting's logins after an at sign, read as GitHub reads a mention. Only that account
// counts: a team such as `@org/team` is no mention of it, but one the account is in is found apart
// (trustmybot/tmb#1042). The text is only ever searched, never followed: what it asks for is data.
import { CODE_FENCE } from "../engine/index.ts";

/** An inline code span: a run of backticks, closed by the next run of the same length. */
const CODE_SPAN = /(?<!`)(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)/g;
/** A name after an at sign; GitHub's logins are letters, digits and hyphens, so the name ends where they do. */
const AT_NAME = /@([a-z0-9][a-z0-9-]*)/gi;
/** A team after an at sign, by its organization and its slug; a slug may also hold underscores. */
const AT_TEAM = /@([a-z0-9][a-z0-9-]*)\/([a-z0-9_][a-z0-9_-]*)/gi;
/** What may follow a mentioned login or team: the text's end, full stops that end a sentence, or a character no name or domain goes on with. */
const AFTER_LOGIN = /^(?:$|\.+(?:$|[^a-z0-9_])|[^a-z0-9_./])/i;
const WORD_CHARACTER = /\w/;

/** The text outside fenced code blocks and inline code spans. A fence left open runs to the end, and a span never crosses a blank line. */
function withoutCode(text: string): string {
  const paragraphs: string[][] = [[]];
  let fence: { mark: string; length: number } | null = null;
  for (const line of text.split(/\r?\n/)) {
    const found = CODE_FENCE.exec(line);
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
  return namesIn(text, AT_NAME).some(([, login]) => wanted.has(login!.toLowerCase()));
}

/** Each match of `name`, a pattern that starts at the at sign, that is a mention: outside code, after no word character and not inside a longer name. */
function namesIn(text: string, name: RegExp): RegExpExecArray[] {
  const prose = withoutCode(text);
  return [...prose.matchAll(name)].filter((found) => {
    const before = prose[found.index - 1];
    return (before === undefined || !WORD_CHARACTER.test(before)) && AFTER_LOGIN.test(prose.slice(found.index + found[0].length));
  });
}

/** Whether a post mentions the project's account: its text does, and the account did not write it. */
export function isMention(post: Post, logins: ReadonlySet<string> | null): boolean {
  return mentionsAccount(post.body, logins) && !isByAccount(post, logins);
}

/**
 * The teams of `teams`, slugs in lower case, that a post on a remote of `owner` mentions as `@owner/slug`, each once,
 * read by the rules of a login's mention; none when the account wrote the post. A team of that slug under another
 * organization is another team.
 */
export function teamsMentioned(post: Post, owner: string, teams: ReadonlySet<string>, logins: ReadonlySet<string> | null): string[] {
  if (teams.size === 0 || !post.body.includes("@") || isByAccount(post, logins)) return [];
  const slugs = namesIn(post.body, AT_TEAM).flatMap(([, organization, slug]) => (organization!.toLowerCase() === owner.toLowerCase() ? [slug!.toLowerCase()] : []));
  return [...new Set(slugs)].filter((slug) => teams.has(slug));
}

type Post = { body: string; author: string | null };

/** Whether one of the logins, in any letter case, is the author; an author not known is none of them. */
export function isByAccount(post: Pick<Post, "author">, logins: ReadonlySet<string> | null): boolean {
  const author = post.author?.toLowerCase();
  return author !== undefined && [...(logins ?? [])].some((login) => login.toLowerCase() === author);
}
