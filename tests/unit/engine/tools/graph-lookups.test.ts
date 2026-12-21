// The lookups code_graph_feedback accepts are the read lookups tmb serves through the passthrough.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { graphMissSchema, GRAPH_LOOKUPS } from "../../../../src/engine/tools/handlers/graph.ts";
import { servedCodeGraphToolNames, WRITING_CODE_GRAPH_TOOLS } from "../../../../src/engine/tools/handlers/index.ts";
import { validateInput } from "../../../../src/engine/tools/input.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const accepts = (lookup: string) => validateInput("code_graph_feedback", graphMissSchema, { lookup, query: "q", detail: "d" });

describe("code_graph_feedback's lookup", () => {
  test.each(["code_graph_impact", "code_graph_tests_for", "code_graph_path", "code_graph_dead", "code_graph_unresolved", "code_graph_diff"])("%s is accepted", (lookup) => {
    expect(() => accepts(lookup)).not.toThrow();
  });

  test("every served read lookup is accepted, so a lookup added to the passthrough needs no second edit", () => {
    for (const name of [...servedCodeGraphToolNames(), ...Object.keys(WRITING_CODE_GRAPH_TOOLS)]) expect(GRAPH_LOOKUPS).toContain(name);
  });

  test("write tools and code_graph_feedback itself are refused", () => {
    for (const lookup of ["code_graph_area_set", "code_graph_area_remove", "code_graph_concept_set", "code_graph_database_remove", "code_graph_feedback"]) {
      expect(() => accepts(lookup)).toThrow();
    }
  });
});
