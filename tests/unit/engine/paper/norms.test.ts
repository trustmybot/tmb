// The norm layer end to end: each norm passing on a conforming paper and failing on a breaking one,
// a norm with no setting skipped, the rule over verdicts run on the same run's propagated verdicts,
// a conflict settled by the written precedence, and the same bytes for the same input.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { checkNorms, evaluateClaims, NORM_PRECEDENCE, type NormCheck, type NormFinding, reviewStructure, type StructuralReview } from "../../../../src/engine/paper/index.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

type Built = Extract<StructuralReview, { ok: true }>;
type Entry = Record<string, unknown>;

function built(markdown: string, registry: unknown): Built {
  const review = reviewStructure(markdown, registry);
  if (!review.ok) throw new Error(`parse failed: ${review.error.reason}`);
  return review;
}

const RATES = ["model,rate", "opus,0.41", "haiku,0.49"].join("\n");
const DATA = new Map([["data/rates.csv", RATES]]);
const EVIDENCE = [
  { id: "opus", query: { file: "data/rates.csv", where: { model: "opus" }, column: "rate", aggregate: "value" } },
  { id: "haiku", query: { file: "data/rates.csv", where: { model: "haiku" }, column: "rate", aggregate: "value" } },
];

function checked(markdown: string, norms: Entry | undefined, registry: Entry = {}): NormCheck {
  const structure = built(markdown, { claims: [], ...registry, ...(norms === undefined ? {} : { norms }) });
  return checkNorms(structure, evaluateClaims(structure, DATA));
}

const of = (check: NormCheck, norm: string): NormFinding[] => check.findings.filter((finding) => finding.norm === norm);
const brief = (findings: NormFinding[]) => findings.map(({ source, kind, subject, sites, nodes }) => ({ source, kind, subject, sites, nodes }));

describe("the venue's norms", () => {
  const abstract = (words: number) => ["# A paper", "", "## Abstract", "", `${Array.from({ length: words }, () => "word").join(" ")}.`, "", "## 1 Introduction", "", "Text here."].join("\n");

  test("pass an abstract at the word limit and fail one over it, naming the Abstract heading's line", () => {
    expect(of(checked(abstract(10), { venue: { abstract_word_limit: 10 } }), "venue.abstract_word_limit")).toEqual([]);
    const over = of(checked(abstract(11), { venue: { abstract_word_limit: 10 } }), "venue.abstract_word_limit");
    expect(brief(over)).toEqual([{ source: "venue", kind: "obligation", subject: "Abstract", sites: [3], nodes: [] }]);
    expect(over[0]!.detail).toBe("the abstract has 11 words, over the venue's limit of 10");
  });

  test("finds the abstract whatever its case and section number", () => {
    const markdown = ["## 0 ABSTRACT", "", "one two three four.", "", "## Method", "", "five six."].join("\n");
    expect(of(checked(markdown, { venue: { abstract_word_limit: 3 } }), "venue.abstract_word_limit").map((finding) => finding.detail)).toEqual(["the abstract has 4 words, over the venue's limit of 3"]);
  });

  test("fail an anonymous submission naming an author, by whole word and case, and pass one that does not", () => {
    const markdown = ["# Paper", "", "We thank Smith for the data.", "Smithson and smith are other people."].join("\n");
    const anonymous = { venue: { anonymous: true, author_names: ["Smith", "Ada Lovelace"] } };
    expect(brief(of(checked(markdown, anonymous), "venue.anonymous_authors"))).toEqual([{ source: "venue", kind: "prohibition", subject: "Smith", sites: [3], nodes: [] }]);
    expect(of(checked("# Paper\n\nNo names here.", anonymous), "venue.anonymous_authors")).toEqual([]);
    expect(of(checked(markdown, { venue: { anonymous: false } }), "venue.anonymous_authors")).toEqual([]);
  });
});

