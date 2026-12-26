// The word for a piece of code: the one the official documentation of its language uses. Where the language
// is not here, or the declaration's text does not settle the word, the graph's general word stands.
import { cppMethod, cppType, cType, goType, goVariable, javaField, javaMethod, javaType, perlFunction, pythonType, rustMethod, rustType, rustVariable, sqlFunction, typescriptMethod, typescriptType, typescriptVariable } from "./declaration-text.ts";

/** A kind's word, or the reader that finds it in the declaration's text and answers null when that does not settle it. */
type Word = string | ((text: string) => string | null);
/** `pages` are the official pages the words were read on; `words` is empty when no word of the page can be told from what the graph stores. */
type Language = { pages: readonly string[]; words: Readonly<Record<string, Word>> };

/** The graph's own kinds, for code no language's word is settled for. */
const GENERAL_WORDS: Readonly<Record<string, string>> = {
  type: "Type",
  function: "Function",
  method: "Method",
  field: "Field",
  global_variable: "Variable",
  selector: "Selector",
  setting: "Setting",
  data_source: "Data source",
  file: "File",
};

const TYPESCRIPT: Language = {
  pages: [
    "https://www.typescriptlang.org/docs/handbook/2/everyday-types.html",
    "https://www.typescriptlang.org/docs/handbook/2/classes.html",
    "https://developer.mozilla.org/en-US/docs/Web/JavaScript/Guide/Grammar_and_types",
  ],
  words: { type: typescriptType, function: "Function", method: typescriptMethod, field: "Property", global_variable: typescriptVariable },
};
const CSS: Language = { pages: ["https://www.w3.org/TR/selectors-4/"], words: { selector: "Selector" } };

/** By the code graph's name of the language. */
export const LANGUAGES: Readonly<Record<string, Language>> = {
  python: {
    pages: ["https://docs.python.org/3/glossary.html", "https://docs.python.org/3/reference/executionmodel.html"],
    words: { type: pythonType, function: "Function", method: "Method", field: "Attribute", global_variable: "Global variable" },
  },
  typescript: TYPESCRIPT,
  tsx: TYPESCRIPT,
  javascript: {
    ...TYPESCRIPT,
    pages: ["https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Classes", "https://developer.mozilla.org/en-US/docs/Web/JavaScript/Guide/Grammar_and_types"],
  },
  go: {
    pages: ["https://go.dev/ref/spec"],
    words: { type: goType, function: "Function", method: "Method", field: "Field", global_variable: goVariable },
  },
  rust: {
    pages: ["https://doc.rust-lang.org/reference/items.html", "https://doc.rust-lang.org/reference/items/associated-items.html"],
    words: { type: rustType, function: "Function", method: rustMethod, field: (text) => rustVariable(text) ?? "Field", global_variable: rustVariable },
  },
  java: {
    pages: ["https://docs.oracle.com/javase/specs/jls/se25/html/jls-8.html", "https://docs.oracle.com/javase/specs/jls/se25/html/jls-9.html"],
    words: { type: javaType, method: javaMethod, field: javaField },
  },
  c: {
    pages: ["https://en.cppreference.com/w/c/language/struct", "https://en.cppreference.com/w/c/language/enum", "https://en.cppreference.com/w/c/language/storage_duration"],
    words: { type: cType, function: "Function", field: "Member", global_variable: "Variable" },
  },
  cpp: {
    pages: ["https://en.cppreference.com/w/cpp/language/classes", "https://en.cppreference.com/w/cpp/language/enum", "https://en.cppreference.com/w/cpp/language/namespace"],
    // A namespace's variables are fields of the graph too, and its members as a class's are the class's.
    words: { type: cppType, function: "Function", method: cppMethod, field: "Member", global_variable: "Variable" },
  },
  perl: {
    pages: ["https://perldoc.perl.org/perlsub", "https://perldoc.perl.org/perlclass", "https://perldoc.perl.org/constant"],
    words: { function: perlFunction, global_variable: "Constant" },
  },
  bash: { pages: ["https://www.gnu.org/software/bash/manual/html_node/Shell-Functions.html"], words: { function: "Function" } },
  sql: { pages: ["https://www.postgresql.org/docs/current/sql-commands.html"], words: { function: sqlFunction } },
  css: CSS,
  html: CSS,
  vue: CSS,
  svelte: CSS,
  scss: { pages: ["https://sass-lang.com/documentation/style-rules/"], words: CSS.words },
  less: { pages: ["https://lesscss.org/features/"], words: CSS.words },
  json: { pages: ["https://www.rfc-editor.org/rfc/rfc8259"], words: { setting: "Member" } },
  yaml: { pages: ["https://yaml.org/spec/1.2.2/"], words: { setting: "Key" } },
  // The graph stores no text of a setting, so a key and a table look alike.
  toml: { pages: ["https://toml.io/en/v1.0.0"], words: {} },
};

/** Code the graph holds no symbol of. */
export const UNKNOWN_CODE = "Code";

const sentenceCase = (kind: string): string => `${kind.slice(0, 1).toUpperCase()}${kind.slice(1).replaceAll("_", " ")}`;

export const generalWord = (kind: string): string => (Object.hasOwn(GENERAL_WORDS, kind) ? GENERAL_WORDS[kind]! : sentenceCase(kind));

export type DeclaredCode = { lang: string | null; kind: string; signature: string };

export function codeWord({ lang, kind, signature }: DeclaredCode): string {
  const words = lang !== null && Object.hasOwn(LANGUAGES, lang) ? LANGUAGES[lang]!.words : {};
  const word = Object.hasOwn(words, kind) ? words[kind]! : null;
  return (typeof word === "function" ? word(signature) : word) ?? generalWord(kind);
}

/** The language of the symbol `s`: its own when it is written in another one's file, as SQL in a string is, else its file's. */
export const SYMBOL_LANGUAGE = "coalesce(nullif(s.lang, ''), (SELECT l.lang FROM files l WHERE l.layer = s.layer AND l.path = s.path)) AS lang";
