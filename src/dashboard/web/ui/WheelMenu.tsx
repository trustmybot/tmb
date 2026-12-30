// A button that opens a popover of wheel pickers, one per value to choose, each looping past both ends. While the popover
// is open what is turned to is held: a click outside, Enter, its own button or the focus leaving it keeps the choice, and
// Escape drops it. The popover stands under the button's left edge, or under its right edge when the window has no room
// for that; it stands over the button when there is more room there.
import { CheckIcon } from '@primer/octicons-react';
import { type CSSProperties, type KeyboardEvent, type ReactNode, type RefObject, useRef, useState } from 'react';
import { loopRows, WheelPicker, type WheelPickerItem, WheelPickerWindow } from './MonthYearWheelPicker.tsx';
import { useLeaving, useOpened } from './useLeaving.ts';
import { usePopoverPlace } from './usePopoverPlace.ts';

/** Whether a menu is a wheel picker: one choice among plain names. A `hint` makes it a list, and an empty one says that the option's kind is described though it is not. */
export const opensWheel = (options: readonly { name: string; hint?: string }[], multi = false) => !multi && options.every(({ hint }) => hint === undefined);

/** What the button that opens the popover takes. */
export interface WheelMenuTrigger {
  ref: RefObject<HTMLButtonElement | null>;
  open: boolean;
  onClick: () => void;
  onKeyDown: (e: KeyboardEvent) => void;
}

/** Stands between what each of several wheels is turned to, in the words under them. */
export const BETWEEN_WORDS = ' · ';

interface Opening {
  trigger: (control: WheelMenuTrigger) => ReactNode;
  startsOpen?: boolean;
  /** Whether the button gives way in a row too narrow for it. */
  shrinks?: boolean;
  /** Told each time the popover opens. */
  onOpen?: () => void;
  /** The attributes the page finds the menu by. */
  attributes: Record<`data-${string}`, string | undefined>;
}

export interface Wheel {
  key: string;
  label: string;
  items: readonly WheelPickerItem[];
  at: number;
  onTurn: (index: number) => void;
  /** The length of the longest name it can come to hold while the popover is open, which one of several wheels is made wide enough for. */
  longestName?: number;
}

interface WheelsMenuProps extends Opening {
  /** The popover's name. */
  name: string;
  /** Asked for while the popover is open; undefined until the values are read. */
  wheels: () => readonly Wheel[] | undefined;
  /** What is turned to, in words, under the wheels. */
  words: string;
  /** The length of the longest `words` there can be, which the popover leaves room for. */
  longestWords?: number;
  /** Said in place of the wheels until their values are read. */
  note?: string;
  onClose: (outcome: 'kept' | 'dropped') => void;
}

/** The lengths two wheels side by side, and the words under them, take their widths from in skin.css. */
function widthsOf(wheels: readonly Wheel[] | undefined): Record<`--${string}`, number> {
  if (wheels?.length !== 2) return {};
  const [first, second] = wheels.map(({ label, longestName = 0 }) => Math.max(label.length, longestName));
  return { '--tmb-wheel-first-name': first!, '--tmb-wheel-second-name': second!, '--tmb-wheel-labels': wheels.map(({ label }) => `${label}: `).join(BETWEEN_WORDS).length };
}

