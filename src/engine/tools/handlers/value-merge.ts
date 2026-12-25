// The three-way merge of a value of a mirrored issue that has parts: a list by its names, a body by its lines
// (docs/architecture/TRAJECTORY.md, "Both sides' changes are merged"). It reads and writes nothing of the record.
import { mergeFile } from "../../platform/index.ts";
import { type FieldValue, readAttribution, unticked, writeAttribution } from "../../record/index.ts";
import { namesKey } from "./common.ts";

/** The fields whose value is merged; any other is one value, which only one side can set. */
export const MERGED_FIELDS = ["labels", "assignees", "body"] as const;
export type MergedField = (typeof MERGED_FIELDS)[number];
export const isMergedField = (field: string): field is MergedField => (MERGED_FIELDS as readonly string[]).includes(field);

/**
 * A merged value. In conflict it holds the user's text in each block of a body both sides changed differently, and the remote's changes
 * everywhere else; `withTheirBlocks` is then the same value with the remote's text in each such block.
 */
export type Merged = { value: FieldValue; isConflict: boolean; withTheirBlocks?: FieldValue };

const isNames = (value: FieldValue | undefined): value is readonly string[] => Array.isArray(value);

/**
 * `mine` and `theirs`, both made from `base`, as one value. Null when they cannot be merged: another field, a base that is not known, or a
 * body git could not merge. `theirs` is the remote's value without the account's own attribution line.
 */
export function mergeValue(field: string, base: FieldValue | undefined, mine: FieldValue, theirs: FieldValue, merge: typeof mergeFile = mergeFile): Merged | null {
  if (field === "body") return typeof base === "string" && typeof mine === "string" && typeof theirs === "string" ? mergeBody(base, mine, theirs, merge) : null;
  return isMergedField(field) && isNames(base) && isNames(mine) && isNames(theirs) ? { value: mergeNames(base, mine, theirs), isConflict: false } : null;
}

/** Whether two values of a merged field say the same on the remote. */
export function isSameMerged(field: MergedField, one: FieldValue, other: FieldValue): boolean {
  if (field === "body") return normalBody(bare(String(one))) === normalBody(bare(String(other)));
  return isNames(one) && isNames(other) && namesKey(one) === namesKey(other);
}

/** Their names, plus those `mine` adds to the base, minus those it removes. */
function mergeNames(base: readonly string[], mine: readonly string[], theirs: readonly string[]): readonly string[] {
  if (namesKey(base) === namesKey(theirs) || namesKey(mine) === namesKey(theirs)) return mine;
  const lower = (names: readonly string[]) => new Set(names.map((name) => name.toLowerCase()));
  const [inBase, inMine, inTheirs] = [lower(base), lower(mine), lower(theirs)];
  const has = (names: ReadonlySet<string>, name: string) => names.has(name.toLowerCase());
  return [...theirs.filter((name) => has(inMine, name) || !has(inBase, name)), ...mine.filter((name) => !has(inBase, name) && !has(inTheirs, name))];
}

const bare = (body: string): string => readAttribution(body)?.text ?? body;
const normalBody = (body: string): string => body.replace(/\r\n?/g, "\n").trimEnd();

function mergeBody(base: string, mine: string, theirs: string, merge: typeof mergeFile): Merged | null {
  // A line still on the remote's text is somebody else's words, which are merged as any other.
  const isLineText = readAttribution(theirs) !== null;
  const own = isLineText ? null : readAttribution(mine);
  const [from, ours, held] = [isLineText ? base : bare(base), own?.text ?? mine, theirs].map(normalBody) as [string, string, string];
  if (from === held || ours === held) return { value: mine, isConflict: false };
  const merged = ours === from ? { value: held, isConflict: false } : mergeLines(from, ours, held, merge);
  if (merged === null || own === null) return merged;
  const { value, withTheirBlocks } = merged;
  return { ...merged, value: writeAttribution(value, own), ...(withTheirBlocks === undefined ? {} : { withTheirBlocks: writeAttribution(withTheirBlocks, own) }) };
}

type Block = { mine: string[]; base: string[]; theirs: string[] };

/** The fewest characters git writes a conflict's marker with. */
const MARKER_MIN = 7;

function mergeLines(base: string, mine: string, theirs: string, merge: typeof mergeFile): (Merged & { value: string; withTheirBlocks?: string }) | null {
  const files = { base, mine, theirs };
  for (const side of ["base", "mine", "theirs"] as const) if (files[side] !== "") files[side] += "\n";
  // Longer than any run in the texts, so no line of theirs reads as a marker.
  const runs = Object.values(files).flatMap((text) => text.match(/^([<|=>])\1*/gm) ?? []);
  const size = runs.reduce((longest, { length }) => Math.max(longest, length + 1), MARKER_MIN);
  const merged = merge(files, size);
  if (merged === null) return null;
  const marks = { mine: `${"<".repeat(size)} mine`, base: `${"|".repeat(size)} base`, theirs: "=".repeat(size), end: `${">".repeat(size)} theirs` };
  const lines: string[] = [];
  const withTheirBlocks: string[] = [];
  let block: Block | null = null;
  let side: keyof Block = "mine";
  let [blocks, isConflict] = [0, false];
  for (const line of merged.text.split("\n")) {
    if (line === marks.mine) [block, side] = [{ mine: [], base: [], theirs: [] }, "mine"];
    else if (block === null) [lines, withTheirBlocks].forEach((each) => each.push(line));
    else if (line === marks.base) side = "base";
    else if (line === marks.theirs) side = "theirs";
    else if (line === marks.end) {
      const ticked = mergeTicks(block);
      lines.push(...(ticked ?? block.mine));
      withTheirBlocks.push(...(ticked ?? block.theirs));
      isConflict ||= ticked === null;
      [block, blocks] = [null, blocks + 1];
    } else block[side].push(line);
  }
  // A program that is not git, or an answer cut short, is no merge.
  if (block !== null || (blocks === 0) !== merged.isClean) return null;
  return { value: normalBody(lines.join("\n")), isConflict, ...(isConflict ? { withTheirBlocks: normalBody(withTheirBlocks.join("\n")) } : {}) };
}

/** Git reports edits of neighbouring lines as one conflict. Where each side only ticked or unticked items there, both sides' ticks stand; else null. */
function mergeTicks({ mine, base, theirs }: Block): string[] | null {
  const isTicksAlone = (side: string[]) => side.length === base.length && side.every((line, at) => unticked(line) === unticked(base[at]!));
  if (!isTicksAlone(mine) || !isTicksAlone(theirs)) return null;
  const isTicked = (line: string) => line !== unticked(line);
  return mine.map((line, at) => (isTicked(line) === isTicked(base[at]!) ? theirs[at]! : line));
}
