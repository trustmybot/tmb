// What a menu's row shows before its name: a checkbox where several values can be chosen, and a check mark on the
// chosen row where one can. It is decorative, as the row's own role and aria-checked or aria-pressed say the same.
import { CheckIcon, DashIcon } from '@primer/octicons-react';

export interface MenuMarkProps {
  /** Whether the row's value is held, 'some' where only some of the selected rows hold it. */
  held: 'all' | 'some' | 'none';
  multi: boolean;
}

export function MenuMark({ held, multi }: MenuMarkProps) {
  if (multi) return <span aria-hidden="true" data-menu-mark="checkbox" data-held={held} className="tmb-menu-mark tmb-select-box" />;
  return (
    <span aria-hidden="true" data-menu-mark="check" data-held={held} className="tmb-menu-mark">
      {held === 'all' && <CheckIcon size={16} />}
      {held === 'some' && <DashIcon size={16} />}
    </span>
  );
}
