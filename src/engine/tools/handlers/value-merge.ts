// The three-way merge of a value of a mirrored issue that has parts: a list by its names, a body by its lines
// (docs/architecture/TRAJECTORY.md, "Both sides' changes are merged"). It reads and writes nothing of the record.
import { mergeFile } from "../../platform/index.ts";
import { type FieldValue, readAttribution, writeAttribution } from "../../record/index.ts";
import { namesKey } from "./common.ts";

/** The fields whose value is merged; any other is one value, which only one side can set. */
export const MERGED_FIELDS = ["labels", "assignees", "body"] as const;
export type MergedField = (typeof MERGED_FIELDS)[number];
export const isMergedField = (field: string): field is MergedField => (MERGED_FIELDS as readonly string[]).includes(field);

/**
 * A merged value. In conflict it holds the user's version of what both sides changed differently, and the remote's changes everywhere else.
 * Where such a block of a body could not be told apart line by line, all of it is the user's, and `withTheirBlocks` is the same value with the
 * remote's text in each such block.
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
  let [blocks, isConflict, isBlockWhole] = [0, false, false];
  for (const line of merged.text.split("\n")) {
    if (line === marks.mine) [block, side] = [{ mine: [], base: [], theirs: [] }, "mine"];
    else if (block === null) [lines, withTheirBlocks].forEach((each) => each.push(line));
    else if (line === marks.base) side = "base";
    else if (line === marks.theirs) side = "theirs";
    else if (line === marks.end) {
      const settled = settleBlock(block);
      lines.push(...settled.lines);
      withTheirBlocks.push(...(settled.isWhole ? block.theirs : settled.lines));
      isConflict ||= settled.isConflict;
      isBlockWhole ||= settled.isWhole;
      [block, blocks] = [null, blocks + 1];
    } else block[side].push(line);
  }
  // A program that is not git, or an answer cut short, is no merge.
  if (block !== null || (blocks === 0) !== merged.isClean) return null;
  return { value: normalBody(lines.join("\n")), isConflict, ...(isBlockWhole ? { withTheirBlocks: normalBody(withTheirBlocks.join("\n")) } : {}) };
}

/** Git reports edits of neighbouring lines as one conflict. Where all three versions have as many lines, each line is settled by itself; else the user's stand. */
function settleBlock({ mine, base, theirs }: Block): { lines: string[]; isConflict: boolean; isWhole: boolean } {
  if (mine.length !== base.length || theirs.length !== base.length) return { lines: mine, isConflict: true, isWhole: true };
  const isTheirs = (at: number) => mine[at] === base[at];
  return {
    lines: mine.map((line, at) => (isTheirs(at) ? theirs[at]! : line)),
    isConflict: mine.some((line, at) => !isTheirs(at) && theirs[at] !== base[at] && theirs[at] !== line),
    isWhole: false,
  };
}
