// The Code page's Concepts part: the flows and the rules that span files, each a folded entry of a
// timeline that opens to its text, its steps in the code and its design page. The page only reads:
// recording a concept is the planner's tool call.
import { WorkflowIcon } from '@primer/octicons-react';
import type { ReactNode } from 'react';
import { conceptTopic, rankByTopic, splitSearchTerms } from '../../../../topic-search.ts';
import { useApi } from '../../api/index.ts';
import { Badge, EntryKind, FoldEntry, joinedFacts, MarkerTile, RailEntry } from '../../shared/index.ts';
import { Blankslate } from '../../ui/index.ts';
import { GraphLoading } from './GraphBuild.tsx';
import { AnchoredCode, anchorIcon, BROKEN, codeHref, CONCEPT_KINDS, entryId, NothingFound, SearchedWords, useOpenEntries, usePartSearch } from './knowledge.tsx';
import { GraphFooter, graphQuery, LINK, plural } from './navigation.tsx';
import type { CodeAnchor, Concept, ConceptsData } from './types.ts';

export function ConceptsView({ repo }: { repo: string | null }) {
  const q = useApi<ConceptsData>(`graph/concepts?${graphQuery({}, repo)}`);
  return <GraphLoading q={q}>{(data) => <Concepts data={data} />}</GraphLoading>;
}

export function Concepts({ data }: { data: ConceptsData }) {
  const search = usePartSearch();
  const foldOf = useOpenEntries('concept');
  const shown = rankByTopic(search, data.concepts, conceptTopic);
  return (
    <>
      <SearchedWords query={search} />
      {data.concepts.length === 0 ? (
        <Blankslate
          icon={WorkflowIcon}
          heading="No concepts yet"
          description="A concept is a flow, how something moves through the code, or a rule, what must always hold, tied to the functions and files that carry it out. The planner writes the concepts, and they show here once it has."
        />
      ) : shown.length === 0 ? (
        <NothingFound noun="concepts" search={search} />
      ) : (
        (['flow', 'rule'] as const).map((kind) => <KindGroup key={kind} kind={kind} concepts={shown.filter((concept) => concept.kind === kind)} foldOf={foldOf} />)
      )}
      <GraphFooter data={data} />
    </>
  );
}

function KindGroup({ kind, concepts, foldOf }: { kind: Concept['kind']; concepts: Concept[]; foldOf: ReturnType<typeof useOpenEntries> }) {
  if (concepts.length === 0) return null;
  const { group, about } = CONCEPT_KINDS[kind];
  return (
    <section aria-label={group} className="space-y-3">
      <div>
        <h3 className="text-sm font-semibold text-fg">{`${group} (${concepts.length})`}</h3>
        <p className="text-sm text-fg-muted">{about}</p>
      </div>
      <ol>
        {concepts.map((concept, i) => (
          <ConceptEntry key={concept.name} concept={concept} rail={i < concepts.length - 1} fold={foldOf(concept.name)} />
        ))}
      </ol>
    </section>
  );
}

function ConceptEntry({ concept, rail, fold }: { concept: Concept; rail: boolean; fold: ReturnType<ReturnType<typeof useOpenEntries>> }) {
  const { icon, word, unit } = CONCEPT_KINDS[concept.kind];
  return (
    <FoldEntry
      id={entryId('concept', concept.name)}
      data-concept={concept.name}
      marker={<MarkerTile icon={icon} />}
      rail={rail}
      fold={fold}
      label={`${word}: ${concept.name}`}
      heading={
        <>
          <EntryKind>{word}</EntryKind>
          <span className="min-w-0 font-semibold wrap-anywhere">{concept.name}</span>
          {concept.status === BROKEN ? <Badge value={`graph_${BROKEN}`} /> : null}
        </>
      }
      facts={joinedFacts([plural(concept.steps.length, unit), concept.areas.length === 0 ? null : concept.areas.join(', ')])}
    >
      <div className="space-y-4">
        {concept.statusReason !== null ? <p data-status-reason className="text-sm font-semibold text-fg">{concept.statusReason}</p> : null}
        <p data-concept-text className="max-w-prose text-sm whitespace-pre-line text-fg">{splitSearchTerms(concept.body).shown}</p>
        {concept.kind === 'flow' ? (
          <Steps title="Steps" steps={concept.steps} markerOf={(_, i) => i + 1} />
        ) : (
          <Steps
            title="Places in the code"
            steps={concept.steps}
            markerOf={(step) => {
              const StepIcon = anchorIcon(step);
              return <StepIcon size={14} aria-hidden="true" />;
            }}
          />
        )}
        {concept.designPage !== null ? <DesignPage page={concept.designPage} /> : null}
      </div>
    </FoldEntry>
  );
}

function Steps({ title, steps, markerOf }: { title: string; steps: CodeAnchor[]; markerOf: (step: CodeAnchor, index: number) => ReactNode }) {
  return (
    <section className="space-y-2">
      <h5 className="text-xs font-semibold text-fg-muted">{title}</h5>
      <ol aria-label={title}>
        {steps.map((step, i) => (
          <RailEntry
            key={`${step.path}#${step.qualifiedName}`}
            data-step
            rail={i < steps.length - 1}
            marker={<span data-step-marker className="grid size-7 shrink-0 place-items-center rounded-control tmb-control text-xs font-semibold text-fg-muted tabular-nums">{markerOf(step, i)}</span>}
          >
            <AnchoredCode anchor={step} />
          </RailEntry>
        ))}
      </ol>
    </section>
  );
}

function DesignPage({ page: { path, heading, present } }: { page: NonNullable<Concept['designPage']> }) {
  const name = heading === null ? path : `${path}#${heading}`;
  return (
    <section data-design-page className="space-y-1">
      <h5 className="text-xs font-semibold text-fg-muted">Design page</h5>
      <p className="font-mono text-sm wrap-anywhere">{present ? <a className={LINK} href={codeHref({ file: path })}>{name}</a> : name}</p>
    </section>
  );
}
