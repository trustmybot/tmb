// The concepts that pass through a file or a function, and its areas, as the Code graph view names
// them beside the code: each linked to its own entry in the Concepts or the Areas view.
import { Badge } from '../../shared/index.ts';
import { MUTED } from './graphStyle.ts';
import { areaHref, BROKEN, CONCEPT_KINDS, conceptHref, SearchInArea } from './knowledge.tsx';
import { LINK } from './navigation.tsx';
import type { PassingConcept } from './types.ts';

const TIP_MAX = 3;
const CARD_MAX = 2;
const LIST = new Intl.ListFormat('en-GB');

/** A flow's steps at this place, `step 5 of 7` or `steps 1 and 3 to 6 of 7`; null for a rule, whose places have no order. */
export function stepsText({ kind, steps, of }: PassingConcept): string | null {
  if (kind !== 'flow') return null;
  const runs: [number, number][] = [];
  for (const step of steps) {
    const run = runs.at(-1);
    if (run !== undefined && step === run[1] + 1) run[1] = step;
    else runs.push([step, step]);
  }
  const parts = runs.flatMap(([from, to]) => (to - from > 1 ? [`${from} to ${to}`] : from === to ? [`${from}`] : [`${from}`, `${to}`]));
  return `${steps.length === 1 ? 'step' : 'steps'} ${LIST.format(parts)} of ${of}`;
}

const stateOf = ({ status }: PassingConcept) => (status === BROKEN ? BROKEN : null);

/** Everything known of a concept here in one line, for a title. */
export const conceptText = (concept: PassingConcept) =>
  [`${CONCEPT_KINDS[concept.kind].word}: ${concept.name}`, stepsText(concept), stateOf(concept)].filter((part) => part !== null).join(', ');

function KindIcon({ kind }: Pick<PassingConcept, 'kind'>) {
  const { icon: Icon } = CONCEPT_KINDS[kind];
  return <Icon size={12} className={`shrink-0 ${MUTED}`} aria-hidden="true" />;
}

const State = ({ concept }: { concept: PassingConcept }) => (stateOf(concept) === null ? null : <Badge value={`graph_${BROKEN}`} />);

export function AreaLink({ name, title = name, className = '' }: { name: string; title?: string; className?: string }) {
  return <a className={`${LINK} ${className}`} href={areaHref(name)} title={title}>{name}</a>;
}

/** The function panel's areas, each with the link that searches inside it. */
export function AreaLabels({ areas }: { areas: readonly string[] }) {
  if (areas.length === 0) return null;
  return (
    <section data-areas className="mt-1.5 shrink-0">
      <h3 className="m-0 text-[13px] font-normal">Areas:</h3>
      <ul aria-label="Areas" className="m-0 list-none p-0">
        {areas.map((name) => (
          <li key={name} className="flex min-w-0 flex-wrap items-center gap-x-2 py-1">
            <AreaLink name={name} className="min-w-0 wrap-anywhere" />
            <SearchInArea name={name} />
          </li>
        ))}
      </ul>
    </section>
  );
}

function ConceptLink({ concept, className = '' }: { concept: PassingConcept; className?: string }) {
  return <a className={`${LINK} ${className}`} href={conceptHref(concept.name)} title={conceptText(concept)}>{concept.name}</a>;
}

/** The side panels' list: each concept with its kind, its state and, for a flow, its steps here. */
export function ConceptList({ concepts, label = 'Concepts' }: { concepts: PassingConcept[]; label?: string }) {
  if (concepts.length === 0) return <p data-concepts={label} className="mt-1.5 shrink-0">{label}: none</p>;
  return (
    <section data-concepts={label} className="mt-1.5 shrink-0">
      <h3 className="m-0 text-[13px] font-normal">{label}:</h3>
      <ul aria-label={label} className="m-0 max-h-40 list-none overflow-y-auto p-0">
        {concepts.map((concept) => {
          const steps = stepsText(concept);
          return (
            <li key={concept.name} data-passing={concept.name} className="py-1">
              <div className="flex min-w-0 items-center gap-1.5">
                <KindIcon kind={concept.kind} />
                <span className={`shrink-0 text-xs ${MUTED}`}>{CONCEPT_KINDS[concept.kind].word}</span>
                <ConceptLink concept={concept} className="min-w-0 truncate" />
              </div>
              {(steps !== null || stateOf(concept) !== null) && (
                <div className={`flex flex-wrap items-center gap-x-1.5 gap-y-1 pl-[18px] text-xs ${MUTED}`}>
                  {steps !== null && <span>{steps}</span>}
                  <State concept={concept} />
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** How many lines `ConceptCardLines` draws, which the graph's layout makes room for. */
export const cardLineCount = (concepts: PassingConcept[]) => Math.min(concepts.length, CARD_MAX + 1);

/** The focus card's lines: one for each of the first concepts, its name cut short at the end, then how many more there are. */
export function ConceptCardLines({ concepts }: { concepts: PassingConcept[] }) {
  const rest = concepts.slice(CARD_MAX);
  return (
    <>
      {concepts.slice(0, CARD_MAX).map((concept) => (
        <div key={concept.name} data-card-concept className="flex min-w-0 shrink-0 items-center gap-1.5 text-xs" title={conceptText(concept)}>
          <KindIcon kind={concept.kind} />
          <ConceptLink concept={concept} className="min-w-0 truncate" />
          {stateOf(concept) !== null && <span className="shrink-0">({stateOf(concept)})</span>}
        </div>
      ))}
      {rest.length > 0 && <div data-card-concept className={`shrink-0 text-xs ${MUTED}`} title={rest.map(conceptText).join('\n')}>and {rest.length} more</div>}
    </>
  );
}

/** The hover tip's lines, as text: the tip follows the pointer, so nothing in it can be pressed. */
export function ConceptTipLines({ concepts }: { concepts: PassingConcept[] }) {
  if (concepts.length === 0) return null;
  const more = concepts.length - TIP_MAX;
  return (
    <div data-tip-concepts className="mb-1.5">
      Concepts:
      {concepts.slice(0, TIP_MAX).map((concept) => (
        <div key={concept.name} className="flex min-w-0 items-center gap-1.5">
          <KindIcon kind={concept.kind} />
          <span className="min-w-0 wrap-anywhere">{conceptText(concept)}</span>
        </div>
      ))}
      {more > 0 && <div>and {more} more</div>}
    </div>
  );
}

/** The concepts in a sentence, each with its kind and state in words after its name. */
export function ConceptsInText({ concepts }: { concepts: PassingConcept[] }) {
  return concepts.map((concept, i) => (
    <span key={concept.name}>
      {i > 0 && ', '}
      <span className="mr-1 inline-flex align-middle"><KindIcon kind={concept.kind} /></span>
      <ConceptLink concept={concept} /> ({[CONCEPT_KINDS[concept.kind].word.toLowerCase(), stateOf(concept)].filter((part) => part !== null).join(', ')})
    </span>
  ));
}
