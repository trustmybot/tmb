// The header's Theme button: one glass control that, on open, drops a column of glass tiles of its
// own size through a goo filter, one tile per setting. Pointing at, focusing or tapping a tile widens
// that one tile into its row of choices; the others stay tiles.
import {
  DeviceDesktopIcon,
  FileBinaryIcon,
  type Icon,
  ImageIcon,
  MoonIcon,
  PaintbrushIcon,
  SparkleFillIcon,
  SquareIcon,
  StarIcon,
  SunIcon,
  TypographyIcon,
  XIcon,
} from '@primer/octicons-react';
import { motion } from 'motion/react';
import { type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode, useCallback, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { BACKGROUND, type Background, type ColorMode, FONT, type Font, revealColorMode, useColorMode, useNight } from '../theme/index.ts';
import { REDUCED_MOTION_QUERY, useMediaQuery } from './PageNav.tsx';

export type ThemeSetting = 'background' | 'font' | 'colorMode';

/** Set on the document root from the Theme menu's opening until its close animation ends, so that what sits under the menu can step aside. */
export const THEME_MENU_OPEN_ATTRIBUTE = 'data-theme-menu-open';

const menuOpenListeners = new Set<() => void>();
let menuOpen = false;

function publishMenuOpen(open: boolean) {
  if (open === menuOpen) return;
  menuOpen = open;
  document.documentElement.toggleAttribute(THEME_MENU_OPEN_ATTRIBUTE, open);
  for (const listener of menuOpenListeners) listener();
}

function subscribeMenuOpen(listener: () => void) {
  menuOpenListeners.add(listener);
  return () => menuOpenListeners.delete(listener);
}

export function useThemeMenuOpen(): boolean {
  return useSyncExternalStore(subscribeMenuOpen, () => menuOpen, () => false);
}

type Choice<T extends string> = { value: T; label: string; icon?: Icon; fontFamily?: string };

export const BACKGROUND_CHOICES: readonly Choice<Background>[] = [
  { value: 'static', label: 'Static', icon: SquareIcon },
  { value: 'rain', label: 'Digital rain', icon: FileBinaryIcon },
  { value: 'aurora', label: 'Aurora', icon: SparkleFillIcon },
  { value: 'stars', label: 'Starry night', icon: StarIcon },
];
export const FONT_CHOICES: readonly Choice<Font>[] = [
  { value: 'jetbrains-mono', label: 'JetBrains Mono', fontFamily: '"JetBrains Mono Variable", monospace' },
  { value: 'geist', label: 'Geist', fontFamily: '"Geist Variable", sans-serif' },
  { value: 'system', label: 'System', fontFamily: 'var(--fontStack-sansSerif)' },
];
export const COLOR_MODE_CHOICES: readonly Choice<ColorMode>[] = [
  { value: 'light', label: 'Day', icon: SunIcon },
  { value: 'dark', label: 'Night', icon: MoonIcon },
  { value: 'auto', label: 'System', icon: DeviceDesktopIcon },
];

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

const centre = (el: Element) => {
  const box = el.getBoundingClientRect();
  return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
};

function ChoiceGroup<T extends string>({ label, choices, value, onPick }: { label: string; choices: readonly Choice<T>[]; value: T; onPick: (value: T, event: ReactMouseEvent<HTMLButtonElement>) => void }) {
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

type Row = { key: ThemeSetting; label: string; icon: Icon; current: string; choices: ReactNode };

function SettingRow({
  row,
  index,
  count,
  open,
  expanded,
  still,
  geometry,
  onExpand,
}: {
  row: Row;
  index: number;
  count: number;
  open: boolean;
  expanded: boolean;
  still: boolean;
  geometry: Geometry;
  onExpand: (key: ThemeSetting) => void;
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
      onPointerEnter={() => onExpand(row.key)}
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

export function ThemeMenu() {
  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState<ThemeSetting | null>(null);
  const [geometry, setGeometry] = useState<Geometry | null>(null);
  const [played, setPlayed] = useState(false);
  const [closing, setClosing] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const scrim = useRef<HTMLDivElement>(null);
  const panelId = useId();
  const still = useMediaQuery(REDUCED_MOTION_QUERY);
  const background = BACKGROUND.use();
  const font = FONT.use();
  const [mode] = useColorMode();
  const night = useNight();

  const measure = useCallback(() => {
    const el = button.current;
    if (!el) return;
    const box = el.getBoundingClientRect();
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    const expandLeft = box.left + box.width / 2 > window.innerWidth / 2;
    setGeometry({
      top: box.top + window.scrollY,
      left: box.left + window.scrollX,
      size: box.height,
      gap: Math.round(rem * GAP_REM),
      expandLeft,
      room: Math.max(box.width, (expandLeft ? box.right : window.innerWidth - box.left) - EDGE),
    });
  }, []);

  useLayoutEffect(() => {
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [measure, open]);

  const shown = open || closing;

  useLayoutEffect(() => {
    publishMenuOpen(shown);
    return () => publishMenuOpen(false);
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
    window.addEventListener('resize', placeHole);
    return () => {
      window.removeEventListener('scroll', placeHole, { capture: true });
      window.removeEventListener('resize', placeHole);
    };
  }, [shown]);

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
    document.addEventListener('pointerdown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [open, close]);

  const toggle = () => {
    if (open) return close(true);
    setPlayed(true);
    setClosing(false);
    setOpen(true);
  };

  const onTileKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const tiles = [...(panel.current?.querySelectorAll<HTMLElement>('.tmb-theme-tile') ?? [])];
    const at = tiles.findIndex((tile) => tile.closest('.tmb-theme-row')?.contains(document.activeElement));
    if (at < 0) return;
    e.preventDefault();
    tiles[(at + (e.key === 'ArrowDown' ? 1 : tiles.length - 1)) % tiles.length]?.focus();
  };

  const onPanelPointerLeave = (e: ReactPointerEvent) => {
    if (e.pointerType === 'touch') return;
    const focusedRow = (document.activeElement?.closest('.tmb-theme-row') as HTMLElement | null)?.dataset['setting'] as ThemeSetting | undefined;
    setExpanded(panel.current?.contains(document.activeElement) && focusedRow ? focusedRow : null);
  };

  const label = (choices: readonly Choice<string>[], value: string) => choices.find((c) => c.value === value)?.label ?? value;
  const rows: Row[] = [
    {
      key: 'background',
      label: 'Background',
      icon: ImageIcon,
      current: label(BACKGROUND_CHOICES, background),
      choices: <ChoiceGroup label="Background" choices={BACKGROUND_CHOICES} value={background} onPick={(v) => BACKGROUND.set(v)} />,
    },
    {
      key: 'font',
      label: 'Font',
      icon: TypographyIcon,
      current: label(FONT_CHOICES, font),
      choices: <ChoiceGroup label="Font" choices={FONT_CHOICES} value={font} onPick={(v) => FONT.set(v)} />,
    },
    {
      key: 'colorMode',
      label: 'Day/Night',
      icon: night ? MoonIcon : SunIcon,
      current: mode === 'auto' ? `System (${night ? 'night' : 'day'})` : label(COLOR_MODE_CHOICES, mode),
      choices: (
        <ChoiceGroup
          label="Day/Night"
          choices={COLOR_MODE_CHOICES}
          value={mode}
          onPick={(v, e) => (v === mode ? undefined : revealColorMode(v, centre(e.currentTarget)))}
        />
      ),
    },
  ];

  return (
    <>
      <button
        ref={button}
        type="button"
        className="tmb-theme-button tmb-control tmb-glass"
        aria-label="Theme settings"
        title="Theme"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={toggle}
      >
        <motion.span initial={false} animate={{ rotate: open && !still ? 90 : 0, opacity: open ? 0 : 1, scale: open && !still ? 0.6 : 1 }} transition={still ? FADE : SWAP}>
          <PaintbrushIcon size={16} aria-hidden="true" />
        </motion.span>
        <motion.span initial={false} animate={{ rotate: open || still ? 0 : -90, opacity: open ? 1 : 0, scale: open || still ? 1 : 0.6 }} transition={still ? FADE : SWAP}>
          <XIcon size={16} aria-hidden="true" />
        </motion.span>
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
              aria-label="Theme settings"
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
                />
              ))}
            </motion.div>
          </div>,
          document.body,
        )}
    </>
  );
}
