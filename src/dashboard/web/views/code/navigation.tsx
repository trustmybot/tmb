// The Code page's shared text helpers and navigation: links to a place, the path at the top of the graph and
// the folders' breadcrumb.
import type { CallCounts, GraphReadAt } from '../../api/index.ts';
import { freshHref, hashParams, hrefWith, REPO_PARAM, useHashParam } from '../../shared/index.ts';
import { AT_MAP, graphAddress, type GraphPath, type OpenBox, pathParams, placeParams, type Place, type Step } from './address.ts';
import { rootName, TOP } from './folders.ts';

export const plural = (n: number, one: string) => `${n.toLocaleString('en-US')} ${one}${n === 1 ? '' : 's'}`;
export const lines = (start: number | null, end: number | null) => (start === null ? '' : end === null || end === start ? `line ${start}` : `lines ${start}–${end}`);
export const callsText = (c: CallCounts) => `${plural(c.resolved + c.external + c.unresolved, 'call')} written: ${c.resolved} resolved, ${c.external} external, ${c.unresolved} unresolved`;
export const hasCalls = (c: CallCounts) => c.resolved + c.external + c.unresolved > 0;
export const baseName = (path: string) => path.slice(path.lastIndexOf('/') + 1);

export { areaRead, AT_MAP, conceptRead, followed, functionAddress, functionRead, type GraphAddress, type GraphPath, graphQuery, type OpenBox, pathOf, placeParams, type Place, refStep, type Step } from './address.ts';

export const GRAPH_PATH = 'code';
export const FILES_PATH = 'code/files';

/** The link that opens a place afresh, whatever is shown now: a folder in Files, a file or a function in the graph. */
export const placeHref = (place: Place) => (place.dir === undefined ? freshHref(GRAPH_PATH, placeParams(place)) : freshHref(FILES_PATH, { dir: place.dir === TOP ? null : place.dir }));

export function open(place: Place) {
  window.location.hash = placeHref(place);
}

/** The link to a path in the graph, with the search's own limit kept. */
export const pathHref = (path: GraphPath) => hrefWith(pathParams(path), GRAPH_PATH);

/** What the address names in the graph now. */
export const currentAddress = () => graphAddress(hashParams());

/** The branch and commit the page's data was read at. */
export function GraphFooter({ data }: { data: GraphReadAt }) {
  return (
    <p className="text-xs text-fg-muted">
      From the graph of {data.baseBranch} at {data.commit.slice(0, 7)}.
    </p>
  );
}

export const LINK = 'tmb-plain-link text-fg-link';

type Crumb = { key: string; name: string; title?: string; href: string };

const stepName = ({ file, fn }: Step) => fn ?? baseName(file);
const boxCrumb = ({ kind, name }: OpenBox) => ({ name, title: `${kind === 'area' ? 'Area' : 'Concept'}: ${name}` });
const stepTitle = ({ file, fn }: Step) => (fn === undefined ? file : `${fn} in ${file}`);

/** The parts of a path, each with the link that opens it and drops what is after it. */
export function crumbsOf(path: GraphPath): Crumb[] {
  const { area, open, concept, walk, here } = path;
  const isOpenBox = open.some(({ kind, name }) => kind === 'concept' && name === concept);
  return [
    { key: 'top', name: 'Code Graph', href: pathHref(AT_MAP) },
    ...(area === null ? [] : [{ key: 'area', name: area, title: `Area: ${area}`, href: pathHref({ ...AT_MAP, area }) }]),
    ...open.map((box, i) => ({ key: `open${i}`, ...boxCrumb(box), href: pathHref({ ...AT_MAP, area, open: open.slice(0, i + 1) }) })),
    ...(concept === null ? [] : [{ key: 'concept', ...(isOpenBox ? { name: 'Connections', title: `Connections of ${concept}` } : { name: concept, title: `Concept: ${concept}` }), href: pathHref({ ...AT_MAP, area, open, concept }) }]),
    ...[...walk, ...(here === null ? [] : [here])].map((step, i) => ({ key: `${i}`, name: stepName(step), title: stepTitle(step), href: pathHref({ area, open, concept, walk: walk.slice(0, i), here: step }) })),
  ];
}

const PATH = 'flex min-w-0 flex-wrap items-center gap-1 text-sm';
const Slash = () => <span aria-hidden="true" className="text-fg-muted">/</span>;

function AllRepos() {
  if (useHashParam(REPO_PARAM) === null) return null;
  return (
    <span className="flex items-center gap-1">
      <a className={LINK} href={freshHref(GRAPH_PATH, { [REPO_PARAM]: null })}>All repos</a>
      <Slash />
    </span>
  );
}

/** Where the person is in the graph; `inside` names what is shown when it has no address of its own, as an unnamed function in the file the path ends at. */
export function GraphPathNav({ path, inside }: { path: GraphPath; inside?: string }) {
  const crumbs = crumbsOf(path);
  return (
    <nav aria-label="Path" data-tour="graph-path" className={PATH}>
      <AllRepos />
      {crumbs.map(({ key, name, title, href }, i) => (
        <span key={key} className="flex min-w-0 items-center gap-1">
          {i > 0 && <Slash />}
          {i === crumbs.length - 1 && inside === undefined ? (
            <span aria-current="page" title={title} className="min-w-0 font-semibold wrap-anywhere">{name}</span>
          ) : (
            <a className={`${LINK} min-w-0 wrap-anywhere`} title={title} href={href}>{name}</a>
          )}
        </span>
      ))}
      {inside !== undefined && (
        <span className="flex min-w-0 items-center gap-1">
          <Slash />
          <span aria-current="page" className="min-w-0 font-semibold wrap-anywhere">{inside}</span>
        </span>
      )}
    </nav>
  );
}

/** Where a folder is, each folder above it a link. */
export function Breadcrumb({ path }: { path: string }) {
  const parts = path === TOP ? [] : path.split('/');
  const repo = useHashParam(REPO_PARAM);
  return (
    <nav aria-label="Path" className={PATH}>
      <AllRepos />
      <a className={LINK} href={placeHref({ dir: TOP })}>
        {rootName(repo)}
      </a>
      {parts.map((part, i) => {
        const at = parts.slice(0, i + 1).join('/');
        return (
          <span key={at} className="flex items-center gap-1">
            <Slash />
            {i === parts.length - 1 ? <span className="font-semibold">{part}</span> : <a className={LINK} href={placeHref({ dir: at })}>{part}</a>}
          </span>
        );
      })}
    </nav>
  );
}
