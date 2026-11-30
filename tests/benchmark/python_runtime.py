"""The benchmark's runtime ground truth for Python: the calls seen while a repo's own tests run.

    python python_runtime.py <repo folder> <out.json> -m pytest [pytest args...]
    python python_runtime.py <repo folder> <out.json> <script.py> [args...]

Runs the tests under Python's own sys.monitoring (3.12 and later) and writes every call seen from
one of the repo's functions to another, both in files inside the repo folder, as JSON:

    {"version": 1, "python": "3.12.13", "command": [...],
     "tests": {"passed": n, "failed": n, "errored": n, "skipped": n},
     "faults": n, "errors": [the first of the collector's own faults], "edges": [{"caller": [file, line, qualname], "callee": [file, line, qualname], "line": n,
                "kind": "explicit" | "implicit", "via": how, "count": n, "class": [file, qualname]?}, ...]}

Each end is a code object: its file relative to the repo folder, its co_firstlineno (a decorated
function's is its first decorator's line) and its co_qualname. `line` is the caller's line at the
call. `count` is how many times the call was seen.

An edge is recorded at each PY_START of a function, never at PY_RESUME, so a generator resumed
many times is not called again: from the frame that called it to the started function. It is:

- explicit when the caller's instruction is a call opcode (CALL, CALL_KW, CALL_FUNCTION_EX) whose
  callable starts that very function: the function itself, a bound method of it, a class whose
  `__init__` or `__new__` it is (`via` is "construct", and `class` names the class constructed), or
  an object whose type's `__call__` it is;
- implicit otherwise, such as a property (LOAD_ATTR), an operator (BINARY_OP), the iteration
  protocol (FOR_ITER), or a call opcode whose callable is another, like `list(map(f, xs))`, where
  map calls f. `via` names the caller's instruction.

A generator, a coroutine or an async generator runs nothing when it is called: the call makes the
object, and its first start comes later, from whoever iterates or awaits it. Its call is the
explicit one that makes it, recorded at that call instruction; its first start is not a call.

With pytest, the tests are pytest's outcomes; a test that fails or errors still contributes the
calls it made. With a script, the script is one test: passed when it ends with no error.
"""

import dis
import inspect
import json
import os
import runpy
import sys
import types

VERSION = 1

CALL_OPS = frozenset(dis.opmap[name] for name in ("CALL", "CALL_KW", "CALL_FUNCTION_EX") if name in dis.opmap)
CACHE = dis.opmap["CACHE"]
LAZY = inspect.CO_GENERATOR | inspect.CO_COROUTINE | inspect.CO_ASYNC_GENERATOR | inspect.CO_ITERABLE_COROUTINE
MONITORING = sys.monitoring
TOOL = MONITORING.PROFILER_ID


# The callbacks read only the exact type of a value, never an attribute that may run its code: a
# proxy's `__class__` or a property could run the program's code, or raise inside it.
WRAPPERS = (staticmethod, classmethod, types.MethodType)


def function_code(f):
    """The code a callable value runs, when it is a Python function or a method of one."""
    if type(f) in WRAPPERS:
        f = f.__func__
    return f.__code__ if type(f) is types.FunctionType else None


def mro_lookup(cls, name):
    """`name` as the class's MRO finds it, read from each class's own namespace, running no code."""
    for k in type.__dict__["__mro__"].__get__(cls):
        found = k.__dict__.get(name)
        if found is not None:
            return found
    return None


def targets(callable):
    """The code objects a call of `callable` starts first, each with how: "call" or "construct"."""
    code = function_code(callable)
    if code is not None:
        return ((code, "call"),)
    out = []
    if issubclass(type(callable), type):
        for name in ("__new__", "__init__"):
            code = function_code(mro_lookup(callable, name))
            if code is not None:
                out.append((code, "construct"))
    code = function_code(mro_lookup(type(callable), "__call__"))
    if code is not None:
        out.append((code, "call"))
    return tuple(out)


