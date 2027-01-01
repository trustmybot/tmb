// How a host's file tells it is tmb's: a comment line, tmb's marker, near its top, and right after it a
// checksum line, so a later update can tell whether anyone edited the file since tmb wrote it. A host
// gives the lines that open its files before the marker (a frontmatter's `---`, or none), its marker,
// the markers earlier builds wrote, and the checksum line's prefix; the reading is here, once.
import { readFileSync } from "node:fs";
import { checksumState, withChecksum } from "./checksum.ts";

export type TmbMarkSpec = {
  /** The lines a file opens with before the marker, such as ["---"] for a frontmatter; none when the marker is the first line. */
  readonly opening: readonly string[];
  /** The marker this build writes: one comment line in the file's format. */
  readonly current: string;
  /** The markers earlier builds wrote, newest first, still recognised as tmb's. */
  readonly earlier: readonly string[];
  /** Opens the comment line that holds the file's checksum. */
  readonly checksumPrefix: string;
};

function normalisedText(file: string): string {
  return readFileSync(file, "utf8").replace(/\r\n/g, "\n");
}

export class TmbMark {
  constructor(readonly spec: TmbMarkSpec) {}

  /** The lines a file of tmb's opens with: the opening lines, then this build's marker. */
  get head(): string[] {
    return [...this.spec.opening, this.spec.current];
  }

  private opensWith(text: string, marker: string): boolean {
    return text.startsWith([...this.spec.opening, marker, ""].join("\n"));
  }

  /** Whether tmb wrote the file: it opens with tmb's marker or an earlier one, with or without a checksum after it. */
  isOurs(file: string): boolean {
    return this.hasMark(normalisedText(file));
  }

  hasMark(text: string): boolean {
    return [this.spec.current, ...this.spec.earlier].some((marker) => this.opensWith(text, marker));
  }

  /** A file's text as tmb writes it, its head first: its checksum line inserted right after the marker. */
  withChecksum(text: string): string {
    return withChecksum(text, this.spec.checksumPrefix, this.spec.opening.length + 1);
  }

  /**
   * Whether a file of tmb's was edited since tmb wrote it: it carries a checksum line its text does not match,
   * or it opens with this build's marker, which tmb always writes with a checksum line, and has none.
   * A file under an earlier build's marker with no checksum line was written before checksums, and counts as
   * unchanged, so an update replaces it once.
   */
  isEdited(file: string): boolean {
    const text = normalisedText(file);
    const state = checksumState(text, this.spec.checksumPrefix);
    if (state === "none") return this.opensWith(text, this.spec.current);
    return state === "differs";
  }
}

/** The comment line that tells tmb an agent or skill file is its own. */
export const MARKERS = {
  current: "# Written by tmb init and deleted by tmb remove; tmb init keeps your edits.",
  earlier: [] as readonly string[],
} as const;

/** Opens the comment line right after the marker that holds the file's own checksum, `sha256:<hex>` of its whole text without that line. */
export const CHECKSUM_LINE_PREFIX = "# checksum: ";
