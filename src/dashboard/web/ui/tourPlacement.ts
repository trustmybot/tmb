// Where a product tour's popover stands: beside the control its step points at, always whole inside the window.
export type Rect = { left: number; top: number; width: number; height: number };
export type Size = { width: number; height: number };
export type Side = 'below' | 'above' | 'right' | 'left';

/** The space between the popover and the cutout, and the least between the popover and the window's edges. */
export const POPOVER_GAP = 14;
export const POPOVER_EDGE = 12;

const UPRIGHT: readonly Side[] = ['right', 'left', 'below', 'above'];
const WIDE: readonly Side[] = ['below', 'above', 'right', 'left'];

const clamp = (value: number, size: number, room: number) => Math.max(POPOVER_EDGE, Math.min(value, room - size - POPOVER_EDGE));

/** Beside a tall cutout first, under or over a wide one first; with room on no side, the one with the most, moved back into the window. */
export function placePopover(cutout: Rect, popover: Size, view: Size): { side: Side; left: number; top: number } {
  const left = Math.max(0, cutout.left);
  const top = Math.max(0, cutout.top);
  const right = Math.min(view.width, cutout.left + cutout.width);
  const bottom = Math.min(view.height, cutout.top + cutout.height);
  const spare: Record<Side, number> = {
    below: view.height - bottom - popover.height,
    above: top - popover.height,
    right: view.width - right - popover.width,
    left: left - popover.width,
  };
  const order = bottom - top > right - left ? UPRIGHT : WIDE;
  const side = order.find((s) => spare[s] >= POPOVER_GAP + POPOVER_EDGE) ?? order.reduce((best, s) => (spare[s] > spare[best] ? s : best));
  const at = {
    below: { left: (left + right - popover.width) / 2, top: bottom + POPOVER_GAP },
    above: { left: (left + right - popover.width) / 2, top: top - POPOVER_GAP - popover.height },
    right: { left: right + POPOVER_GAP, top: (top + bottom - popover.height) / 2 },
    left: { left: left - POPOVER_GAP - popover.width, top: (top + bottom - popover.height) / 2 },
  }[side];
  return { side, left: clamp(at.left, popover.width, view.width), top: clamp(at.top, popover.height, view.height) };
}
