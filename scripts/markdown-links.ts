// Markdown link parsing shared by the link checker (tests/lint/links.ts) and the wiki mirror
// (scripts/wiki.ts). It lives under scripts/ because scripts/ may import nothing from tests/,
// while tests may import scripts (.dependency-cruiser.json rule tooling-imports-no-tests). The
// heading anchors live in src/, which a concept's design page is matched by and which may import
// nothing from scripts/.

// [text](target) and ![alt](target); the target may be <bracketed> and carry a "title".
export const INLINE_LINK = /!?\[(?:[^\]\\]|\\.)*\]\(\s*(<[^>]*>|[^)\s]+)(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*\)/g;
// [label]: target
export const REFERENCE_DEFINITION = /^\s{0,3}\[[^\]]+\]:\s*(<[^>]*>|\S+)/;
export const SKIPPED_SCHEME = /^(?:https?:|mailto:)/i;
export { anchorsOf, proseLines, slugify } from "../src/engine/graph/knowledge/markdown-headings.ts";
