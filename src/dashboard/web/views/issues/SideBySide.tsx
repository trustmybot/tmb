// Two values of one text beside each other, the user's and the other one, for each dialog that asks which to keep. Every value is drawn as text.
import type { ReactNode } from 'react';
import type { DiffLine } from './lineDiff.ts';

export type Side = 'mine' | 'theirs';

export interface SideWords {
  owner: Record<Side, string>;
  /** How a line that only one side has is marked: a sign, and what it says. */
  only: Record<Side, { sign: string; words: string }>;
}

export const ONLY_ON_GITHUB: SideWords['only'] = { mine: { sign: '+', words: 'only in yours' }, theirs: { sign: '−', words: "only in GitHub's" } };

export function TextLines({ side, lines, said }: { side: Side; lines: DiffLine[]; said: SideWords }) {
  const { sign, words } = said.only[side];
  const count = lines.filter(({ only }) => only).length;
  return (
    <>
      <p className="mb-1 text-xs text-fg-muted">
        {count === 0 ? 'No line is only here' : `${count} ${count === 1 ? 'line' : 'lines'} ${words}, marked ${sign}`}
      </p>
      <div tabIndex={0} role="region" aria-label={`${said.owner[side]}, the whole text`} className="max-h-60 overflow-auto rounded-inner border border-(--tmb-line) bg-(--tmb-field) py-1 font-mono text-xs focus-visible:outline-2 focus-visible:outline-(--tmb-teal)">
        {lines.length === 0 && <p className="px-2 text-fg-muted">Empty</p>}
        {lines.map(({ text, only }, at) => (
          <div key={at} data-only={only || undefined} className={`flex gap-2 px-2 whitespace-pre-wrap ${only ? 'bg-(--tmb-surface-hover) font-semibold' : ''}`}>
            <span aria-hidden="true" className="w-2 shrink-0 select-none">
              {only ? sign : ''}
            </span>
            {only && <span className="sr-only">{words}: </span>}
            <span className="min-w-0 wrap-anywhere">{text || '\u00a0'}</span>
          </div>
        ))}
      </div>
    </>
  );
}

/** Side by side on a wide page, one above the other on a narrow one; `action` stands under each value. */
export function SideBySide({ owner, values, action }: { owner: Record<Side, string>; values: Record<Side, ReactNode>; action: (side: Side) => ReactNode }) {
  return (
    <div className="mt-3 grid gap-3 md:grid-cols-2">
      {(['mine', 'theirs'] as const).map((side) => (
        <div key={side} data-value={side} className="flex min-w-0 flex-col gap-3 rounded-control border border-(--tmb-line) p-3">
          <div className="min-w-0 flex-1 text-sm wrap-anywhere">
            <h4 className="mb-1.5 text-xs font-semibold text-fg-muted">{owner[side]}</h4>
            {values[side]}
          </div>
          {action(side)}
        </div>
      ))}
    </div>
  );
}
