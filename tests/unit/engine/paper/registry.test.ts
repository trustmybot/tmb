// The claim registry's validator: duplicate ids, unknown ids and cycles among claims are reported,
// each with the claims it concerns, and fields the schema does not name pass through untouched.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { REGISTRY_VERSIONS, validateRegistry } from "../../../../src/engine/paper/index.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const claim = (id: string, fields: Record<string, unknown> = {}) => ({ id, kind: "finding", scope: "all models", parents: [], evidence: [], ...fields });

describe("validateRegistry", () => {
  test("accepts a well-formed registry with no defects and keeps unknown fields untouched", () => {
    const json = {
      claims: [claim("main"), claim("rq1", { parents: ["main"], evidence: ["rates"], argument: "holm", context: ["labels"], defeaters: ["blinding"], operator: { lowest_of: ["rates"] } })],
      evidence: [{ id: "rates", query: "SELECT rate FROM rates" }],
      arguments: [{ id: "holm" }],
      context: [{ id: "labels" }],
      defeaters: [{ id: "blinding" }],
    };
    const validation = validateRegistry(json);
    expect(validation.defects).toEqual([]);
    expect(validation.claimIds).toEqual(["main", "rq1"]);
    expect(validation.registry.claims[1]).toBe(json.claims[1] as never);
    expect(validation.registry.claims[1]!.operator).toEqual({ lowest_of: ["rates"] });
    expect(validation.registry.evidence[0]!.query).toBe("SELECT rate FROM rates");
  });

  test("reports a duplicate id, concerning the claim that holds it and every claim naming it", () => {
    const validation = validateRegistry({ claims: [claim("a", { evidence: ["e"] }), claim("a"), claim("b")], evidence: [{ id: "e" }, { id: "e" }] });
    expect(validation.defects.map(({ type, subject, claims }) => ({ type, subject, claims }))).toEqual([
      { type: "duplicate_id", subject: "a", claims: ["a"] },
      { type: "duplicate_id", subject: "e", claims: ["a"] },
    ]);
  });

  test("reports an id the registry does not declare, or declares as another kind", () => {
    const validation = validateRegistry({ claims: [claim("a", { evidence: ["missing"], parents: ["e"] })], evidence: [{ id: "e" }] });
    expect(validation.defects.map(({ type, subject, detail, claims }) => ({ type, subject, detail, claims }))).toEqual([
      { type: "unknown_id", subject: "e", detail: "the claim a names e as its claim, but e is an entry of evidence, not of claims", claims: ["a"] },
      { type: "unknown_id", subject: "missing", detail: "the claim a names missing as its evidence, but missing is no entry of the registry", claims: ["a"] },
    ]);
  });

  test("reports a cycle among claims through their parents, and a claim that is its own parent", () => {
    const validation = validateRegistry({ claims: [claim("a", { parents: ["b"] }), claim("b", { parents: ["c"] }), claim("c", { parents: ["a"] }), claim("d", { parents: ["a"] }), claim("self", { parents: ["self"] })] });
    expect(validation.defects.map(({ type, subject, claims }) => ({ type, subject, claims }))).toEqual([
      { type: "claim_cycle", subject: "a, b, c", claims: ["a", "b", "c"] },
      { type: "claim_cycle", subject: "self", claims: ["self"] },
    ]);
  });

  test("reports a malformed claim and a registry that is no object, without throwing", () => {
    const validation = validateRegistry({ claims: [claim("a", { kind: "guess" }), { scope: "no id" }], evidence: "rates" });
    expect(validation.defects.map(({ type, subject, claims }) => ({ type, subject, claims }))).toEqual([
      { type: "invalid_registry", subject: "a", claims: ["a"] },
      { type: "invalid_registry", subject: "claims[1]", claims: [] },
      { type: "invalid_registry", subject: "evidence", claims: [] },
    ]);
    expect(validation.claimIds).toEqual(["a"]);
    expect(validateRegistry([]).defects.map((defect) => defect.type)).toEqual(["invalid_registry"]);
  });

  test("accepts a defeater's answeredBy and a decision with by, on and text", () => {
    const validation = validateRegistry({
      claims: [claim("a", { defeaters: ["d1", "d2"] }), claim("b")],
      defeaters: [{ id: "d1", answeredBy: "b" }, { id: "d2", decision: { by: "the Human", on: "2026-12-13", text: "the labels were checked" } }],
    });
    expect(validation.defects).toEqual([]);
    expect(validation.registry.defeaters.map((entry) => entry.id)).toEqual(["d1", "d2"]);
  });

  test("reports a decision missing a field, a blank field, a date that is not ISO or an answeredBy that is no id, concerning the claims naming the defeater", () => {
    const validation = validateRegistry({
      claims: [claim("a", { defeaters: ["missing", "blank", "date", "shape", "by"] }), claim("b", { defeaters: ["missing"] }), claim("c")],
      defeaters: [
        { id: "missing", decision: { by: "the Human", text: "fine" } },
        { id: "blank", decision: { by: " ", on: "2026-12-13", text: "" } },
        { id: "date", decision: { by: "the Human", on: "2026-02-30", text: "fine" } },
        { id: "shape", decision: "yes" },
        { id: "by", answeredBy: 3 },
      ],
    });
    expect(validation.defects.map(({ type, subject, detail, claims }) => ({ type, subject, detail, claims }))).toEqual([
      { type: "invalid_registry", subject: "blank", detail: "the defeater blank: decision needs by, on, text, each non-blank text; by, text are missing or blank", claims: ["a"] },
      { type: "invalid_registry", subject: "by", detail: "the defeater by: answeredBy must be a claim id, got 3", claims: ["a"] },
      { type: "invalid_registry", subject: "date", detail: 'the defeater date: decision.on must be an ISO date such as 2026-12-13, got "2026-02-30"', claims: ["a"] },
      { type: "invalid_registry", subject: "missing", detail: "the defeater missing: decision needs by, on, text, each non-blank text; on is missing or blank", claims: ["a", "b"] },
      { type: "invalid_registry", subject: "shape", detail: 'the defeater shape: decision must be an object with by, on, text, got "yes"', claims: ["a"] },
    ]);
    expect(validation.registry.defeaters).toEqual([]);
  });

  test("reads a registry with no version, or version 1, as version 1, with no defect", () => {
    for (const json of [{ claims: [claim("a")] }, { version: 1, claims: [claim("a")] }]) {
      const validation = validateRegistry(json);
      expect(validation.defects).toEqual([]);
      expect(validation.registry.version).toBe(1);
      expect(validation.claimIds).toEqual(["a"]);
    }
  });

  test("reads version 2 as version 2, with no defect, and the fields it adds read at version 1 too", () => {
    const derived = { id: "share", derive: { op: "share", of: ["x", "y"] } };
    for (const version of [1, 2] as const) {
      const validation = validateRegistry({ version, claims: [claim("a")], evidence: [derived] });
      expect(validation.defects).toEqual([]);
      expect(validation.registry.version).toBe(version);
      expect(validation.registry.evidence).toEqual([derived]);
    }
  });

  test("reports any other version as a registry defect naming the versions the tool reads, and still reads the claims", () => {
    expect(REGISTRY_VERSIONS).toEqual([1, 2]);
    for (const version of [3, "2", "1", 0, null, 1.5]) {
      const validation = validateRegistry({ version, claims: [claim("a")] });
      expect(validation.defects).toEqual([
        { type: "invalid_registry", subject: "version", detail: `version must be 1 or 2, the registry versions this tool reads, got ${JSON.stringify(version)}`, sites: [], claims: [] },
      ]);
      expect(validation.registry.version).toBeNull();
      expect(validation.registry.claims.map((entry) => entry.id)).toEqual(["a"]);
    }
  });

  test("accepts a claim's unchecked list of numbers with their reasons, and reports a malformed one, concerning the claim", () => {
    const unchecked = [{ text: "2026", reason: "the year of the study" }];
    expect(validateRegistry({ claims: [claim("a", { unchecked })] }).defects).toEqual([]);
    for (const malformed of [{ text: "2" }, ["2"], [{ text: "2" }], [{ text: " ", reason: "a year" }]]) {
      expect(validateRegistry({ claims: [claim("a", { unchecked: malformed })] }).defects.map(({ type, subject, claims }) => ({ type, subject, claims }))).toEqual([{ type: "invalid_registry", subject: "a", claims: ["a"] }]);
    }
  });
});
