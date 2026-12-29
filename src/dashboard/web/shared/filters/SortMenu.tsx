// A list's one Sort menu: an icon that names the sort in force, and says it in words beside it while it is not the list's own.
import { CheckIcon, SortDescIcon } from '@primer/octicons-react';
import { MENU_ITEM } from '../../ui/index.ts';
import type { Column, TableSort } from '../DataTable.tsx';
import { IconMenu } from './IconMenu.tsx';
import { useMenu } from './useMenu.ts';

export interface SortChoice {
  name: string;
  sort: TableSort;
}

export interface SortMenuProps {
  /** The sorts offered, the list's own first. */
  choices: readonly [SortChoice, ...SortChoice[]];
  sort: TableSort;
  /** Name a sort that is none of the choices, such as one an old link holds. */
  columns: readonly Column[];
  onSort: (next: TableSort) => void;
}

const sameSort = (a: TableSort, b: TableSort) => a.key === b.key && a.desc === b.desc;

const uncapitalized = (words: string) => words.charAt(0).toLowerCase() + words.slice(1);

const columnSortName = ({ key, desc }: TableSort, columns: readonly Column[]) => `${columns.find((column) => column.key === key)?.header ?? key}, ${desc ? 'descending' : 'ascending'}`;

export function SortMenu({ choices, sort, columns, onSort }: SortMenuProps) {
  const state = useMenu('menuitemradio');
  const inForce = choices.find((choice) => sameSort(choice.sort, sort));
  const name = inForce?.name ?? columnSortName(sort, columns);
  const pick = (next: TableSort) => () => {
    state.close();
    onSort(next);
  };
  return (
    <div ref={state.root} className="relative shrink-0" data-sort-menu="">
      <IconMenu state={state} icon={SortDescIcon} name={`Sort: ${uncapitalized(name)}`} menuName="Sort" value={inForce === choices[0] ? null : { text: name }}>
        {choices.map((choice) => (
          <button key={choice.name} type="button" role="menuitemradio" data-hover-highlight-row="" aria-checked={choice === inForce} tabIndex={-1} className={`${MENU_ITEM} ${choice === inForce ? 'font-semibold' : ''}`} onClick={pick(choice.sort)}>
            <CheckIcon size={14} aria-hidden="true" className={`shrink-0 ${choice === inForce ? '' : 'invisible'}`} />
            <span className="min-w-0 flex-1 truncate">{choice.name}</span>
          </button>
        ))}
      </IconMenu>
    </div>
  );
}
