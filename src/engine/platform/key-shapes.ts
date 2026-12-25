// The shapes of keys and tokens, told by a vendor's prefix (trustmybot/tmb#1059). Text that tmb sends or
// prints is cleaned of anything that may be a key: a word lost too many costs little, a key left in costs
// an account. A setting's value or name is refused only where it can be nothing but a key, since one refused by
// mistake in config.toml stops every read of the settings. The two differ in `sk-`, which names hold too: a text keeps only a name of plain words or of a commit's hash. A private
// key's header alone is no key to either: a check that scans for private keys holds one, and so may a commit's subject.
// Every shape reads a text of any length in linear time: a shape that can fail far from its start may start
// only once per run of characters.

/** What a key's place says once it is taken out. */
export const REMOVED = "<removed>";

// After an escape such as \n, as a refusal writes a quoted value: its last letter or digit is no part of the word.
const ESCAPED = String.raw`(?<=\\(?:[bfnrt]|u[0-9a-f]{4}))`;
const WORD = String.raw`(?:(?<![A-Za-z0-9])|${ESCAPED})`;
const PART = "[A-Za-z0-9_-]";

const PRIVATE_HEADER = "-----BEGIN [A-Z ]*PRIVATE KEY-----";
/** What parts the lines of a private key: white space, or a line end written as an escape. */
const LINE_END = String.raw`(?:\s|\\+[nr])`;

/** The same in a text, where each line may be quoted with `> `. */
const TEXT_LINE_END = String.raw`(?:\s|\\+[nr]|>)`;

/** The two lines an encrypted private key has between its header and the key. */
const encryption = (lineEnd: string): string => String.raw`Proc-Type: 4,ENCRYPTED${lineEnd}+DEK-Info: [A-Za-z0-9,-]+${lineEnd}+`;
const PRIVATE_END = "-----END [A-Z ]*PRIVATE KEY-----";
const KEY_PART = "[A-Za-z0-9+/=]";
/** After a piece of a key: the end of its line, or a mark such as a quote. A commit's hash or a word has more text after it. */
const ENDS_LINE = String.raw`(?!${KEY_PART})(?![ \t]+\S)`;

/** A key's first line, which may be cut off anywhere. It holds a capital, and a digit unless it is long: a commit's hash, a word or a path does not, and so a hash after the header stays. */
const FIRST_LINE = String.raw`(?=${KEY_PART}*[A-Z])(?=${KEY_PART}*[0-9]|${KEY_PART}{20})${KEY_PART}{8,}`;
/** A first line too short for that, told by how every unencrypted key starts: `M` and a capital, or `b3`. */
const SHORT_FIRST_LINE = String.raw`(?:M(?:[A-Z]${KEY_PART}*)?|b(?:3${KEY_PART}*)?)${ENDS_LINE}`;
/** A key's last piece: with a capital or a `=`; else alone on its line after a whole line of the key, or, in a key on one line, with a digit or a sign. */
const LAST_PIECE = String.raw`(?:(?=${KEY_PART}*[A-Z=])${KEY_PART}{1,19}(?!${KEY_PART})|(?<=${KEY_PART}{40}${TEXT_LINE_END}+)${KEY_PART}{1,19}${ENDS_LINE}|(?<=${KEY_PART}{40} )(?=${KEY_PART}*[0-9+/])${KEY_PART}{1,19}(?!${KEY_PART}))`;

/** A commit's whole hash, SHA-1 or SHA-256. No key known has this form after `sk-`; one of 32 such characters is a key's. */
const HASH = "[0-9a-f]{40}(?:[0-9a-f]{24})?";
/** What `sk-` starts in a text when it is a name: a commit's hash, or words and small numbers. */
const NAME_WORD = "(?:[a-z]{1,15}|[0-9]{1,2})";
const SK_NAME = new RegExp(`^sk-(?!(?:ant|proj|svcacct|admin|or)-)(?:${HASH}|${NAME_WORD}(?:[-_]${NAME_WORD})+)$`);

/** Every shape but a private key's, with the forms of `sk-` given. Text is cleaned in this order, and a shape that ran sooner could cut a longer key in two. */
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

const IN_TEXT = [
  // The header and the key right after it, which may be cut off anywhere.
  String.raw`${PRIVATE_HEADER}${TEXT_LINE_END}*(?:(?:${encryption(TEXT_LINE_END)})?${FIRST_LINE}|${encryption(TEXT_LINE_END)}${KEY_PART}+${ENDS_LINE}|${SHORT_FIRST_LINE})(?:${TEXT_LINE_END}+${KEY_PART}{20,})*(?:${TEXT_LINE_END}+${LAST_PIECE})?(?:${TEXT_LINE_END}*${PRIVATE_END})?`,
  ...shapes(String.raw`${WORD}sk-${PART}{16,}`),
].map((shape) => new RegExp(shape, "g"));

