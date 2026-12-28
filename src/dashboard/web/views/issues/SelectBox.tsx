import { useLayoutEffect, useRef } from 'react';
import type { ChangeHeld } from '../../shared/index.ts';

interface SelectBoxProps {
  name: string;
  held: ChangeHeld;
  disabled?: boolean;
  /** Left out where a press on the row around it is what turns it over. */
  onPress?: () => void;
}

const BOX = 'tmb-select-box size-4 shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--tmb-teal) disabled:cursor-not-allowed disabled:opacity-50';

/** A checkbox of the list, with a mixed state where only some of what it stands for is selected. */
export function SelectBox({ name, held, disabled, onPress = () => {} }: SelectBoxProps) {
  const box = useRef<HTMLInputElement>(null);
  // Also after a press that changes nothing, as the browser clears it with each.
  useLayoutEffect(() => {
    if (box.current) box.current.indeterminate = held === 'some';
  });
  return <input ref={box} type="checkbox" className={BOX} aria-label={name} title={name} aria-checked={held === 'some' ? 'mixed' : undefined} checked={held === 'all'} disabled={disabled} onChange={onPress} />;
}
