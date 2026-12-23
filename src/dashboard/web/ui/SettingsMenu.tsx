// A settings menu: one glass control that, on open, drops a column of glass tiles through a goo
// filter, one tile per setting. Pointing at, focusing or tapping a tile widens that one tile into its
// row of choices; the others stay tiles. The control shows its icon alone, or beside it a summary of
// what is chosen.
import { CheckIcon, type Icon, XIcon } from '@primer/octicons-react';
import { motion } from 'motion/react';
import { type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode, useCallback, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { Flash } from './Flash.tsx';
import { REDUCED_MOTION_QUERY, useMediaQuery } from './PageNav.tsx';

/** Set on the document root from a settings menu's opening until its close animation ends, so that what sits under the menu can step aside. */
export const THEME_MENU_OPEN_ATTRIBUTE = 'data-theme-menu-open';

const menuOpenListeners = new Set<() => void>();
let openMenus = 0;

function countOpenMenus(by: 1 | -1) {
  openMenus += by;
  document.documentElement.toggleAttribute(THEME_MENU_OPEN_ATTRIBUTE, openMenus > 0);
  for (const listener of menuOpenListeners) listener();
}

function markMenuOpen() {
  countOpenMenus(1);
  return () => countOpenMenus(-1);
}

function subscribeMenuOpen(listener: () => void) {
  menuOpenListeners.add(listener);
  return () => menuOpenListeners.delete(listener);
}

/** Whether a settings menu, the Theme menu or one a page holds, is open or still closing. */
export function useThemeMenuOpen(): boolean {
  return useSyncExternalStore(subscribeMenuOpen, () => openMenus > 0, () => false);
}

export type SettingChoice<T extends string> = { value: T; label: string; icon?: Icon; fontFamily?: string };

export type MenuSetting = { key: string; label: string; icon: Icon; current: string; choices: ReactNode };

const STAGGER_S = 0.07;
const GOO_PAD = 14;
const GOO_OPACITY = 0.85;
const GAP_REM = 0.5;
const EDGE = 8;
const FADE = { duration: 0.15 };
const SWAP = { duration: 0.3, ease: [0.22, 1, 0.36, 1] as const };
const FOCUSABLE = 'button:not([disabled])';
const CLOSE_S = 0.6;
/** How long the menu stays in its closing state at most, should its close animation never report its end. */
export const CLOSE_DEADLINE_MS = CLOSE_S * 1000 * 2;

type Geometry = { top: number; left: number; size: number; gap: number; expandLeft: boolean; room: number };

/** Runs `place` on each resize, and again in the next frame, once what the page moves for the new width has moved. */
function onWindowResize(place: () => void) {
  let frame = 0;
  const onResize = () => {
    place();
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(place);
  };
  window.addEventListener('resize', onResize);
  return () => {
    window.removeEventListener('resize', onResize);
    cancelAnimationFrame(frame);
  };
}

/** One setting's choices, the current one marked by aria-pressed, a border and a heavier name. */
export function ChoiceGroup<T extends string>({ label, choices, value, onPick }: { label: string; choices: readonly SettingChoice<T>[]; value: T | undefined; onPick: (value: T, event: ReactMouseEvent<HTMLButtonElement>) => void }) {
  return (
    <div role="group" aria-label={label} className="tmb-theme-choices">
      {choices.map(({ value: v, label: text, icon: ChoiceIcon, fontFamily }) => (
        <button key={v} type="button" aria-pressed={v === value} className="tmb-theme-choice" style={fontFamily ? { fontFamily } : undefined} onClick={(e) => onPick(v, e)}>
          {ChoiceIcon && <ChoiceIcon size={14} aria-hidden="true" />}
          <span className={ChoiceIcon ? 'tmb-theme-choice-text' : undefined}>{text}</span>
        </button>
      ))}
    </div>
  );
}

/** One setting's choices when several can hold at once: each chosen one is marked by a check, aria-pressed, a border and a heavier name, and `allLabel` clears them. */
export function ChoicesGroup({ label, allLabel, choices, chosen, onChange }: { label: string; allLabel: string; choices: readonly { value: string; label: string; count: number }[]; chosen: readonly string[]; onChange: (values: string[]) => void }) {
  const choice = (key: string, pressed: boolean, text: string, onClick: () => void, count?: number) => (
    <button key={key} type="button" aria-pressed={pressed} className="tmb-theme-choice" onClick={onClick}>
      {pressed && <CheckIcon size={14} aria-hidden="true" />}
      <span className="tmb-theme-choice-name">{text}</span>
      {count !== undefined && <span className="tmb-theme-choice-count"> {count}</span>}
    </button>
  );
  return (
    <div role="group" aria-label={label} className="tmb-theme-choices" data-several="">
      {choice('', chosen.length === 0, allLabel, () => onChange([]))}
      {choices.map(({ value, label: text, count }) => {
        const pressed = chosen.includes(value);
        return choice(`=${value}`, pressed, text, () => onChange(pressed ? chosen.filter((v) => v !== value) : [...chosen, value]), count);
      })}
    </div>
  );
}

function SettingRow({
  row,
  index,
  count,
  open,
  expanded,
  still,
  geometry,
  onExpand,
  onPoint,
}: {
  row: MenuSetting;
  index: number;
  count: number;
  open: boolean;
  expanded: boolean;
  still: boolean;
  geometry: Geometry;
  onExpand: (key: string) => void;
  onPoint: (key: string) => void;
}) {
  const faceId = useId();
  const { size, gap, expandLeft, room } = geometry;
  const back = count - 1 - index;
  const hidden = expandLeft ? 'inset(0% 0% 0% 100%)' : 'inset(0% 100% 0% 0%)';
  const RowIcon = row.icon;
  return (
    <div
      className="tmb-theme-row"
      data-setting={row.key}
      data-expanded={expanded || undefined}
      style={{ top: (index + 1) * (size + gap) }}
      onPointerEnter={() => onPoint(row.key)}
      onFocus={() => onExpand(row.key)}
    >
      <motion.button
        type="button"
        className="tmb-theme-tile tmb-control tmb-glass"
        aria-label={`${row.label}: ${row.current}`}
        aria-expanded={expanded}
        aria-controls={expanded ? faceId : undefined}
        data-side={expandLeft ? 'left' : 'right'}
        initial={false}
        animate={still ? { opacity: open ? 1 : 0, scale: 1 } : open ? { opacity: 1, scale: 1 } : { opacity: 0, scale: 0.86 }}
        transition={still ? FADE : open ? { delay: index * STAGGER_S + 0.24, duration: 0.14 } : { delay: back * 0.04, duration: 0.08 }}
        onClick={() => onExpand(row.key)}
      >
        <RowIcon size={16} aria-hidden="true" />
      </motion.button>
      {expanded && (
        <motion.div
          id={faceId}
          className="tmb-theme-face"
          data-side={expandLeft ? 'left' : 'right'}
          style={{ maxWidth: room }}
          initial={still ? { opacity: 0 } : { opacity: 0, clipPath: hidden }}
          animate={still ? { opacity: 1 } : { opacity: 1, clipPath: 'inset(0% 0% 0% 0%)' }}
          transition={still ? FADE : { duration: 0.24, ease: [0.22, 1, 0.36, 1], opacity: { duration: 0.08 } }}
        >
          <span className="tmb-theme-label">
            {row.label}
            <small>{row.current}</small>
          </span>
          {row.choices}
        </motion.div>
      )}
    </div>
  );
}

function Goo({ open, geometry, count, onClosed }: { open: boolean; geometry: Geometry; count: number; onClosed: () => void }) {
  const filterId = `tmb-goo-${useId().replace(/[^a-z0-9]/gi, '')}`;
  const { size, gap } = geometry;
  const rowTop = (i: number) => (i + 1) * (size + gap);
  const landed = { y: 0, scale: 1 };
  const inButton = (i: number) => ({ y: -rowTop(i), scale: 0.7 });
  return (
    <motion.span
      className="tmb-goo"
      aria-hidden="true"
      style={{ left: -GOO_PAD, top: -GOO_PAD, width: size + GOO_PAD * 2, height: rowTop(count - 1) + size + GOO_PAD * 2, filter: `url(#${filterId})` }}
      initial={{ opacity: GOO_OPACITY }}
      animate={{ opacity: [GOO_OPACITY, GOO_OPACITY, 0] }}
      transition={{ duration: open ? 0.75 : CLOSE_S, times: [0, 0.8, 1] }}
      onAnimationComplete={open ? undefined : onClosed}
    >
      <svg width="0" height="0">
        <filter id={filterId} colorInterpolationFilters="sRGB">
          <feGaussianBlur in="SourceGraphic" stdDeviation="6" />
          <feColorMatrix mode="matrix" values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 24 -10" />
        </filter>
      </svg>
      <i style={{ left: GOO_PAD + 2, top: GOO_PAD + 2, width: size - 4, height: size - 4 }} />
      {Array.from({ length: count }, (_, i) => (
        <motion.i
          key={i}
          style={{ left: GOO_PAD + 2, top: rowTop(i) + GOO_PAD + 2, width: size - 4, height: size - 4 }}
          initial={open ? inButton(i) : landed}
          animate={open ? landed : inButton(i)}
          transition={
            open
              ? { type: 'spring', stiffness: 300, damping: 21, mass: 0.9, delay: i * STAGGER_S }
              : { type: 'spring', stiffness: 340, damping: 32, delay: 0.1 + (count - 1 - i) * 0.05 }
          }
        />
      ))}
    </motion.span>
  );
}

/** `summaryOnOneLine` cuts a long summary with an ellipsis, its whole text staying in the control's name; `problem` is shown under the open menu's tiles; `disabledReason` keeps the menu shut and is the control's tooltip, the control still taking focus so that a screen reader reads it. */
export function SettingsMenu({ name, icon: MenuIcon, summary, summaryOnOneLine = false, rows, problem, disabledReason }: { name: string; icon: Icon; summary?: string; summaryOnOneLine?: boolean; rows: readonly MenuSetting[]; problem?: string | null; disabledReason?: string }) {
  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [geometry, setGeometry] = useState<Geometry | null>(null);
  const [played, setPlayed] = useState(false);
  const [closing, setClosing] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const scrim = useRef<HTMLDivElement>(null);
  const panelId = useId();
  const still = useMediaQuery(REDUCED_MOTION_QUERY);

  const measure = useCallback(() => {
    const el = button.current;
    if (!el) return;
    const box = el.getBoundingClientRect();
    const rootStyle = getComputedStyle(document.documentElement);
    const rem = parseFloat(rootStyle.fontSize) || 16;
    const size = parseFloat(rootStyle.getPropertyValue('--tmb-ctl-h')) * rem || box.height;
    const expandLeft = box.left + size / 2 > window.innerWidth / 2;
    const next: Geometry = {
      top: box.bottom - size + window.scrollY,
      left: box.left + window.scrollX,
      size,
      gap: Math.round(rem * GAP_REM),
      expandLeft,
      room: Math.max(size, (expandLeft ? box.left + size : window.innerWidth - box.left) - EDGE),
    };
    setGeometry((held) => (held && (Object.keys(next) as Array<keyof Geometry>).every((key) => held[key] === next[key]) ? held : next));
  }, []);

  useLayoutEffect(() => {
    measure();
    return onWindowResize(measure);
  }, [measure, open, summary]);

  // A choice can move the control along its row, as when the page's words beside it change length.
  useLayoutEffect(measure, [measure, rows]);

  const shown = open || closing;

  useLayoutEffect(() => {
    if (shown) return markMenuOpen();
  }, [shown]);

  useLayoutEffect(() => {
    if (!shown) return;
    const placeHole = () => {
      const box = button.current?.getBoundingClientRect();
      const style = scrim.current?.style;
      if (!box || !style) return;
      style.setProperty('--tmb-scrim-hole-x', `${box.left + box.width / 2}px`);
      style.setProperty('--tmb-scrim-hole-y', `${box.top + box.height / 2}px`);
      style.setProperty('--tmb-scrim-hole-r', `${Math.hypot(box.width, box.height) / 2}px`);
      style.setProperty('--tmb-scrim-hole-left', `${box.left}px`);
      style.setProperty('--tmb-scrim-hole-top', `${box.top}px`);
      style.setProperty('--tmb-scrim-hole-right', `${box.right}px`);
      style.setProperty('--tmb-scrim-hole-bottom', `${box.bottom}px`);
    };
    placeHole();
    window.addEventListener('scroll', placeHole, { capture: true, passive: true });
    const stopResize = onWindowResize(placeHole);
    return () => {
      window.removeEventListener('scroll', placeHole, { capture: true });
      stopResize();
    };
  }, [shown, summary, geometry]);

  const close = useCallback(
    (returnFocus: boolean) => {
      setOpen(false);
      setClosing(!still);
      setExpanded(null);
      if (returnFocus) button.current?.focus({ preventScroll: true });
    },
    [still],
  );
  const closed = useCallback(() => setClosing(false), []);
  const gooShown = !still && played;

  useEffect(() => {
    if (!closing) return;
    if (!gooShown) {
      closed();
      return;
    }
    const deadline = setTimeout(closed, CLOSE_DEADLINE_MS);
    return () => clearTimeout(deadline);
  }, [closing, gooShown, closed]);

  useEffect(() => {
    if (!open) return;
    panel.current?.focus({ preventScroll: true });
    const onPointer = (e: PointerEvent) => {
      const target = e.target as Node;
      if (panel.current?.contains(target) || button.current?.contains(target)) return;
      // A field takes what was typed when it loses focus, which closing would remove it before.
      if (panel.current?.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
      close(false);
      setTimeout(() => {
        const active = document.activeElement;
        if (!active || active === document.body || panel.current?.contains(active)) button.current?.focus({ preventScroll: true });
      });
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        close(true);
        return;
      }
      if (e.key !== 'Tab' || !panel.current) return;
      const stops = [...panel.current.querySelectorAll<HTMLElement>(FOCUSABLE)];
      const active = document.activeElement;
      const fromButton = active === button.current;
      const fromPanel = active === panel.current;
      const forward = !e.shiftKey;
      let target: HTMLElement | undefined;
      if (forward && (fromButton || fromPanel)) target = stops[0];
      else if (forward && active === stops.at(-1)) target = button.current ?? undefined;
      else if (!forward && (fromPanel || active === stops[0])) target = button.current ?? undefined;
      else if (!forward && fromButton) target = stops.at(-1);
      if (!target) return;
      e.preventDefault();
      target.focus();
    };
    const onFocusIn = (e: FocusEvent) => {
      const target = e.target as Node;
      if (!panel.current?.contains(target) && !button.current?.contains(target)) close(false);
    };
    document.addEventListener('pointerdown', onPointer);
    document.addEventListener('focusin', onFocusIn);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onPointer);
      document.removeEventListener('focusin', onFocusIn);
      document.removeEventListener('keydown', onKey);
    };
  }, [open, close]);

  const toggle = () => {
    if (disabledReason !== undefined) return;
    if (open) return close(true);
    setPlayed(true);
    setClosing(false);
    setOpen(true);
  };

  const onTileKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if ((e.key !== 'ArrowDown' && e.key !== 'ArrowUp') || e.target instanceof HTMLInputElement) return;
    const tiles = [...(panel.current?.querySelectorAll<HTMLElement>('.tmb-theme-tile') ?? [])];
    const at = tiles.findIndex((tile) => tile.closest('.tmb-theme-row')?.contains(document.activeElement));
    if (at < 0) return;
    e.preventDefault();
    tiles[(at + (e.key === 'ArrowDown' ? 1 : tiles.length - 1)) % tiles.length]?.focus();
  };

  const onRowPointerEnter = (key: string) => {
    if (!panel.current?.querySelector('input:focus')) setExpanded(key);
  };

  const onPanelPointerLeave = (e: ReactPointerEvent) => {
    if (e.pointerType === 'touch') return;
    const focusedRow = (document.activeElement?.closest('.tmb-theme-row') as HTMLElement | null)?.dataset['setting'];
    setExpanded(panel.current?.contains(document.activeElement) && focusedRow ? focusedRow : null);
  };

  return (
    <>
      <button
        ref={button}
        type="button"
        className="tmb-theme-button tmb-control tmb-glass"
        data-summary={summary === undefined ? undefined : ''}
        aria-label={summary === undefined ? `${name} settings` : undefined}
        title={disabledReason ?? (summary === undefined ? name : undefined)}
        aria-disabled={disabledReason === undefined ? undefined : true}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={toggle}
      >
        <span className="tmb-theme-mark">
          <motion.span initial={false} animate={{ rotate: open && !still ? 90 : 0, opacity: open ? 0 : 1, scale: open && !still ? 0.6 : 1 }} transition={still ? FADE : SWAP}>
            <MenuIcon size={16} aria-hidden="true" />
          </motion.span>
          <motion.span initial={false} animate={{ rotate: open || still ? 0 : -90, opacity: open ? 1 : 0, scale: open || still ? 1 : 0.6 }} transition={still ? FADE : SWAP}>
            <XIcon size={16} aria-hidden="true" />
          </motion.span>
        </span>
        {summary !== undefined && (
          <span className="tmb-theme-summary" data-one-line={summaryOnOneLine || undefined}>
            <span className="sr-only">{name}: </span>
            {summary}
          </span>
        )}
      </button>
      {geometry &&
        createPortal(
          <div className="tmb-theme-layer" style={{ top: geometry.top, left: geometry.left, width: geometry.size, height: geometry.size }}>
            {shown && (
              <motion.div
                ref={scrim}
                className="tmb-theme-scrim"
                aria-hidden="true"
                data-open={open || undefined}
                data-summary={summary === undefined ? undefined : ''}
                initial={{ opacity: 0 }}
                animate={{ opacity: open ? 1 : 0 }}
                transition={FADE}
              />
            )}
            {gooShown && <Goo key={String(open)} open={open} geometry={geometry} count={rows.length} onClosed={closed} />}
            <motion.div
              ref={panel}
              id={panelId}
              role="dialog"
              aria-label={`${name} settings`}
              tabIndex={-1}
              inert={!open}
              className="tmb-theme-panel"
              initial={false}
              animate={{ opacity: still && !open ? 0 : 1 }}
              transition={FADE}
              onKeyDown={onTileKey}
              onPointerLeave={onPanelPointerLeave}
            >
              {rows.map((row, i) => (
                <SettingRow
                  key={row.key}
                  row={row}
                  index={i}
                  count={rows.length}
                  open={open}
                  expanded={open && expanded === row.key}
                  still={still}
                  geometry={geometry}
                  onExpand={setExpanded}
                  onPoint={onRowPointerEnter}
                />
              ))}
              {open && problem && (
                <div
                  className="tmb-theme-problem"
                  data-side={geometry.expandLeft ? 'left' : 'right'}
                  style={{ top: (rows.length + 1) * (geometry.size + geometry.gap), maxWidth: `min(${geometry.room}px, 26rem)` }}
                >
                  <Flash variant="danger">{problem}</Flash>
                </div>
              )}
            </motion.div>
          </div>,
          document.body,
        )}
    </>
  );
}
