// An availability word matches the artifact's access, and the source matches its release (PAPER_REVIEW.md
// section 10.10): a made-up survey paper whose responses are public and whose interview transcripts are
// private. A clause naming an artifact with an availability phrase its declared access does not allow, or an
// artifact whose path is missing at the commit, is availability_mismatch; a paper whose files differ from
// its declared release tag is source_differs_from_release.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { AVAILABILITY_PHRASES, checkNorms, type NormCheck, type NormFacts, type NormFinding, paperReleases, reviewStructure, type StructuralReview } from "../../../../src/engine/paper/index.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

type Entry = Record<string, unknown>;
type Built = Extract<StructuralReview, { ok: true }>;

const AVAILABILITY = "project.availability_mismatch";
const RELEASE = "project.source_differs_from_release";

const ARTIFACTS: Entry[] = [
  { id: "responses", words: ["survey responses"], access: "public", path: "data/responses.csv" },
  { id: "transcripts", words: ["interview transcripts", "transcripts"], access: "private" },
  { id: "code", words: ["analysis code"], access: "on_request" },
  { id: "model", words: ["fitted model"], access: "embargoed" },
  { id: "paper", words: ["this paper"], access: "public", path: "papers/survey/paper.md", release: "v1.0" },
];

const PAPER = [
  "# Data availability",
  "",
  "The survey responses are publicly available.",
  "The interview transcripts are not publicly available.",
  "The analysis code is available on request from the authors.",
  "The fitted model will be released after the embargo.",
].join("\n");

function built(markdown: string, artifacts: unknown = ARTIFACTS): Built {
  const review = reviewStructure(markdown, { version: 2, claims: [], norms: { artifacts } });
  if (!review.ok) throw new Error(`parse failed: ${review.error.reason}`);
  return review;
}

const PATHS = new Map([
  ["data/responses.csv", true],
  ["papers/survey/paper.md", true],
]);
const SAME = { "papers/survey/paper.md": "aaa" };

function checked(markdown: string, facts: NormFacts = { paths: PATHS, releases: [] }, artifacts: unknown = ARTIFACTS): NormCheck {
  return checkNorms(built(markdown, artifacts), { propagation: [] }, facts);
}

const of = (check: NormCheck, norm: string): NormFinding[] => check.findings.filter((finding) => finding.norm === norm);

describe("an availability word", () => {
  test("that agrees with each artifact's access gets no finding", () => {
    expect(of(checked(PAPER), AVAILABILITY)).toEqual([]);
  });

  test("calling an artifact public whose access is not public gets the finding, naming the artifact, the sentence, its line and both values", () => {
    const markdown = PAPER.replace("are not publicly available", "are publicly available");
    expect(of(checked(markdown), AVAILABILITY)).toEqual([
      {
        norm: AVAILABILITY,
        source: "project",
        kind: "obligation",
        subject: "transcripts",
        detail: 'the sentence "The interview transcripts are publicly available." (line 4) calls the artifact transcripts "publicly available", which says public, but norms.artifacts declares its access private',
        sites: [4],
        nodes: [],
      },
    ]);
  });

  test("runs on untagged and tagged sentences alike, by clause, and an artifact word in another clause is not read with the phrase", () => {
    const markdown = ["# Data", "", "The survey responses are released, and the transcripts stay with the team.", "A public dashboard shows the transcripts.", "The transcripts are open source. <!-- claim: c1 -->"].join("\n");
    const structure = reviewStructure(markdown, { version: 2, claims: [{ id: "c1", kind: "finding", scope: "s", parents: [], evidence: [] }], norms: { artifacts: ARTIFACTS } });
    if (!structure.ok) throw new Error("parse failed");
    const found = of(checkNorms(structure, { propagation: [] }, { paths: PATHS, releases: [] }), AVAILABILITY);
    expect(found.map((finding) => [finding.subject, finding.sites])).toEqual([
      ["transcripts", [4]],
      ["transcripts", [5]],
    ]);
  });

  test("on request agrees only with on_request, and a future phrase only with embargoed", () => {
    const markdown = ["# Data", "", "The survey responses are available on request.", "The analysis code will be released.", "The fitted model is publicly available.", "The fitted model will be made available."].join("\n");
    expect(of(checked(markdown), AVAILABILITY).map((finding) => [finding.subject, finding.sites])).toEqual([
      ["responses", [3]],
      ["code", [4]],
      ["model", [5]],
    ]);
  });

  test("the longest phrase wins, so not publicly available is not read as publicly available", () => {
    const markdown = PAPER.replace("The survey responses are publicly available.", "The survey responses are not publicly available.");
    expect(of(checked(markdown), AVAILABILITY).map((finding) => finding.detail)).toEqual([
      'the sentence "The survey responses are not publicly available." (line 3) calls the artifact responses "not publicly available", which says not public, but norms.artifacts declares its access public',
    ]);
  });

  test("an artifact's path missing at the commit gets the finding, naming the artifact and the path", () => {
    const found = of(checked(PAPER, { paths: new Map([["data/responses.csv", false]]), releases: [] }), AVAILABILITY);
    expect(found.map(({ subject, detail, sites }) => ({ subject, detail, sites }))).toEqual([
      { subject: "responses", detail: "the artifact responses names the path data/responses.csv, which does not exist at the commit", sites: [3] },
    ]);
  });

  test("the word table lists the availability phrases with what each says", () => {
    expect(AVAILABILITY_PHRASES.find((held) => held.phrase === "publicly available")).toMatchObject({ says: "public", access: ["public"] });
    expect(AVAILABILITY_PHRASES.find((held) => held.phrase === "will be released")).toMatchObject({ access: ["embargoed"] });
  });
});

