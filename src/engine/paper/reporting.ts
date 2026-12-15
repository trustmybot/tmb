// What the reporting standard (APA 7, JARS-Quant) reads in a sentence: the inferential tests it
// reports, its p values, effect sizes and intervals. The patterns run on a sentence's text with its
// code spans, link targets, addresses and emphasis marks blanked, so offsets still match its text.
import { blank, proseOnly } from "./inline.ts";

const NOT_AFTER_WORD = "(?<![\\p{L}\\p{N}])";
const NUMBER = "[-−]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)";

/** A test statistic as written; `needsP` marks the names that report a test only beside a p value. */
export const TEST_STATISTICS: readonly { name: string; pattern: RegExp; needsP: boolean }[] = [
  { name: "χ²", pattern: new RegExp(`(?:χ²|χ2|χ\\^2)\\s*\\(\\s*\\d+[^)]*\\)\\s*=`, "gu"), needsP: false },
  { name: "t", pattern: new RegExp(`${NOT_AFTER_WORD}t\\s*\\(\\s*\\d+(?:\\.\\d+)?\\s*\\)\\s*=`, "gu"), needsP: false },
  { name: "F", pattern: new RegExp(`${NOT_AFTER_WORD}F\\s*\\(\\s*\\d+(?:\\.\\d+)?\\s*,\\s*\\d+(?:\\.\\d+)?\\s*\\)\\s*=`, "gu"), needsP: false },
  { name: "z", pattern: new RegExp(`${NOT_AFTER_WORD}z\\s*=\\s*${NUMBER}`, "gu"), needsP: false },
  { name: "exact p", pattern: /\bexact\s+p\b/giu, needsP: true },
  { name: "McNemar", pattern: /\bMcNemar\b/gu, needsP: true },
];

/** An effect size as written: its symbol or name and the value after it. */
export const EFFECT_SIZES: readonly { name: string; pattern: RegExp }[] = [
  { name: "Cohen's d", pattern: new RegExp(`${NOT_AFTER_WORD}d\\s*=\\s*${NUMBER}`, "gu") },
  { name: "Hedges' g", pattern: new RegExp(`${NOT_AFTER_WORD}g\\s*=\\s*${NUMBER}`, "gu") },
  { name: "Cohen's h", pattern: new RegExp(`${NOT_AFTER_WORD}h\\s*=\\s*${NUMBER}`, "gu") },
  { name: "r", pattern: new RegExp(`${NOT_AFTER_WORD}r\\s*=\\s*${NUMBER}`, "gu") },
  { name: "R²", pattern: new RegExp(`${NOT_AFTER_WORD}R(?:²|2)\\s*=\\s*${NUMBER}`, "gu") },
  { name: "η²", pattern: new RegExp(`η\\s?(?:p\\s?)?(?:²|2)?(?:\\s?p)?\\s*=\\s*${NUMBER}`, "gu") },
  { name: "ω²", pattern: new RegExp(`ω(?:²|2)?\\s*=\\s*${NUMBER}`, "gu") },
  { name: "Cramér's V", pattern: new RegExp(`${NOT_AFTER_WORD}V\\s*=\\s*${NUMBER}`, "gu") },
  { name: "φ", pattern: new RegExp(`φ\\s*=\\s*${NUMBER}`, "gu") },
  { name: "odds ratio", pattern: new RegExp(`(?:${NOT_AFTER_WORD}OR\\s*=\\s*${NUMBER}|\\bodds ratio\\b)`, "giu") },
  { name: "risk ratio", pattern: new RegExp(`(?:${NOT_AFTER_WORD}RR\\s*=\\s*${NUMBER}|\\brisk ratio\\b)`, "giu") },
  { name: "difference", pattern: new RegExp(`(?:Δ|\\bdifference)\\s*=\\s*${NUMBER}`, "gu") },
];

/** A confidence interval: "95% CI" or a bracketed pair of numbers such as [.12, .30]. */
export const INTERVALS: readonly RegExp[] = [/\b\d{1,2}(?:\.\d+)?%\s*CI\b/gu, new RegExp(`\\[\\s*${NUMBER}\\s*,\\s*${NUMBER}\\s*\\]`, "gu")];

const P_VALUE = new RegExp(`${NOT_AFTER_WORD}p\\s*([<=>≤≥])\\s*(0?)(\\.\\d+|1(?:\\.0+)?|0)(?!\\d|\\.\\d)`, "gu");
const EMPHASIS = /[*_]/g;

/** The smallest p value written as itself; below it APA writes p < .001. */
export const SMALLEST_EXACT_P = 0.001;

/** A sentence's text as the reporting standard reads it: code, link targets, addresses and emphasis blanked. */
export function statisticalText(text: string): string {
  return blank(proseOnly(text), EMPHASIS);
}

export type Match = { start: number; end: number; text: string; name: string };

function matchesOf(text: string, patterns: readonly { name: string; pattern: RegExp }[]): Match[] {
  return patterns.flatMap(({ name, pattern }) => [...text.matchAll(pattern)].map((match) => ({ start: match.index, end: match.index + match[0].length, text: match[0], name })));
}

export type PValue = Match & { leadingZero: boolean; value: number; relation: string; digits: string };

export function pValues(text: string): PValue[] {
  return [...text.matchAll(P_VALUE)].map((match) => {
    const [whole, relation, zero, digits] = match;
    return { start: match.index, end: match.index + whole.length, text: whole, name: "p", leadingZero: zero === "0" && digits!.startsWith("."), value: Number(digits!.startsWith(".") ? `0${digits}` : digits), relation: relation!, digits: digits! };
  });
}

/** The tests a sentence reports: a test statistic, or a test named beside a p value. */
export function testStatistics(text: string): Match[] {
  const hasP = pValues(text).length > 0;
  return matchesOf(
    text,
    TEST_STATISTICS.filter((statistic) => hasP || !statistic.needsP),
  );
}

export function effectSizes(text: string): Match[] {
  return matchesOf(text, EFFECT_SIZES);
}

export function intervals(text: string): Match[] {
  return matchesOf(
    text,
    INTERVALS.map((pattern) => ({ name: "interval", pattern })),
  );
}

/** Why a p value breaks APA's format, or null: no leading zero, and p < .001 below .001. */
export function pFormatError(p: PValue): "leading_zero" | "below_smallest" | null {
  if (p.leadingZero) return "leading_zero";
  if (p.value < SMALLEST_EXACT_P && !(p.relation === "<" && p.digits === ".001")) return "below_smallest";
  return null;
}
