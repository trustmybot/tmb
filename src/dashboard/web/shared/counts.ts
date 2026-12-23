// How the pages write a count: short, with the exact count for its tooltip.
const UNITS = [
  { size: 1e9, suffix: 'B' },
  { size: 1e6, suffix: 'M' },
  { size: 1e3, suffix: 'k' },
] as const;

const shortNumber = (value: number) => (value < 10 ? String(Math.round(value * 10) / 10) : String(Math.round(value)));

/** A count in short form: 340, 1.2k, 340k, 1.2M; the exact count is for the tooltip and the table. */
export function shortCount(value: number): string {
  const sign = value < 0 ? '-' : '';
  const n = Math.abs(value);
  const unitIndex = UNITS.findIndex((unit) => n >= unit.size);
  if (unitIndex === -1) {
    const whole = Math.round(n);
    return whole >= 1000 ? `${sign}1k` : `${sign}${whole}`;
  }
  const unit = UNITS[unitIndex]!;
  const scaled = shortNumber(n / unit.size);
  const bigger = UNITS[unitIndex - 1];
  if (bigger && Number(scaled) >= 1000) return `${sign}1${bigger.suffix}`;
  return `${sign}${scaled}${unit.suffix}`;
}

/** A count with every digit, grouped: 1,234,567. */
export const exactCount = (value: number) => value.toLocaleString('en-US');
