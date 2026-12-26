// Reads what declares a piece of code from the text the code graph keeps of its declaration: the first word
// after the modifiers, decorators and annotations before it, never one of a name, a base class or a string.

const NAME = String.raw`[\p{L}_$][\p{L}\p{N}_$]*`;
const FIRST_NAME = new RegExp(`^${NAME}`, "u");
const DECORATOR = new RegExp(String.raw`^@(?!interface\b)${NAME}(?:\.${NAME})*`, "u");
const CLOSERS: Readonly<Record<string, string>> = { "(": ")", "[": "]", "<": ">", "{": "}" };
/** Between `<` and `>` a single quote starts a lifetime of Rust, `<'a>`, not a string. */
const QUOTES = { "<": /["`]/, other: /["'`]/ };

/** What follows the bracket group `text` starts with; nothing when the text ends inside it, as one cut short does. */
function afterGroup(text: string): string {
  const open = text[0]!;
  const close = CLOSERS[open]!;
  const quotes = open === "<" ? QUOTES["<"] : QUOTES.other;
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const char = text[i]!;
    if (quotes.test(char)) {
      for (i++; i < text.length && text[i] !== char; i++) if (text[i] === "\\") i++;
    } else if (char === open) depth++;
    else if (char === close && !(close === ">" && /[-=]/.test(text[i - 1]!)) && --depth === 0) return text.slice(i + 1).trimStart();
  }
  return "";
}

const afterGroupOf = (opens: string, text: string): string => (text !== "" && opens.includes(text[0]!) ? afterGroup(text) : text);

/** The declaration without what stands before its keyword or its name: comments, decorators, attributes and `modifiers`, each with its own group. */
export function withoutModifiers(text: string, modifiers: readonly string[]): string {
  let rest = text.trimStart();
  for (;;) {
    const decorator = DECORATOR.exec(rest)?.[0];
    const word = FIRST_NAME.exec(rest)?.[0];
    if (rest.startsWith("/*")) rest = rest.includes("*/") ? rest.slice(rest.indexOf("*/") + 2).trimStart() : "";
    else if (decorator !== undefined) rest = afterGroupOf("(", rest.slice(decorator.length).trimStart());
    else if (rest.startsWith("#[")) rest = afterGroup(rest.slice(1));
    else if (rest.startsWith("[[")) rest = afterGroup(rest);
    else if (word === "extern" && modifiers.includes(word)) rest = rest.slice(word.length).replace(/^\s*(?:"[^"]*")?\s*/, "");
    else if (word === "template" && modifiers.includes(word)) rest = afterGroupOf("<", rest.slice(word.length).trimStart());
    else if (word !== undefined && modifiers.includes(word)) rest = afterGroupOf("(", rest.slice(word.length).trimStart());
    else if (rest.startsWith("non-sealed ")) rest = rest.slice("non-sealed ".length).trimStart();
    else return rest;
  }
}

/** The word of `words` whose keyword the declaration starts with after its modifiers. */
const byKeyword =
  (words: Readonly<Record<string, string>>, modifiers: readonly string[] = []) =>
  (text: string): string | null => {
    const keyword = /^@?[\p{L}\p{N}_$]+(?=[\s(:;{[]|$)/u.exec(withoutModifiers(text, modifiers))?.[0];
    return keyword !== undefined && Object.hasOwn(words, keyword) ? words[keyword]! : null;
  };

const TYPESCRIPT_MODIFIERS = ["export", "default", "declare", "abstract"];
export const typescriptType = byKeyword({ class: "Class", interface: "Interface", enum: "Enum", type: "Type alias" }, [...TYPESCRIPT_MODIFIERS, "const"]);
export const typescriptVariable = byKeyword({ const: "Constant", let: "Variable", var: "Variable" }, TYPESCRIPT_MODIFIERS);
/** A `static constructor()` is a method of that name, so only a modifier of access may stand before the keyword. */
export const typescriptMethod = (text: string): string => (/^constructor\s*\(/.test(withoutModifiers(text, ["public", "protected", "private"])) ? "Constructor" : "Method");

export const pythonType = byKeyword({ class: "Class" });

const GO_NAMES = new RegExp(String.raw`^${NAME}(?:\s*,\s*${NAME})*$`, "u");

/** A type of a group has no `type` before its name. Type parameters touch the name and hold a space; the length of an array does not. */
export function goType(text: string): string | null {
  const named = text.replace(/^type\s+/, "");
  const name = FIRST_NAME.exec(named)?.[0];
  if (name === undefined) return null;
  const after = named.slice(name.length);
  const rest = /^\[[^\]]*\s/.test(after) ? afterGroup(after) : after.trimStart();
  if (rest.startsWith("=")) return "Alias";
  return byKeyword({ struct: "Struct", interface: "Interface" })(rest);
}

/** In a group no keyword stands before a name, but only a constant is declared by its name alone or counts by `iota`. */
export function goVariable(text: string): string | null {
  const declared = byKeyword({ const: "Constant", var: "Variable" })(text);
  if (declared !== null) return declared;
  const code = text.replaceAll(/"(?:\\.|[^"\\])*"|`[^`]*`/g, "");
  return GO_NAMES.test(text) || /=.*\biota\b/.test(code) ? "Constant" : null;
}

const RUST_MODIFIERS = ["pub", "unsafe", "safe", "auto", "default"];
export const rustType = byKeyword({ struct: "Struct", enum: "Enum", union: "Union", trait: "Trait", mod: "Module", type: "Type alias" }, RUST_MODIFIERS);
export const rustVariable = byKeyword({ const: "Constant", static: "Static" }, RUST_MODIFIERS);

/** A method takes `self`; a function of a type that does not is an associated function. A text cut short before the first parameter tells neither. */
export function rustMethod(text: string): string | null {
  const named = /^fn\s+(?:r#)?[\p{L}\p{N}_]+\s*/u.exec(withoutModifiers(text, [...RUST_MODIFIERS, "const", "async", "extern"]));
  if (named === null) return null;
  const parameters = afterGroupOf("<", named.input.slice(named[0].length));
  if (!parameters.startsWith("(")) return null;
  const first = withoutModifiers(parameters.slice(1), []);
  if (first === "" || first === "…") return null;
  return /^(?:&\s*(?:'[\p{L}\p{N}_]+\s+)?)?(?:mut\s+)?self\b/u.test(first) ? "Method" : "Associated function";
}

const JAVA_MODIFIERS = ["public", "protected", "private", "abstract", "static", "final", "sealed", "strictfp", "synchronized", "native", "default", "transient", "volatile"];
export const javaType = byKeyword({ class: "Class", interface: "Interface", enum: "Enum", record: "Record", "@interface": "Annotation interface" }, JAVA_MODIFIERS);

/** A constructor has no type before its name, and a record's compact one has no parameters either. */
export function javaMethod(text: string): string {
  const typed = withoutModifiers(afterGroupOf("<", withoutModifiers(text, JAVA_MODIFIERS)), []);
  const name = FIRST_NAME.exec(typed)?.[0];
  return name !== undefined && /^\s*(?:\(|$)/.test(typed.slice(name.length)) ? "Constructor" : "Method";
}

/** An enum's constant has no type, and a record's component no `;`, which a field always ends with; a text cut short tells neither. */
export function javaField(text: string): string | null {
  const declared = withoutModifiers(text, JAVA_MODIFIERS);
  const name = FIRST_NAME.exec(declared)?.[0];
  if (name === undefined) return null;
  if (/^\s*(?:[({]|$)/.test(declared.slice(name.length))) return "Enum constant";
  if (declared.endsWith(";")) return "Field";
  return declared.endsWith("…") ? null : "Record component";
}

const C_MODIFIERS = ["typedef", "static", "const", "extern", "__attribute__", "_Alignas", "alignas"];
export const cType = byKeyword({ struct: "Struct", union: "Union", enum: "Enumeration" }, C_MODIFIERS);
const CPP_MODIFIERS = [...C_MODIFIERS, "template", "inline", "export"];
export const cppType = byKeyword({ class: "Class", struct: "Struct", union: "Union", enum: "Enumeration", namespace: "Namespace" }, CPP_MODIFIERS);

const CPP_METHOD_MODIFIERS = [...CPP_MODIFIERS, "explicit", "constexpr", "consteval", "virtual", "friend"];
/** The words that may follow a constructor's parameters. */
const CPP_AFTER_PARAMETERS = ["noexcept", "requires", "throw", "try"];

/** What the declaration names after its first parentheses, when those were a macro's or a part of its type, as in `decltype(auto) begin()`. */
function cppNamedAfter(text: string): "Destructor" | "Member function" | null {
  let rest = text;
  for (;;) {
    rest = withoutModifiers(rest.replace(/^(?:::|[*&\s])+/, ""), CPP_METHOD_MODIFIERS);
    if (rest.startsWith("~")) return "Destructor";
    const word = FIRST_NAME.exec(rest)?.[0];
    if (word === undefined || CPP_AFTER_PARAMETERS.includes(word)) return null;
    rest = afterGroupOf("<", rest.slice(word.length).trimStart());
    if (word === "operator" || rest.startsWith("(")) return "Member function";
  }
}

/** A constructor or a destructor has no type before its name, which repeats its class's when it is defined outside it. */
export function cppMethod(text: string): string {
  const path: string[] = [];
  let rest = withoutModifiers(text, [...CPP_METHOD_MODIFIERS, "requires"]);
  for (;;) {
    const segment = new RegExp(`^~?\\s*${NAME}`, "u").exec(rest)?.[0];
    if (segment === undefined || segment === "operator") return "Member function";
    path.push(segment);
    rest = afterGroupOf("<", rest.slice(segment.length).trimStart());
    if (!rest.startsWith("::")) break;
    rest = rest.slice(2).trimStart();
  }
  const [name, around] = [path.at(-1)!, path.at(-2)];
  if (!rest.startsWith("(")) return "Member function";
  if (name.startsWith("~")) return "Destructor";
  if (around === undefined) return cppNamedAfter(afterGroup(rest)) ?? "Constructor";
  return around === name ? "Constructor" : "Member function";
}

export const perlFunction = byKeyword({ sub: "Subroutine", method: "Method" });
export const sqlFunction = byKeyword({ function: "Function", procedure: "Procedure", trigger: "Trigger" });
