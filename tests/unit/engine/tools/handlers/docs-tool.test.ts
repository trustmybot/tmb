// The doc tool (trustmybot/tmb#302): the planner adds, updates, retires and lists design docs; any
// role lists; bad input is refused with its cause and writes nothing. task_start names a current doc
// as the task's design, and the brief shows it.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { OPERATIONS, taskBrief, taskStart, toolsOutOfReach } from "../../../../../src/engine/tools/handlers/index.ts";
import { defaultPermissions } from "../../../../../src/engine/gates/index.ts";
import type { Doc } from "../../../../../src/engine/record/index.ts";
import { HUMAN, PLANNER, REVIEWER, WORKER, context, expectNothingWritten, refusal, spec, store, useTaskProject } from "./tasks-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

useTaskProject();

const UNKNOWN_ID = "01KA0000000000000000000000";
const DESIGN = { location: "docs/design/login.md", title: "Login", purpose: "How sign-in works; read before touching auth." };

function call(actor: typeof PLANNER, input: Record<string, unknown>): unknown {
  return OPERATIONS.doc.run(store, actor, input, context());
}

function add(fields: Record<string, unknown> = {}): Doc {
  return call(PLANNER, { action: "add", ...DESIGN, ...fields }) as Doc;
}

function list(actor = PLANNER, fields: Record<string, unknown> = {}): Doc[] {
  return call(actor, { action: "list", ...fields }) as Doc[];
}

describe("doc", () => {
  test("the planner adds a doc and gets its row back, current", () => {
    const doc = add({ body: "The text." });
    expect(doc).toMatchObject({ ...DESIGN, body: "The text.", state: "current" });
    expect(store.getDoc(doc.id)).toEqual(doc);
  });

  test("update changes only the fields given and answers with the row", () => {
    const doc = add();
    const updated = call(PLANNER, { action: "update", id: doc.id, title: "Sign-in" }) as Doc;
    expect(updated).toMatchObject({ id: doc.id, title: "Sign-in", location: DESIGN.location, purpose: DESIGN.purpose });
  });

  test("retire keeps the row as retired; list shows current by default, retired or all when asked", () => {
    const kept = add();
    const gone = add({ location: "https://wiki.example.com/old", title: "Old" });
    expect((call(PLANNER, { action: "retire", id: gone.id }) as Doc).state).toBe("retired");
    expect(list().map((doc) => doc.id)).toEqual([kept.id]);
    expect(list(PLANNER, { state: "retired" }).map((doc) => doc.id)).toEqual([gone.id]);
    expect(list(PLANNER, { state: "all" }).map((doc) => doc.id)).toEqual([kept.id, gone.id]);
  });

  test("the Human may write a doc too", () => {
    const doc = call(HUMAN, { action: "add", ...DESIGN }) as Doc;
    expect(doc.state).toBe("current");
  });

  test("a worker and a reviewer list the docs but may not write one", () => {
    const doc = add();
    for (const agent of [WORKER, REVIEWER]) {
      expect(list(agent).map((each) => each.id)).toEqual([doc.id]);
      for (const input of [{ action: "add", ...DESIGN, location: "elsewhere" }, { action: "update", id: doc.id, title: "X" }, { action: "retire", id: doc.id }]) {
        expect(refusal(() => call(agent, input)).message).toContain("doc.manage");
      }
    }
    expect(store.getDoc(doc.id)).toEqual(doc);
    expect(list().length).toBe(1);
  });

  test("the tool stays in every shipped role's listing; the write action is the planner's and the Human's", () => {
    for (const role of ["planner", "worker", "reviewer"]) expect(toolsOutOfReach(defaultPermissions(role))).not.toContain("doc");
    expect(defaultPermissions("planner").has("doc.manage")).toBe(true);
    expect(defaultPermissions("human").has("doc.manage")).toBe(true);
    expect(defaultPermissions("worker").has("doc.manage")).toBe(false);
    expect(defaultPermissions("reviewer").has("doc.manage")).toBe(false);
  });

  describe("refusals name their cause and write nothing", () => {
    test("an unknown id, for update and retire", () => {
      for (const action of ["update", "retire"]) {
        const error = refusal(() => call(PLANNER, { action, id: UNKNOWN_ID, ...(action === "update" ? { title: "X" } : {}) }));
        expect(error.code).toBe("not_found");
        expect(error.message).toContain(`no doc ${UNKNOWN_ID}`);
      }
      expect(list(PLANNER, { state: "all" })).toEqual([]);
    });

    test("a blank field", () => {
      for (const field of ["location", "title", "purpose", "body"]) {
        const error = refusal(() => add({ [field]: "  " }));
        expect(error.code).toBe("invalid_input");
        expect(error.message).toContain(field);
      }
      const doc = add();
      expect(refusal(() => call(PLANNER, { action: "update", id: doc.id, title: "" })).message).toContain("title");
      expect(list(PLANNER, { state: "all" })).toEqual([doc]);
    });

    test("a missing field, an update that changes nothing, and a field the action does not take", () => {
      expect(refusal(() => call(PLANNER, { action: "add", location: "x" })).message).toBe("doc add needs title, purpose");
      expect(refusal(() => call(PLANNER, { action: "retire" })).message).toContain("doc retire needs id");
      const doc = add();
      expect(refusal(() => call(PLANNER, { action: "update", id: doc.id })).message).toContain("at least one of location, title, purpose, body");
      expect(refusal(() => call(PLANNER, { action: "retire", id: doc.id, title: "X" })).message).toContain("doc retire does not take title");
      expect(refusal(() => call(PLANNER, { action: "list", state: "bogus" })).code).toBe("invalid_input");
      expect(list(PLANNER, { state: "all" })).toEqual([doc]);
    });

    test("a location another doc of the repo holds, on add and on update", () => {
      const first = add();
      const second = add({ location: "docs/design/other.md" });
      const onAdd = refusal(() => add({ title: "Twin" }));
      expect(onAdd.code).toBe("refused");
      expect(onAdd.message).toContain(first.id);
      expect(onAdd.message).toContain("Update that doc instead");
      expect(refusal(() => call(PLANNER, { action: "update", id: second.id, location: DESIGN.location })).message).toContain(first.id);
      expect(list(PLANNER, { state: "all" })).toEqual([first, second]);
    });

    test("retiring a retired doc", () => {
      const doc = add();
      call(PLANNER, { action: "retire", id: doc.id });
      const retired = store.getDoc(doc.id);
      const error = refusal(() => call(PLANNER, { action: "retire", id: doc.id }));
      expect(error.code).toBe("refused");
      expect(error.message).toContain("retired already");
      expect(store.getDoc(doc.id)).toEqual(retired);
    });

    test("a repo the project does not have", () => {
      const error = refusal(() => add({ repo: "nowhere" }));
      expect(error.code).toBe("not_found");
      expect(list(PLANNER, { state: "all" })).toEqual([]);
    });
  });

});

