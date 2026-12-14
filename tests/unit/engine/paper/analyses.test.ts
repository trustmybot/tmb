// A label of pre-registered or exploratory matches the plan (PAPER_REVIEW.md section 10.5): a made-up
// sleep study whose committed plan lists its planned analyses. A claim's sentence or section heading that
// calls its analysis planned when the plan does not hold it, or exploratory when it does, is the norm
// finding analysis_label_mismatch, and so is a planned analysis no sentence names.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { checkNorms, type NormCheck, type NormFacts, type NormFinding, readPlan, registryCoverage, reviewStructure, type StructuralReview } from "../../../../src/engine/paper/index.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

type Entry = Record<string, unknown>;
type Built = Extract<StructuralReview, { ok: true }>;

const PLAN_FILE = "plan/analyses.csv";
const PLAN = ["id,label,planned", "duration,the duration test,true", "latency,the latency test,", "naps,the nap count,false"].join("\n");
const NORM = "preregistration.analysis_label_mismatch";

const claim = (id: string, fields: Entry = {}): Entry => ({ id, kind: "finding", scope: "in the sleep study", parents: [], evidence: [], ...fields });

const PAPER = [
  "# Results",
  "",
  "## Pre-registered analyses",
  "",
  "Sleep duration rose with the new routine. <!-- claim: c_duration -->",
  "Sleep latency fell. <!-- claim: c_latency -->",
  "",
  "## Exploratory analyses",
  "",
  "Naps grew shorter. <!-- claim: c_naps -->",
].join("\n");

const CLAIMS = [claim("c_duration", { analysis: "duration" }), claim("c_latency", { analysis: "latency", planned: true }), claim("c_naps", { analysis: "naps" })];

function built(markdown: string, claims: Entry[], norms: Entry | null = { analyses: { file: PLAN_FILE } }): Built {
  const review = reviewStructure(markdown, { version: 2, claims, ...(norms === null ? {} : { norms }) });
  if (!review.ok) throw new Error(`parse failed: ${review.error.reason}`);
  return review;
}

function checked(markdown: string, claims: Entry[], facts: NormFacts = { plan: PLAN }): NormCheck {
  return checkNorms(built(markdown, claims), { propagation: [] }, facts);
}

const mismatches = (check: NormCheck): NormFinding[] => check.findings.filter((finding) => finding.norm === NORM);

describe("a claim's analysis against the plan", () => {
  test("labels that match the plan, in a heading or the sentence, get no finding", () => {
    expect(mismatches(checked(PAPER, CLAIMS))).toEqual([]);
  });

  test("a sentence calling an analysis the plan does not hold pre-registered gets the finding, naming the claim, the sentence, its line, the word and the plan's file", () => {
    const markdown = PAPER.replace("Naps grew shorter.", "In a pre-registered test, naps grew shorter.");
    expect(mismatches(checked(markdown, CLAIMS))).toEqual([
      {
        norm: NORM,
        source: "preregistration",
        kind: "obligation",
        subject: "c_naps",
        detail: `the claim c_naps calls its analysis naps "pre-registered" in the sentence "In a pre-registered test, naps grew shorter." (line 10), but the plan ${PLAN_FILE} does not hold naps as planned`,
        sites: [10],
        nodes: ["c_naps"],
      },
    ]);
  });

  test("a sentence calling a planned analysis exploratory or post hoc gets the finding", () => {
    const markdown = PAPER.replace("Sleep duration rose with the new routine.", "An exploratory look found sleep duration rose.").replace("Sleep latency fell.", "Sleep latency fell, in a post hoc test.");
    const found = mismatches(checked(markdown, CLAIMS));
    expect(found.map((finding) => [finding.subject, finding.sites])).toEqual([
      ["c_duration", [5]],
      ["c_latency", [6]],
    ]);
    expect(found[0]!.detail).toContain(`calls its analysis duration "exploratory"`);
    expect(found[0]!.detail).toContain(`but the plan ${PLAN_FILE} holds duration as planned`);
    expect(found[1]!.detail).toContain(`"post hoc"`);
  });

  test("a section heading calls the analyses of the claims under it, and the sentence's own word wins over the heading", () => {
    const misplaced = PAPER.replace("Naps grew shorter. <!-- claim: c_naps -->", "Naps grew shorter. <!-- claim: c_naps -->\n\n### Confirmatory checks\n\nSleep latency was stable. <!-- claim: c_naps2 -->");
    const found = mismatches(checked(misplaced, [...CLAIMS, claim("c_naps2", { analysis: "naps" })]));
    expect(found.map((finding) => finding.subject)).toEqual(["c_naps2"]);
    expect(found[0]!.detail).toContain(`in the heading "Confirmatory checks" (line 12)`);
    const overruled = PAPER.replace("Naps grew shorter.", "Naps grew shorter in a confirmatory test.");
    expect(mismatches(checked(overruled, CLAIMS)).map((finding) => finding.subject)).toEqual(["c_naps"]);
  });

  test("a claim's planned that disagrees with the plan gets the finding, whatever its sentence says", () => {
    const claims = [claim("c_duration", { analysis: "duration", planned: false }), claim("c_latency", { analysis: "latency" }), claim("c_naps", { analysis: "naps", planned: true })];
    const found = mismatches(checked(PAPER, claims));
    expect(found.map((finding) => finding.detail)).toEqual([
      `the claim c_duration declares planned: false for its analysis duration, but the plan ${PLAN_FILE} holds duration as planned`,
      `the claim c_naps declares planned: true for its analysis naps, but the plan ${PLAN_FILE} does not hold naps as planned`,
    ]);
  });

  test("an analysis the plan does not list at all is unplanned", () => {
    const markdown = PAPER.replace("Naps grew shorter.", "Naps grew shorter, as planned.");
    const claims = [...CLAIMS.slice(0, 2), claim("c_naps", { analysis: "wake_count" })];
    expect(mismatches(checked(markdown, claims)).map((finding) => finding.detail)).toEqual([
      `the claim c_naps calls its analysis wake_count "planned" in the sentence "Naps grew shorter, as planned." (line 10), but the plan ${PLAN_FILE} does not hold wake_count as planned`,
    ]);
  });

  test("a word in a clause bound to another claim is not read for the claim", () => {
    const markdown = PAPER.replace("Naps grew shorter. <!-- claim: c_naps -->", "Naps grew shorter <!-- claim: c_naps -->; sleep duration held, as planned <!-- claim: c_duration -->.");
    expect(mismatches(checked(markdown, CLAIMS))).toEqual([]);
  });

  test("the conservative error, a planned analysis called exploratory, is reported too", () => {
    const markdown = PAPER.replace("## Pre-registered analyses", "## Exploratory analyses");
    expect(mismatches(checked(markdown, CLAIMS)).map((finding) => finding.subject)).toEqual(["c_duration", "c_latency"]);
  });
});

