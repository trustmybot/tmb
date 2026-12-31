// The files tmb writes into a host's folders, one per item (a role, a skill): each marked as tmb's,
// rewritten when it differs, left alone when it is not tmb's, and removed when tmb no longer has its item.
// A file of tmb's someone edited since tmb wrote it is kept as theirs, never rewritten or removed by an update.
// A host gives where each file goes, its text and how it knows its own; the rest is here, once.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { HostFileConflict } from "../host-adapter.ts";
import { deleteFile } from "./json-file.ts";
import { shown } from "./record.ts";

/** Ends the gap line of a file that is there and that setup never writes over: one that is not tmb's, or that was edited since tmb wrote it. */
export const KEPT_GAP_END = "; tmb leaves it alone";

/** Whether a gap line of `wiringGaps` names a file setup leaves alone, so running it again changes nothing there. */
export function isKeptGap(gap: string): boolean {
  return gap.endsWith(KEPT_GAP_END);
}

/** What a setup line says of a file that is there and is not tmb's, after its path. */
const NOT_TMBS = " is not tmb's, so it was kept as it is and ";
/** What a setup line says of a file of tmb's edited since tmb wrote it, after its path. */
const KEPT_AS_YOURS = " differs from what tmb wrote, so it was kept as yours; ";
/** What follows KEPT_AS_YOURS when tmb no longer has the file's item. */
const NO_LONGER_HAS = "this version no longer has that ";
const KEPT_LINE = new RegExp(`^(.+?)(?:${NOT_TMBS}|${KEPT_AS_YOURS}(${NO_LONGER_HAS})?)`);

/** The file a line of `setUp` says was kept as it is, and whether this version ships its item, so that it has a text to take; null for any other line. */
export function keptFile(line: string): { file: string; shipped: boolean } | null {
  const match = KEPT_LINE.exec(line);
  return match === null ? null : { file: match[1]!, shipped: match[2] === undefined };
}

/** The names tmb gives its own files: lowercase letters, digits and hyphens. */
const ITEM_NAME = /^[a-z][a-z0-9-]*$/;

/**
 * Item names in each outcome: written or rewritten, already current, left alone because the file is not tmb's,
 * or kept because it was edited since tmb wrote it; the files removed, and the edited files kept for an item tmb no longer has.
 */
export type MarkedFilesResult = { written: string[]; current: string[]; notOurs: string[]; edited: string[]; removed: string[]; editedGone: string[] };

export abstract class MarkedFiles<Item extends { readonly name: string }> {
  /** `kind` names one item in report lines, such as "role". */
  constructor(protected readonly kind: string) {}

  /** The folder that holds these files in the project. */
  abstract dir(projectDir: string): string;
  /** Where the item's file goes in the project. */
  abstract filePath(projectDir: string, name: string): string;
  /** How each item reads in this project; worked out once per pass. */
  protected abstract textOf(projectDir: string): (item: Item) => string;
  /** Whether tmb wrote the file. */
  protected abstract isOurs(file: string): boolean;
  /** Whether a file of tmb's was edited since tmb wrote it; one tmb cannot tell of counts as unchanged. */
  protected abstract isEdited(file: string): boolean;
  /** Every file in the folder tmb marked as its own, in the order remove and the gaps report them; `only` picks which. */
  protected abstract ownedFiles(projectDir: string, only: (file: string) => boolean): string[];
  /** What is left to tidy once files were removed. */
  protected afterRemove(_projectDir: string, _removed: readonly string[]): void {}

