// The shapes of keys and tokens, told by a vendor's prefix (trustmybot/tmb#1059). Text that tmb sends or
// prints is cleaned of anything that may be a key: a word lost too many costs little, a key left in costs
// an account. A setting's value or name is refused only where it can be nothing but a key, since one refused by
// mistake in config.toml stops every read of the settings. The two differ in `sk-`, which names hold too. A private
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

/** The two lines an encrypted private key has between its header and the key. */
const ENCRYPTED = String.raw`(?:Proc-Type: 4,ENCRYPTED${LINE_END}+DEK-Info: [A-Za-z0-9,-]+${LINE_END}+)?`;
const PRIVATE_END = "-----END [A-Z ]*PRIVATE KEY-----";
const KEY_PART = "[A-Za-z0-9+/=]";

/** Every shape, with the forms of a private key and of `sk-` given. Text is cleaned in this order, and a shape that ran sooner could cut a longer key in two. */
const shapes = (privateKey: string, ...sk: readonly string[]): readonly string[] => [
  privateKey,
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

const IN_TEXT = shapes(
  // The header and the key right after it, which may be cut off anywhere. Its first line holds a capital, and a digit unless it is long: a commit's hash, a word or a path does not, and so a hash after the key stays.
  String.raw`${PRIVATE_HEADER}${LINE_END}*${ENCRYPTED}(?=${KEY_PART}*[A-Z])(?=${KEY_PART}*[0-9]|${KEY_PART}{20})${KEY_PART}{8,}(?:${LINE_END}+${KEY_PART}{20,})*(?:${LINE_END}+(?=${KEY_PART}*[A-Z=])${KEY_PART}{1,19}(?!${KEY_PART}))?(?:${LINE_END}*${PRIVATE_END})?`,
  String.raw`${WORD}sk-${PART}{16,}`,
).map((shape) => new RegExp(shape, "g"));

// Not sk-llama-3-8b-instruct, sk-kimi-k2-instruct or mask-sk-base-uncased: a vendor's word follows, or one long run with no hyphen that no hyphen precedes.
// With no vendor's word, the run holds a digit and is as long as the shortest key of that form, 32 characters: sk-add_retry_to_uploader is a branch.
const IN_NAME = shapes(
  // The key itself follows its header, after the two lines an encrypted one has: the header alone is what a check scans for.
  String.raw`${PRIVATE_HEADER}${LINE_END}*${ENCRYPTED}${KEY_PART}{20,}`,
  String.raw`${WORD}sk-(?:ant|proj|svcacct|admin|or-v\d+)-${PART}{16,}`,
  String.raw`(?:(?<!${PART})|${ESCAPED})sk-(?:(?:None|kimi|cp)-[A-Za-z0-9_]{20,}|(?=[A-Za-z_]*[0-9])[A-Za-z0-9_]{32,})`,
).map((shape) => new RegExp(shape));

/** From a private key's header to its end line, with no other header between: whatever parts its lines, such as a quote's `> `. */
const WHOLE_PRIVATE_KEY = new RegExp(String.raw`${PRIVATE_HEADER}((?:(?!-----BEGIN )[\s\S])*?)${PRIVATE_END}`, "g");
const LONG_KEY_PARTS = new RegExp(`${KEY_PART}{20,}`, "g");

const holdsKeyLine = (text: string): boolean => (text.match(LONG_KEY_PARTS) ?? []).some((part) => /[A-Z]/.test(part));

/** `text` with the credentials taken out of every address in it: `https://name:token@host/x` becomes `https://host/x`. A name alone goes too, as it can be a token, but over ssh, where it is the login. */
export function withoutCredentials(text: string): string {
  return text.replace(/(ssh)?:\/\/([^\s/]+)@/gi, (_, ssh: string | undefined, credentials: string) => (ssh === undefined ? "://" : `${ssh}://${credentials.split(":")[0]}@`));
}

/** `text` with whatever may be a key in it replaced by REMOVED, and with no credentials in an address. */
export function withoutKeys(text: string): string {
  const noPrivateKey = withoutCredentials(text).replace(WHOLE_PRIVATE_KEY, (found, between: string) => (holdsKeyLine(between) ? REMOVED : found));
  return IN_TEXT.reduce((out, shape) => out.replace(shape, REMOVED), noPrivateKey);
}

/** Whether `name`, a value or a name given in a setting, holds what can only be a key. */
export function hasKeyShape(name: string): boolean {
  return IN_NAME.some((shape) => shape.test(name));
}