class Collector:
    def __init__(self, root):
        self.root = os.path.realpath(root)
        self.files = {}  # id(code) -> (code, end or None); the code is held so its id is not reused
        self.pending = {}  # id(frame) -> (offset of its last call instruction, what it starts, the class it constructs)
        self.edges = {}
        self.faults = 0
        self.errors = []

    def end(self, code):
        """The code's end, (repo-relative file, co_firstlineno, co_qualname), or None outside the repo."""
        seen = self.files.get(id(code))
        if seen is not None:
            return seen[1]
        found = None
        name = code.co_filename
        if name and not name.startswith("<"):
            full = os.path.realpath(os.path.abspath(name))
            rel = os.path.relpath(full, self.root)
            if not rel.startswith(os.pardir) and "site-packages" not in full.split(os.sep):
                found = (rel.replace(os.sep, "/"), code.co_firstlineno, code.co_qualname)
        self.files[id(code)] = (code, found)
        return found

    def record(self, caller, callee, line, kind, via, cls=None):
        key = (caller, callee, line, kind, via, cls)
        self.edges[key] = self.edges.get(key, 0) + 1

    def on_call(self, code, offset, callable, arg0):
        try:
            return self.call(code, offset, callable, sys._getframe(1))
        except Exception as e:  # a fault of the collector must not fail the program's own test
            self.fault("%s at a call in %s: %r" % (type(e).__name__, code.co_filename, e))
            return None

    def on_start(self, code, offset):
        try:
            return self.started(code, sys._getframe(1))
        except Exception as e:
            self.fault("%s at the start of %s: %r" % (type(e).__name__, code.co_qualname, e))
            return None

    def fault(self, message):
        self.faults += 1
        if len(self.errors) < 20:
            self.errors.append(message)

    def call(self, code, offset, callable, frame):
        """At a call instruction in the repo: what it starts, kept for the start that follows; a generator's call is recorded here."""
        caller = self.end(code)
        if caller is None:
            return MONITORING.DISABLE
        started = targets(callable)
        cls = (type.__dict__["__module__"].__get__(callable), type.__dict__["__qualname__"].__get__(callable)) if any(how == "construct" for _, how in started) else None
        self.pending[id(frame)] = (offset, started, cls)
        for target, how in started:
            if target.co_flags & LAZY and how == "call":
                callee = self.end(target)
                if callee is not None:
                    self.record(caller, callee, frame.f_lineno, "explicit", "call")
        return None

    def started(self, code, started):
        """At a function's start: the edge from the frame that called it."""
        callee = self.end(code)
        if callee is None:
            return MONITORING.DISABLE
        if code.co_flags & LAZY:
            return None
        frame = started.f_back
        if frame is None:
            return None
        caller = self.end(frame.f_code)
        if caller is None:
            return None
        ops = frame.f_code.co_code
        at = frame.f_lasti
        # A call between two Python functions leaves the caller at the call's last inline cache entry.
        while at > 0 and ops[at] == CACHE:
            at -= 2
        op = ops[at]
        pending = self.pending.get(id(frame))
        if op in CALL_OPS and pending is not None and pending[0] == at:
            how = next((h for c, h in pending[1] if c is code), None)
            if how is not None:
                self.record(caller, callee, frame.f_lineno, "explicit", how, pending[2] if how == "construct" else None)
                return None
            via = "a call of another callable"
        else:
            via = dis.opname[op]
        self.record(caller, callee, frame.f_lineno, "implicit", via)
        return None

    def start(self):
        MONITORING.use_tool_id(TOOL, "tmb-runtime")
        MONITORING.register_callback(TOOL, MONITORING.events.PY_START, self.on_start)
        MONITORING.register_callback(TOOL, MONITORING.events.CALL, self.on_call)
        MONITORING.set_events(TOOL, MONITORING.events.PY_START | MONITORING.events.CALL)

    def stop(self):
        MONITORING.set_events(TOOL, 0)
        MONITORING.register_callback(TOOL, MONITORING.events.PY_START, None)
        MONITORING.register_callback(TOOL, MONITORING.events.CALL, None)
        MONITORING.free_tool_id(TOOL)

    def class_end(self, cls):
        """The constructed class as [repo-relative file or None, qualname], from its module's file."""
        module, qualname = cls
        file = getattr(sys.modules.get(module), "__file__", None)
        rel = None
        if file:
            full = os.path.realpath(os.path.abspath(file))
            r = os.path.relpath(full, self.root)
            if not r.startswith(os.pardir):
                rel = r.replace(os.sep, "/")
        return [rel, qualname]

    def result(self):
        out = []
        for (caller, callee, line, kind, via, cls), count in sorted(self.edges.items(), key=lambda e: (e[0][:5], e[0][5] or ())):
            edge = {"caller": list(caller), "callee": list(callee), "line": line, "kind": kind, "via": via, "count": count}
            if cls is not None:
                edge["class"] = self.class_end(cls)
            out.append(edge)
        return out


