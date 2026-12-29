// The page's cursor: one blade of tmb's logo. On plain areas it is a real cursor image. Over anything clickable the
// system's cursor is hidden and the same blade, drawn, follows the mouse while its colour runs through the logo's six.
// One attribute on the root, data-blade-cursor, both hides the system's cursor and shows the drawn blade, so neither
// can happen alone. The skin's block "The blade cursor" holds the rules; without the script every cursor is the system's.
import { useLayoutEffect, useRef } from 'react';

/** The logo's top blade with its long tip at 0,0. */
export const BLADE_PATH = 'M0 0 3.91 17.65 0 24.5-3.91 17.65z';
/** Where the tip stands in the image, from its left and its top. */
export const BLADE_TIP = 4;

const SIZE = 32;
const TURN = -35;
const OUTLINE_WIDTH = 3.6;
const EDGE_WIDTH = 1.4;

/** The skin's tokens the script reads: the logo's colours in the order of its blades, brightest first, then the blade's outline and edge, and the seconds its colour runs one way. */
const COLOURS_TOKEN = '--tmb-blade-colours';
const OUTLINE_TOKEN = '--tmb-blade-outline';
const EDGE_TOKEN = '--tmb-blade-edge';
const PERIOD_TOKEN = '--tmb-hover-highlight-period';
const IMAGE_TOKEN = '--tmb-blade-cursor-image';

/** On the root: `still` while the cursor is the image, `drawn` while the drawn blade stands in for it; absent, the system's cursors show. */
export const BLADE_CURSOR = 'data-blade-cursor';
/** On the element under the mouse while the mouse is on its text. */
export const BLADE_TEXT = 'data-blade-cursor-text';
/** On an element while its own cursor is read, which the hiding rule leaves out. */
export const BLADE_READ = 'data-blade-cursor-read';

/** The cursor keywords the skin draws as the blade, each through its token --tmb-cursor-<keyword>. */
const REDRAWN = ['pointer', 'default', 'not-allowed'];
const DISABLED = ':disabled, [aria-disabled="true"]';
const CHANGES = { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'style', 'hidden', 'open', 'disabled', 'aria-disabled'] };

type Point = { x: number; y: number };
type Rules = { cssRules?: CSSRuleList; style?: CSSStyleDeclaration };

const matches = (query: string) => window.matchMedia?.(query).matches ?? false;
const endsWith = (cursor: string, keyword: string) => cursor === keyword || cursor.endsWith(` ${keyword}`);

const rootToken = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

function bladeSvg(fill: string): string {
  const stroke = (token: string, width: number) => `<path d="${BLADE_PATH}" fill="none" stroke="${rootToken(token)}" stroke-width="${width}" stroke-linejoin="round"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}" viewBox="0 0 ${SIZE} ${SIZE}"><g transform="translate(${BLADE_TIP} ${BLADE_TIP}) rotate(${TURN})">${stroke(OUTLINE_TOKEN, OUTLINE_WIDTH)}${stroke(EDGE_TOKEN, EDGE_WIDTH)}<path d="${BLADE_PATH}" fill="${fill}"/></g></svg>`;
}

/** Makes each rule that sets a redrawn cursor read its token first, whatever sheet it is in, so that no hand shows in the frame before the script hears of the mouse. */
export function readCursorTokens(rules: Iterable<Rules>): void {
  for (const rule of rules) {
    const cursor = rule.style?.getPropertyValue('cursor') ?? '';
    if (REDRAWN.includes(cursor)) rule.style!.setProperty('cursor', `var(--tmb-cursor-${cursor}, ${cursor})`, rule.style!.getPropertyPriority('cursor'));
    if (rule.cssRules) readCursorTokens(Array.from(rule.cssRules) as Rules[]);
  }
}

function sheetsOf(page: Document): Rules[] {
  return Array.from(page.styleSheets).filter((sheet) => {
    try {
      return sheet.cssRules;
    } catch {
      return false;
    }
  });
}

/** Whether a point is on text the browser would select from there. */
function isOnText(target: Element, at: Point): boolean {
  const style = getComputedStyle(target);
  if ((style.userSelect || style.getPropertyValue('-webkit-user-select')) === 'none') return false;
  const caret = document.caretPositionFromPoint?.(at.x, at.y);
  const old = caret ? null : document.caretRangeFromPoint?.(at.x, at.y);
  const node = caret?.offsetNode ?? old?.startContainer;
  const offset = caret?.offset ?? old?.startOffset ?? 0;
  if (!(node instanceof Text) || !target.contains(node)) return false;
  const around = document.createRange();
  around.setStart(node, Math.max(0, offset - 1));
  around.setEnd(node, Math.min(node.length, offset + 1));
  return Array.from(around.getClientRects()).some((r) => at.x >= r.left && at.x <= r.right && at.y >= r.top && at.y <= r.bottom);
}

