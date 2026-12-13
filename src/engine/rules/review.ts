// The doc review of one change: the scan's mechanical findings at the change's head, kept only where
// they sit on a line the change added or changed. The close runs it on a task's commit; it reads
// through git, never the working tree, and calls no model.
import { changedLines, readCommitTree, readFilesAt } from "./git-tree.ts";
import { type Finding, FINDING_TYPES, type FindingType, type Site, type ToolCatalog } from "./mechanical.ts";
import { pagesInScope, type RulesRecord, scanRules } from "./scan.ts";

/** The vocabulary the review reads at the head, when the repo commits one. */
export const REVIEW_VOCABULARY = "docs/models/vocabulary.md";

/** The comment that opts a line out of finding types, such as `<!-- doc-review-ignore: retired_name, missing_path -->`. */
const IGNORE_COMMENT = /<!--\s*doc-review-ignore:\s*([^>]*?)\s*-->/g;

/** `tools` is read only when the change touches a page in scope, so a close that changes no doc never needs it. */
export type DocReviewInput = { dir: string; base: string; head: string; tools: () => ToolCatalog; record: RulesRecord };

/** The finding types a line opts out of with its doc-review-ignore comments; names not in FINDING_TYPES are left out. */
function ignoredTypes(line: string): Set<FindingType> {
  const ignored = new Set<FindingType>();
  for (const comment of line.matchAll(IGNORE_COMMENT)) {
    for (const name of comment[1]!.split(",").map((part) => part.trim())) {
      if ((FINDING_TYPES as readonly string[]).includes(name)) ignored.add(name as FindingType);
    }
  }
  return ignored;
}

/**
 * The mechanical findings at `head` with a site on a line `base`..`head` added or changed, each
 * narrowed to those sites, less the sites whose line opts out of the finding's type; a finding left
 * with no site is dropped. Null when the change touches no page in the scan's default scope: then
 * nothing is scanned. The vocabulary is REVIEW_VOCABULARY at `head`, or none when it is absent.
 */
export function reviewChange(input: DocReviewInput): Finding[] | null {
  const changed = changedLines(input.dir, input.base, input.head);
  const touched = pagesInScope([...changed.keys()], undefined).filter((page) => page !== REVIEW_VOCABULARY && changed.get(page)!.size > 0);
  if (touched.length === 0) return null;
  const tree = readCommitTree(input.dir, input.head);
  const vocabulary = tree.files.includes(REVIEW_VOCABULARY) ? REVIEW_VOCABULARY : undefined;
  const scan = scanRules({ dir: input.dir, commit: tree.commit, vocabulary, tools: input.tools(), record: input.record });
  const isChanged = (site: Site) => changed.get(site.page)?.has(site.line) ?? false;
  const candidates = scan.mechanical.map((finding) => ({ finding, sites: finding.sites.filter(isChanged) })).filter((candidate) => candidate.sites.length > 0);
  const texts = readFilesAt(input.dir, tree.commit, [...new Set(candidates.flatMap((candidate) => candidate.sites.map((site) => site.page)))]);
  const lineOf = (site: Site) => (texts.get(site.page) ?? "").split("\n")[site.line - 1] ?? "";
  return candidates
    .map(({ finding, sites }) => ({ ...finding, sites: sites.filter((site) => !ignoredTypes(lineOf(site)).has(finding.type)) }))
    .filter((finding) => finding.sites.length > 0);
}
