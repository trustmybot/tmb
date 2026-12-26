// The word for a piece of code: what each language's own documentation calls a declaration, read from the
// declaration's text as the code graph stores it, and the graph's general word where that text does not say.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import { codeWord, LANGUAGES } from "../../../src/dashboard/graph/code-words.ts";

const { CODE_ICONS } = (await import(path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "views", "code", "knowledge.tsx"))) as { CODE_ICONS: { icon: unknown; words: string[] }[] };

setDefaultTimeout(30_000);

type Declaration = [kind: string, signature: string, word: string];

const TYPESCRIPT: Declaration[] = [
  ["type", "class D", "Class"],
  ["type", "export abstract class Interface", "Class"],
  ["type", "abstract class Interface<T> extends Enum", "Class"],
  ["type", '@Dec({ kind: "interface", of: ")" }) @other export class enum_', "Class"],
  ["type", "export default class", "Class"],
  ["type", "interface Class", "Interface"],
  ["type", "export declare interface Reader<T extends class_>", "Interface"],
  ["type", "/* class */ interface Reader", "Interface"],
  ["type", 'type T<K> = { a: K; kind: "class" };', "Type alias"],
  ["type", "const enum E", "Enum"],
  ["type", "declare enum E2", "Enum"],
  ["type", "namespace NS", "Type"],
  ["function", "const größe = () =>", "Function"],
  ["function", "async function* constructor()", "Function"],
  ["method", "constructor(public id: number)", "Constructor"],
  ["method", "private constructor()", "Constructor"],
  ["method", "static constructor()", "Method"],
  ["method", "constructorOf(x: number)", "Method"],
  ["method", "@cache() load()", "Method"],
  ["method", "get size()", "Method"],
  ["field", "static readonly x = 1", "Property"],
  ["global_variable", "const MAX = 3;", "Constant"],
  ["global_variable", "export declare const { p, q } = obj;", "Constant"],
  ["global_variable", 'let constant = "const";', "Variable"],
  ["global_variable", "var v = 2;", "Variable"],
  ["global_variable", "constant = 2", "Variable"],
];

