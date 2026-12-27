// The shapes of keys and tokens, told by a vendor's prefix (trustmybot/tmb#1059). Text that tmb sends or
// prints is cleaned of anything that may be a key: a word lost too many costs little, a key left in costs
// an account. A setting's value or name is refused only where it can be nothing but a key, since one refused by
// mistake in config.toml stops every read of the settings. The two differ in `sk-`, which names hold too: a text keeps only a name of plain words or of a commit's hash. A private
// key's header alone is no key to either: a check that scans for private keys holds one, and so may a commit's subject.
// Every shape reads a text of any length in linear time: a shape that can fail far from its start may start
// only once per run of characters.

/** What a key's place says once it is taken out. */
export const REMOVED = "<removed>";

/** What one shape found in a text as it came, and what stands in its place: nothing for a part of an address. */
type Span = { start: number; end: number; shown: "" | typeof REMOVED };

/**
 * `text` without the union of `spans`. Every shape reads the text as it came, so none can spoil it for another. Spans
 * that touch or overlap are one; it shows as the first does where that one covers the rest.
 */
function without(text: string, spans: Span[]): string {
  spans.sort((a, b) => a.start - b.start || b.end - a.end);
  let out = "";
  let done = 0;
  for (let index = 0; index < spans.length; ) {
    let { start, end, shown } = spans[index]!;
    for (index += 1; index < spans.length && spans[index]!.start <= end; index += 1) {
      const next = spans[index]!;
      if (next.end <= end) continue;
      end = next.end;
      shown ||= next.shown;
    }
    out += text.slice(done, start) + shown;
    done = end;
  }
  return out + text.slice(done);
}

// After an escape such as \n, as a refusal writes a quoted value: its last letter or digit is no part of the word.
const ESCAPED = String.raw`(?<=\\(?:[bfnrt]|u[0-9a-f]{4}))`;
const WORD = String.raw`(?:(?<![A-Za-z0-9])|${ESCAPED})`;
const PART = "[A-Za-z0-9_-]";

const PRIVATE_HEADER = "-----BEGIN [A-Z ]*PRIVATE KEY-----";
/** What parts the lines of a private key: white space, or a line end written as an escape. */
const LINE_END = String.raw`(?:\s|\\+[nr])`;

/** The two lines an encrypted private key has between its header and the key. */
const encryption = (lineEnd: string): string => String.raw`Proc-Type: 4,ENCRYPTED${lineEnd}+DEK-Info: [A-Za-z0-9,-]+${lineEnd}+`;
const PRIVATE_END = "-----END [A-Z ]*PRIVATE KEY-----";
const KEY_PART = "[A-Za-z0-9+/=]";

/** A commit's whole hash, SHA-1 or SHA-256. No key known has this form after `sk-`; one of 32 such characters is a key's. */
const HASH = "[0-9a-f]{40}(?:[0-9a-f]{24})?";
/** What `sk-` starts in a text when it is a name: a commit's hash, or words and small numbers. */
const NAME_WORD = "(?:[a-z]{1,15}|[0-9]{1,2})";
const SK_NAME = new RegExp(`^sk-(?!(?:ant|proj|svcacct|admin|or|None|kimi|cp)-)(?:${HASH}|${NAME_WORD}(?:[-_]${NAME_WORD})+)$`);

/** Every shape but a private key's, with the forms of `sk-` given. */
const shapes = (...sk: readonly string[]): readonly string[] => [
  String.raw`${WORD}gh[pousr]_[A-Za-z0-9]{20,}`,
  String.raw`${WORD}github_pat_[A-Za-z0-9_]{20,}`,
  String.raw`${WORD}glpat-${PART}{20,}`,
  ...sk,
  String.raw`${WORD}xox[abeprs]-[A-Za-z0-9-]{10,}`,
  String.raw`${WORD}A(?:KIA|SIA)[0-9A-Z]{16}\b`,
  String.raw`${WORD}AIza${PART}{30,}`,
  // A JSON Web Token, with what its first part holds before it. Tried once per part and only where two parts follow: from every `eyJ` it would read the rest of the text again.
  String.raw`(?<!${PART})(?=${PART}+\.${PART}{8,}\.${PART}{8})${PART}*?${WORD}eyJ${PART}{8,}\.${PART}+\.${PART}+`,
  String.raw`${WORD}gsk_[A-Za-z0-9]{20,}`,
  String.raw`${WORD}xai-[A-Za-z0-9]{20,}`,
  String.raw`${WORD}hf_[A-Za-z0-9]{30,}`,
];

const IN_TEXT = shapes(String.raw`${WORD}sk-${PART}{16,}`).map((shape) => new RegExp(shape, "g"));

