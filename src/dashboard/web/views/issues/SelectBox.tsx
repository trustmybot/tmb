import { useLayoutEffect, useRef } from 'react';
import type { ChangeHeld } from '../../shared/index.ts';

interface SelectBoxProps {
  name: string;
  held: ChangeHeld;
  disabled?: boolean;
  /** It stands in the list's head, as large as the buttons beside it. */
  inHead?: boolean;
  /** Left out where a press on the row around it is what turns it over. */
  onPress?: () => void;
}

/** The one size, line and corner of the head's checkbox and of the buttons that save and drop the changes. */
export const HEAD_SQUARE = 'size-(--tmb-bar-square)! min-h-0! rounded-chip! border! p-0!';

const BOX = 'tmb-select-box shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--tmb-teal) disabled:cursor-not-allowed disabled:opacity-50';

/** A checkbox of the list, with a mixed state where only some of what it stands for is selected. */
export function SelectBox({ name, held, disabled, inHead = false, onPress = () => {} }: SelectBoxProps) {
  const box = useRef<HTMLInputElement>(null);
  // Also after a press that changes nothing, as the browser clears it with each.
  useLayoutEffect(() => {
    if (box.current) box.current.indeterminate = held === 'some';
  });
  return <input ref={box} type="checkbox" className={`${BOX} ${inHead ? HEAD_SQUARE : 'size-4'}`} aria-label={name} title={name} aria-checked={held === 'some' ? 'mixed' : undefined} checked={held === 'all'} disabled={disabled} onChange={onPress} />;
}