describe("the reporting standard's norms", () => {
  test("pass a test reported with its p value, effect size and interval in the same sentence or the next", () => {
    const markdown = [
      "# Results",
      "",
      "The groups differed, t(28) = 2.10, p = .045, d = 0.78, 95% CI [0.05, 1.50].",
      "",
      "High effort caught more, χ²(1, N = 90) = 13.00, p < .001. The risk difference was Δ = .26 [.14, .38].",
      "",
      "We used the McNemar test.",
    ].join("\n");
    const check = checked(markdown, {});
    expect(of(check, "reporting_standard.test_complete")).toEqual([]);
    expect(of(check, "reporting_standard.p_leading_zero")).toEqual([]);
    expect(of(check, "reporting_standard.p_below_001")).toEqual([]);
  });

  test("fail a test reported without its effect size and interval, naming the sentence's line", () => {
    const markdown = ["# Results", "", "Intro.", "Effort mattered, F(2, 57) = 4.20, p = .020.", "", "Exact McNemar *p* < .001 for Opus."].join("\n");
    const failing = of(checked(markdown, {}), "reporting_standard.test_complete");
    expect(brief(failing)).toEqual([
      { source: "reporting_standard", kind: "obligation", subject: "Effort mattered, F(2, 57) = 4.20, p = .020.", sites: [4], nodes: [] },
      { source: "reporting_standard", kind: "obligation", subject: "Exact McNemar *p* < .001 for Opus.", sites: [6], nodes: [] },
    ]);
    expect(failing[0]!.detail).toBe("the sentence reports a test (F) without its effect size and interval in it or the next sentence");
  });

  test("fail a p value with a leading zero and one below .001 not written p < .001", () => {
    const markdown = ["# Results", "", "It held, p = 0.045.", "", "It held, p = .0004.", "", "It held, p < .001 and p = .045."].join("\n");
    const check = checked(markdown, {});
    expect(brief(of(check, "reporting_standard.p_leading_zero"))).toEqual([{ source: "reporting_standard", kind: "prohibition", subject: "It held, p = 0.045.", sites: [3], nodes: [] }]);
    expect(brief(of(check, "reporting_standard.p_below_001"))).toEqual([{ source: "reporting_standard", kind: "obligation", subject: "It held, p = .0004.", sites: [5], nodes: [] }]);
  });
});

describe("the pre-registration's norms", () => {
  const PAPER = ["# Paper", "", "## 3 Method", "", "H3 was supported in the pilot.", "", "## 4 Results", "", "### 4.1 Effort", "", "H1 was supported.", "H2 is shown in Table 9.", "", "## 5 Discussion", "", "We dropped two patches because their tests timed out."].join("\n");
  const hypotheses = [
    { id: "h1", label: "H1" },
    { id: "h2", label: "H2" },
    { id: "h3", label: "H3" },
  ];

  test("pass a hypothesis reported in Results with an outcome word, fail one with none and one outside Results", () => {
    const failing = of(checked(PAPER, { hypotheses }), "preregistration.hypotheses_reported");
    expect(brief(failing)).toEqual([
      { source: "preregistration", kind: "obligation", subject: "H3", sites: [], nodes: ["h3"] },
      { source: "preregistration", kind: "obligation", subject: "H2", sites: [12], nodes: ["h2"] },
    ]);
    expect(failing[0]!.detail).toBe("the pre-registered hypothesis H3 never appears in the Results section");
  });

  test("pass a deviation stated with its reason, fail one never stated and one stated without its reason", () => {
    const deviations = [
      { id: "d1", text: "dropped two patches", reason: "tests timed out" },
      { id: "d2", text: "changed the machine", reason: "quota" },
      { id: "d3", text: "dropped two patches", reason: "were duplicates" },
    ];
    const failing = of(checked(PAPER, { deviations }), "preregistration.deviations_stated");
    expect(brief(failing)).toEqual([
      { source: "preregistration", kind: "obligation", subject: "changed the machine", sites: [], nodes: ["d2"] },
      { source: "preregistration", kind: "obligation", subject: "dropped two patches", sites: [16], nodes: ["d3"] },
    ]);
  });
});

