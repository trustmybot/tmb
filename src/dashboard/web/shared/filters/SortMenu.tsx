// A list's one Sort menu: an icon that names the sort in force, and says it in words beside it while it is not the list's own.
import { SortDescIcon } from '@primer/octicons-react';
import { WheelMenu } from '../../ui/index.ts';
import type { Column, TableSort } from '../DataTable.tsx';
import { IconTrigger } from './IconMenu.tsx';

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

const keyOf = ({ key, desc }: TableSort) => `${key} ${desc ? 'desc' : 'asc'}`;

const uncapitalized = (words: string) => words.charAt(0).toLowerCase() + words.slice(1);

const columnSortName = ({ key, desc }: TableSort, columns: readonly Column[]) => `${columns.find((column) => column.key === key)?.header ?? key}, ${desc ? 'descending' : 'ascending'}`;

export function SortMenu({ choices, sort, columns, onSort }: SortMenuProps) {
  const inForce = choices.find((choice) => keyOf(choice.sort) === keyOf(sort));
  const name = inForce?.name ?? columnSortName(sort, columns);
  return (
    <WheelMenu
      label="Sort"
      options={choices.map((choice) => ({ value: keyOf(choice.sort), name: choice.name }))}
      chosen={{ value: keyOf(sort), name }}
      onChoose={(picked) => onSort(choices.find((choice) => keyOf(choice.sort) === picked)!.sort)}
      attributes={{ 'data-sort-menu': '' }}
      trigger={(control) => <IconTrigger {...control} icon={SortDescIcon} name={`Sort: ${uncapitalized(name)}`} values={inForce === choices[0] ? [] : [{ text: name }]} opens="dialog" />}
    />
  );
}