describe("the plan's own entries", () => {
  test("an untagged sentence holding a plan entry's label is held to the plan", () => {
    const markdown = `${PAPER}\n\nWe also ran the duration test as an exploratory analysis.`;
    const found = mismatches(checked(markdown, CLAIMS));
    expect(found.map((finding) => [finding.subject, finding.sites, finding.nodes])).toEqual([["duration", [12], []]]);
    expect(found[0]!.detail).toBe(`the sentence "We also ran the duration test as an exploratory analysis." (line 12) calls the analysis duration (the duration test) "exploratory", but the plan ${PLAN_FILE} holds duration as planned`);
  });

  test("a planned analysis that no sentence names gets the finding", () => {
    const found = mismatches(checked(PAPER, CLAIMS.filter((held) => held.id !== "c_latency").concat(claim("c_latency"))));
    expect(found.map((finding) => finding.detail)).toEqual([`the plan ${PLAN_FILE} holds the analysis latency (the latency test), but no sentence names it: no claim tagged on a sentence gives it as its analysis, and no sentence holds its label`]);
  });

  test("a plan file that is missing or unreadable is the finding, naming the file", () => {
    expect(mismatches(checked(PAPER, CLAIMS, { plan: null })).map((finding) => finding.detail)).toEqual([`the plan file ${PLAN_FILE} that norms.analyses names is not at the commit`]);
    expect(mismatches(checked(PAPER, CLAIMS, { plan: "label\nx\n" }))[0]!.detail).toContain(`the plan file ${PLAN_FILE} cannot be read: it has no id column`);
  });

  test("readPlan reads a CSV or a JSON plan, and refuses a duplicate id or a planned value that is not true or false", () => {
    expect(readPlan(PLAN, PLAN_FILE)).toEqual({
      ok: true,
      analyses: [
        { id: "duration", label: "the duration test", planned: true },
        { id: "latency", label: "the latency test", planned: true },
        { id: "naps", label: "the nap count", planned: false },
      ],
    });
    expect(readPlan(JSON.stringify([{ id: "a" }, { id: "b", label: "B test", planned: false }]), "plan.json")).toEqual({ ok: true, analyses: [{ id: "a", label: null, planned: true }, { id: "b", label: "B test", planned: false }] });
    expect(readPlan(JSON.stringify({ analyses: [{ id: "a" }] }), "plan.json")).toEqual({ ok: true, analyses: [{ id: "a", label: null, planned: true }] });
    expect(readPlan("id\na\na\n", "plan.csv")).toEqual({ ok: false, reason: "it lists the analysis a more than once" });
    expect(readPlan("id,planned\na,maybe\n", "plan.csv")).toEqual({ ok: false, reason: 'the analysis a has planned "maybe"; write true or false, or leave it blank for true' });
    expect(readPlan("{", "plan.json").ok).toBe(false);
  });
});

describe("a missing or malformed declaration", () => {
  test("with no norms.analyses the rule is skipped, and the coverage counts the claims whose sentences hold a label word with no analysis", () => {
    const claims = [claim("c_duration"), claim("c_latency", { analysis: "latency" }), claim("c_naps")];
    const structure = built(PAPER.replace("Naps grew shorter.", "Naps grew shorter in a post hoc test."), claims, null);
    const check = checkNorms(structure, { propagation: [] });
    expect(check.skipped.find((skipped) => skipped.norm === NORM)!.reason).toBe("the registry sets no norm setting analyses");
    expect(mismatches(check)).toEqual([]);
    expect(registryCoverage(structure.registry, structure.document).labelledWithoutAnalysis).toEqual({ count: 2, ids: ["c_duration", "c_naps"], declared: false });
  });

  test("with the plan not read, the rule is skipped", () => {
    const check = checkNorms(built(PAPER, CLAIMS), { propagation: [] });
    expect(check.skipped.find((skipped) => skipped.norm === NORM)!.reason).toBe(`the plan file ${PLAN_FILE} was not read`);
  });

  test("a malformed norms.analyses, analysis or planned is a registry defect", () => {
    const structure = built(PAPER, [claim("c_duration", { analysis: "" }), claim("c_latency", { planned: "yes" }), claim("c_naps")], { analyses: { path: "x" } });
    const details = structure.findings.filter((finding) => finding.type === "invalid_registry").map((finding) => finding.detail);
    expect(details).toContain('the claim c_duration: analysis must be the id of an analysis of the plan, got ""');
    expect(details).toContain('the claim c_latency: planned must be true or false, got "yes"');
    expect(details.some((detail) => detail.startsWith("the norm setting analyses must be an object with file"))).toBe(true);
  });
});