/** Draws the blade in this element, runs the page's cursor with it, and returns what stops it. Without the skin's colours the system's cursors stay. */
export function followWithBlade(blade: HTMLElement): () => void {
  const root = document.documentElement;
  const colours = rootToken(COLOURS_TOKEN).split(/\s+/).filter(Boolean);
  if (!colours.length) return () => {};
  const svg = bladeSvg(colours[0]!);
  blade.innerHTML = svg;
  const fill = blade.querySelector('path:last-of-type')!;
  let at: Point | null = null;
  let over: Element | null = null;
  /** The clickable area under the mouse: the outermost element of an unbroken run of pointer cursors. */
  let item: Element | null = null;
  let isAuto = false;
  let isPressed = false;
  let text: Element | null = null;
  let run: Animation | undefined;
  let frame: number | null = null;

  const markText = (next: Element | null) => {
    if (next === text) return;
    text?.removeAttribute(BLADE_TEXT);
    next?.setAttribute(BLADE_TEXT, '');
    text = next;
  };

  const read = (target: Element) => {
    // Up to the root, whose own cursor is known, `auto`: to mark it would restyle the whole page.
    const path: Element[] = [];
    for (let el: Element | null = target; el && el !== root; el = el.parentElement) path.push(el);
    // An important inline cursor is the one thing that outranks the hiding rule, so it keeps its value without the priority.
    const inline = (target as HTMLElement).style;
    if (inline?.getPropertyPriority('cursor')) inline.setProperty('cursor', inline.getPropertyValue('cursor'));
    const isHidden = root.getAttribute(BLADE_CURSOR) === 'drawn';
    if (isHidden) for (const el of path) el.setAttribute(BLADE_READ, '');
    const isInherited = (cursor: string) => endsWith(cursor, 'auto') || (isHidden && cursor === 'none');
    const isPointer = (el: Element) => endsWith(getComputedStyle(el).cursor, 'pointer');
    let outermost: Element | null = null;
    if (!target.closest(DISABLED)) {
      for (const el of path) {
        if (!isPointer(el)) break;
        outermost = el;
      }
    }
    const found = { item: outermost, isAuto: isInherited(getComputedStyle(target).cursor) };
    if (isHidden) for (const el of path) el.removeAttribute(BLADE_READ);
    return found;
  };

  const place = () => {
    blade.style.transform = `translate3d(${at!.x - BLADE_TIP}px, ${at!.y - BLADE_TIP}px, 0)`;
  };

  const rest = () => {
    if (!item) return;
    item = null;
    root.setAttribute(BLADE_CURSOR, 'still');
    run?.cancel();
    run = undefined;
    blade.hidePopover?.();
  };

  const draw = (next: Element) => {
    place();
    if (next === item) return;
    item = next;
    root.setAttribute(BLADE_CURSOR, 'drawn');
    // Shown again for each item, as the browser's top layer puts what was shown last above a dialog opened meanwhile.
    blade.hidePopover?.();
    blade.showPopover?.();
    run?.cancel();
    const seconds = parseFloat(rootToken(PERIOD_TOKEN));
    run = matches('(prefers-reduced-motion: reduce)') || !(seconds > 0) ? undefined : fill.animate?.({ fill: colours }, { duration: seconds * 1000, iterations: Infinity, direction: 'alternate' });
  };

  const look = (target: Element) => {
    markText(null);
    over = target;
    const found = read(target);
    isAuto = found.isAuto;
    if (found.item && !matches('(forced-colors: active)')) draw(found.item);
    else rest();
    if (isAuto && isOnText(target, at!)) markText(target);
    changes.takeRecords();
  };

  /** What is under a still mouse can change by itself; a pressed button may have captured the mouse, so its target stays. */
  const refresh = () => {
    frame = null;
    if (!at) return;
    const target = isPressed && over?.isConnected ? over : document.elementFromPoint(at.x, at.y);
    if (target) look(target);
    else leave();
  };
  const schedule = () => {
    if (at && frame === null) frame = requestAnimationFrame(refresh);
  };
  const changes = new MutationObserver((records) => {
    if (records.some((r) => !(r.target as Element).closest?.('[aria-hidden="true"]'))) schedule();
  });

  const leave = () => {
    if (!at) return;
    at = over = null;
    changes.disconnect();
    if (frame !== null) cancelAnimationFrame(frame);
    frame = null;
    markText(null);
    rest();
  };

  const move = (e: PointerEvent) => {
    if (e.pointerType === 'touch' || e.pointerType === 'pen') {
      leave();
      root.removeAttribute(BLADE_CURSOR);
      return;
    }
    if (!root.hasAttribute(BLADE_CURSOR)) root.setAttribute(BLADE_CURSOR, 'still');
    if (!at) changes.observe(root, CHANGES);
    at = { x: e.clientX, y: e.clientY };
    isPressed = e.buttons !== 0;
    const target = e.target instanceof Element ? e.target : root;
    if (target !== over) look(target);
    else if (item) place();
    else if (isAuto) markText(isOnText(target, at) ? target : null);
  };
  const hide = () => document.hidden && leave();

  readCursorTokens(sheetsOf(document));
  root.style.setProperty(IMAGE_TOKEN, `url("data:image/svg+xml,${encodeURIComponent(svg)}") ${BLADE_TIP} ${BLADE_TIP}`);
  if (!matches('(hover: none)')) root.setAttribute(BLADE_CURSOR, 'still');

  const stopping = new AbortController();
  const heard = { capture: true, passive: true, signal: stopping.signal };
  for (const type of ['pointerover', 'pointermove', 'pointerdown', 'pointerup'] as const) document.addEventListener(type, move, heard);
  for (const type of ['scroll', 'transitionend', 'animationend'] as const) document.addEventListener(type, schedule, heard);
  // The system takes the mouse over for a drag or a context menu, with a cursor of its own.
  for (const type of ['pointercancel', 'contextmenu'] as const) document.addEventListener(type, leave, heard);
  document.addEventListener('visibilitychange', hide, heard);
  root.addEventListener('pointerleave', leave, { passive: true, signal: stopping.signal });
  window.addEventListener('blur', leave, { signal: stopping.signal });
  window.addEventListener('resize', schedule, heard);

  return () => {
    stopping.abort();
    leave();
    root.removeAttribute(BLADE_CURSOR);
    root.style.removeProperty(IMAGE_TOKEN);
  };
}

export function BladeCursor() {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => followWithBlade(ref.current!), []);
  return <div ref={ref} popover="manual" aria-hidden="true" className="tmb-blade-cursor" />;
}
