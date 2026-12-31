// How a request's id is kept in `model_requests`. The id is in the table and again in its index, so its length decides most of a row's
// size. Anthropic's message ids, `msg_` and 24 digits and letters, are kept as the 18 bytes of the number they write in base 62, which
// takes about 20 bytes less a row; every other id is kept as its text, which SQLite never takes for equal to bytes.
const PREFIX = "msg_";
const DIGITS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const LENGTH = 24;
const BYTES = 18;
const PACKABLE = new RegExp(`^${PREFIX}[0-9A-Za-z]{${LENGTH}}$`);
const BASE = BigInt(DIGITS.length);

/** Eight digits make a number that is still exact, so an id takes three steps with a BigInt and not one per digit: a long session has 20,000. */
const CHUNK = 8;
const CHUNK_BASE = BASE ** BigInt(CHUNK);
const VALUES = new Map([...DIGITS].map((digit, value) => [digit.charCodeAt(0), value]));

/** The value that `request_id` holds for an id. Packed ids sort as their texts do, so a newer one is added at the table's end. */
export function packedRequestId(id: string): string | Uint8Array {
  if (!PACKABLE.test(id)) return id;
  let number = 0n;
  for (let start = PREFIX.length; start < id.length; start += CHUNK) {
    let chunk = 0;
    for (let i = start; i < start + CHUNK; i++) chunk = chunk * DIGITS.length + VALUES.get(id.charCodeAt(i))!;
    number = number * CHUNK_BASE + BigInt(chunk);
  }
  const bytes = new Uint8Array(BYTES);
  const view = new DataView(bytes.buffer);
  view.setBigUint64(BYTES - 8, BigInt.asUintN(64, number));
  view.setBigUint64(BYTES - 16, BigInt.asUintN(64, number >> 64n));
  view.setUint16(0, Number(number >> 128n));
  return bytes;
}

/** The id that `request_id` holds. */
export function requestIdOf(held: string | Uint8Array): string {
  if (typeof held === "string") return held;
  let number = BigInt(`0x${Buffer.from(held).toString("hex")}`);
  let digits = "";
  for (let i = 0; i < LENGTH; i++) {
    digits = DIGITS[Number(number % BASE)]! + digits;
    number /= BASE;
  }
  return PREFIX + digits;
}