export function WheelsMenu({ name, wheels: read, words, longestWords, note, trigger: drawTrigger, startsOpen = false, shrinks = false, onOpen, onClose, attributes }: WheelsMenuProps) {
  const [open, setOpen] = useState(startsOpen);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const popover = () => root.current?.querySelector<HTMLElement>('[role="dialog"]');
  const left = usePopoverPlace(open, trigger, popover);
  const close = (outcome: 'kept' | 'dropped') => {
    onClose(outcome);
    setOpen(false);
  };
  const closeToTrigger = (outcome: 'kept' | 'dropped') => {
    close(outcome);
    trigger.current?.focus();
  };
  useOpened(open, onOpen);
  useLeaving(open, root, () => close('kept'));

  const wheels = open ? read() : undefined;
  const rowsAtOpening = useRef<number | null>(null);
  if (!open) rowsAtOpening.current = null;
  else if (wheels) rowsAtOpening.current ??= loopRows(wheels.map(({ items }) => items.length));
  const rows = rowsAtOpening.current ?? undefined;

  const onTriggerKey = (e: KeyboardEvent) => {
    if (open && e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close('dropped');
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    setOpen(true);
  };
  return (
    <div ref={root} className={`tmb-wheel-menu relative font-normal ${shrinks ? 'min-w-0' : 'shrink-0'}`} style={{ '--tmb-wheel-menu-left': `${left}px`, ...widthsOf(wheels) } as CSSProperties} data-wheels={wheels?.length ?? 1} {...attributes}>
      {drawTrigger({ ref: trigger, open, onClick: () => (open ? close('kept') : setOpen(true)), onKeyDown: onTriggerKey })}
      {open && (
        <WheelPickerWindow name={name} rows={rows} staysOnPress onEnter={() => closeToTrigger('kept')} onClose={() => closeToTrigger('dropped')}>
          {wheels ? (
            <>
              {wheels.map(({ key, label }) => (
                <span key={key} aria-hidden="true" className="tmb-wheel-menu-heading">
                  {label}
                </span>
              ))}
              {wheels.map(({ key, ...wheel }, i) => (
                <WheelPicker key={key} rows={rows} takesFocus={i === 0} {...wheel} />
              ))}
              <div className="tmb-wheel-menu-foot" style={{ '--tmb-wheel-menu-words': longestWords } as CSSProperties}>
                <p role="status" data-wheel-menu-chosen="" className="flex min-w-0 items-center gap-1.5">
                  <CheckIcon size={12} aria-hidden="true" className="shrink-0" />
                  <span className="min-w-0 truncate" title={words}>
                    {words}
                  </span>
                </p>
              </div>
            </>
          ) : (
            <p className="tmb-menu-note">{note}</p>
          )}
        </WheelPickerWindow>
      )}
    </div>
  );
}

export interface WheelOption {
  value: string;
  name: string;
  /** Drawn before the name, which says it in words. */
  mark?: ReactNode;
  count?: number;
}

export interface WheelMenuProps extends Opening {
  label: string;
  /** The popover's name; the label when left out. */
  name?: string;
  /** Undefined until they are read. */
  options: readonly WheelOption[] | undefined;
  /** The option in force, a row of its own where the options do not hold it. */
  chosen: WheelOption;
  note?: string;
  /** Told once as the popover closes, when another value is kept. */
  onChoose: (value: string) => void;
  onClose?: () => void;
}

const NOTHING_ELSE = '. Nothing else to choose';

/** One choice among plain names. */
export function WheelMenu({ label, name = label, options, chosen, onChoose, onClose, ...menu }: WheelMenuProps) {
  const [held, setHeld] = useState<string | null>(null);
  const rows = options && (options.some(({ value }) => value === chosen.value) ? options : [chosen, ...options]);
  const turnedTo = rows?.find(({ value }) => value === held) ?? chosen;
  const wheel = (offered: readonly WheelOption[]): Wheel => ({
    key: label,
    label,
    items: offered.map((option) => ({ key: option.value, label: option.name, title: option.name, mark: option.mark, count: option.count, after: false })),
    at: offered.findIndex(({ value }) => value === turnedTo.value),
    onTurn: (index) => setHeld(offered[index]!.value),
  });
  const wordsFor = ({ name: optionName }: WheelOption) => `${label}: ${optionName}`;
  return (
    <WheelsMenu
      {...menu}
      name={name}
      wheels={() => rows && [wheel(rows)]}
      words={`${wordsFor(turnedTo)}${rows?.length === 1 ? NOTHING_ELSE : ''}`}
      longestWords={rows && (rows.length === 1 ? wordsFor(rows[0]!).length + NOTHING_ELSE.length : Math.max(...rows.map((option) => wordsFor(option).length)))}
      onClose={(outcome) => {
        if (outcome === 'kept' && turnedTo.value !== chosen.value) onChoose(turnedTo.value);
        setHeld(null);
        onClose?.();
      }}
    />
  );
}