describe("the project's norms", () => {
  test("fail an internal code in prose, never one in a link or inline code", () => {
    const markdown = ["# Paper", "", "The run CR-12 failed.", "", "See [CR-12](https://example.org/CR-13) and `CR-14`."].join("\n");
    expect(brief(of(checked(markdown, { internal_codes: ["CR-\\d+"] }), "project.internal_codes"))).toEqual([{ source: "project", kind: "prohibition", subject: "CR-12", sites: [3], nodes: [] }]);
    expect(of(checked(markdown.split("\n").slice(3).join("\n"), { internal_codes: ["CR-\\d+"] }), "project.internal_codes")).toEqual([]);
  });

  test("pass an artifact link at a release tag and fail one at a branch, a commit-less path or another ref", () => {
    const host = "https://github.com/org/artifacts";
    const markdown = [
      "# Paper",
      "",
      `The data is at [rates](${host}/blob/study-v1.2/data/rates.csv).`,
      `The draft is at ${host}/tree/main/drafts.`,
      `The repo is ${host}.`,
      `An old copy is at ${host}/blob/0a1b2c3/data.csv.`,
      "Other code is at https://github.com/org/tools/blob/main/x.ts.",
    ].join("\n");
    const failing = of(checked(markdown, { artifact_hosts: ["github.com/org/artifacts"], release_tag_pattern: "[a-z]+-v\\d+(?:\\.\\d+)*" }), "project.release_links");
    expect(brief(failing)).toEqual([
      { source: "project", kind: "obligation", subject: `${host}/tree/main/drafts`, sites: [4], nodes: [] },
      { source: "project", kind: "obligation", subject: host, sites: [5], nodes: [] },
      { source: "project", kind: "obligation", subject: `${host}/blob/0a1b2c3/data.csv`, sites: [6], nodes: [] },
    ]);
    expect(failing.map((finding) => finding.detail)).toEqual([
      "the link to the artifact host github.com/org/artifacts points at the branch main, not a release tag",
      "the link to the artifact host github.com/org/artifacts points at a path with no blob or tree ref, not a release tag",
      "the link to the artifact host github.com/org/artifacts points at the ref 0a1b2c3, which the release tag pattern does not match, not a release tag",
    ]);
  });
});

const claim = (id: string, fields: Entry = {}) => ({ id, kind: "finding", scope: "at high effort", parents: [], evidence: [], ...fields });

