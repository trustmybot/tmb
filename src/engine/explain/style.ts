// How the planner explains technical work to the Human (IP-16). Like the feedback program's
// setting it belongs to the person, not the project: it is kept beside that setting in the
// program's machine-wide state folder, and a read never fails a session start.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";

export const EXPLANATION_STYLES = ["adaptive", "plain", "technical"] as const;
export type ExplanationStyle = (typeof EXPLANATION_STYLES)[number];

export const DEFAULT_EXPLANATION_STYLE: ExplanationStyle = "adaptive";

export const EXPLANATION_FILE = "explanation.json";

/** The style and whether it is the default because none was set. */
export type ExplanationSetting = { style: ExplanationStyle; isDefault: boolean };

export function explanationFile(stateDir: string): string {
  return path.join(stateDir, EXPLANATION_FILE);
}

export function isExplanationStyle(value: string): value is ExplanationStyle {
  return (EXPLANATION_STYLES as readonly string[]).includes(value);
}

/** The stored style; a missing, unreadable or unknown one is the default. */
export function readExplanationStyle(stateDir: string): ExplanationSetting {
  try {
    const value = (JSON.parse(readFileSync(explanationFile(stateDir), "utf8")) as { style?: unknown }).style;
    if (typeof value === "string" && isExplanationStyle(value)) return { style: value, isDefault: false };
  } catch {
    // A missing or unreadable file is a style never set.
  }
  return { style: DEFAULT_EXPLANATION_STYLE, isDefault: true };
}

/** Stores the style; throws, naming the allowed values, on any other. */
export function setExplanationStyle(stateDir: string, style: string): ExplanationStyle {
  if (!isExplanationStyle(style)) throw new Error(`explanation style must be one of ${EXPLANATION_STYLES.join(", ")}, got '${style}'`);
  const file = explanationFile(stateDir);
  mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify({ style }, null, 2) + "\n");
  renameSync(temp, file);
  return style;
}

export const EXPLANATION_HEADING = "## How to explain to the Human";

const STYLE_RULES: Record<ExplanationStyle, string> = {
  adaptive: "match the Human's own wording: plain words to a plain question, field terms to a technical one",
  plain: "lead with the outcome in everyday words, and define any term you need on first use",
  technical: "use the field's precise terms, with no glossing",
};

/** The planner's section on the style; never throws. */
export function explanationSection(stateDir: string): string {
  const { style } = readExplanationStyle(stateDir);
  return `${EXPLANATION_HEADING}\n\nThe Human's explanation style is ${style}: ${STYLE_RULES[style]}. It applies only to your replies to the Human; docs, specs, issues, decisions and messages to workers and reviewers keep precise field terms in every style.`;
}
