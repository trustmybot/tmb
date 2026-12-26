// The three-way merge of a value of a mirrored issue that has parts: a list by its names, a body by its lines
// (docs/architecture/TRAJECTORY.md, "Both sides' changes are merged"). It reads and writes nothing of the record.
import { mergeFile } from "../../platform/index.ts";
import { type FieldValue, readAttribution, unticked, writeAttribution } from "../../record/index.ts";
import { namesKey } from "./common.ts";

/** The fields whose value is merged; any other is one value, which only one side can set. */
export const MERGED_FIELDS = ["labels", "assignees", "body"] as const;
export type MergedField = (typeof MERGED_FIELDS)[number];
export const isMergedField = (field: string): field is MergedField => (MERGED_FIELDS as readonly string[]).includes(field);

/** A merged value. In conflict it holds the user's text in each block of a body both sides changed differently, and the remote's changes everywhere else. */
export type Merged = { value: FieldValue; isConflict: boolean };

const isNames = (value: FieldValue | undefined): value is readonly string[] => Array.isArray(value);

/**
 * `mine` and `theirs`, both made from `base`, as one value. Null when they cannot be merged: another field, a base that is not known, or a
 * body git could not merge. `theirs` is the remote's value without the account's own attribution line.
 */
export function mergeValue(field: string, base: FieldValue | undefined, mine: FieldValue, theirs: FieldValue, merge: typeof mergeFile = mergeFile, settle: Settle = mergeTicks): Merged | null {
  if (field === "body") return typeof base === "string" && typeof mine === "string" && typeof theirs === "string" ? mergeBody(base, mine, theirs, merge, settle) : null;
  return isMergedField(field) && isNames(base) && isNames(mine) && isNames(theirs) ? { value: mergeNames(base, mine, theirs), isConflict: false } : null;
}

/** The user's own change, from `base` to `mine`, put on `theirs`, which may show it already: a block of a body that does stays as it is there. */
export const putOn = (field: string, base: FieldValue | undefined, mine: FieldValue, theirs: FieldValue): Merged | null =>
  mergeValue(field, base, mine, theirs, mergeFile, (block) => mergeTicks(block) ?? (isShownIn(block) ? block.theirs : null));

/**
 * Whether `held` shows the change from `base` to `mine`: putting it there again changes nothing. Among repeated lines git can put a body's
 * there twice, so it does too where taking it out and putting it back gives `held` again, with each line it brought in and none it took off.
 */
export function showsChange(field: MergedField, base: FieldValue, mine: FieldValue, held: FieldValue): boolean {
  const isHeld = (merged: Merged | null) => merged !== null && !merged.isConflict && isSameMerged(field, merged.value, held);
  if (isHeld(putOn(field, base, mine, held))) return true;
  if (field !== "body") return false;
  const [from, to, now] = [base, mine, held].map((body) => new Set(normalBody(bare(String(body))).split("\n"))) as [Set<string>, Set<string>, Set<string>];
  if (!to.difference(from).isSubsetOf(now) || !from.difference(to).isDisjointFrom(now)) return false;
  const without = mergeValue(field, mine, base, held);
  return without !== null && !without.isConflict && !isHeld(without) && isHeld(putOn(field, base, mine, without.value));
}

/** A merged value as the record would take it: `held`, the value there, where the merge changes nothing of it. */
export function unlessHeld(field: MergedField, merged: Merged, held: FieldValue): Merged {
  const isHeld = field === "body" ? normalBody(String(merged.value)) === normalBody(String(held)) : isSameMerged(field, merged.value, held);
  return isHeld ? { value: held, isConflict: false } : merged;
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

function mergeBody(base: string, mine: string, theirs: string, merge: typeof mergeFile, settle: Settle): Merged | null {
  // A line still on the remote's text is somebody else's words, which are merged as any other.
  const isLineText = readAttribution(theirs) !== null;
  const own = isLineText ? null : readAttribution(mine);
  const [from, ours, held] = [isLineText ? base : bare(base), own?.text ?? mine, theirs].map(normalBody) as [string, string, string];
  if (from === held || ours === held) return { value: mine, isConflict: false };
  const merged = ours === from ? { value: held, isConflict: false } : mergeLines(from, ours, held, merge, settle);
  return merged === null || own === null ? merged : { ...merged, value: writeAttribution(merged.value, own) };
}

type Block = { mine: string[]; base: string[]; theirs: string[] };
/** The lines a block of a conflict comes to; null where the user is asked. */
type Settle = (block: Block) => string[] | null;

/** The fewest characters git writes a conflict's marker with. */
const MARKER_MIN = 7;

function mergeLines(base: string, mine: string, theirs: string, merge: typeof mergeFile, settle: Settle): (Merged & { value: string }) | null {
  const files = { base, mine, theirs };
  for (const side of ["base", "mine", "theirs"] as const) if (files[side] !== "") files[side] += "\n";
  // Longer than any run in the texts, so no line of theirs reads as a marker.
  const runs = Object.values(files).flatMap((text) => text.match(/^([<|=>])\1*/gm) ?? []);
  const size = runs.reduce((longest, { length }) => Math.max(longest, length + 1), MARKER_MIN);
  const merged = merge(files, size);
  if (merged === null) return null;
  const marks = { mine: `${"<".repeat(size)} mine`, base: `${"|".repeat(size)} base`, theirs: "=".repeat(size), end: `${">".repeat(size)} theirs` };
  const lines: string[] = [];
  let block: Block | null = null;
  let side: keyof Block = "mine";
  let [blocks, isConflict] = [0, false];
  for (const line of merged.text.split("\n")) {
    if (line === marks.mine) [block, side] = [{ mine: [], base: [], theirs: [] }, "mine"];
    else if (block === null) lines.push(line);
    else if (line === marks.base) side = "base";
    else if (line === marks.theirs) side = "theirs";
    else if (line === marks.end) {
      const settled = settle(block);
      lines.push(...(settled ?? block.mine));
      isConflict ||= settled === null;
      [block, blocks] = [null, blocks + 1];
    } else block[side].push(line);
  }
  // A program that is not git, or an answer cut short, is no merge.
  if (block !== null || (blocks === 0) !== merged.isClean) return null;
  return { value: normalBody(lines.join("\n")), isConflict };
}

/** Git reports edits of neighbouring lines as one conflict. Where each side only ticked or unticked items there, both sides' ticks stand; else null. */
function mergeTicks({ mine, base, theirs }: Block): string[] | null {
  const isTicksAlone = (side: string[]) => side.length === base.length && side.every((line, at) => unticked(line) === unticked(base[at]!));
  if (!isTicksAlone(mine) || !isTicksAlone(theirs)) return null;
  const isTicked = (line: string) => line !== unticked(line);
  return mine.map((line, at) => (isTicked(line) === isTicked(base[at]!) ? theirs[at]! : line));
}

/** Whether their side of a block holds each line of mine, in order, and none more often that mine took off. */
function isShownIn({ mine, base, theirs }: Block): boolean {
  let at = 0;
  for (const line of theirs) if (line === mine[at]) at += 1;
  const count = (side: string[], line: string) => side.filter((each) => each === line).length;
  return at === mine.length && base.every((line) => count(mine, line) >= count(base, line) || count(theirs, line) <= count(mine, line));
}