const VENDOR_START = String.raw`${WORD}sk-(?:ant|proj|svcacct|admin|or-v\d+)-`;
/** Further on in the same word, a part between hyphens or underscores that no name has: a key's. */
const KEY_PART_AHEAD = `(?=${PART}*?(?<![A-Za-z0-9])(?!${NAME_WORD}(?![A-Za-z0-9])))`;
// Not sk-admin-dashboard-redesign: a vendor's word, then plain words alone, is a name. One part of 16 characters is no plain word.
// The part is searched for: a pattern that repeats over the plain words keeps each step to go back to, and on a long name the engine gives up and finds nothing.
// Only the first such start in a word is tried: where a name follows it, no later one starts a key, and trying each would read the rest again.
const VENDOR_KEY = `${VENDOR_START}(?<!${VENDOR_START}${PART}*?${VENDOR_START})${KEY_PART_AHEAD}${PART}{16,}`;

// Not sk-llama-3-8b-instruct, sk-kimi-k2-instruct or mask-sk-base-uncased: a vendor's word follows, or one long run with no hyphen that no hyphen precedes.
// With no vendor's word, the run holds a digit and is as long as the shortest key of that form, 32 characters: sk-add_retry_to_uploader is a branch, and so is sk- and a commit's hash.
const KEYS_IN_NAME = shapes(
  VENDOR_KEY,
  String.raw`(?:(?<!${PART})|${ESCAPED})sk-(?!${HASH}(?!${PART}))(?:(?:None|kimi|cp)-[A-Za-z0-9_]{20,}|(?=[A-Za-z_]*[0-9])[A-Za-z0-9_]{32,})`,
);
const IN_NAME = [
  // The key itself follows its header, after the two lines an encrypted one has: the header alone is what a check scans for.
  String.raw`${PRIVATE_HEADER}${LINE_END}*(?:${encryption(LINE_END)})?${KEY_PART}{20,}`,
  ...KEYS_IN_NAME,
].map((shape) => new RegExp(shape));
/** In an address, where a repo's name may start with `sk-` too: what can only be a key, with the rest of its word. */
const IN_ADDRESS = KEYS_IN_NAME.map((shape) => new RegExp(`${shape}${PART}*`, "g"));

/** From a private key's header to its end line, with no other header between: whatever parts its lines, such as a quote's `> `. */
const WHOLE_PRIVATE_KEY = new RegExp(String.raw`${PRIVATE_HEADER}((?:(?!-----BEGIN )[\s\S])*?)${PRIVATE_END}`, "g");
const LONG_KEY_PARTS = new RegExp(`${KEY_PART}{20,}`, "g");

const holdsKeyLine = (text: string): boolean => (text.match(LONG_KEY_PARTS) ?? []).some((part) => /[A-Z]/.test(part));

// What the scan below reads, each from where the last one ended. In a text a line of a key may be quoted with `> `.
const TEXT_LINE_END = String.raw`(?:\s|\\+[nr]|>)`;
const HEADERS = new RegExp(PRIVATE_HEADER, "g");
const LINE_ENDS = new RegExp(`${TEXT_LINE_END}*`, "y");
const ENCRYPTION = new RegExp(encryption(TEXT_LINE_END), "y");
const KEY_RUN = new RegExp(`${KEY_PART}*`, "y");
const END_LINE = new RegExp(PRIVATE_END, "y");
/** After a piece of a key: the end of its line, or a mark such as a quote. A commit's hash or a word has more text after it, and an address's scheme a colon. */
const LINE_DONE = /(?!:)(?![ \t]+\S)/y;
/**
 * Whether a run ends in the start of a vendor's key, with no boundary before it, and the rest of that key. The run's
 * last word is cut out first: a pattern for a start and the word's end would read the word again from every start.
 */
const endsInVendorStart = (run: string): boolean => /AIza|eyJ/.test(run.split(/[+/=]/).at(-1)!) || /.(?:gh[pousr]|github|glpat|sk|xox[abeprs]|gsk|xai|hf)$/.test(run);
const REST_OF_WORD = /(?:(?!-----)[_.-]+[A-Za-z0-9]+)*/y;

/** Where `shape`, a sticky one, or the first match of a global one, ends when it is read from `at`; `at` itself when it is not there. */
function endOf(shape: RegExp, text: string, at: number): number {
  shape.lastIndex = at;
  return shape.test(text) ? shape.lastIndex : at;
}

function isAt(shape: RegExp, text: string, at: number): boolean {
  shape.lastIndex = at;
  return shape.test(text);
}

/**
 * Whether `run`, after a header, is a key's first line, which may be cut off anywhere. It holds a capital, and a digit
 * unless it is long: a commit's hash, a word or a path does not. A shorter one is told by how every unencrypted key
 * starts, `M` and a capital, or `b3`; after the lines of an encrypted key any run is one.
 */
