# Python

The code graph's rules for the files GitHub Linguist's list and rules call Python (trustmybot/tmb#154): `.py`, `.pyi`, `.pyw` and Linguist's other Python endings and file names, and a file whose first line names python. They are read through tree-sitter's Python grammar ([index.ts](index.ts)).

## What it reads

- Classes, functions and methods, each with its docstring and its container.
- Module-level constants.
- Each class's fields (trustmybot/tmb#312), one node per name, held by the class and named `Class.name`: a name the class body assigns (`x = 1`, `x: int = 1`, `x: int` alone, a tuple element, `x += 1`), and an attribute a method assigns on its first parameter (`self.x`, `cls.x`), outside a `@staticmethod` and any function or class nested in the method. A name the class defines as a method or accessor is none, nor is a name its body binds to a `lambda`. The node spans the first assignment in the class body, else the first on the first parameter. A class inside a function or another class is no node, so it has no fields.
- Imports, with the alias each one binds. An import inside a function holds only inside that function.
- Calls. A name is looked up as Python looks it up: the function's own names and parameters, the functions around it, then the module and its imports. A name bound there to no function of the repo, such as a parameter or a variable, is not resolved. A call resolves to module-level data too, each name an assignment written directly at module level binds, whatever its value, in the module and through an import (trustmybot/tmb#332).
- A class body binds names too, its imports included, for the statements directly in it. They are not seen inside its methods, lambdas and comprehensions, since a class body is no scope around them; a comprehension's first iterable is evaluated in the class body (trustmybot/tmb#287).
- A name imported as `from m import a as b` is looked up by `a` in `m`, as a call, as the object of a call and as a base.
- A call through `self` or `cls` is a call of a method of the class or of one of its parents. The first class that has the name decides: an attribute of the class body, an annotation with no value, or a name its methods assign on `self` or `cls`, stops the lookup, so the call is not resolved. A base class is resolved as an instantiation.
- Each class, function and method is its own symbol, so two of one name in a module, such as one under `if` and one under `else`, stay two. A name that names both is not resolved.
- An `@overload` stub is no symbol: the one definition that runs is, and a call of the name resolves to it (trustmybot/tmb#368). A stub is a definition decorated with `overload` of `typing` or `typing_extensions`, looked up as Python looks up the decorator: a name an import of `overload` from either binds, or `overload` of a name bound to either module. A decorator that only shares the name is not it. Stubs that no definition of their name follows in their module or class body, as in a `Protocol`, are one symbol together, from the first stub to the last: a function or method with only a declaration.
- Every call is resolved, external, or unresolved (trustmybot/tmb#252). It is external only when its name, or the name it is called on in `x.f()`, is looked up as above and ends at:
  - an import of a module bound once at the top of the module, or in the function, that is not relative and that no file of the repo could be: no `a/b.py` and no folder `a/b/` anywhere in the repo for `a.b`, since Python finds a module in any folder on its search path; or
  - a name of Python's `builtins` module, past every class body around the call and a module that binds it nowhere and has no `from m import *`. On `x.f()`, the builtin must have a callable `f`.

  [builtins.ts](builtins.ts) holds the builtins. [builtins.gen.ts](builtins.gen.ts) writes it from the Python on PATH, and names that Python's version. A test fails when the two differ, and is skipped, saying why, without that Python. A base class is no call.

Every function as a node, with its fixtures and a coverage test of its own, comes with trustmybot/tmb#141.

## The fixture module

pytest fills a test's parameter `app` with the fixture named `app`. No type checker knows that, so pyright gives no answer for `app.route()` or `client.get()` in a test, and the call stays unresolved. The fixture module tells pyright each such parameter's type, and pyright answers the calls ([fixtures.ts](fixtures.ts), run by [tool.ts](tool.ts) before it asks any call). It is part of type-based resolution with pyright alone. pyright's answer stands: the module only changes what pyright reads, in memory, and nothing on disk changes.

### What it reads

The repo's test files as pytest's discovery finds them, each read through pyright's own syntax tree: the `.py` files `python_files` matches, `test_*.py` and `*_test.py` by default, and every `conftest.py`, which pytest always reads.

pytest's `python_files`, `python_classes` and `python_functions` come from the repo's pytest config, read as pytest reads it with the repo's top as its rootdir ([Configuration file formats](https://docs.pytest.org/en/stable/reference/customize.html#configuration-file-formats), [Changing naming conventions](https://docs.pytest.org/en/stable/example/pythoncollection.html#changing-naming-conventions)): `pytest.ini`, then `.pytest.ini`, then `pyproject.toml`'s `[tool.pytest.ini_options]`, then `tox.ini`'s `[pytest]`, then `setup.cfg`'s `[tool:pytest]`. The first file with a pytest section gives them; a `pytest.ini` wins even with none, as pytest takes it. A setting the file leaves out, or no such file at all, keeps pytest's default. A value is split as pytest splits it, by whitespace with quotes, over indented continuation lines; a TOML list is taken as it is. A `python_files` glob with no `/` matches the file's name, one with a `/` its path, as `fnmatch` matches; a `python_classes` or `python_functions` option matches a name it prefixes, or a name its glob matches when it holds `*`, `?` or `[`.

- For example, a `pytest.ini` with `python_files = check_*.py`, `python_classes = Suite` and `python_functions = check` makes `def check_one(app)` and `class Suite: def check_two(self, app)` in `tests/check_a.py` tests, and their `app.route()` resolves; `def test_b(app)` in `tests/test_b.py` is then no test, as pytest no longer collects the file, and its call stays unresolved.
- Edge case: a `pyproject.toml` that sets `python_files` too is not read when a `pytest.ini` is there, even an empty one. Only the config at the repo's top is read: a `-c` or `--rootdir` on pytest's command line, a rootdir below the repo's top, `testpaths` and pytest 9's `[tool.pytest]` table are not.

### The rules

They are pytest's own ([How to use fixtures](https://docs.pytest.org/en/stable/how-to/fixtures.html), [conftest.py: sharing fixtures across multiple files](https://docs.pytest.org/en/stable/reference/fixtures.html#conftest-py-sharing-fixtures-across-multiple-files), [Conventions for Python test discovery](https://docs.pytest.org/en/stable/explanation/goodpractices.html#conventions-for-python-test-discovery), [Marking whole classes or modules](https://docs.pytest.org/en/stable/example/markers.html#marking-whole-classes-or-modules)), never one repo's.

1. **Find the fixtures.** A fixture is a def decorated by any decorator whose last dotted name is `fixture`: `@pytest.fixture`, `@pytest.fixture(...)`, `@pytest_asyncio.fixture`. It is named by its `name=` argument, else by the def's name. Of two defs of one name in one module or class body, the later one is the fixture, as Python binds the name.
2. **Find the consumers and resolve their parameters.**
   - A class's bases are named by pyright's definition at each base, and ordered as Python orders them, its method resolution order (C3 linearization). The order holds only classes of the repo: a base outside the repo, such as `object`, is skipped, for the fixture lookup and for the `__init__`/`__new__` check alike. A class with a base pyright does not name as one class of the repo, or with no order, gets no annotation at all, nor do its subclasses and the classes inside it: the module never guesses.
   - The consumers are the test functions and the fixtures themselves. A test function is a def `python_functions` matches, `test*` by default, in a test file other than `conftest.py`: at its top, or a method of a class pytest collects. pytest collects a class `python_classes` matches, `Test*` by default, with no `__init__` or `__new__` in it or in any class of its order, inside such classes alone. A fixture at a module's top is a consumer, and a fixture method only in a class pytest collects: pytest registers a class's fixtures only from a collected class, so a fixture method in any other class is no fixture, unless a collected class inherits it.
   - A parameter is no fixture when it has a default, is `self` or `cls` first in a method, is already annotated, is `*args` or `**kwargs`, or is a name `pytest.mark.parametrize` gives the function, a class around it or any class of that class's order (since pytest 7.2 a class's marks apply to its subclasses), or every test of the module. A module or a class gives marks by a decorator or by `pytestmark` in its body: `pytestmark = ...` or `pytestmark: list = ...`, a mark alone or a list, extended by `pytestmark += [...]`. A tuple gives none: pytest raises on it. The names are the mark's first argument or `argnames=`: one string of names split by commas, or a list or tuple of strings.
   - A parameter is looked up in pytest's order: a class step for each class around it, innermost first, then the same module, then `conftest.py` in the same folder, then in each folder above. pytest registers a class's fixtures from the attributes of an instance of the collected class, and Python's attribute lookup takes each name from the first class of the method resolution order whose body binds it. So a class step takes the name from that first class alone, and no later class of the order is read:
     - When that binding is a fixture, it is the answer, over a `conftest.py` fixture of the same name. A binding is a def, a fixture or not, or any other binding in the class body: an assignment, a `for` or `with` target, an import, a nested class. A fixture renamed by `name=` binds its fixture name in its class, as long as its def is still the last binding of its own name there.
     - When that binding is no fixture, the class step gives nothing, and the lookup goes on outward.
     - When that binding is the consumer itself, a fixture that takes a parameter of its own name, the whole class step is skipped, and the lookup goes on to the class around it or the module, as a fixture overrides another.
   - For example, `tests/conftest.py` has `app()` returning `App()`, `shop/sub.py` has `class SubApp(App)` overriding `route`, and `tests/test_ov.py` has `class TestBase` with a fixture method `def app(self): return SubApp()`.
     - `class TestMore(TestBase): def test_y(self, app)`: pytest gives `test_y` TestBase's `SubApp`, so `app.route()` resolves to `SubApp.route`. A base in another file is followed the same way.
     - (a) When `TestMore` also has its own `@pytest.fixture def app(self, app): return app`, that fixture asks for its own name, so it goes past the whole class step to `conftest.py`'s `App`, and `app.route()` in `test_y` resolves to `App.route`, not `SubApp.route`.
     - (b) When `class TestShadow(TestBase)` has a plain method `def app(self): return 1`, no class fixture `app` is registered for it, so its test gets `conftest.py`'s `App`, and `app.route()` resolves to `App.route`.
3. **Type each fixture by asking pyright.**
   - Each value the fixture's `return`s and `yield`s give is wrapped as `(_tmb_fx_N_K := value)` in an in-memory copy of its file, all in the same round, and pyright is asked the type definition at each `_tmb_fx_N_K`. A value that is a plain name is asked at the name itself. A bare `return` gives no value, a generator fixture's `return X` (one whose body has a `yield` or `yield from`) is not a value either, since pytest passes only what it yields ([yield fixtures](https://docs.pytest.org/en/stable/how-to/fixtures.html#yield-fixtures-recommended)), and a `return` or `yield` inside a nested def, lambda or class is not the fixture's own.
   - The type is kept only when pyright's answer for every value is exactly the same one class that is a node of the graph (CODE_GRAPH.md, "Node labels"), held by no function, so an import can name it. When two values give different classes, or one gives no such class, the fixture gets no type: a missed edge, never a wrong one. Classes are not merged into a common base: that would be inference, not pyright's answer. A type outside the repo gives no edge in the repo and is skipped.
     - For example, `def app(): if flag: return SubApp()` then `return App()` gets no type, so `app.route()` in a test is unresolved: pytest may pass either. `def app(): if flag: return App()` then `return App()` is typed `App`, and so is a fixture whose nested `def helper(): return SubApp()` is not its own.
     - For example, `def app(): yield App()` then `return SubApp()` is typed `App`: the `return` ends the generator, and its value never reaches a test.
     - Edge case: `def app() -> App:` with `return factory.make()` on one path and `return App()` on the other gets no type: the first value has no class, and the return annotation is not read for a fixture with more than one value.
   - A value that is a `yield from expr` is typed by what pyright says the delegation yields: `expr` is wrapped as `[_tmb_fx_N_K for _tmb_fx_N_K in (expr)]`, and pyright is asked the type definition of the element, which then counts as that value's class. When a fixture's one value is a `yield from` whose element is no one class of the graph, the fixture gets no type, its return annotation included.
   - A fixture that takes fixtures is typed in a later round, once its own parameters are typed, up to 4 rounds.
   - A fixture with a single value-bearing `return` or `yield` (or none), whose value pyright gives no class by then, is typed by its return annotation, asked of pyright, never read by its name: a def `def _tmb_dN(_tmb_g: <the annotation's expression>)` is appended to the copy, and pyright is asked the type definition of `_tmb_g`, or, for a generator fixture, of the element pyright gives when the def iterates `_tmb_g` (`async for` for an async generator). So `-> App` gives `App`, and `-> Iterator[App]`, `-> Generator[App, None, None]`, `-> AsyncIterator[App]` and `-> AsyncGenerator[App, None]` give `App`; `-> Optional[App]` is two types, and gives none. The value's class, when pyright gives one, comes first: `def sub() -> App: return SubApp()` is typed `SubApp`.
     - For example, `def app() -> Iterator[App]: yield factory.make()`, where `factory` is a package that is not installed, is typed `App`, and `app.route()` in a test resolves to `App.route`.
     - Edge case: the appended def sits at the module's top, so its annotation is read as the module reads it there: a fixture method whose annotation names a class body's own name gets no type from it, and an annotation with a type variable bound by the def's own parameters gives no class.
4. **Annotate and ask again.**
   - Each fixture parameter gets `: "_tmb_tK"`, and the copy of its file gets `from <module> import <Class> as _tmb_tK  # tmb fixture overlay` appended at its end, so no line moves. A class in the consumer's own file is named as it is, with no import. The module is the file's name under each folder above it that holds `__init__.py`.
   - pyright opens the copy in memory, and the calls of that file are answered from it. Each call's place is moved to where the copy holds it, and the answer is the call's.
   - An import pyright does not resolve to the fixture's class types nothing: that import's annotations are dropped.
   - pytest looks a fixture's own parameters up from the requesting test's scope, not from where the fixture's def sits ([Override a fixture on a test module level](https://docs.pytest.org/en/stable/how-to/fixtures.html#override-a-fixture-on-a-test-module-level)), so an override reaches every fixture that depends on it, but each fixture is typed once, from its def's scope. So for a consumer's parameter that resolves to fixture `F`, each of `F`'s parameters, and theirs in turn, is looked up from the consumer's scope and from the def's scope of the fixture that takes it. When the two give different fixtures whose types are not the same class, or either has no type, or the consumer parametrizes the name (a direct parametrization overrides the fixture of that name), the consumer's parameter gets no annotation, unless the type of the fixture that takes that parameter does not depend on it: a missed edge, never a wrong one. An override of the same class keeps it, `F`'s own parameters are not changed, and a cycle of fixtures is walked once.
   - Whether a fixture's type depends on a parameter is asked of pyright, only for each fixture, parameter and override some consumer's scope actually gives: the fixture's value is typed once more in a copy with that parameter left unannotated, once with it annotated `object`, any value, and once with it annotated with the override's class when the override has one. When pyright gives the fixture's own type each time, the override cannot change it, and the annotation stays. `object` is asked because pyright drops an unannotated parameter's unknown type from a union. A fixture typed by its return annotation keeps its type whatever its parameters hold. A fixture with more than one `return` or `yield` that gives a value (one inside a nested def, lambda or class is not its own) is never independent: its values are one class with the parameters it was typed with, and an override may lead to another path, so any override of its parameters drops the annotation.
     - For example, `tests/conftest.py` has `config()` returning `{}` and `app(config)` that does `if config.get('sub'): return App()` then `return App()`, and `tests/test_mod.py` overrides `config`. `app` is typed `App`, but with more than one value it is never independent, so `def test_m(app): app.route()` in `tests/test_mod.py` gets no edge; a module that overrides nothing still resolves to `App.route`.
     - For example, `tests/conftest.py` has `app()` returning `App()` and `ready(app)` returning `app`, and `tests/test_mod.py` overrides `app` to return `SubApp()`. In `def test_m(ready): ready.route()`, pytest runs `SubApp.route`, so `ready` is not annotated and `ready.route()` gets no `App.route` edge: with `app` unannotated, pyright gives `ready` no class. A test in a module that overrides nothing, or overrides `app` with another `App()`, still resolves to `App.route`. The same holds for a base class's fixture method `ready(self, app)` and a subclass that overrides `app`.
     - For example, `tests/conftest.py` has an untyped `settings()` returning a dict and `app(settings)` returning `App()`, and `tests/test_mod.py` overrides `settings`, with another dict or with a `SubSettings()`, or a test parametrizes `settings`. pyright gives `app` the class `App` with `settings` unannotated, `object` and `SubSettings`, so `app.route()` in that module's tests still resolves to `App.route`.
     - Edge case: a fixture `pick(settings)` returning `settings or App()` is `App` to pyright with `settings` unannotated, but `object | App` with it annotated `object`, so any override of `settings`, typed or not, drops `pick`'s annotation: pytest gives the override itself when it is truthy. The test is only as fine as pyright's answer: a value pyright types as `App` whatever `settings` holds keeps it.

### Example

```python
# tests/conftest.py
import pytest
from shop.app import App

@pytest.fixture
def app():
    return App()

# tests/test_routes.py
def test_index(app):
    app.route()
```

pyright names `App` as the type of `App()`, a class of the repo in `shop/app.py`. The copy of `tests/test_routes.py` pyright reads is:

```python
def test_index(app: "_tmb_t0"):
    app.route()
from shop.app import App as _tmb_t0  # tmb fixture overlay
```

and `app.route()` resolves to `App.route`. Without the module, it is unresolved.

### Edge cases

- A file whose inference depends on no overlaid file gets pyright's own answer for each of its calls, the one it gives without the module. A file that imports from or subclasses an overlaid file is answered with the overlay's types, as pyright infers them from the copy: `class TestBase` in `tests/test_base.py` with an autouse fixture method `def setup(self, app): self.app = app`, and `class TestMore(TestBase)` in `tests/test_more.py`, whose `self.app.route()` resolves to `App.route` although that file has no fixture parameter. A file that calls a conftest.py fixture directly, `client(None).get()`, gets its return type the same way. These are the answers at run time.
- A fixture that returns a class object, `return App`, is typed by what pyright's type definition names at the value: when it names the class `App`, the parameter is annotated as `App`, an instance, not the class object.
- A fixture whose value is a string, a path or an object of a package gets no type: its class is no node of the graph. A tuple is never one class, and is not asked.
- A class whose base pyright does not resolve to one class of the repo, such as an undefined name, a base built by a call or a `*bases`, is left unannotated, with its subclasses.
- Two fixtures of one name in one class order, one renamed by `name=` and bound under another def name, are not weighed as pytest's registration order weighs them: the first class of the order that binds the fixture name gives it.
- A class body's bindings are read in place order, as if every branch ran, by the binding walk the decorator module's [one-binding rule](#which-nested-def-a-def-returns) lists, `match` captures included.
- `metafunc.parametrize` in a `pytest_generate_tests` hook is not read: a name it gives is still taken for a fixture when one of that name is found.
- Fixtures from plugins (`pytest_plugins`, entry points) and pytest's built-in fixtures (`tmp_path`, `monkeypatch`) are not followed.
- A fixture that returns different classes on different paths, such as `SubApp()` and `App()`, gets no type, not their common base. `indirect=True` parametrize and `request.param` are not read.
- The cost is one more round of pyright's questions, for the copied files alone, and one more for each override a consumer's scope gives that the module must weigh, for the fixtures it reaches.

## The decorator module

A decorator runs where a function is defined, and the wrapper it returns runs at each call of the function, yet no call site names either. pyright resolves `@app.route("/")` to `App.route` and `index()` to `index`, and stops there. The decorator module adds what Python then runs to those answers ([decorators.ts](decorators.ts), run by [tool.ts](tool.ts) after [the fixture module](#the-fixture-module), on the texts it left pyright reading, so a receiver a fixture types gets an answer too). It is part of type-based resolution with pyright alone.

It infers no type: every def, receiver class and base it uses is pyright's answer about the name written there. It adds no call site. It only adds nodes to the answer of a call the graph already holds, and a nested def that is no node of the graph adds nothing.

### The rules

They are Python's own ([Function definitions](https://docs.python.org/3/reference/compound_stmts.html#function-definitions), [The Python 2.3 Method Resolution Order](https://docs.python.org/3/howto/mro.html)).

1. **Factory application.** A decorator written as a call, `@f(...)` or `@x.f(...)`, is a call the graph holds. When pyright resolves it to a def that returns a nested def, the call's answer also holds that nested def: Python calls what `f` returns with the decorated function.
   - Which nested def a def returns is read from pyright's answers, as [Which nested def a def returns](#which-nested-def-a-def-returns) states.
   - The optional-argument idiom, `if fn is None: return decorate`, is read by branch: `@f()` passes nothing by position, so that branch is taken; a bare `@f` passes the function, so it is skipped.
2. **Wrapper.** A call pyright resolves to a def whose outermost decorator returns a nested def also holds that nested def: the call runs the wrapper the decorator put in the def's place. A bare `@g` returns its wrapper directly; `@g(...)` returns a decorator, whose own nested def is the wrapper.
   - The decorator's def is pyright's definition at the decorator's name, kept only when the node's name is the name written: `@prop.setter`, answered with the getter `prop`, adds nothing.
   - A method's `self` or `cls` is skipped when finding the decorated function's parameter, except under a decorator pyright declares as `builtins.staticmethod`, however it is written (`@staticmethod`, `@builtins.staticmethod`).
3. **Attribute lookup.** For `X.attr`, a decorator or a call rule 1 or 2 extends, Python runs what its attribute lookup finds on `X`'s class. The module asks pyright the type definition at `X`, orders that class's bases as Python does (C3 linearization), each base by pyright's definition at it, and the first class whose body binds `attr` decides, by its last binding in body order, `if` and `try` blocks included. The module adds a def's nested defs only when that binding is the def pyright named. With no single receiver class, no known order, or no class binding the name, it adds them.

### Which nested def a def returns

Rules 1 and 2 need the nested defs, defined directly inside a def, that the def returns. The module does not guess them from the syntax of a `return`: it takes pyright's answer, or the standard library's documented behaviour, and nothing else ("A module supplies what the run time decides, never what the tool could infer", CODE_GRAPH.md). For each `return EXPR`, in the branches rule 1's `if fn is None` reading takes:

1. **pyright names the nested def.** pyright's definition of the name `EXPR`, or pyright's type of `EXPR`, a function type, is declared by a def nested in the def: that def is returned.
   - Example: `return wrapper` returns `wrapper`, even when `@functools.wraps(f)` gives it another type. With `def same(f): return f`, unannotated, `return same(inner)` returns `inner`: pyright infers `same` returns its argument.
   - **One binding.** A returned bare name `N` in def `D` counts only when `N` has exactly one binding in `D`'s own scope and that binding is a def nested directly in `D`. pyright's definition of a name lists every declaration of it in the scope, not those that reach the `return`, so a second binding of any kind gives nothing: another def or class, an assignment or augmented assignment, a walrus, written in `D` or in a comprehension in `D`, which binds in `D`'s scope ([PEP 572](https://peps.python.org/pep-0572/)), a `for`, `with` or `except` target, an import, a `del`, a `match` capture, as-pattern or `**rest` target, a `type` alias, or a parameter of that name. A `global N` or `nonlocal N` in `D`'s own body gives nothing too: the name is then another scope's, which another call may rebind. The bindings are read by the fixture module's binding walk of a scope (`scopeBindings` in [fixtures.ts](fixtures.ts), which also gives a class body's bindings), and the def must also be the one pyright names. This applies to pyright's type of the name and to rule 2's argument too, when it is a bare name. A missed edge is accepted over a wrong one: which binding reaches the `return` is code flow pyright owns.
   - Edge case: a walrus in a nested def's or lambda's default value, decorator or annotation binds in `D`'s scope and is not counted, so `N` can pass as bound once when it is bound twice. A wrong edge is then possible; it is very rare.
   - Edge case: the sync/async dual decorator, `if inspect.iscoroutinefunction(f):` defining `@functools.wraps(f) async def wrapper` and returning it, then a sync `def wrapper` returned after the `if`, binds `wrapper` twice: a call of a function it decorates gets neither wrapper.
   - Edge case: a `nonlocal wrapper` in a def nested in `D` at any depth, as `def reset(): nonlocal wrapper; wrapper = f`, can rebind `wrapper` from inside: `D` returns nothing, though `D`'s own scope binds the name once.
   - Edge case: `def inner(): ...`, `del inner`, `def inner(): ...`, `return inner` returns nothing, and so do `wrapper = other(wrapper); return wrapper` and `if DEBUG: wrapper = f` before `return wrapper`.
   - Edge case: `return REG.add(later)` returns nothing, when `add` is annotated `-> None`, returns nothing pyright types as `later`, or is outside the repo, as `id(later)` is. Only when pyright's type of the call is `later` is `later` returned.
2. **functools documents the result.** Else `EXPR` is a call pyright's definition of the callee places in the standard library's `functools`: `update_wrapper(wrapper, wrapped)` and `wraps(wrapped)(wrapper)` return `wrapper`, and `partial(func, ...)` returns a callable that calls `func` ([functools](https://docs.python.org/3/library/functools.html)). The nested def that argument gives, by rule 1 or 2, is returned.
   - Example: `return update_wrapper(wrapper_func, f)`, `return functools.update_wrapper(wrapped=f, wrapper=wrapper_func)`, `return functools.wraps(f)(wrapper_func)` and, after `from functools import partial as bind`, `return bind(do_replace, x)` each return the nested def.
   - Edge case: a function of the repo named `partial`, `return partial(do_replace, x)`, is not functools': pyright names the repo's def, and `do_replace` is returned only when rule 1 says so.
3. **Else nothing is returned.**
   - Example: `return decorate(fn)`, where `decorate(f)` returns `f` and `fn` is a parameter pyright does not type, returns nothing: `decorate`'s result is not `decorate`.
   - Edge case: the bare optional-argument idiom `@retry`, whose `retry(func)` does `return decorator(func)`, returns what pyright types `decorator(func)` as, so the wrapper inside `decorator` is a missed edge.

### Example

```python
# shop/app.py
class App:
    def route(self, rule):
        def decorator(f):
            return f
        return decorator

# shop/views.py
from shop.app import App

app = App()

@app.route("/")
def index():
    return 1
```

pyright resolves the call `route` at `@app.route("/")` to `App.route`. The module adds `App.route`'s nested `decorator`, which Python calls with `index`. With `def test_x(app)` and `app` a pytest fixture returning `App()`, the same call inside the test gets the same two nodes, through the fixture module's copy.

### Edge cases

- `class Blueprint(Base): route = lazy(Base.route)`, with `lazy` returning a `functools.wraps` wrapper. pyright follows the wrapper's typing and names `Base.route` at `@bp.route("/")`. Python's lookup on `Blueprint` finds the assignment, not the def, so `Base.route`'s nested decorator is not added; pyright's own answer stays. `class Plain(Base): pass` binds nothing of `route`, so `@plain.route("/")` gets `Base.route` and its nested decorator.
- A decorator returning its argument, `return f`, or another call's result, `return make(f)`, adds nothing.
- A bare `@g` line gets no edge: a bare decorator is a use, not a call (CODE_GRAPH.md, "What a call site is"), and the module adds no call site.
- A call pyright gives no answer, such as one on an unannotated parameter, gets nothing.
- A receiver that is no class, such as a module in `@shop.routes.route("/")`, gives no receiver class, and the nested def is added.
- Class decorators that return a new class, and a decorator bound to a variable first (`r = app.route; @r(...)`), are not handled.
