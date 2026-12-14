// Author-year citations in prose (APA 7): "(Lee, 2020)", "Lee (2020)", "Lee et al., 2020",
// "(Lee & Park, 2019; Kim et al., 2021)". A citation's year is part of the citation, not a number of
// its sentence (PAPER_REVIEW.md section 10.9).

const NAME = String.raw`\p{Lu}[\p{L}'’-]+`;
const AUTHORS = String.raw`${NAME}(?:,\s+${NAME})*(?:,?\s+(?:&|and)\s+${NAME})?`;
const ET_AL = String.raw`\s+et\s+al\.?`;
const YEAR = String.raw`(?:1[5-9]|20)\d{2}[a-z]?`;
const YEARS = String.raw`${YEAR}(?:,\s*${YEAR})*`;
/** A comma form opens a parenthesis or follows a semicolon in one, optionally after "e.g.", "see" or "cf.", unless "et al." marks it. */
const OPENS = String.raw`(?<=[(;]\s*(?:(?:e\.g\.,?|see|cf\.)\s+)?)`;

const AUTHOR_YEAR = new RegExp([String.raw`${OPENS}${AUTHORS}(?:${ET_AL})?,\s*${YEARS}`, String.raw`${AUTHORS}${ET_AL},\s*${YEARS}`, String.raw`${AUTHORS}(?:${ET_AL})?\s+\(${YEARS}\)`].join("|"), "gu");

/** The start and end offset of each author-year citation in `text`. */
export function authorYearCitations(text: string): { start: number; end: number }[] {
  return [...text.matchAll(AUTHOR_YEAR)].map((match) => ({ start: match.index, end: match.index + match[0].length }));
}