class Outcomes:
    """pytest's outcomes: a test's call phase decides it; a failing setup or teardown, or a module that cannot be collected, is an error."""

    def __init__(self):
        self.tests = {"passed": 0, "failed": 0, "errored": 0, "skipped": 0}

    def pytest_runtest_logreport(self, report):
        if report.when == "call":
            self.tests[{"passed": "passed", "failed": "failed"}.get(report.outcome, "skipped")] += 1
        elif report.failed:
            self.tests["errored"] += 1
        elif report.skipped and report.when == "setup":
            self.tests["skipped"] += 1

    def pytest_collectreport(self, report):
        if report.failed:
            self.tests["errored"] += 1


def run(command):
    """Runs the command in this process: `-m pytest args`, `-m module args` or `script args`. Returns the tests' outcomes."""
    # As `python -m` puts the current folder first on the path, and `python script` the script's own,
    # never this collector's folder.
    sys.path[0] = os.getcwd() if command[0] == "-m" else os.path.dirname(os.path.abspath(command[0]))
    if command[:2] == ["-m", "pytest"]:
        import pytest

        outcomes = Outcomes()
        sys.argv = ["pytest", *command[2:]]
        pytest.main(command[2:], plugins=[outcomes])
        return outcomes.tests
    tests = {"passed": 0, "failed": 0, "errored": 0, "skipped": 0}
    try:
        if command[0] == "-m":
            sys.argv = [command[1], *command[2:]]
            runpy.run_module(command[1], run_name="__main__", alter_sys=True)
        else:
            sys.argv = list(command)
            runpy.run_path(command[0], run_name="__main__")
        tests["passed"] = 1
    except SystemExit as e:
        tests["passed" if e.code in (None, 0) else "failed"] = 1
    except BaseException:
        import traceback

        traceback.print_exc()
        tests["failed"] = 1
    return tests


def main(argv):
    if len(argv) < 3:
        sys.stderr.write("usage: python_runtime.py <repo folder> <out.json> (-m pytest [args...] | <script.py> [args...])\n")
        return 2
    root, out, command = os.path.abspath(argv[0]), os.path.abspath(argv[1]), argv[2:]
    os.chdir(root)
    collector = Collector(root)
    collector.start()
    try:
        tests = run(command)
    finally:
        collector.stop()
    result = {
        "version": VERSION,
        "python": "%d.%d.%d" % sys.version_info[:3],
        "command": command,
        "tests": tests,
        "edges": collector.result(),
        "faults": collector.faults,
        "errors": collector.errors,
    }
    with open(out, "w", encoding="utf-8") as f:
        json.dump(result, f)
    explicit = sum(1 for e in result["edges"] if e["kind"] == "explicit")
    sys.stderr.write("runtime: %d edges, %d explicit, tests %s, written to %s\n" % (len(result["edges"]), explicit, json.dumps(tests), out))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
