// Numbers compared at the precision they are written to: .71 against .7134 agrees at two decimal
// places, .68 against .71 does not. Rounding is half away from zero.
import type { NumberFormat } from "./inline.ts";

const SIGNIFICANT_DIGITS = 12;

/** The value with the binary floating-point noise of arithmetic taken off, such as .73 - .71 giving .020000000000000018. */
export function withoutFloatNoise(value: number): number {
  return Number(value.toPrecision(SIGNIFICANT_DIGITS));
}

/** The value rounded half away from zero to `decimals` places, as a whole number of those places. */
export function roundedAt(value: number, decimals: number): number {
  const scaled = withoutFloatNoise(Math.abs(value) * 10 ** decimals);
  return Math.sign(value) * Math.floor(scaled + 0.5);
}

/** The decimal places a number is written to: .71 and 71.00% both have two. */
export function writtenDecimals(text: string): number {
  const fraction = /\.(\d+)/.exec(text);
  return fraction ? fraction[1]!.length : 0;
}

/** The value a data value is written as in a number of this format: a percentage is the value times 100. */
export function inWrittenUnits(value: number, format: NumberFormat): number {
  return format === "percentage" ? withoutFloatNoise(value * 100) : value;
}

/** Whether a written number states the data value at the precision it is written to. */
export function agreesAtWrittenPrecision(written: { text: string; value: number; format: NumberFormat }, value: number): boolean {
  const decimals = writtenDecimals(written.text);
  return roundedAt(inWrittenUnits(value, written.format), decimals) === roundedAt(written.value, decimals);
}
