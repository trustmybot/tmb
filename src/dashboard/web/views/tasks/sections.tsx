import type { ReactNode } from 'react';
import { DescriptionList, Markdown } from '../../ui/index.ts';
import { InlineCode, Muted, Section } from './Section.tsx';

const SPEC_FIELDS = ['intent', 'files', 'criteria', 'checks'];

const isTextList = (value: unknown): value is string[] => Array.isArray(value) && value.length > 0 && value.every((v) => typeof v === 'string');

function otherDetail(value: unknown): ReactNode {
  return typeof value === 'string' ? value : <InlineCode>{JSON.stringify(value)}</InlineCode>;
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
    fields.push({
      term: 'Criteria',
      detail: (
        <ol className="list-decimal space-y-1 pl-5">
          {spec['criteria'].map((item, i) => (
            <li key={i}>{item}</li>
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

export function SpecSection({ body }: { body: unknown }) {
  if (typeof body === 'string') {
    const text = body.trim();
    return <Section title="Spec">{text ? <Markdown>{text}</Markdown> : <Muted>No spec written.</Muted>}</Section>;
  }
  const spec = body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
  const fields = specFields(spec);
  const other = Object.entries(spec).filter(([key, value]) => !SPEC_FIELDS.includes(key) && !(key === 'review' && reviewText(value) !== null) && value !== null && value !== undefined && value !== '');
  if (!fields.length && !other.length) return <Section title="Spec"><Muted>No spec written.</Muted></Section>;
  return (
    <Section title="Spec">
      <div className="space-y-4">
        {fields.length > 0 && <DescriptionList items={fields} />}
        {other.length > 0 && (
          <div className="space-y-1.5">
            <h3 className="text-xs font-semibold text-fg-muted">Other</h3>
            <DescriptionList items={other.map(([term, value]) => ({ term, detail: otherDetail(value) }))} />
          </div>
        )}
      </div>
    </Section>
  );
}
