/** Rounds away float noise from a product or a quotient of prices. */
export function round(n: number): number {
  return Number(n.toPrecision(12));
}

/** "$1,234.50" or "1234.5" as a number; anything else throws. */
export function parseDollars(cell: string, what: string): number {
  const m = /^\$?\s*(\d[\d,]*(?:\.\d+)?)$/.exec(cell.trim());
  if (!m) throw new Error(`${what}: cannot read a price from "${cell.trim()}"`);
  return Number(m[1]!.replace(/,/g, ""));
}

/** A decimal string per token ("0.0000025", "2.5e-6") as a number per million tokens, without float noise. */
export function perMillion(perToken: string, what: string): number {
  const m = /^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(perToken.trim());
  if (!m) throw new Error(`${what}: "${perToken}" is not a decimal number`);
  const digits = m[2]! + (m[3] ?? "");
  const point = m[2]!.length + Number(m[4] ?? 0) + 6;
  const text =
    point <= 0 ? `0.${"0".repeat(-point)}${digits}` : point >= digits.length ? digits + "0".repeat(point - digits.length) : `${digits.slice(0, point)}.${digits.slice(point)}`;
  return Number(`${m[1]}${text}`);
}

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

/** "January 12, 2027" as "2027-01-12". */
export function isoDate(text: string): string {
  const m = /^([A-Za-z]+) (\d{1,2}), (\d{4})$/.exec(text.trim());
  const month = m ? MONTHS.indexOf(m[1]!.toLowerCase()) : -1;
  if (!m || month < 0) throw new Error(`cannot read a date from "${text}"`);
  return `${m[3]}-${String(month + 1).padStart(2, "0")}-${m[2]!.padStart(2, "0")}`;
}