const DECLARATIONS: Record<string, Declaration[]> = {
  python: [
    ["type", "class A(Base, metaclass=Meta):", "Class"],
    ["type", "@dataclass(frozen=True) class Struct:", "Class"],
    ["function", "async def f():", "Function"],
    ["function", "lambda x:", "Function"],
    ["method", "def __init__(self):", "Method"],
    ["field", "x: int = 1", "Attribute"],
    ["field", "self.y = 1", "Attribute"],
    ["global_variable", "MAX = 3", "Global variable"],
  ],
  typescript: TYPESCRIPT,
  tsx: TYPESCRIPT,
  javascript: [
    ["type", "class C", "Class"],
    ["function", "function f()", "Function"],
    ["method", "constructor()", "Constructor"],
    ["method", "m()", "Method"],
    ["field", "#p = 1", "Property"],
    ["global_variable", "const MAX = 3;", "Constant"],
    ["global_variable", "let n = 1;", "Variable"],
  ],
  go: [
    ["type", "type Shape interface { Area() float64; fmt.Stringer }", "Interface"],
    ["type", 'type S[T any] struct { c string `json:"interface"` }', "Struct"],
    ["type", "type Set[K comparable, V interface{ ~[]int }] struct { m map[K]V }", "Struct"],
    ["type", "type Empty struct{}", "Struct"],
    ["type", "G1 struct { q int }", "Struct"],
    ["type", "G2 interface { M() }", "Interface"],
    ["type", "type interfaceOf int", "Type"],
    ["type", "type Kilos int", "Type"],
    ["type", "type F func(struct{}) interface{}", "Type"],
    ["type", "type M map[string]struct{ a int }", "Type"],
    ["type", "type P *struct{ a int }", "Type"],
    ["type", "type Row [N * 2]struct{ a int }", "Type"],
    ["type", "type Al = struct{ a int }", "Alias"],
    ["type", "type Al[T any] = S[T]", "Alias"],
    ["function", "func main()", "Function"],
    ["method", "func (s *S[T]) Area() float64", "Method"],
    ["field", "a, b int", "Field"],
    ["global_variable", "const Max = 3", "Constant"],
    ["global_variable", "var x int", "Variable"],
    ["global_variable", "A Kind = iota", "Constant"],
    ["global_variable", "B, C", "Constant"],
    ["global_variable", 'y = "iota"', "Variable"],
    ["global_variable", "constant = 1", "Variable"],
  ],
  rust: [
    ["type", "pub(crate) struct S<T>", "Struct"],
    ["type", "pub(in crate::shop) enum E", "Enum"],
    ["type", "#[derive(Debug)] pub union U", "Union"],
    ["type", "pub unsafe trait T", "Trait"],
    ["type", "mod m", "Module"],
    ["type", "pub type Al = S<u8>;", "Type alias"],
    ["type", "structure!{}", "Type"],
    ["function", "pub(in crate::m) async unsafe fn f()", "Function"],
    ["method", "fn m(&self);", "Method"],
    ["method", "pub fn go<'a, F: Fn(u8) -> u8>(&'a mut self, f: F)", "Method"],
    ["method", "fn take(mut self: Box<Self>)", "Method"],
    ["method", 'pub unsafe extern "C" fn raw(self)', "Method"],
    ["method", "pub const fn new() -> Self", "Associated function"],
    ["method", "fn with(selfish: u8)", "Associated function"],
    ["method", "fn f(#[x] &self)", "Method"],
    ["method", "fn f(#[cfg(a)] #[doc = \"]\"] &'a mut self, b: u8)", "Method"],
    ["method", "fn f(#[x] a: u8)", "Associated function"],
    ["method", "fn f(#[x] a: u8, #[self] b: u8)", "Associated function"],
    ["method", "fn cut<T: Fo", "Method"],
    ["method", "fn cut(#[cfg(any(a, …", "Method"],
    ["field", "pub(crate) krate: u8", "Field"],
    ["field", "r#const: u8", "Field"],
    ["field", "constant: u8", "Field"],
    ["field", "pub const K: u8 = 1;", "Constant"],
    ["field", "pub(in crate::shop) static PATH: u8 = 0;", "Static"],
    ["global_variable", "pub static mut COUNT: u8 = 0;", "Static"],
    ["global_variable", "pub const MAX: u8 = 3;", "Constant"],
  ],
  java: [
    ["type", '@Deprecated(since = "interface") public abstract sealed class A<T extends Comparable<T>> extends B', "Class"],
    ["type", "static final class Interface", "Class"],
    ["type", "public non-sealed class Open extends A", "Class"],
    ["type", "@java.lang.Deprecated public interface Shape", "Interface"],
    ["type", "public enum Mood", "Enum"],
    ["type", "record R(int x, @Nonnull String y)", "Record"],
    ["type", "public @interface Ann", "Annotation interface"],
    ["function", "() ->", "Function"],
    ["method", "@Override public String toString()", "Method"],
    ["method", "public <T extends Comparable<T>> T pick(T a)", "Method"],
    ["method", "default void d()", "Method"],
    ["method", '@Named("A(") public A(int x)', "Constructor"],
    ["method", "<U> A(U u)", "Constructor"],
    ["method", "R", "Constructor"],
    ["field", "@Inject private int a, b;", "Field"],
    ["field", 'public static final String K = "ONE";', "Field"],
    ["field", "private static final Map<String, List<Integer>> TABLE = Map.of(…", "Field"],
    ["field", "HAPPY", "Enum constant"],
    ["field", "@Old TWO(2)", "Enum constant"],
    ["field", "@Nonnull String y", "Record component"],
  ],
  c: [
    ["type", "struct jar", "Struct"],
    ["type", "struct __attribute__((packed)) enum_like", "Struct"],
    ["type", "union", "Union"],
    ["type", "enum lid", "Enumeration"],
    ["function", "struct S *g(void)", "Function"],
    ["field", "union { int b; } u;", "Member"],
    ["global_variable", "static const int MAX = 3;", "Variable"],
  ],
  cpp: [
    ["type", "class Other : public Shelf", "Class"],
    ["type", "template <class T, typename U = struct X> struct TS", "Struct"],
    ["type", "union U", "Union"],
    ["type", "enum class EC : int", "Enumeration"],
    ["type", "inline namespace v1", "Namespace"],
    ["function", "auto lam = [](int a) { return a; };", "Function"],
    ["method", "explicit C(T t) : a(1)", "Constructor"],
    ["method", "C<int,int>::C()", "Constructor"],
    ["method", "Out::Inn::Inn()", "Constructor"],
    ["method", "C(int a) noexcept(noexcept(T(a))) : a(a), b(f(1))", "Constructor"],
    ["method", "C(T t) requires (sizeof(T) > 1) : a(t)", "Constructor"],
    ["method", "C(T t) requires std::integral<T> && fits<T>(1)", "Constructor"],
    ["method", "template <class T> requires (sizeof(T) > 1) C(T t)", "Constructor"],
    ["method", "C() try : a(f(1))", "Constructor"],
    ["method", "C() __attribute__((cold));", "Constructor"],
    ["method", "C(const C&) = default;", "Constructor"],
    ["method", "C::C(int a) LOCKS(mu)", "Constructor"],
    ["method", "EXPORT_API(void) ~C()", "Destructor"],
    ["method", "decltype(auto) begin()", "Member function"],
    ["method", "decltype(auto) begin() noexcept(true)", "Member function"],
    ["method", "decltype(a)::type& at(int i)", "Member function"],
    ["method", "decltype(a) operator+(int i)", "Member function"],
    ["method", "EXPORT_API(int) f()", "Member function"],
    ["method", "EXPORT_API(int) C::f()", "Member function"],
    ["method", 'DEPRECATED("f(") static std::vector<int> *f()', "Member function"],
    ["method", "virtual ~Plot() = default;", "Destructor"],
    ["method", "Circle::~Circle()", "Destructor"],
    ["method", "int Meter::Level()", "Member function"],
    ["method", "operator bool() const", "Member function"],
    ["method", "C& operator=(const C& o)", "Member function"],
    ["method", "DBTest_Empty_Test::TestBody void ()", "Member function"],
    ["field", "static const int K = 1;", "Member"],
    ["global_variable", "constexpr int cx = 1;", "Variable"],
  ],
  perl: [
    ["function", "sub method", "Subroutine"],
    ["function", "method m", "Method"],
    ["global_variable", "MAX => 3", "Constant"],
  ],
  bash: [["function", "f()", "Function"]],
  sql: [
    ["function", "procedure trigger", "Procedure"],
    ["function", "function shelf_total", "Function"],
    ["function", "trigger crate_gone", "Trigger"],
  ],
  css: [["selector", "", "Selector"]],
  html: [["selector", "", "Selector"]],
  vue: [["selector", "", "Selector"]],
  svelte: [["selector", "", "Selector"]],
  scss: [["selector", "", "Selector"]],
  less: [["selector", "", "Selector"]],
  json: [["setting", "", "Member"]],
  yaml: [["setting", "", "Key"]],
  toml: [["setting", "", "Setting"]],
};
const CASES = Object.entries(DECLARATIONS).flatMap(([lang, declarations]) => declarations.map((declaration) => [lang, ...declaration] as const));