  write(projectDir: string, items: readonly Item[]): MarkedFilesResult {
    const result: MarkedFilesResult = { written: [], current: [], notOurs: [], edited: [], removed: [], editedGone: [] };
    const textOf = this.textOf(projectDir);
    for (const item of items) {
      if (!ITEM_NAME.test(item.name)) throw new Error(`${this.kind} name ${JSON.stringify(item.name)} must be lowercase letters, digits and hyphens`);
      const file = this.filePath(projectDir, item.name);
      const text = textOf(item);
      if (existsSync(file)) {
        if (!this.isOurs(file)) {
          result.notOurs.push(item.name);
          continue;
        }
        if (this.isEdited(file)) {
          result.edited.push(item.name);
          continue;
        }
        if (readFileSync(file, "utf8") === text) {
          result.current.push(item.name);
          continue;
        }
      }
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, text);
      result.written.push(item.name);
    }
    // A file of tmb's for an item this version no longer has goes, as tmb remove would take it, unless it was edited.
    const wanted = this.wanted(projectDir, items);
    for (const file of this.keptRetiredFiles(projectDir, items)) wanted.add(file);
    result.editedGone = this.ownedFiles(projectDir, (file) => !wanted.has(file) && this.isEdited(file));
    const kept = new Set(result.editedGone);
    result.removed = this.removeRetired(projectDir, (file) => !wanted.has(file) && !kept.has(file));
    return result;
  }

  /** Every file in the folder tmb marked as its own, edited or not. Reads only. */
  owned(projectDir: string): string[] {
    return this.ownedFiles(projectDir, () => true);
  }

  /** Whether the file, given from the project folder and there or not, is where an item's file goes, whether or not this version ships that item. */
  manages(projectDir: string, file: string): boolean {
    const itemName = "item";
    const dir = this.dir(projectDir);
    const afterName = path.relative(dir, this.filePath(projectDir, itemName)).slice(itemName.length);
    const inDir = path.relative(dir, path.join(projectDir, file));
    const name = inDir.slice(0, -afterName.length);
    return inDir.endsWith(afterName) && name !== "" && !name.includes(path.sep);
  }

  protected keptRetiredFiles(_projectDir: string, _items: readonly Item[]): readonly string[] {
    return [];
  }

  protected removeRetired(projectDir: string, only: (file: string) => boolean): string[] {
    return this.remove(projectDir, only);
  }

  /** Deletes every file tmb marked as its own, or those of them `only` keeps; returns their paths. */
  remove(projectDir: string, only: (file: string) => boolean = () => true): string[] {
    const removed = this.ownedFiles(projectDir, only);
    for (const file of removed) deleteFile(file, projectDir);
    this.afterRemove(projectDir, removed);
    return removed;
  }

  /** What `tmb doctor` finds wrong with these files: one line each, none when they are all as init writes them; a file init leaves alone has a line `isKeptGap` tells apart. Never writes. */
  gaps(projectDir: string, items: readonly Item[]): string[] {
    const gaps: string[] = [];
    const textOf = this.textOf(projectDir);
    for (const item of items) {
      const file = this.filePath(projectDir, item.name);
      const relative = path.relative(projectDir, file);
      if (!existsSync(file)) gaps.push(`${relative} is missing: the ${item.name} ${this.kind} is not written`);
      else if (!this.isOurs(file)) gaps.push(`${relative} is not tmb's, so the ${item.name} ${this.kind} is not tmb's either${KEPT_GAP_END}`);
      else if (this.isEdited(file)) gaps.push(`${relative} differs from what tmb wrote and is kept as yours${KEPT_GAP_END}`);
      else if (readFileSync(file, "utf8") !== textOf(item)) gaps.push(`${relative} is not this version's ${item.name} ${this.kind}`);
    }
    const wanted = this.wanted(projectDir, items);
    for (const file of this.keptRetiredFiles(projectDir, items)) wanted.add(file);
    for (const file of this.ownedFiles(projectDir, (owned) => !wanted.has(owned))) {
      const relative = path.relative(projectDir, file);
      if (this.isEdited(file)) gaps.push(`${relative} differs from what tmb wrote and is kept as yours, for a ${this.kind} this version no longer has${KEPT_GAP_END}`);
      else gaps.push(`${relative} is tmb's ${this.kind} file for a ${this.kind} this version no longer has`);
    }
    return gaps;
  }

  /** Each file of tmb's edited since tmb wrote it, kept as the Human's, and whether this version still ships its item. Never writes. */
  conflicts(projectDir: string, items: readonly Item[]): HostFileConflict[] {
    const wanted = this.wanted(projectDir, items);
    return this.ownedFiles(projectDir, (file) => this.isOurs(file) && this.isEdited(file)).map((file) => ({
      file: shown(projectDir, file).split(path.sep).join("/"),
      shipped: wanted.has(file),
    }));
  }

  /** Writes the items and says what changed, one line each, for tmb init. */
  setUp(projectDir: string, items: readonly Item[]): string[] {
    const result = this.write(projectDir, items);
    const file = (name: string) => shown(projectDir, this.filePath(projectDir, name));
    return [
      ...result.written.map((name) => `Wrote the ${name} ${this.kind} to ${file(name)}.`),
      ...result.current.map((name) => `${file(name)} already holds the ${name} ${this.kind}; nothing to change.`),
      ...result.notOurs.map((name) => `${file(name)}${NOT_TMBS}the ${name} ${this.kind} was not written.`),
      ...result.edited.map(
        (name) => `${file(name)}${KEPT_AS_YOURS}delete it and run tmb init --host <host> to take tmb's ${name} ${this.kind} back.`,
      ),
      ...result.removed.map((removed) => `Removed tmb's ${this.kind} file ${shown(projectDir, removed)}, for a ${this.kind} this version no longer has.`),
      ...result.editedGone.map(
        (kept) => `${shown(projectDir, kept)}${KEPT_AS_YOURS}${NO_LONGER_HAS}${this.kind}, so delete the file once you no longer want it.`,
      ),
    ];
  }

  /** Removes every file of tmb's, edited or not, and says so, one line each, for tmb remove. */
  tearDown(projectDir: string): string[] {
    return this.remove(projectDir).map((file) => `Removed tmb's ${this.kind} file ${shown(projectDir, file)}.`);
  }

  private wanted(projectDir: string, items: readonly Item[]): Set<string> {
    return new Set(items.map((item) => this.filePath(projectDir, item.name)));
  }
}