const isFirstLine = (run: string, encrypted: boolean, alone: boolean): boolean =>
  (run.length >= 8 && /[A-Z]/.test(run) && (run.length >= 20 || /[0-9]/.test(run))) || (alone && run !== "" && (encrypted || /^(?:M(?:$|[A-Z])|b(?:$|3))/.test(run)));

/**
 * Where the key right after a header ends, which may be cut off anywhere: `start`, the header's end, when none follows.
 * One pass, since a pattern that looks back over the line ends reads them again at each step.
 */
function endOfPrivateKey(text: string, start: number): number {
  // A vendor's key right after a run, with nothing between, goes with it.
  const endOfRun = (run: string, at: number): number => (endsInVendorStart(run) ? endOf(REST_OF_WORD, text, at) : at);
  const afterEnds = endOf(LINE_ENDS, text, start);
  const first = endOf(ENCRYPTION, text, afterEnds);
  const firstEnd = endOf(KEY_RUN, text, first);
  const firstRun = text.slice(first, firstEnd);
  let end = endOfRun(firstRun, firstEnd);
  if (!isFirstLine(firstRun, first > afterEnds, end > firstEnd || isAt(LINE_DONE, text, firstEnd))) return start;
  let length = firstRun.length;
  for (;;) {
    const at = endOf(LINE_ENDS, text, end);
    const next = endOf(KEY_RUN, text, at);
    const run = text.slice(at, next);
    const runEnd = endOfRun(run, next);
    if (at > end && run.length >= 20) {
      length = run.length;
      end = runEnd;
      continue;
    }
    // The last piece: with a capital or a `=`; else, after a whole line, alone on its own or, in a key on one line, with a digit or a sign.
    const isPiece = at > end && run !== "" && (/[A-Z=]/.test(run) || (length >= 40 && (isAt(LINE_DONE, text, next) || (text.slice(end, at) === " " && /[0-9+/]/.test(run)))));
    if (isPiece) end = runEnd;
    const beforeEndLine = isPiece ? endOf(LINE_ENDS, text, end) : at;
    const endLine = endOf(END_LINE, text, beforeEndLine);
    return endLine > beforeEndLine ? endLine : end;
  }
}

/** The private keys in `text`, whole or cut off. A header with no key after it is none. */
function privateKeysIn(text: string): Span[] {
  const spans: Span[] = [];
  for (const { index: start, 0: found, 1: between } of text.matchAll(WHOLE_PRIVATE_KEY)) if (holdsKeyLine(between!)) spans.push({ start, end: start + found.length, shown: REMOVED });
  for (const { index: start, 0: header } of text.matchAll(HEADERS)) {
    const end = endOfPrivateKey(text, start + header.length);
    if (end > start + header.length) spans.push({ start, end, shown: REMOVED });
  }
  return spans;
}

/** What the vendors' `shapes` find in `text`. A name that starts with `sk-` is none. */
const vendorKeysIn = (text: string, shapes: readonly RegExp[]): Span[] =>
  shapes.flatMap((shape) => [...text.matchAll(shape)].filter(([found]) => !SK_NAME.test(found)).map(({ index: start, 0: found }): Span => ({ start, end: start + found.length, shown: REMOVED })));

