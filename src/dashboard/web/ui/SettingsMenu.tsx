// A settings menu: one glass control that, on open, drops a column of glass tiles through a goo
// filter, one tile per setting. Pointing at, focusing or tapping a tile opens a panel beside that one
// tile, its choices listed top to bottom; the others stay tiles. A menu of one setting that opens at it
// draws no tile, only its panel under the control. The control shows its icon alone, or
// beside it a summary of what is chosen.
import { type Icon as Octicon, XIcon } from '@primer/octicons-react';
import type { LucideIcon } from 'lucide-react';
import { motion } from 'motion/react';
import { type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject, useCallback, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { Flash } from './Flash.tsx';
import { HoverHighlight } from './HoverHighlight.tsx';
import { MenuArrow } from './MenuArrow.tsx';
import { MenuMark } from './MenuMark.tsx';
import { REDUCED_MOTION_QUERY, useMediaQuery } from './PageNav.tsx';
import { useLeaving, useOpened } from './useLeaving.ts';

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

type Icon = Octicon | LucideIcon;

export type SettingChoice<T extends string> = { value: T; label: string; icon?: Icon; fontFamily?: string };

/** `choices` may take `close`, which shuts the menu and returns the focus to its control. `holdsDraft` marks a wide panel with unsaved work in it, which only a press, a key or closing the menu leaves, never the pointer passing by; such a panel has no heading, since it shows its choice itself. */
export type MenuSetting = { key: string; label: string; icon: Icon; current: string; choices: ReactNode | ((close: () => void) => ReactNode); holdsDraft?: boolean };

const STAGGER_S = 0.07;
const GOO_PAD = 14;
const GOO_OPACITY = 0.85;
const GAP_REM = 0.5;
const EDGE = 8;
/** The height a panel keeps under the control before it may rise beside the control as well. */
const PANEL_LEAST_REM = 14;
const DRAFT_PANEL_LEAST_REM = 36;
const FADE = { duration: 0.15 };
const SWAP = { duration: 0.3, ease: [0.22, 1, 0.36, 1] as const };
const FOCUSABLE = 'button:not([disabled])';
const CLOSE_S = 0.6;
/** How long the menu stays in its closing state at most, should its close animation never report its end. */
export const CLOSE_DEADLINE_MS = CLOSE_S * 1000 * 2;

type Geometry = { top: number; left: number; size: number; gap: number; expandLeft: boolean; room: number; viewTop: number; viewHeight: number; rem: number };

/**
 * The stretch of the window a setting's panel may fill, in the window's coordinates: from the first tile down to
 * `bottom`, or from the window's top edge when less than `least` is left there. `lead` is how far down that stretch
 * the panel starts to sit level with its tile, space the panel takes back when its list needs it.
 */
export function panelStretch({ tileTop, firstTileTop, bottom, least }: { tileTop: number; firstTileTop: number; bottom: number; least: number }): { top: number; height: number; lead: number } {
  const underControl = Math.max(EDGE, firstTileTop);
  const top = bottom - underControl < least ? EDGE : underControl;
  const height = Math.max(0, bottom - top);
  return { top, height, lead: Math.min(height, Math.max(0, tileTop - top)) };
}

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

function Choice({ pressed, multi, label, title, icon: ChoiceIcon, fontFamily, count, onClick }: { pressed: boolean; multi: boolean; label: string; title?: string; icon?: Icon; fontFamily?: string; count?: number; onClick: (event: ReactMouseEvent<HTMLButtonElement>) => void }) {
  return (
    <button type="button" data-hover-highlight-row="" aria-pressed={pressed} title={title} className="tmb-menu-row tmb-settings-menu-item" style={fontFamily ? { fontFamily } : undefined} onClick={onClick}>
      <MenuMark held={pressed ? 'all' : 'none'} multi={multi} />
      {ChoiceIcon && <ChoiceIcon size={14} aria-hidden="true" className="shrink-0" />}
      <span className="tmb-settings-menu-item-name" title={title ?? label}>
        {label}
      </span>
      {count !== undefined && <span className="tmb-menu-count"> {count}</span>}
    </button>
  );
}

/** One setting's choices, the current one marked by a check, aria-pressed, a border and a heavier name. */
export function ChoiceGroup<T extends string>({ label, choices, value, onPick }: { label: string; choices: readonly SettingChoice<T>[]; value: T | undefined; onPick: (value: T, event: ReactMouseEvent<HTMLButtonElement>) => void }) {
  return (
    <div role="group" data-hover-highlight-host="rows" aria-label={label} className="tmb-settings-menu-group">
      {choices.map(({ value: v, ...shown }) => (
        <Choice key={v} {...shown} multi={false} pressed={v === value} onClick={(e) => onPick(v, e)} />
      ))}
      <HoverHighlight />
    </div>
  );
}

/** One setting's choices when several can hold at once, each with a checkbox, filled on a chosen one, which is marked otherwise as in ChoiceGroup; `allLabel` clears them. */
export function ChoicesGroup({ label, allLabel, choices, chosen, onChange }: { label: string; allLabel: string; choices: readonly { value: string; label: string; count: number; title?: string }[]; chosen: readonly string[]; onChange: (values: string[]) => void }) {
  return (
    <div role="group" data-hover-highlight-host="rows" aria-label={label} className="tmb-settings-menu-group">
      <Choice multi pressed={chosen.length === 0} label={allLabel} onClick={() => onChange([])} />
      {choices.map(({ value, label: text, count, title }) => {
        const pressed = chosen.includes(value);
        return <Choice key={value} multi pressed={pressed} label={text} title={title} count={count} onClick={() => onChange(pressed ? chosen.filter((v) => v !== value) : [...chosen, value])} />;
      })}
      <HoverHighlight />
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
  overProblem,
  isAlone,
  onExpand,
  onPoint,
  onClose,
}: {
  row: MenuSetting;
  index: number;
  count: number;
  open: boolean;
  expanded: boolean;
  still: boolean;
  geometry: Geometry;
  overProblem: boolean;
  /** Its menu holds no other setting and opens at it: the panel stands under the control, with no tile. */
  isAlone: boolean;
  onExpand: (key: string) => void;
  onPoint: (key: string) => void;
  onClose: () => void;
}) {
  const faceId = useId();
  const { size, gap, expandLeft, room, viewTop, viewHeight, rem } = geometry;
  const back = count - 1 - index;
  const hidden = isAlone ? 'inset(0% 0% 100% 0%)' : expandLeft ? 'inset(0% 0% 100% 100%)' : 'inset(0% 100% 100% 0%)';
  const side = expandLeft ? 'left' : 'right';
  const top = (index + 1) * (size + gap);
  const windowBottom = viewHeight - EDGE;
  const stretch = panelStretch({
    tileTop: viewTop + top,
    firstTileTop: viewTop + size + gap,
    bottom: overProblem ? Math.min(windowBottom, viewTop + (count + 1) * (size + gap) - gap) : windowBottom,
    least: rem * (row.holdsDraft && !isAlone ? DRAFT_PANEL_LEAST_REM : PANEL_LEAST_REM),
  });
  const stretchStyle = {
    top: stretch.top - viewTop - top,
    height: stretch.height,
    '--tmb-setting-panel-lead': `${stretch.lead}px`,
    '--tmb-setting-panel-gap': `${isAlone ? 0 : gap}px`,
    '--tmb-setting-panel-room': `${isAlone ? room : Math.max(0, room - size - gap)}px`,
  } as CSSProperties;
  const RowIcon = row.icon;
  return (
    <div
      className="tmb-settings-menu-row"
      data-setting={row.key}
      data-expanded={expanded || undefined}
      style={isAlone ? { top, left: expandLeft ? size : 0, width: 0 } : { top }}
      onPointerEnter={() => onPoint(row.key)}
      onFocus={() => onExpand(row.key)}
    >
      {!isAlone && (
        <motion.button
          type="button"
          className="tmb-settings-menu-sub-trigger tmb-control tmb-glass"
          data-hover-highlight-host=""
          aria-label={`${row.label}: ${row.current}`}
          aria-expanded={expanded}
          aria-controls={expanded ? faceId : undefined}
          data-side={side}
          initial={false}
          animate={still ? { opacity: open ? 1 : 0, scale: 1 } : open ? { opacity: 1, scale: 1 } : { opacity: 0, scale: 0.86 }}
          transition={still ? FADE : open ? { delay: index * STAGGER_S + 0.24, duration: 0.14 } : { delay: back * 0.04, duration: 0.08 }}
          onClick={() => onExpand(row.key)}
        >
          <RowIcon size={16} aria-hidden="true" />
          {open && <HoverHighlight />}
        </motion.button>
      )}
      {expanded && (
        <div className="tmb-settings-menu-positioner" data-side={side} data-wide={row.holdsDraft || undefined} style={stretchStyle}>
          <div className="tmb-settings-menu-hover-bridge">
            <motion.div
              id={faceId}
              className="tmb-settings-menu-sub-panel"
              initial={still ? { opacity: 0 } : { opacity: 0, clipPath: hidden }}
              animate={still ? { opacity: 1 } : { opacity: 1, clipPath: 'inset(0% 0% 0% 0%)', transitionEnd: { clipPath: 'none' } }}
              transition={still ? FADE : { duration: 0.24, ease: [0.22, 1, 0.36, 1], opacity: { duration: 0.08 } }}
            >
              {!row.holdsDraft && (
                <span className="tmb-settings-menu-label">
                  {row.label}
                  <small>{row.current}</small>
                </span>
              )}
              {typeof row.choices === 'function' ? row.choices(onClose) : row.choices}
            </motion.div>
          </div>
        </div>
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

/** What a control drawn in place of the menu's own takes. */
export interface SettingsTrigger {
  ref: RefObject<HTMLButtonElement | null>;
  open: boolean;
  /** The id of the panel it opens. */
  controls: string;
  tour: string;
  disabledReason?: string;
  onClick: () => void;
}

export interface SettingsMenuProps {
  name: string;
  icon: Icon;
  summary?: string;
  /** Draws the words of `summary` with more than text, such as marks. */
  summaryContent?: ReactNode;
  /** Cuts a long summary with an ellipsis, its whole text staying in the control's name. */
  summaryOnOneLine?: boolean;
  rows: readonly MenuSetting[];
  /** Shown under the open menu's tiles. */
  problem?: string | null;
  /** Keeps the menu shut and is the control's tooltip, the control still taking focus so that a screen reader reads it. */
  disabledReason?: string;
  /** The setting whose panel opens with the menu; when the menu holds no other, it is drawn without its tile. */
  opensAt?: string;
  startsOpen?: boolean;
  /** Told each time the menu opens. */
  onOpen?: () => void;
  /** Makes the menu one that holds its choices until it closes, told then: a click outside, Enter, the focus leaving it or its own control keeps them, and Escape drops them. */
  onClose?: (outcome: 'kept' | 'dropped') => void;
  /** Draws the control in place of the menu's own. */
  trigger?: (control: SettingsTrigger) => ReactNode;
}

export function SettingsMenu({ name, icon: MenuIcon, summary, summaryContent = summary, summaryOnOneLine = false, rows, problem, disabledReason, opensAt, startsOpen = false, onOpen, onClose, trigger }: SettingsMenuProps) {
  const [open, setOpen] = useState(startsOpen);
  const [expanded, setExpanded] = useState<string | null>(startsOpen ? (opensAt ?? null) : null);
  const [geometry, setGeometry] = useState<Geometry | null>(null);
  const [played, setPlayed] = useState(startsOpen);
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
      viewTop: box.bottom - size,
      viewHeight: window.innerHeight,
      rem,
    };
    setGeometry((held) => (held && (Object.keys(next) as Array<keyof Geometry>).every((key) => held[key] === next[key]) ? held : next));
  }, []);

  useLayoutEffect(() => {
    measure();
    const stopResize = onWindowResize(measure);
    if (!open) return stopResize;
    window.addEventListener('scroll', measure, { capture: true, passive: true });
    return () => {
      window.removeEventListener('scroll', measure, { capture: true });
      stopResize();
    };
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

  const holdsChoices = onClose !== undefined;
  const toldClose = useRef(onClose);
  toldClose.current = onClose;
  const close = useCallback(
    (returnFocus: boolean, outcome: 'kept' | 'dropped' = 'kept') => {
      toldClose.current?.(outcome);
      setOpen(false);
      setClosing(!still);
      setExpanded(null);
      if (returnFocus) button.current?.focus({ preventScroll: true });
    },
    [still],
  );
  const closeToControl = useCallback(() => close(true), [close]);
  const closed = useCallback(() => setClosing(false), []);
  const isAlone = rows.length === 1 && rows[0]!.key === opensAt;
  const gooShown = !still && played && !isAlone;

  useEffect(() => {
    if (!closing) return;
    if (!gooShown) {
      closed();
      return;
    }
    const deadline = setTimeout(closed, CLOSE_DEADLINE_MS);
    return () => clearTimeout(deadline);
  }, [closing, gooShown, closed]);

  useOpened(open, onOpen);
  useLeaving(open && holdsChoices, button, () => close(false), panel);

  // A menu that starts open has its panel only once it is placed.
  const isPlaced = geometry !== null;
  useEffect(() => {
    if (!open || !isPlaced) return;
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
        close(true, 'dropped');
        return;
      }
      if (e.key === 'Enter' && holdsChoices && panel.current?.contains(document.activeElement)) {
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
    if (!holdsChoices) {
      document.addEventListener('pointerdown', onPointer);
      document.addEventListener('focusin', onFocusIn);
    }
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onPointer);
      document.removeEventListener('focusin', onFocusIn);
      document.removeEventListener('keydown', onKey);
    };
  }, [open, isPlaced, holdsChoices, close]);

  const toggle = () => {
    if (disabledReason !== undefined) return;
    if (open) return close(true);
    setPlayed(true);
    setClosing(false);
    setOpen(true);
    setExpanded(opensAt ?? null);
  };

  /** Up and Down move among the tiles, or among the choices of the open panel; the arrow towards the panel enters it at the chosen choice, and the other one returns to its tile. */
  const onArrowKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.target instanceof HTMLInputElement) return;
    const active = document.activeElement;
    const face = active?.closest('.tmb-settings-menu-sub-panel');
    const [inward, outward] = geometry?.expandLeft ? ['ArrowLeft', 'ArrowRight'] : ['ArrowRight', 'ArrowLeft'];
    let target: HTMLElement | null | undefined;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const stops = [...(face?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? panel.current?.querySelectorAll<HTMLElement>('.tmb-settings-menu-sub-trigger') ?? [])];
      const at = stops.findIndex((stop) => stop === active);
      if (at >= 0) target = stops[(at + (e.key === 'ArrowDown' ? 1 : stops.length - 1)) % stops.length];
    } else if (e.key === inward && !face) {
      const opened = active?.closest('.tmb-settings-menu-row')?.querySelector('.tmb-settings-menu-sub-panel');
      target = opened?.querySelector<HTMLElement>('[aria-pressed="true"]') ?? opened?.querySelector<HTMLElement>(FOCUSABLE);
    } else if (e.key === outward && face) {
      target = face.closest('.tmb-settings-menu-row')?.querySelector<HTMLElement>('.tmb-settings-menu-sub-trigger');
    }
    if (!target) return;
    e.preventDefault();
    target.focus();
  };

  const holdingDraft = rows.some((row) => row.key === expanded && row.holdsDraft);

  const onRowPointerEnter = (key: string) => {
    if (!holdingDraft && !panel.current?.querySelector('input:focus')) setExpanded(key);
  };

  const onPanelPointerLeave = (e: ReactPointerEvent) => {
    if (e.pointerType === 'touch' || holdingDraft || isAlone) return;
    const focusedRow = (document.activeElement?.closest('.tmb-settings-menu-row') as HTMLElement | null)?.dataset['setting'];
    setExpanded(panel.current?.contains(document.activeElement) && focusedRow ? focusedRow : null);
  };

  return (
    <>
      {trigger ? (
        trigger({ ref: button, open, controls: panelId, tour: `menu-${name}`, disabledReason, onClick: toggle })
      ) : (
        <button
          ref={button}
          type="button"
          className="tmb-settings-menu-trigger tmb-control"
          data-hover-highlight-host=""
          data-summary={summary === undefined ? undefined : ''}
          data-tour={`menu-${name}`}
          aria-label={summary === undefined ? `${name} settings` : undefined}
          title={disabledReason ?? (summary === undefined ? name : undefined)}
          aria-disabled={disabledReason === undefined ? undefined : true}
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-controls={panelId}
          onClick={toggle}
        >
          <span className="tmb-settings-menu-icon">
            <motion.span initial={false} animate={{ rotate: open && !still ? 90 : 0, opacity: open ? 0 : 1, scale: open && !still ? 0.6 : 1 }} transition={still ? FADE : SWAP}>
              <MenuIcon size={16} aria-hidden="true" />
            </motion.span>
            <motion.span initial={false} animate={{ rotate: open || still ? 0 : -90, opacity: open ? 1 : 0, scale: open || still ? 1 : 0.6 }} transition={still ? FADE : SWAP}>
              <XIcon size={16} aria-hidden="true" />
            </motion.span>
          </span>
          {summary !== undefined && (
            <span className="tmb-settings-menu-summary" data-one-line={summaryOnOneLine || undefined}>
              <span className="sr-only">{name}: </span>
              {summaryContent}
            </span>
          )}
          {summary !== undefined && <MenuArrow open={open} className="ml-2" />}
          <HoverHighlight />
        </button>
      )}
      {geometry &&
        createPortal(
          <div className="tmb-settings-menu-layer" style={{ top: geometry.top, left: geometry.left, width: geometry.size, height: geometry.size }}>
            {shown && (
              <motion.div
                ref={scrim}
                className="tmb-settings-menu-scrim"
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
              className="tmb-settings-menu-panel"
              initial={false}
              animate={{ opacity: still && !open ? 0 : 1 }}
              transition={FADE}
              onKeyDown={onArrowKey}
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
                  overProblem={Boolean(problem)}
                  isAlone={isAlone}
                  onExpand={setExpanded}
                  onPoint={onRowPointerEnter}
                  onClose={closeToControl}
                />
              ))}
              {open && problem && (
                <div
                  className="tmb-settings-menu-problem"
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
