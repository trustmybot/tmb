// Where a popover that hangs on its button stands. Sideways: under the button's left edge when that fits the window,
// under its right edge when not, and never past either edge of the window. Upright: under the button, or over it.
import { POPOVER_EDGE } from './tourPlacement.ts';

/** The popover's left edge, counted from its button's left edge. */
export function popoverLeft(button: { left: number; width: number }, popoverWidth: number, windowWidth: number): number {
  if (button.left + popoverWidth <= windowWidth - POPOVER_EDGE) return 0;
  return Math.max(button.width - popoverWidth, POPOVER_EDGE - button.left);
}

export type PopoverSide = 'below' | 'above';

/** The side the popover stands on: the one it is on while it is whole there, else the one with more room. `isCut` is a popover already made as short as its room, with more inside it. */
export function popoverSide({ height, isCut }: { height: number; isCut: boolean }, room: Readonly<Record<PopoverSide, number>>, now: PopoverSide): PopoverSide {
  const other = now === 'below' ? 'above' : 'below';
  const isWhole = height <= room[now] && !isCut;
  return isWhole || room[other] <= room[now] ? now : other;
}
