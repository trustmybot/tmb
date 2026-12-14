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

  test("reads a registry with no version, or version 1, as version 1, with no defect", () => {
    for (const json of [{ claims: [claim("a")] }, { version: 1, claims: [claim("a")] }]) {
      const validation = validateRegistry(json);
      expect(validation.defects).toEqual([]);
      expect(validation.registry.version).toBe(1);
      expect(validation.claimIds).toEqual(["a"]);
    }
  });

  test("reports any other version as a registry defect naming the versions the tool reads, and still reads the claims", () => {
    expect(REGISTRY_VERSIONS).toEqual([1]);
    for (const version of [2, "1", 0, null, 1.5]) {
      const validation = validateRegistry({ version, claims: [claim("a")] });
      expect(validation.defects).toEqual([
        { type: "invalid_registry", subject: "version", detail: `version must be 1, the registry versions this tool reads, got ${JSON.stringify(version)}`, sites: [], claims: [] },
      ]);
      expect(validation.registry.version).toBeNull();
      expect(validation.registry.claims.map((entry) => entry.id)).toEqual(["a"]);
    }
  });
});