const GENERAL: [kind: string, word: string][] = [
  ["type", "Type"], ["function", "Function"], ["method", "Method"], ["field", "Field"], ["global_variable", "Variable"],
  ["selector", "Selector"], ["setting", "Setting"], ["data_source", "Data source"], ["file", "File"], ["some_macro", "Some macro"],
];

describe("the word for a piece of code", () => {
  test.each(CASES)("%s: a %s written `%s` is a %s", (lang, kind, signature, word) => {
    expect(codeWord({ lang, kind, signature })).toBe(word);
  });

  test("of a language the table does not hold, or of no language, is the graph's general word", () => {
    for (const lang of ["ini", "dotenv", "constructor", null]) {
      expect(GENERAL.map(([kind]) => [kind, codeWord({ lang, kind, signature: "class A" })])).toEqual(GENERAL);
    }
  });

  test("is the graph's general word where the text says nothing", () => {
    for (const lang of ["typescript", "go", "rust", "java", "c", "cpp", "python"]) expect(codeWord({ lang, kind: "type", signature: "" })).toBe("Type");
    for (const lang of ["typescript", "go", "rust"]) expect(codeWord({ lang, kind: "global_variable", signature: "" })).toBe("Variable");
  });
});

describe("the table of the languages", () => {
  test("links each language to the official pages its words were read on, and each has its declarations above", () => {
    expect(Object.keys(LANGUAGES).sort()).toEqual(Object.keys(DECLARATIONS).sort());
    for (const { pages } of Object.values(LANGUAGES)) {
      expect(pages.length).toBeGreaterThan(0);
      for (const page of pages) expect(page).toStartWith("https://");
    }
  });

  test("gives every word an icon, and no two words of one language the same one", () => {
    const iconOf = new Map(CODE_ICONS.flatMap(({ icon, words }) => words.map((word) => [word, icon] as const)));
    for (const [lang, declarations] of Object.entries(DECLARATIONS)) {
      const words = [...new Set([...declarations.map(([, , word]) => word), "File", "Folder"])];
      expect({ lang, without: words.filter((word) => !iconOf.has(word)) }).toEqual({ lang, without: [] });
      expect({ lang, icons: new Set(words.map((word) => iconOf.get(word))).size }).toEqual({ lang, icons: words.length });
    }
  });
});
