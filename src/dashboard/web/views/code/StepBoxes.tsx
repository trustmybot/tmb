// The steps of a concept as the graph draws them, in an area's column and at the concept's own level: a dotted
// box for each file or folder that holds some, and in it the steps by number, icon and name.
import type { ConceptResult } from '../../api/index.ts';
import { Badge } from '../../shared/index.ts';
import { TOP } from './folders.ts';
import { CGAP, CHEAD, CPAD, GAP, GROUP_BOX, GROUP_LABEL, groupHeight, MUTED, NH, NODE_BOX, NODE_BOX_STILL } from './graphStyle.ts';
import { type HeldStep, type Holder, holdersOf, isWholeFile } from './holders.ts';
import { HOLDER_KINDS, type Kind, stepKind } from './knowledge.tsx';
import { baseName, followed, type GraphPath, pathHref } from './navigation.tsx';

/** The kinds the boxes of these steps draw, for the legend. */
export const stepBoxKinds = (steps: ConceptResult['steps']): Kind[] => holdersOf(steps).flatMap(({ kind, steps: held }) => [HOLDER_KINDS[kind], ...held.map(({ step }) => stepKind(step))]);

export function StepBoxes({ label, data: { kind, steps }, path }: { label: string; data: ConceptResult; path: GraphPath }) {
  return (
    <ul aria-label={label} className="m-0 flex list-none flex-col p-0" style={{ gap: CGAP }}>
      {holdersOf(steps).map((holder) => <li key={`${holder.kind}:${holder.path}`}><HolderBox holder={holder} isNumbered={kind === 'flow'} path={path} /></li>)}
    </ul>
  );
}

function HolderBox({ holder: { kind, path: held, name, steps }, isNumbered, path }: { holder: Holder; isNumbered: boolean; path: GraphPath }) {
  const { icon: HolderIcon, word } = HOLDER_KINDS[kind];
  const fullPath = held === TOP ? 'The top folder' : held;
  return (
    <div data-holder={kind} className={`relative ${GROUP_BOX}`} style={{ height: groupHeight(steps.length), padding: `${CHEAD}px ${CPAD}px 0` }}>
      <h4 title={fullPath} className={`m-0 flex items-center gap-1 font-normal ${GROUP_LABEL}`}>
        <HolderIcon size={12} aria-hidden="true" className="shrink-0" />
        <span className="sr-only">{`${word}: `}</span>
        <span data-holder-name className="min-w-0 truncate">{name}</span>
      </h4>
      <ul aria-label={`In ${fullPath}`} className="m-0 flex list-none flex-col p-0" style={{ gap: GAP }}>
        {steps.map((step) => <li key={step.place}><StepBox held={step} isNumbered={isNumbered} path={path} /></li>)}
      </ul>
    </div>
  );
}

/** One step: a function, a variable or a whole file, which opens as a level of its own; code that is gone opens nothing. */
function StepBox({ held: { step, place }, isNumbered, path }: { held: HeldStep; isNumbered: boolean; path: GraphPath }) {
  const { path: file, qualifiedName, present } = step;
  const isFile = isWholeFile(step);
  const { icon: StepIcon, word } = stepKind(step);
  const title = `${word}: ${isFile ? file : `${qualifiedName} in ${file}`}`;
  const inside = (
    <>
      {isNumbered && <span className={`w-4 shrink-0 text-right text-[11px] tabular-nums ${MUTED}`}>{place}</span>}
      <StepIcon size={14} aria-hidden="true" className={`shrink-0 ${MUTED}`} />
      <span className="sr-only">{`${word}: `}</span>
      <span className="min-w-0 flex-1 truncate font-mono text-xs text-fg">{isFile ? baseName(file) : qualifiedName}</span>
      <span className="sr-only">{isFile ? `, ${file}` : ` in ${file}`}</span>
      {!present && <Badge value="code_gone" />}
    </>
  );
  return present ? (
    <a href={pathHref(followed(path, isFile ? { file } : { file, fn: qualifiedName }))} data-box="step" title={title} className={NODE_BOX} style={{ height: NH }}>{inside}</a>
  ) : (
    <div data-box="step" title={title} className={NODE_BOX_STILL} style={{ height: NH }}>{inside}</div>
  );
}
