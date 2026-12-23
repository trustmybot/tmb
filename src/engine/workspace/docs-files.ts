// The file types a docs task may change: a fixed list of prose, data and image types, and the
// few files that carry no extension. Anything else is refused at the docs task's close, so a
// type tmb has not listed counts as code (trustmybot/tmb#185). The same list is in the
// reference, docs/reference/README.md, and a test keeps the two equal.

/** The extensions of marked-up prose: Markdown and the like. */
const MARKUP_EXTENSIONS: readonly string[] = [".md", ".markdown", ".rst", ".adoc"];
/** The extensions of running text: marked-up prose and plain text. */
const PROSE_EXTENSIONS: readonly string[] = [...MARKUP_EXTENSIONS, ".txt"];

/** Extensions, lowercase and with their dot. */
export const DOCS_EXTENSIONS: readonly string[] = [
  ...PROSE_EXTENSIONS,
  // Data
  ".json",
  ".yaml",
  ".yml",
  ".toml",
  ".csv",
  ".tsv",
  // Images
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".svg",
];

/** Whole file names with no extension of their own, as a project names them, matched without regard to case. */
export const DOCS_FILENAMES: readonly string[] = ["LICENSE", "NOTICE", "AUTHORS", "CHANGELOG", "README", "COPYING"];

const filenames = new Set(DOCS_FILENAMES.map((name) => name.toLowerCase()));

function isNamedOrListed(filePath: string, extensions: readonly string[]): boolean {
  const base = (filePath.split(/[\\/]/).pop() ?? "").toLowerCase();
  if (filenames.has(base)) return true;
  const dot = base.lastIndexOf(".");
  // A leading dot starts a hidden file's name, not an extension.
  return dot > 0 && extensions.includes(base.slice(dot));
}

/** Whether a docs task may change this file: its base name is listed, or its last extension is. */
export function isDocsFile(filePath: string): boolean {
  return isNamedOrListed(filePath, DOCS_EXTENSIONS);
}

/** Whether the file is prose to read, never data: marked-up prose, or a listed name such as README. Plain text may be data. */
export function isMarkupFile(filePath: string): boolean {
  return isNamedOrListed(filePath, MARKUP_EXTENSIONS);
}