describe("the argument graph's norms", () => {
  test("fail a claim with no evidence node, directly or through its sub-claims", () => {
    const markdown = ["# Results", "", "Effort matters. <!-- claim: main -->", "Opus was lower. <!-- claim: lower -->", "Haiku was flat. <!-- claim: bare -->"].join("\n");
    const registry = { claims: [claim("main"), claim("lower", { parents: ["main"], evidence: ["opus"] }), claim("bare")], evidence: EVIDENCE };
    expect(brief(of(checked(markdown, {}, registry), "argument_graph.claim_evidence"))).toEqual([{ source: "argument_graph", kind: "obligation", subject: "bare", sites: [5], nodes: ["bare"] }]);
  });

  const ADVICE = ["# Results", "", "Opus was lower than Haiku. <!-- claim: lower -->", "Haiku was low too. <!-- claim: guess -->", "Teams should use Opus. <!-- claim: advice -->"].join("\n");
  const adviceRegistry = (op: string, guessParents: string[] = []) => ({
    claims: [
      claim("advice", { kind: "recommendation", evidence: ["opus"] }),
      claim("lower", { parents: ["advice"], evidence: ["opus", "haiku"], predicate: { op, operands: ["opus", "haiku"] } }),
      claim("guess", { parents: guessParents, evidence: ["haiku"] }),
    ],
    evidence: EVIDENCE,
  });

  test("pass a recommendation resting only on supported claims, and fail one resting on a refuted or an untested claim", () => {
    expect(of(checked(ADVICE, {}, adviceRegistry("less_than")), "argument_graph.recommendation_support")).toEqual([]);
    const refuted = of(checked(ADVICE, {}, adviceRegistry("greater_than")), "argument_graph.recommendation_support");
    expect(brief(refuted)).toEqual([{ source: "argument_graph", kind: "prohibition", subject: "advice", sites: [5], nodes: ["advice", "lower"] }]);
    expect(refuted[0]!.detail).toBe("the recommendation advice rests on lower (refuted)");
    const untested = of(checked(ADVICE, {}, adviceRegistry("less_than", ["lower"])), "argument_graph.recommendation_support");
    expect(untested.map((finding) => finding.detail)).toEqual(["the recommendation advice rests on guess (untested), lower (untested)"]);
  });

  test("runs on the propagated verdicts it is given, those of the same run, while the other norms read the structure alone", () => {
    const structure = built(ADVICE, { ...adviceRegistry("greater_than"), norms: { internal_codes: ["Opus"] } });
    const evaluation = evaluateClaims(structure, DATA);
    expect(evaluation.propagation.find((verdict) => verdict.id === "lower")!.verdict).toBe("refuted");
    const sameRun = checkNorms(structure, evaluation);
    expect(of(sameRun, "argument_graph.recommendation_support")).toHaveLength(1);
    const flipped = { propagation: evaluation.propagation.map((verdict) => ({ ...verdict, verdict: "supported" as const })) };
    const other = checkNorms(structure, flipped);
    expect(of(other, "argument_graph.recommendation_support")).toEqual([]);
    expect(other.findings.filter((finding) => finding.norm !== "argument_graph.recommendation_support")).toEqual(sameRun.findings.filter((finding) => finding.norm !== "argument_graph.recommendation_support"));
  });
});

describe("a missing or malformed setting", () => {
  const PAPER = ["# Paper", "", "## Abstract", "", "Short.", "", "## Results", "", "Text, see https://github.com/org/artifacts/tree/main."].join("\n");

  test("skips the norms that need it, never passes them, and runs every norm that needs none", () => {
    const check = checked(PAPER, undefined);
    expect(check.skipped.map(({ norm, source, kind }) => `${source}/${kind}/${norm}`)).toEqual([
      "venue/obligation/venue.abstract_word_limit",
      "venue/prohibition/venue.anonymous_authors",
      "reporting_standard/prohibition/reporting_standard.bibliography_self_entry",
      "reporting_standard/prohibition/reporting_standard.bibliography_duplicate_entry",
      "reporting_standard/prohibition/reporting_standard.bibliography_uncited_entry",
      "reporting_standard/obligation/reporting_standard.bibliography_missing_field",
      "preregistration/obligation/preregistration.hypotheses_reported",
      "preregistration/obligation/preregistration.deviations_stated",
      "preregistration/obligation/preregistration.analysis_label_mismatch",
      "project/prohibition/project.internal_codes",
      "project/obligation/project.release_links",
      "project/obligation/project.availability_mismatch",
      "project/obligation/project.source_differs_from_release",
      "argument_graph/obligation/argument_graph.uncontrolled_comparison",
    ]);
    expect(check.skipped.find((skipped) => skipped.norm === "project.release_links")!.reason).toBe("the registry sets no norm setting artifact_hosts, release_tag_pattern");
    expect(check.findings.filter((finding) => check.skipped.some((skipped) => skipped.norm === finding.norm))).toEqual([]);
  });

  test("skips the anonymity norm of an anonymous venue that lists no author names", () => {
    const check = checked(PAPER, { venue: { anonymous: true } });
    expect(check.skipped.find((skipped) => skipped.norm === "venue.anonymous_authors")!.reason).toBe("the venue is anonymous but the registry lists no venue.author_names");
  });

  test("reports a bad regular expression as a registry defect and skips its norm", () => {
    const structure = built(PAPER, { claims: [], norms: { internal_codes: ["CR-(\\d+"], artifact_hosts: ["github.com/org/artifacts"], release_tag_pattern: "v[" } });
    expect(structure.findings.filter((finding) => finding.type === "invalid_registry").map((finding) => finding.subject)).toEqual(["norms.internal_codes", "norms.release_tag_pattern"]);
    const check = checkNorms(structure, evaluateClaims(structure, DATA));
    expect(check.skipped.filter((skipped) => skipped.norm.startsWith("project.")).map((skipped) => skipped.reason)).toEqual([
      "the registry's norm setting internal_codes is malformed",
      "the registry's norm setting release_tag_pattern is malformed",
      "the registry sets no norm setting artifacts",
      "the registry sets no norm setting artifacts",
    ]);
  });
});

