// The file types a docs task may change: a fixed list of prose, data and image types, and the
// few files that carry no extension. Anything else is refused at the docs task's close, so a
// type tmb has not listed counts as code (trustmybot/tmb#185). A branch that changes only its prose
// and images takes the doc review alone; a data file or plain text, such as
// requirements.txt or CMakeLists.txt, can change behaviour, so neither counts there.
// The same list is in the reference, docs/reference/README.md, and a test keeps the two equal.

/** Extensions of prose and images, lowercase and with their dot. */
const PROSE_AND_IMAGE_EXTENSIONS: readonly string[] = [
  // Prose
  ".md",
  ".markdown",
  ".rst",
  ".adoc",
  // Images
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".svg",
];

const PLAIN_TEXT_EXTENSIONS: readonly string[] = [".txt"];

const DATA_EXTENSIONS: readonly string[] = [".json", ".yaml", ".yml", ".toml", ".csv", ".tsv"];

/** Every extension a docs task may change, lowercase and with its dot. */
export const DOCS_EXTENSIONS: readonly string[] = [...PROSE_AND_IMAGE_EXTENSIONS, ...PLAIN_TEXT_EXTENSIONS, ...DATA_EXTENSIONS];

/** Whole file names with no extension of their own, as a project names them, matched without regard to case. */
export const DOCS_FILENAMES: readonly string[] = ["LICENSE", "NOTICE", "AUTHORS", "CHANGELOG", "README", "COPYING"];

const filenames = new Set(DOCS_FILENAMES.map((name) => name.toLowerCase()));

/** Whether the file's base name is one of DOCS_FILENAMES, or its last extension one of `extensions`. */
function isOfType(filePath: string, extensions: readonly string[]): boolean {
  const base = (filePath.split(/[\\/]/).pop() ?? "").toLowerCase();
  if (filenames.has(base)) return true;
  const dot = base.lastIndexOf(".");
  // A leading dot starts a hidden file's name, not an extension.
  return dot > 0 && extensions.includes(base.slice(dot));
}

/** Whether a docs task may change this file. */
export const isDocsFile = (filePath: string): boolean => isOfType(filePath, DOCS_EXTENSIONS);

/** Whether this file is prose or an image, which changes no program behaviour. */
export const isProseOrImage = (filePath: string): boolean => isOfType(filePath, PROSE_AND_IMAGE_EXTENSIONS);
