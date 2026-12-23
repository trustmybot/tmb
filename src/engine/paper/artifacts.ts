// An availability word matches the artifact's access, and the source matches its release (PAPER_REVIEW.md
// section 10.10). The registry's norms.artifacts lists each artifact with the words naming it, its declared
// access, and optionally a repo path that must exist at the commit and a release tag. A clause of any text
// sentence, tagged or not, that names an artifact with an availability phrase of the word table its access
// does not allow is a finding, and so is a path missing at the commit. The paper's own artifact, the one
// whose path is the paper, may name a release tag: the paper's files at the commit must equal them at the tag.
// The handler reads the paths, the tag and the blobs at the commit; this module only compares.
import type { DocumentGraph } from "./document.ts";
import { compareText } from "./findings.ts";
import { proseOnly, splitClauses } from "./inline.ts";
import { longestPhrases } from "./phrases.ts";
import { AVAILABILITY_PHRASES } from "./prose.ts";
import type { Artifact } from "./settings.ts";

/** The paper's files at the commit and at its release tag, by repo path to blob hash; `atTag` null when the tag is not in the repo. */
export type ReleaseFacts = { artifact: string; tag: string; atCommit: Readonly<Record<string, string>>; atTag: Readonly<Record<string, string>> | null };

/** A broken rule: what it is about, why, the source lines it names and the registry nodes. */
export type ArtifactViolation = { subject: string; detail: string; sites: number[]; nodes: string[] };

/** The artifacts whose path is the paper and that name a release tag. */
export function paperReleases(artifacts: readonly Artifact[], paper: string): { artifact: string; tag: string }[] {
  return artifacts.filter((artifact) => artifact.path === paper && artifact.release !== null).map((artifact) => ({ artifact: artifact.id, tag: artifact.release! }));
}

const TEXT_KINDS: readonly DocumentGraph["sentences"][number]["kind"][] = ["prose", "heading", "caption", "table"];

/**
 * Each clause naming an artifact with an availability phrase its access does not allow, and, when the
 * paths were read, each artifact path missing at the commit.
 */
export function availabilityViolations(document: DocumentGraph, artifacts: readonly Artifact[], paths?: ReadonlyMap<string, boolean>): ArtifactViolation[] {
  type Named = { artifact: Artifact } | { phrase: (typeof AVAILABILITY_PHRASES)[number] };
  const entries: Named[] = [...artifacts.map((artifact) => ({ artifact })), ...AVAILABILITY_PHRASES.map((phrase) => ({ phrase }))];
  const violations: ArtifactViolation[] = [];
  const named = new Map<string, number[]>();
  for (const sentence of document.sentences) {
    if (!TEXT_KINDS.includes(sentence.kind)) continue;
    const prose = proseOnly(sentence.text);
    for (const clause of splitClauses(prose)) {
      const found = longestPhrases(clause.text, entries, (entry) => ("artifact" in entry ? entry.artifact.words : [entry.phrase.phrase]));
      const held = [...new Set(found.flatMap((match) => ("artifact" in match.entry ? [match.entry.artifact] : [])))];
      for (const artifact of held) named.set(artifact.id, [...(named.get(artifact.id) ?? []), sentence.line]);
      for (const match of found) {
        if (!("phrase" in match.entry)) continue;
        const { says, access } = match.entry.phrase;
        for (const artifact of held.filter((candidate) => !access.includes(candidate.access))) {
          violations.push({
            subject: artifact.id,
            detail: `the sentence "${sentence.text}" (line ${sentence.line}) calls the artifact ${artifact.id} "${match.written}", which says ${says}, but norms.artifacts declares its access ${artifact.access}`,
            sites: [sentence.line],
            nodes: [],
          });
        }
      }
    }
  }
  if (paths !== undefined) {
    for (const artifact of artifacts) {
      if (artifact.path === null || paths.get(artifact.path) !== false) continue;
      violations.push({ subject: artifact.id, detail: `the artifact ${artifact.id} names the path ${artifact.path}, which does not exist at the commit`, sites: [...new Set(named.get(artifact.id) ?? [])], nodes: [] });
    }
  }
  return violations;
}

/** Each release whose tag is in the repo and whose paper files differ from the commit's, naming the tag and the files. */
export function releaseViolations(releases: readonly ReleaseFacts[]): ArtifactViolation[] {
  return releases.flatMap((release) => {
    if (release.atTag === null) return [];
    const atTag = release.atTag;
    const differing = [...new Set([...Object.keys(atTag), ...Object.keys(release.atCommit)])].filter((file) => atTag[file] !== release.atCommit[file]).sort(compareText);
    if (differing.length === 0) return [];
    return [{ subject: release.tag, detail: `the paper's source at the reviewed commit differs from its release tag ${release.tag}, which the artifact ${release.artifact} names, in ${differing.join(", ")}`, sites: [], nodes: [] }];
  });
}