// Not sk-llama-3-8b-instruct, sk-kimi-k2-instruct or mask-sk-base-uncased: a vendor's word follows, or one long run with no hyphen that no hyphen precedes.
// With no vendor's word, the run holds a digit and is as long as the shortest key of that form, 32 characters: sk-add_retry_to_uploader is a branch, and so is sk- and a commit's hash.
const KEYS_IN_NAME = shapes(
  String.raw`${WORD}sk-(?:ant|proj|svcacct|admin|or-v\d+)-${PART}{16,}`,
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

/** `text` with every shape of a key replaced by REMOVED. A name that starts with `sk-` stays. */
const withoutShapes = (text: string): string => IN_TEXT.reduce((out, shape) => out.replace(shape, (found) => (SK_NAME.test(found) ? found : REMOVED)), text);

/** Where an address's authority ends, besides a slash and white space: at its query or fragment, or at a quote or an escape of the text around it. */
const AUTHORITY_END = /["<>?#]|\\["nr\\]/;
const HOST_AND_PORT = /^(?:\[[^\]]*\]|[^:]*)(?::[0-9]{0,5})?$/;

/** Whether an ssh login is a token: it has a key's shape, or a run as long as a login may be at most. */
const isTokenLogin = (login: string): boolean => /[A-Za-z0-9_-]{32}/.test(login) || withoutShapes(login) !== login;

/** One address from its `://` to the last `@` before a slash, without the credentials in it. */
function withoutUser(found: string, ssh: string | undefined, beforeAt: string): string {
  const run = `${beforeAt}@`;
  const end = run.search(AUTHORITY_END);
  const authority = end === -1 ? run : run.slice(0, end);
  const at = authority.lastIndexOf("@");
  if (at === -1 && HOST_AND_PORT.test(authority)) return found;
  // With no `@` and no host, as in `name:pass?word@host`, the mark is part of a password typed as it is.
  const credentials = at === -1 ? beforeAt : authority.slice(0, at);
  const login = ssh === undefined ? "" : credentials.split(":")[0]!;
  return `${ssh ?? ""}://${login === "" || isTokenLogin(login) ? "" : `${login}@`}${run.slice(credentials.length + 1)}`;
}

const FIELD_PART = String.raw`[\w.~%[\]-]`;
/** What a field of a query is named when its value is a credential. */
const SECRET_FIELD = String.raw`(?:(?:token|secret|passw(?:or)?d|passphrase|credentials?|signature|(?:api|access|private)[-_.]?key)${FIELD_PART}*|(?<!${FIELD_PART})(?:key|sig|pass|pwd|auth|authorization|jwt|user|username|login))`;
// A quote ends the value unless more of it follows, since an address is often printed in quotes.
const CREDENTIAL = String.raw`${FIELD_PART}+=(?<=${SECRET_FIELD}=)(?:[^\s&#"'<>\\]|'(?=[A-Za-z0-9]))+`;
const CREDENTIALS_IN_QUERY = new RegExp(String.raw`(?<=\S)([?&#])${CREDENTIAL}(?:&${CREDENTIAL})*(&)?`, "gi");
/** A login of 16 characters or more in the short form of an ssh address, `login@host:path`. */
const SHORT_FORM_LOGIN = new RegExp(String.raw`(?<![A-Za-z0-9_/@.:-])(${PART}{16,})@(?=[A-Za-z0-9.-]+:)`, "g");

const withoutAddressCredentials = (text: string): string =>
  text
    .replace(/(ssh)?:\/\/([^\s/]+)@/gi, withoutUser)
    .replace(SHORT_FORM_LOGIN, (found, login: string) => (isTokenLogin(login) ? "" : found))
    .replace(CREDENTIALS_IN_QUERY, (_, mark: string, next: string | undefined) => (next === undefined ? "" : mark));

/**
 * `text` with the credentials taken out of every address in it: `https://name:token@host/x?token=y` becomes
 * `https://host/x`. A name alone goes too, as it can be a token, but over ssh, where it is the login unless it
 * looks like a token. What can only be a key goes wherever it stands.
 */
export function withoutCredentials(text: string): string {
  return IN_ADDRESS.reduce((out, shape) => out.replace(shape, REMOVED), withoutAddressCredentials(text));
}

/** `text` with whatever may be a key in it replaced by REMOVED, and with no credentials in an address. */
export function withoutKeys(text: string): string {
  // Not withoutCredentials: its shapes could cut a private key, or a longer one, in two.
  return withoutShapes(withoutAddressCredentials(text).replace(WHOLE_PRIVATE_KEY, (found, between: string) => (holdsKeyLine(between) ? REMOVED : found)));
}

/** Whether `name`, a value or a name given in a setting, holds what can only be a key. */
export function hasKeyShape(name: string): boolean {
  return IN_NAME.some((shape) => shape.test(name));
}
