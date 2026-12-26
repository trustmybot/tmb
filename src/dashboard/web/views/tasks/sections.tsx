import type { ReactNode } from 'react';
import { NoteIcon } from '@primer/octicons-react';
import { EntryRow, joinedFacts, MarkerTile } from '../../shared/index.ts';
import { DescriptionList, firstLine, Markdown } from '../../ui/index.ts';
import { InlineCode, Muted, Section } from './Section.tsx';

const OPEN_TO_READ = 'Open to read it';
const SPEC_FIELDS = ['intent', 'files', 'criteria', 'checks'];

const isTextList = (value: unknown): value is string[] => Array.isArray(value) && value.length > 0 && value.every((v) => typeof v === 'string');

function otherDetail(value: unknown): ReactNode {
  return typeof value === 'string' ? value : <InlineCode>{JSON.stringify(value)}</InlineCode>;
}

type Mark = { item: number; done: boolean; note: string };

/** The marks a close gave the criteria, or null when they do not have that shape. */
function marksOf(checklist: unknown): Mark[] | null {
  const isMark = (value: unknown): value is Mark => {
    const { item, done, note } = (value ?? {}) as Record<string, unknown>;
    return typeof item === 'number' && typeof done === 'boolean' && typeof note === 'string';
  };
  return Array.isArray(checklist) && checklist.every(isMark) ? checklist : null;
}

function CriterionItem({ text, mark }: { text: string; mark: Mark | undefined }) {
  return (
    <li>
      {text}
      {mark && (
        <Muted>
          {mark.done ? 'Done' : 'Not finished'}: {mark.note}
        </Muted>
      )}
    </li>
  );
}

/** The review pick as one line, or null when it does not have that shape. */
function reviewText(review: unknown): string | null {
  const { value, reason } = (review ?? {}) as { value?: unknown; reason?: unknown };
  return typeof value === 'string' && typeof reason === 'string' ? `${value}: ${reason}` : null;
}

function specFields(spec: Record<string, unknown>): { term: string; detail: ReactNode }[] {
  const fields: { term: string; detail: ReactNode }[] = [];
  const intent = typeof spec['intent'] === 'string' ? spec['intent'].trim() : '';
  if (intent) fields.push({ term: 'Intent', detail: <Markdown>{intent}</Markdown> });
  const codeList = (key: string, term: string) => {
    const items = spec[key];
    if (!isTextList(items)) return;
    fields.push({
      term,
      detail: (
        <ul className="space-y-1">
          {items.map((item, i) => (
            <li key={i}>
              <InlineCode>{item}</InlineCode>
            </li>
          ))}
        </ul>
      ),
    });
  };
  codeList('files', 'Files');
  if (isTextList(spec['criteria'])) {
    const marks = marksOf(spec['checklist']) ?? [];
    fields.push({
      term: 'Criteria',
      detail: (
        <ol className="list-decimal space-y-1 pl-5">
          {spec['criteria'].map((item, i) => (
            <CriterionItem key={i} text={item} mark={marks.find((mark) => mark.item === i + 1)} />
          ))}
        </ol>
      ),
    });
  }
  codeList('checks', 'Checks');
  const review = reviewText(spec['review']);
  if (review !== null) fields.push({ term: 'Review', detail: review });
  return fields;
}

/** How many criteria are done of how many; only how many while no close has marked any, when none is known to be undone. */
function criteriaText(criteria: readonly string[], marks: ReturnType<typeof marksOf>): string | null {
  if (criteria.length === 0) return null;
  const noun = criteria.length === 1 ? 'criterion' : 'criteria';
  if (marks === null) return `${criteria.length} ${noun}`;
  return `${criteria.filter((_, i) => marks.find((mark) => mark.item === i + 1)?.done).length} of ${criteria.length} ${noun} done`;
}

/** The spec's one line while folded: its criteria, how many files and checks, and the review picked, each left out when the spec lacks it. */
function specFacts(spec: Record<string, unknown>): (string | null)[] {
  const listed = (key: string): string[] => (isTextList(spec[key]) ? spec[key] : []);
  const counted = (key: string, noun: string) => (listed(key).length === 0 ? null : `${listed(key).length} ${noun}${listed(key).length === 1 ? '' : 's'}`);
  const { value: review } = (spec['review'] ?? {}) as { value?: unknown };
  return [criteriaText(listed('criteria'), marksOf(spec['checklist'])), counted('files', 'file'), counted('checks', 'check'), typeof review === 'string' ? `${review} review` : null];
}

function FoldedSpec({ line, children }: { line: string; children: ReactNode }) {
  return (
    <Section title="Spec">
      <ol>
        <EntryRow data-spec oneLine marker={<MarkerTile icon={NoteIcon} />} summary={<span data-first-line className="min-w-0 flex-1 break-words">{line}</span>}>
          {children}
        </EntryRow>
      </ol>
    </Section>
  );
}

const NO_SPEC = (
  <Section title="Spec">
    <Muted>No spec written.</Muted>
  </Section>
);

export function SpecSection({ body }: { body: unknown }) {
  if (typeof body === 'string') {
    const text = body.trim();
    return text ? <FoldedSpec line={firstLine(text) || OPEN_TO_READ}><Markdown>{text}</Markdown></FoldedSpec> : NO_SPEC;
  }
  const spec = body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
  const fields = specFields(spec);
  const other = Object.entries(spec).filter(([key, value]) => !SPEC_FIELDS.includes(key) && !(key === 'review' && reviewText(value) !== null) && !(key === 'checklist' && isTextList(spec['criteria']) && marksOf(value) !== null) && value !== null && value !== undefined && value !== '');
  if (!fields.length && !other.length) return NO_SPEC;
  const intent = typeof spec['intent'] === 'string' ? firstLine(spec['intent']) : '';
  return (
    <FoldedSpec line={joinedFacts(specFacts(spec)) || intent || OPEN_TO_READ}>
      <div className="space-y-4">
        {fields.length > 0 && <DescriptionList items={fields} />}
        {other.length > 0 && (
          <div className="space-y-1.5">
            <h4 className="text-xs font-semibold text-fg-muted">Other</h4>
            <DescriptionList items={other.map(([term, value]) => ({ term, detail: otherDetail(value) }))} />
          </div>
        )}
      </div>
    </FoldedSpec>
  );
}
