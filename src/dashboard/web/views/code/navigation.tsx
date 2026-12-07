// The Code page's shared text helpers and navigation: links to a place, the breadcrumb and the search box.
import { useState, type ReactNode } from 'react';
import { SearchIcon } from '@primer/octicons-react';
import { useApi } from '../../api/index.ts';
import { FIELD, hrefWith, useHashParam } from '../../shared/index.ts';
import { functionPlace, graphQuery, placeParams, type Place } from './address.ts';
import { rootName } from './folders.ts';
import type { CallCounts, Hit } from './types.ts';

export const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
export const lines = (start: number | null, end: number | null) => (start === null ? '' : end === null || end === start ? `line ${start}` : `lines ${start}–${end}`);
export const callsText = (c: CallCounts) => `${plural(c.resolved + c.external + c.unresolved, 'call')} written: ${c.resolved} resolved, ${c.external} external, ${c.unresolved} unresolved`;
export const hasCalls = (c: CallCounts) => c.resolved + c.external + c.unresolved > 0;

export { functionAddress, functionPlace, functionRead, graphQuery, placeParams, refPlace, type FunctionAddress, type Place } from './address.ts';


/** The link to a place on the page, in the repo the address names. */
export const placeHref = (place: Place) => hrefWith(placeParams(place), 'code');

export function open(place: Place) {
  window.location.hash = placeHref(place);
}

export const LINK = 'text-fg-link hover:underline';

export function Breadcrumb({ path, last }: { path: string; last?: ReactNode }) {
  const parts = path === '.' ? [] : path.split('/');
  const repo = useHashParam('repo');
  return (
    <nav aria-label="Path" className="flex flex-wrap items-center gap-1 text-sm">
      {repo !== null && (
        <span className="flex items-center gap-1">
          <a className={LINK} href={hrefWith({ repo: null, dir: null, file: null, fn: null }, 'code')}>
            (repos)
          </a>
          <span className="text-fg-muted">/</span>
        </span>
      )}
      <a className={LINK} href={placeHref({ dir: '.' })}>
        {rootName(repo)}
      </a>
      {parts.map((part, i) => {
        const at = parts.slice(0, i + 1).join('/');
        const isLast = i === parts.length - 1 && last === undefined;
        return (
          <span key={at} className="flex items-center gap-1">
            <span className="text-fg-muted">/</span>
            {isLast ? <span className="font-semibold">{part}</span> : <a className={LINK} href={i === parts.length - 1 && last !== undefined ? placeHref({ file: at }) : placeHref({ dir: at })}>{part}</a>}
          </span>
        );
      })}
      {last !== undefined && (
        <span className="flex items-center gap-1">
          <span className="text-fg-muted">›</span>
          <span className="font-semibold">{last}</span>
        </span>
      )}
    </nav>
  );
}

export function Search({ repo }: { repo: string | null }) {
  const [text, setText] = useState('');
  const hits = useApi<{ hits: Hit[] }>(`graph/search?${graphQuery({ q: text }, repo)}`, { enabled: text.trim().length > 1, keepPrevious: true });
  return (
    <div className="relative w-full max-w-md">
      <label className="flex items-center gap-2">
        <SearchIcon size={16} className="text-fg-muted" aria-hidden="true" />
        <input className={FIELD} type="search" placeholder="Find a function by name" aria-label="Find a function by name" value={text} onChange={(e) => setText(e.target.value)} />
      </label>
      {text.trim().length > 1 && hits.data && (
        <ul aria-label="Functions found" className="absolute z-10 mt-1 max-h-80 w-full overflow-auto rounded-md border border-border-default bg-canvas text-sm shadow-lg">
          {hits.data.hits.length === 0 && <li className="px-3 py-2 text-fg-muted">No function by that name.</li>}
          {hits.data.hits.map((h) => (
            <li key={h.id}>
              <a className="block px-3 py-1.5 hover:bg-(--bgColor-muted)" href={placeHref(functionPlace(h))} onClick={() => setText('')}>
                <span className={h.unnamed ? 'italic' : 'font-semibold'}>{h.name}</span>
                <span className="block truncate text-xs text-fg-muted">
                  {h.path}
                  {h.line === null ? '' : `:${h.line}`}
                </span>
              </a>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
