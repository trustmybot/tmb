# TypeScript, TSX and JavaScript

The code graph's rules for the files GitHub Linguist's list and rules call TypeScript (`.ts`, `.mts`, `.cts`), TSX (`.tsx`) and JavaScript (`.js`, `.mjs`, `.cjs`, `.jsx` and Linguist's other JavaScript endings), trustmybot/tmb#154. One set of rules ([rules.ts](rules.ts)) serves all three grammars ([index.ts](index.ts)).

## What counts as a function

Every node that has a body, the same set the TypeScript compiler calls function-like:

- a function declaration or expression, and a generator of either kind;
- an arrow function;
- a method of a class or of an object literal, with constructors, getters and setters.

A signature with no body (an overload, an abstract method, a declaration in a `.d.ts`) is not a function.

A function with no name of its own is still one node. It is named by where it is used, such as "callback of `map`", and its owner is the nearest named symbol around it.

## What counts as a field

Every field a class declares whose value is no function, in a class declaration or a class expression: an instance or a `static` field, a `#private` field under its name as written, a `declare` or `readonly` field, and one with no initial value. A constructor's parameter property, `constructor(private owner: User)`, is a field of its class too, and its lines are the parameter's. A field is one node held by its class and named through it, as `Cart.items`. A field of a class expression is named on its own, as that class's methods are.

A field whose value is a function, `onChange = () => {}`, is a method, not a field. A property of an interface, of an object type or of an object literal is no field: it stores nothing on a class. A field is no scope: a call in its initial value belongs to its class.

## A repair of one parser misreading

tree-sitter-typescript 0.23 reads a `<` that starts a line as type arguments of the type on the line before. A generic call signature on its own line in an interface then breaks the parse to the end of the file, and every function after it is lost (trustmybot/tmb#247). [repair.ts](repair.ts) writes a `;` over the space before each such `<`, so every line and column stays where it was, and keeps the repaired tree only when it has fewer errors. It runs for TypeScript and TSX only. It goes when the parser is fixed upstream.

## How a call's name is looked up

As the language looks it up (trustmybot/tmb#246): the function's own names and parameters, the functions and blocks around it, then the file and its imports. The first place that has the name decides. A parameter or a variable of a function or block there is no node of the repo, so the call is not resolved. A function declared there is resolved to. At the file, a call resolves to a function the file declares, and to global variables too: each name a `const`, `let` or `var` statement of the file declares, a destructuring included, whatever its value (trustmybot/tmb#332). That holds through an import, an import under a new name and a re-export as well. So is a `var` written in a block or a loop's head at file level: no function holds it, so the whole file sees it and it is a global variable (trustmybot/tmb#341). A name a `let` or `const` of a loop or a block, or a `catch`, binds at file level is no node, so its call is not resolved.

A name imported as `import { a as b }` is looked up by `a` in the file that import names, never through another import of an `a`. That holds for a class under its new name too: as the object of a call (`b.m()`), as a parent (`extends b`) and as a declared type (trustmybot/tmb#287). A bare or imported name never resolves to a class's method of that name (trustmybot/tmb#242).

A call on `this` is looked up in its class and the class's parents only, never among the file's names or imports. The first class that has the name decides: a field with no function value, a signature with no body, a constructor's parameter property, or a name the class's own methods assign on `this` and its body does not declare, stops the lookup, so the call is not resolved (trustmybot/tmb#287). Outside a named class, a call on `this` is not resolved.

Each class is its own symbol, so two classes of one name in one file stay two. A name that names both, such as a call on `this` in either, is not resolved.

## Where a call goes

Every call or construction written in a function is in one of three states (trustmybot/tmb#252): resolved to a definition of the repo, external, or unresolved. A call is what the grammar writes as one: a call, a `new`, a tagged template, `import(…)`, `super(…)`. `import("m")` in a type, as in `let d: import("m").T` or `x as import("m").T`, runs nothing and is no call (trustmybot/tmb#426). A name in parentheses is that name, so `(f)()` is a call of `f` and `(obj.m)()` a call of `m` on `obj`, each looked up as the plain call is. tree-sitter-typescript 0.23 reads a generic call whose type argument is an import type, `use<import("m").T>(a)`, as comparisons with no parse error; the rules read that shape as the call of `use` the compiler sees, and its import type as no call. A call whose callee is no name, such as `f()()`, is named by its callee's text and is unresolved.

A call is external only on the same proof an edge needs. Its name, or the name it is called on in `x.f()`, is looked up as above and ends at either:

- an import of a module that names no file of the repo and none of its own code, the same answer that makes the import no miss; or
- a global value of the compiler's default library, with no declaration of that name anywhere in the file and none at the top of any file of the repo, since a script's top-level names are globals too. On `x.f()`, the library must declare a callable `f` on `x`.

[globals.ts](globals.ts) holds those globals. [globals.gen.ts](globals.gen.ts) writes it from the TypeScript compiler at the version tmb pins for type-based resolution, a development dependency of tmb; run it after the pin moves. A test fails when the two differ. A method called on any other value, a parameter say, is unresolved: the graph does not guess a receiver's type.

## Which settings key a read names

A static key read on the name a default or namespace import of a `.json` file binds, `pkg.a.b` or `pkg["a"]`, states a read of the key `a.b` of that file, when the scope rules above prove the name is that import; the build links it to the key ([CODE_GRAPH.md, "Settings keys"](../../../../../docs/architecture/CODE_GRAPH.md#settings-keys)). [settings-reads.test.ts](../../../../../tests/unit/engine/graph/settings-reads.test.ts) holds its cases.

## A string's value for SQL

A string, a template string or a `+` join of them is handed to SQL's reader whole ([../sql/README.md, "SQL in strings"](../sql/README.md#sql-in-strings)). An interpolation `${name}`, or an operand of a `+` join that is a plain name, is replaced by a constant's value when the scope rules above prove the name is a `const` of the file itself, the only binding of that name in the file, whose value is a string, a template string or a `+` join of those (trustmybot/tmb#309). That value is read by the same rule, so a constant inside a constant resolves too, up to `CONSTANT_DEPTH_MAX` deep in [rules.ts](rules.ts); a constant that reaches itself again stays a hole there. Each constant's value is built once for the file, and only for a string about to be read as SQL: one that starts like a statement, or with a hole a constant may fill. A value built from constants is at most `CONSTANT_LENGTH_MAX` long, beside it: a constant whose value would pass it stays a hole, as a name that is no constant does, and a string its constants would make longer is read with its holes. Nothing is run: the value is read from the source. Every other interpolation stays the placeholder word: a call, a member access, a parameter, a `let` or `var`, an imported name, a name the file binds more than once, one a nearer scope binds again, and a `const` bound to anything but a string. The reading is decided per statement of the string as written: the string with its holes is cut into its statements where the SQL parser says each starts and ends, and each statement is filled in with its constants and read on its own, the way the string as written reads (separated by GO or `/` lines or not, worked out once from the string as written, since a statement cut out of it has no such line left). Its edges and nodes are the filled-in reading, plus what the reading with holes named: every edge and node of the reading with holes that names its table, view or routine and is not already there with the same source, kind and target, on the line of the reading with holes. An edge of the reading with holes to the store alone, which stands for a hole where a table's name would be, is kept only when the filled-in text gives no edge and no node. So a string with constants loses no edge to a named table it gave with holes. A hole whose value holds several statements, or the end of one and the start of another, is still inside the one statement it is written in, so everything its value gives belongs to that statement; no statement is ever matched to another. Each edge and node takes the line of the file its statement is written on: a constant's value counts as written on the line of its hole, so a value of several lines shifts no statement after it, and a statement that starts inside a constant is on the line of its hole. The constant's text itself is never changed to make lines agree, since a `--` comment or a quoted string in it would change meaning. [sql-constants.test.ts](../../../../../tests/unit/engine/graph/typescript/sql-constants.test.ts) holds its cases.

## Its tests

[functions.test.ts](../../../../../tests/unit/engine/graph/typescript/functions.test.ts) checks the rules on fixtures and on tmb's own repo. [coverage.ts](coverage.ts) compares them against the TypeScript compiler, a second and independent parser: every function the compiler finds must be one node of the graph, and the graph must hold no other. [fields.test.ts](../../../../../tests/unit/engine/graph/typescript/fields.test.ts) checks the fields the same way, against the compiler's class property declarations and parameter properties.

[edges.test.ts](../../../../../tests/unit/engine/graph/typescript/edges.test.ts) checks the edges (trustmybot/tmb#242): every cross-file `calls` and `instantiates` edge the graph makes with resolution `exact` must name a declaration the TypeScript compiler gives for that name, by file and overlapping lines: the compiler's answer for the reference at the edge's position, where the name it resolves is written, for a call and for a use that is no call alike, such as a function passed as a value or a parent class (trustmybot/tmb#357). [typescript_edges.ts](../../../../../tests/benchmark/typescript_edges.ts) builds the graph as tmb does and the compiler's program over the same commit. An edge the graph did not make is no failure; an edge the compiler cannot answer for is counted, not judged. An edge where the compiler names only a declaration outside the repo is wrong, since every edge of the graph is into the repo (trustmybot/tmb#287). The same test checks the call states: each function's resolved, external and unresolved calls add up to the calls and constructions the compiler finds written in it, and no call put external is one the compiler finds declared in it. A call in a class body outside its methods, such as a field's initial value, counts for the class. Both tests run on tmb's own repo and on hono pinned ([tests/lib/pinned-repo.ts](../../../../../tests/lib/pinned-repo.ts)).
