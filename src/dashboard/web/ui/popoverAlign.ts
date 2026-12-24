// Where a popover that hangs under its button stands sideways: under the button's left edge when that fits the
// window, under its right edge when not, and never past either edge of the window.
import { POPOVER_EDGE } from './tourPlacement.ts';

/** The popover's left edge, counted from its button's left edge. */
export function popoverLeft(button: { left: number; width: number }, popoverWidth: number, windowWidth: number): number {
  if (button.left + popoverWidth <= windowWidth - POPOVER_EDGE) return 0;
  return Math.max(button.width - popoverWidth, POPOVER_EDGE - button.left);
}
