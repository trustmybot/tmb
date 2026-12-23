// Each pair of a claim and a sentence tagged with it gets a status (PAPER_REVIEW.md section 8): verified
// when the claim's registry entry holds a person's confirmation of the sentence as written; mismatch when
// it is not confirmed and a heuristic fires on a negation, the claim's subject or its scope; unverified
// otherwise. A confirmation wins over the heuristics, since a person has read the sentence. Read from the
// registry and the document alone, so the scan has the statuses too; they decide acceptance, no verdict.
import type { DocumentGraph } from "./document.ts";
import { compareText } from "./findings.ts";
import { negationWords } from "./markers.ts";
import type { Operator } from "./predicate.ts";
import { claimsByClause, claimWordFor, labelSpans, type Operand, withoutPhrases } from "./prose.ts";
import type { ClaimRegistry, RegistryClaim, SentenceConfirmation } from "./registry.ts";

export const SENTENCE_STATUSES = ["verified", "mismatch", "unverified"] as const;
export type SentenceStatus = (typeof SENTENCE_STATUSES)[number];
export const MISMATCH_HEURISTICS = ["negation", "subject", "scope"] as const;
export type MismatchHeuristic = (typeof MISMATCH_HEURISTICS)[number];

/** Why a heuristic finds that a sentence may not state its claim: the heuristic, the word or label, and a reason. */
export type SentenceMismatch = { heuristic: MismatchHeuristic; word: string; reason: string };
/** A sentence tagged with a claim, its status and why; `mismatches` is empty unless the status is mismatch. */
export type TaggedSentence = { claim: string; line: number; text: string; status: SentenceStatus; reason: string; mismatches: SentenceMismatch[] };
/** A confirmation that matches none of its claim's tagged sentences: the sentence changed or lost its tag. */
export type StaleConfirmation = SentenceConfirmation & { claim: string };
export type SentenceReview = { sentences: TaggedSentence[]; stale: StaleConfirmation[] };

/** The operators whose first operand is the claim's subject, compared with the operands after it. */
const SUBJECT_OPERATORS: ReadonlySet<string> = new Set<Operator>(["lowest_of", "highest_of", "less_than", "greater_than"]);

const normalized = (text: string) => text.trim().replace(/\s+/g, " ");
const isText = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";

function confirmationsOf(claim: RegistryClaim): SentenceConfirmation[] {
  return Array.isArray(claim.confirmed) ? claim.confirmed : [];
}

function wholePhrase(phrase: string): RegExp {
  const escaped = phrase.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
  return new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, "iu");
}

function subjectMismatches(text: string, claim: RegistryClaim, labels: ReadonlyMap<string, string>): SentenceMismatch[] {
  const predicate = claim.predicate as { op?: unknown; operands?: unknown } | undefined;
  if (typeof predicate?.op !== "string" || !SUBJECT_OPERATORS.has(predicate.op) || !Array.isArray(predicate.operands)) return [];
  const subject: unknown = predicate.operands[0];
  const subjectLabel = typeof subject === "string" ? labels.get(subject) : undefined;
  if (typeof subject !== "string" || subjectLabel === undefined) return [];
  const operands = predicate.operands.filter((operand): operand is string => typeof operand === "string");
  const spans = labelSpans(text, new Map<string, Operand>(operands.map((operand) => [operand, { value: null, label: labels.get(operand) ?? null }])));
  if (!spans.some((span) => span.operand === subject)) return [{ heuristic: "subject", word: subjectLabel, reason: `does not name the claim's subject "${subjectLabel}"` }];
  const claimWord = claimWordFor(text, predicate.op as Operator);
  if (claimWord === null) return [];
  const before = spans.filter((span) => span.end <= claimWord.at).sort((a, b) => a.start - b.start);
  const other = before.find((span) => span.operand !== subject);
  if (other === undefined || before.some((span) => span.operand === subject)) return [];
  return [{ heuristic: "subject", word: other.label, reason: `names "${other.label}" before the claim word "${claimWord.word}" and the claim's subject "${subjectLabel}" only after it` }];
}

/**
 * The negation and subject heuristics read the clauses bound to the claim, with the word table's phrases
 * blanked, so "not" in another claim's clause or "no" in "no more than" does not fire; the scope words
 * are looked for in the whole sentence.
 */
function mismatchesOf(text: string, clauseText: string, claim: RegistryClaim, labels: ReadonlyMap<string, string>): SentenceMismatch[] {
  const negations = negationWords(withoutPhrases(clauseText)).map((word): SentenceMismatch => ({ heuristic: "negation", word, reason: `holds the negation word "${word}"` }));
  const scope = (Array.isArray(claim.scopeWords) ? claim.scopeWords : [])
    .filter((word) => !wholePhrase(word).test(text))
    .map((word): SentenceMismatch => ({ heuristic: "scope", word, reason: `lacks the scope word "${word}"` }));
  return [...negations, ...subjectMismatches(clauseText, claim, labels), ...scope];
}

/** Every registry claim's tagged sentences with their statuses, and the confirmations that match none of them. */
export function reviewSentences(registry: ClaimRegistry, document: DocumentGraph): SentenceReview {
  const labels = new Map(registry.evidence.flatMap((entry) => (isText(entry.label) ? [[entry.id, entry.label] as const] : [])));
  const sentences: TaggedSentence[] = [];
  const stale: StaleConfirmation[] = [];
  for (const claim of registry.claims) {
    const tagged = [...document.sentences.entries()].filter(([, sentence]) => sentence.claims.includes(claim.id));
    const confirmations = confirmationsOf(claim);
    for (const [index, sentence] of tagged) {
      const confirmation = confirmations.find((held) => normalized(held.sentence) === normalized(sentence.text));
      const base = { claim: claim.id, line: sentence.line, text: sentence.text };
      if (confirmation) {
        sentences.push({ ...base, status: "verified", reason: `confirmed by ${confirmation.by} on ${confirmation.on}`, mismatches: [] });
        continue;
      }
      const clauses = claimsByClause(sentence.text, document.claimTags.filter((tag) => tag.sentence === index));
      const clauseText = clauses.filter((clause) => clause.claims.includes(claim.id)).map((clause) => clause.text).join(";");
      const mismatches = mismatchesOf(sentence.text, clauseText, claim, labels);
      if (mismatches.length > 0) sentences.push({ ...base, status: "mismatch", reason: mismatches.map((mismatch) => mismatch.reason).join("; "), mismatches });
      else sentences.push({ ...base, status: "unverified", reason: "no person has confirmed it and no heuristic fires: a person confirms it in the claim's confirmed list", mismatches: [] });
    }
    const written = new Set(tagged.map(([, sentence]) => normalized(sentence.text)));
    for (const confirmation of confirmations) if (!written.has(normalized(confirmation.sentence))) stale.push({ claim: claim.id, sentence: confirmation.sentence, by: confirmation.by, on: confirmation.on });
  }
  return {
    sentences: sentences.sort((a, b) => compareText(a.claim, b.claim) || a.line - b.line || compareText(a.text, b.text)),
    stale: stale.sort((a, b) => compareText(a.claim, b.claim) || compareText(a.sentence, b.sentence)),
  };
}