/** Where an address's authority may end, besides a slash and white space: at its query or fragment, or at a quote or a bracket of the text around it. */
const AUTHORITY_END = /["<>?#]/;
const HOST_LABEL = String.raw`[\p{L}\p{N}_%-]{1,63}`;
const HOST_AND_PORT = new RegExp(String.raw`^(?:\[[0-9A-Fa-f:.%]+\]|${HOST_LABEL}(?:\.${HOST_LABEL})*\.?)(?::([0-9]{1,5}))?$`, "u");

function isHost(text: string): boolean {
  const found = HOST_AND_PORT.exec(text);
  return found !== null && Number(found[1] ?? 0) <= 65_535;
}

/** Whether an ssh login is a token: it has a key's shape, or a run as long as a login may be at most. */
const isTokenLogin = (login: string): boolean => /[A-Za-z0-9_-]{32}/.test(login) || vendorKeysIn(login, IN_TEXT).length > 0;

/**
 * The credentials in one address, whose `://` ends at `from`, up to the last `@` before a slash, `beforeAt` being what stands before it; null for none. Where the text before a mark
 * that may end the authority can be a host, with or without a port, it is one; everything else before the last `@` is
 * credentials and goes. So these stay, as they cannot be told from an address with a host: `login:123?rest@host`,
 * `login?rest@host`, and a password with an `@` and then such a mark after text that can be a host.
 */
function credentialsOf(ssh: boolean, from: number, beforeAt: string): Span | null {
  const mark = beforeAt.search(AUTHORITY_END);
  const authority = mark === -1 ? "" : beforeAt.slice(0, mark);
  const at = authority.lastIndexOf("@");
  // A quote in a text that is quoted itself has backslashes before it.
  const before = authority.slice(at + 1);
  const host = isHost(beforeAt[mark] === '"' ? before.replace(/(?<!\\)\\+$/, "") : before);
  if (host && at === -1) return null;
  const credentials = host ? authority.slice(0, at) : beforeAt;
  const login = ssh ? credentials.split(":")[0]! : "";
  const end = from + credentials.length;
  return login === "" || isTokenLogin(login) ? { start: from, end: end + 1, shown: "" } : { start: from + login.length, end, shown: "" };
}

const FIELD_PART = String.raw`[\w.~%[\]-]`;
/** What a field of a query is named when its value is a credential. */
const SECRET_FIELD = String.raw`(?:(?:token|secret|passw(?:or)?d|passphrase|credentials?|signature|(?:api|access|private)[-_.]?key)${FIELD_PART}*|(?<!${FIELD_PART})(?:key|sig|pass|pwd|auth|authorization|jwt|user|username|login))`;
const FIELD = String.raw`${FIELD_PART}+=(?<=${SECRET_FIELD}=)`;
const FIRST_FIELD = new RegExp(String.raw`(?<=\S)[?&#]${FIELD}`, "gi");
const NEXT_FIELD = new RegExp(`&${FIELD}`, "iy");
// A quote ends the value unless more of it follows, since an address is often printed in quotes. A private key's header stays whole.
// The end is searched for: a pattern that repeats over the value keeps each step to go back to, and on a long text the engine gives up and finds nothing.
const VALUE_END = /(?=[\s&#"<>\\]|'(?![A-Za-z0-9])|-----BEGIN |$)/gi;
/** A login of 16 characters or more in the short form of an ssh address, `login@host:path`. */
const SHORT_FORM_LOGIN = new RegExp(String.raw`(?<![A-Za-z0-9_/@.:-])(${PART}{16,})@(?=[A-Za-z0-9.-]+:)`, "g");

/** The credentials in the addresses of `text`. */
function credentialsIn(text: string): Span[] {
  const users = [...text.matchAll(/(ssh)?:\/\/([^\s/]+)@/gi)].flatMap(({ index, 0: found, 1: ssh, 2: beforeAt }) => credentialsOf(ssh !== undefined, index + found.length - beforeAt!.length - 1, beforeAt!) ?? []);
  const logins = [...text.matchAll(SHORT_FORM_LOGIN)].filter(([, login]) => isTokenLogin(login!)).map(({ index: start, 0: found }): Span => ({ start, end: start + found.length, shown: "" }));
  const fields: Span[] = [];
  let user = 0;
  FIRST_FIELD.lastIndex = 0;
  for (let first = FIRST_FIELD.exec(text); first !== null; first = FIRST_FIELD.exec(text)) {
    const start = first.index;
    while (user < users.length && users[user]!.end <= start) user += 1;
    // A password may hold what looks like a field, whose value would then take the host: the query is read on after it, and that value not at all, as it may be the rest of the text.
    if (user < users.length && users[user]!.start <= start) {
      FIRST_FIELD.lastIndex = users[user]!.end;
      continue;
    }
    let end = start;
    for (let value = FIRST_FIELD.lastIndex; ; ) {
      const valueEnd = endOf(VALUE_END, text, value);
      if (valueEnd === value) break;
      end = valueEnd;
      value = endOf(NEXT_FIELD, text, end);
      if (value === end) break;
    }
    if (end === start) continue;
    const more = text[end] === "&";
    fields.push({ start: more ? start + 1 : start, end: more ? end + 1 : end, shown: "" });
    FIRST_FIELD.lastIndex = more ? end + 1 : end;
  }
  return [...users, ...logins, ...fields];
}

/**
 * `text` with the credentials taken out of every address in it: `https://name:token@host/x?token=y` becomes
 * `https://host/x`. A name alone goes too, as it can be a token, but over ssh, where it is the login unless it
 * looks like a token. What can only be a key goes wherever it stands.
 */
export function withoutCredentials(text: string): string {
  return without(text, [...privateKeysIn(text), ...credentialsIn(text), ...vendorKeysIn(text, IN_ADDRESS)]);
}

/** `text` with whatever may be a key in it replaced by REMOVED, and with no credentials in an address. */
export function withoutKeys(text: string): string {
  return without(text, [...privateKeysIn(text), ...credentialsIn(text), ...vendorKeysIn(text, IN_TEXT)]);
}

/** Whether `name`, a value or a name given in a setting, holds what can only be a key. */
export function hasKeyShape(name: string): boolean {
  return IN_NAME.some((shape) => shape.test(name));
}
