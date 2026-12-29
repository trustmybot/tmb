// The Code Graph: one graph from the areas to a concept to a function. The address names the level, the
// deepest one it names, and the path to it, so a reload and the browser's back button show it again.
import { useState } from 'react';
import { type AreaMapResult, type AreaResult, type ConceptResult, type FileResult, type FunctionResult, type GraphRead, type GraphReadAt, useApi, useGraphUpdates } from '../../api/index.ts';
import { useListParams } from '../../shared/index.ts';
import { functionAddress, graphAddress } from './address.ts';
import { AreaLevel } from './AreaLevel.tsx';
import { conceptPath, ConceptLevel } from './ConceptLevel.tsx';
import { FileLevel, filePath } from './FileLevel.tsx';
import { FunctionLevel, functionPath } from './FunctionLevel.tsx';
import { GraphLoading, ofRepo } from './GraphBuild.tsx';
import { GraphTop } from './GraphTop.tsx';
import { ClosestNames, closestNames } from './knowledge.tsx';
import { MapLevel } from './MapLevel.tsx';
import { areaRead, AT_MAP, conceptRead, functionRead, type GraphAddress, GraphFooter, type GraphPath, GraphPathNav, graphQuery, pathHref, pathOf } from './navigation.tsx';
import { UpdateButton, UpdateEnd } from './UpdateButton.tsx';

type Level =
  | { kind: 'map'; data: GraphRead<AreaMapResult> }
  | { kind: 'area'; data: GraphRead<AreaResult> }
  | { kind: 'concept'; data: GraphRead<ConceptResult> }
  | { kind: 'file'; data: GraphRead<FileResult> }
  | { kind: 'function'; data: GraphRead<FunctionResult> };
type Shown = Level & { at: GraphAddress; read: string };

/** The read of the deepest level an address names; null when what it names as a function is none. */
function readOf({ area, concept, file, fn }: GraphAddress, repo: string | null): { kind: Level['kind']; read: string } | null {
  if (fn !== null) {
    const address = functionAddress(file, fn);
    return address === null ? null : { kind: 'function', read: functionRead(address, repo) };
  }
  if (file !== null) return { kind: 'file', read: `graph/file?${graphQuery({ path: file }, repo)}` };
  if (concept !== null) return { kind: 'concept', read: conceptRead(concept, repo) };
  if (area !== null) return { kind: 'area', read: areaRead(area, repo) };
  return { kind: 'map', read: `graph/area-map?${graphQuery({}, repo)}` };
}

/** The path the address alone tells, for a level whose data is not here. */
function pathNamed(at: GraphAddress): GraphPath {
  const here = at.file === null ? null : at.fn === null ? { file: at.file } : { file: at.file, fn: at.fn };
  return pathOf(at, here, null);
}

function pathShown({ at, ...level }: Shown): GraphPath {
  if (level.kind === 'function') return functionPath(level.data, at);
  if (level.kind === 'file') return filePath(level.data, at);
  if (level.kind === 'concept') return conceptPath(level.data, at);
  return pathNamed(at);
}

export function GraphPage({ repo }: { repo: string | null }) {
  const params = useListParams();
  const at = graphAddress(params);
  const named = readOf(at, repo);
  const q = useApi<Level['data']>(named?.read ?? '', { enabled: named !== null });
  const update = ofRepo(useGraphUpdates(), repo);
  const [last, setLast] = useState<{ shown: Shown; params: URLSearchParams } | null>(null);
  const isAnswered = named !== null && q.data !== undefined;
  const answered = isAnswered ? { shown: { ...named, at, data: q.data } as Shown, params } : null;
  if (answered !== null && (last?.params !== params || last.shown.data !== answered.shown.data)) setLast(answered);
  // The level shown stays, with the address it was reached by, while the next one loads.
  const shown = answered?.shown ?? last?.shown;
  if (named === null) return <><GraphTop repo={repo}><GraphPathNav path={pathNamed(at)} /></GraphTop><p className="text-sm text-fg-muted">This address names no function.</p></>;
  const isLoading = !isAnswered && q.error === null;
  const closest = named.kind === 'area' || named.kind === 'concept' ? closestNames(q.error, `${named.kind}s`) : null;
  const inside = shown !== undefined && q.error === null && shown.kind === 'function' && shown.data.unnamed ? shown.data.name : undefined;
  return (
    <>
      <GraphTop repo={repo} action={<UpdateButton update={update} stale={shown?.kind === 'map' && q.error === null ? shown.data.toUpdate : null} repo={repo} />}>
        <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1">
          <GraphPathNav path={shown === undefined || q.error !== null ? pathNamed(at) : pathShown(shown)} inside={inside} />
          {isLoading && shown !== undefined && <span role="status" className="text-xs text-fg-muted">Loading the next level…</span>}
        </div>
      </GraphTop>
      <UpdateEnd update={update} />
      {closest !== null ? (
        <p role="status" className="text-sm text-fg-muted wrap-anywhere">
          <ClosestNames message={q.error!.message} closest={closest} hrefOf={(name) => pathHref({ ...AT_MAP, [named.kind]: name })} />
        </p>
      ) : (
        <GraphLoading q={{ data: shown, error: q.error }}>
          {(level: Shown) => (
            <div aria-busy={isLoading} className="space-y-4">
              <LevelView level={level} />
              <GraphFooter data={level.data as GraphReadAt} />
            </div>
          )}
        </GraphLoading>
      )}
    </>
  );
}

function LevelView({ level }: { level: Shown }) {
  switch (level.kind) {
    case 'map': return <MapLevel data={level.data} />;
    case 'area': return <AreaLevel data={level.data} at={level.at} />;
    case 'concept': return <ConceptLevel data={level.data} at={level.at} />;
    case 'file': return <FileLevel data={level.data} at={level.at} />;
    case 'function': return <FunctionLevel data={level.data} at={level.at} />;
  }
}