describe("two conflicting norms", () => {
  test("are settled by the written precedence, venue first, then the pre-registration, the reporting standard and the project", () => {
    expect(NORM_PRECEDENCE).toEqual(["venue", "preregistration", "reporting_standard", "project"]);
  });

  test("keep the pre-registration's required label and report the project's finding on it as overridden", () => {
    const markdown = ["# Paper", "", "## Results", "", "H1 was supported."].join("\n");
    const check = checked(markdown, { hypotheses: [{ id: "h1", label: "H1" }], internal_codes: ["\\bH\\d\\b"] });
    expect(of(check, "project.internal_codes")).toEqual([]);
    expect(of(check, "preregistration.hypotheses_reported")).toEqual([]);
    expect(check.overridden).toEqual([{ norm: "project.internal_codes", source: "project", kind: "prohibition", subject: "H1", detail: "the internal code H1 (matching \\bH\\d\\b) appears in prose outside a link or inline code", sites: [5], nodes: [], overriddenBy: "preregistration.hypotheses_reported" }]);
  });

  test("keep the venue's finding over the pre-registration's required text and report the pre-registration's as overridden", () => {
    const markdown = ["# Paper", "", "We applied the Smith correction because samples were small."].join("\n");
    const check = checked(markdown, { venue: { anonymous: true, author_names: ["Smith"] }, deviations: [{ id: "d1", text: "Smith correction", reason: "samples were small" }] });
    expect(brief(of(check, "venue.anonymous_authors"))).toEqual([{ source: "venue", kind: "prohibition", subject: "Smith", sites: [3], nodes: [] }]);
    expect(check.overridden.map(({ norm, subject, sites, overriddenBy }) => ({ norm, subject, sites, overriddenBy }))).toEqual([{ norm: "preregistration.deviations_stated", subject: "Smith", sites: [3], overriddenBy: "venue.anonymous_authors" }]);
  });
});

describe("checkNorms", () => {
  test("returns the same bytes for the same input, whatever order the registry lists its entries in", () => {
    const markdown = ["# Paper", "", "## Results", "", "H1 was supported, t(9) = 2.3, p = 0.04. <!-- claim: a -->", "Teams should act. <!-- claim: b -->", "CR-1 and CR-2 ran."].join("\n");
    const registry = {
      claims: [claim("a", { parents: ["b"], evidence: ["opus"], predicate: { op: "greater_than", operands: ["opus", "haiku"] } }), claim("b", { kind: "recommendation" })],
      evidence: EVIDENCE,
      norms: { hypotheses: [{ id: "h1", label: "H1" }], internal_codes: ["CR-\\d", "\\bH\\d\\b"] },
    };
    const run = (json: Entry) => {
      const structure = built(markdown, json);
      return JSON.stringify(checkNorms(structure, evaluateClaims(structure, DATA)));
    };
    const first = run(registry);
    expect(run(structuredClone(registry))).toBe(first);
    expect(run({ ...registry, claims: [...registry.claims].reverse(), evidence: [...registry.evidence].reverse() })).toBe(first);
    const check = JSON.parse(first) as NormCheck;
    expect(check.findings.map((finding) => finding.norm)).toEqual(["reporting_standard.test_complete", "reporting_standard.p_leading_zero", "project.internal_codes", "project.internal_codes", "argument_graph.recommendation_support"]);
  });
});
