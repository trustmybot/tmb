// The shapes of keys and tokens, told by a vendor's prefix (trustmybot/tmb#1059). Text that tmb sends or
// prints is cleaned of anything that may be a key: a word lost too many costs little, a key left in costs
// an account. A setting's value or name is refused only where it can be nothing but a key, since one refused by
// mistake in config.toml stops every read of the settings. The two differ in `sk-` alone, which names hold too.
// Every shape reads a text of any length in linear time: a shape that can fail far from its start may start
// only once per run of characters.

/** What a key's place says once it is taken out. */
export const REMOVED = "<removed>";

// After an escape such as \n, as a refusal writes a quoted value: its last letter or digit is no part of the word.
const ESCAPED = String.raw`(?<=\\(?:[bfnrt]|u[0-9a-f]{4}))`;
const WORD = String.raw`(?:(?<![A-Za-z0-9])|${ESCAPED})`;
const PART = "[A-Za-z0-9_-]";

/** Every shape, with the forms of `sk-` given. Text is cleaned in this order, and a shape that ran sooner could cut a longer key in two. */
const shapes = (...sk: readonly string[]): readonly string[] => [
  String.raw`-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)`,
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

// Not sk-llama-3-8b-instruct, sk-kimi-k2-instruct or mask-sk-base-uncased: a vendor's word follows, or one long run with no hyphen that no hyphen precedes.
const IN_NAME = shapes(
  String.raw`${WORD}sk-(?:ant|proj|svcacct|admin|or-v\d+)-${PART}{16,}`,
  String.raw`(?:(?<!${PART})|${ESCAPED})sk-(?:(?:None|kimi|cp)-)?[A-Za-z0-9_]{20,}`,
).map((shape) => new RegExp(shape));

/** `text` with whatever may be a key in it replaced by REMOVED. */
export function withoutKeys(text: string): string {
  return IN_TEXT.reduce((out, shape) => out.replace(shape, REMOVED), text);
}

/** Whether `name`, a value or a name given in a setting, holds what can only be a key. */
export function hasKeyShape(name: string): boolean {
  return IN_NAME.some((shape) => shape.test(name));
}