describe("the paper's release", () => {
  test("paperReleases finds the artifacts whose path is the paper and that name a release tag", () => {
    const structure = built(PAPER);
    expect(paperReleases(structure.registry.norms.artifacts!, "papers/survey/paper.md")).toEqual([{ artifact: "paper", tag: "v1.0" }]);
    expect(paperReleases(structure.registry.norms.artifacts!, "papers/other.md")).toEqual([]);
  });

  test("a paper whose files differ from its release tag gets the finding naming the tag and each differing file", () => {
    const atCommit = { "papers/survey/paper.md": "bbb", "papers/survey/intro.tex": "ccc" };
    const atTag = { "papers/survey/paper.md": "aaa", "papers/survey/intro.tex": "ccc" };
    const found = of(checked(PAPER, { paths: PATHS, releases: [{ artifact: "paper", tag: "v1.0", atCommit, atTag }] }), RELEASE);
    expect(found).toEqual([
      {
        norm: RELEASE,
        source: "project",
        kind: "obligation",
        subject: "v1.0",
        detail: "the paper's source at the reviewed commit differs from its release tag v1.0, which the artifact paper names, in papers/survey/paper.md",
        sites: [],
        nodes: [],
      },
    ]);
  });

  test("a paper equal to its tag gets none, and a file the tag lacks differs", () => {
    expect(of(checked(PAPER, { paths: PATHS, releases: [{ artifact: "paper", tag: "v1.0", atCommit: SAME, atTag: SAME }] }), RELEASE)).toEqual([]);
    const missing = of(checked(PAPER, { paths: PATHS, releases: [{ artifact: "paper", tag: "v1.0", atCommit: SAME, atTag: {} }] }), RELEASE);
    expect(missing.map((finding) => finding.detail)).toEqual(["the paper's source at the reviewed commit differs from its release tag v1.0, which the artifact paper names, in papers/survey/paper.md"]);
  });

  test("the rule is skipped when no artifact names a release for the paper, when the tag is not in the repo, and when the release was not read", () => {
    const reason = (facts: NormFacts) => checked(PAPER, facts).skipped.find((skipped) => skipped.norm === RELEASE)?.reason;
    expect(reason({ paths: PATHS, releases: [] })).toBe("no artifact of norms.artifacts whose path is the paper names a release tag");
    expect(reason({ paths: PATHS, releases: [{ artifact: "paper", tag: "v9", atCommit: SAME, atTag: null }] })).toBe("the release tag v9 is no tag of the repo");
    expect(reason({ paths: PATHS })).toBe("the paper's release was not read");
  });
});

describe("a missing or malformed declaration", () => {
  test("with no norms.artifacts both rules are skipped", () => {
    const review = reviewStructure(PAPER, { version: 2, claims: [] });
    if (!review.ok) throw new Error("parse failed");
    const check = checkNorms(review, { propagation: [] }, { paths: new Map(), releases: [] });
    expect(check.skipped.filter((skipped) => skipped.norm === AVAILABILITY || skipped.norm === RELEASE).map((skipped) => skipped.reason)).toEqual(["the registry sets no norm setting artifacts", "the registry sets no norm setting artifacts"]);
  });

  test("a malformed artifact is a registry defect naming what is wrong, and its rules are skipped", () => {
    for (const [artifacts, detail] of [
      [[{ id: "a", words: ["data"], access: "open" }], 'the artifact a: access must be public, on_request, private or embargoed, got "open"'],
      [[{ id: "a", words: [], access: "public" }], "the artifact a: words must be a list of one or more phrases, got []"],
      [[{ id: "a", words: ["x"], access: "public" }, { id: "a", words: ["y"], access: "public" }], "the artifact id a is given to more than one artifact"],
      [[{ id: "a", words: ["x"], access: "public", release: "" }], 'the artifact a: release must be a git tag, got ""'],
    ] as const) {
      const structure = built(PAPER, artifacts);
      expect(structure.findings.filter((finding) => finding.type === "invalid_registry").map((finding) => finding.detail)).toEqual([`the norm setting artifacts ${detail}`]);
      expect(checkNorms(structure, { propagation: [] }, {}).skipped.find((skipped) => skipped.norm === AVAILABILITY)!.reason).toBe("the registry's norm setting artifacts is malformed");
    }
  });
});