describe("task_start with doc", () => {
  test("names the doc as the task's design, and the brief shows its id, title and location", () => {
    const doc = add({ body: "Long text the brief leaves out." });
    const started = taskStart(store, PLANNER, spec({ doc: doc.id }), context());
    expect(store.getTask(started.id)?.docId).toBe(doc.id);
    expect(started.brief.doc).toEqual({ id: doc.id, title: DESIGN.title, location: DESIGN.location });
    expect(taskBrief(store, WORKER, { id: started.id }, context()).doc).toEqual({ id: doc.id, title: DESIGN.title, location: DESIGN.location });
  });

  test("a task that names no doc has no doc in its brief", () => {
    const started = taskStart(store, PLANNER, spec(), context());
    expect(store.getTask(started.id)?.docId).toBeNull();
    expect("doc" in started.brief).toBe(false);
  });

  test("a retired doc is refused, and nothing is written", () => {
    const doc = add();
    call(PLANNER, { action: "retire", id: doc.id });
    const error = refusal(() => taskStart(store, PLANNER, spec({ doc: doc.id }), context()));
    expect(error.code).toBe("refused");
    expect(error.message).toContain(`doc ${doc.id} is retired`);
    expectNothingWritten();
  });

  test("an unknown doc is refused, and nothing is written", () => {
    const error = refusal(() => taskStart(store, PLANNER, spec({ doc: UNKNOWN_ID }), context()));
    expect(error.code).toBe("not_found");
    expect(error.message).toContain(`no doc ${UNKNOWN_ID}`);
    expectNothingWritten();
  });
});
