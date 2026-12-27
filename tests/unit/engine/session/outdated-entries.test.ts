// Where changed lines stand after later commits, by which `tmb index --commits` tells whose symbol they are in.
import { expect, setDefaultTimeout, test } from "bun:test";
import { carriedForward, type Hunk } from "../../../../src/engine/session/outdated-entries.ts";

setDefaultTimeout(30_000);

const hunk = (oldStart: number, oldCount: number, newStart: number, newCount: number): Hunk => ({ oldStart, oldCount, newStart, newCount });
/** Three lines inserted before line 1; lines 5 and 6 replaced by one; line 9 deleted. */
const LATER = [hunk(0, 0, 1, 3), hunk(5, 2, 8, 1), hunk(9, 1, 10, 0)];

test.each([
  ["with no later change stand where they stood", { from: 2, to: 4 }, [], [{ from: 2, to: 4 }]],
  ["move by the lines added and removed above them", { from: 7, to: 7 }, LATER, [{ from: 9, to: 9 }]],
  ["are split around lines inserted between them", { from: 1, to: 2 }, [hunk(1, 0, 2, 5)], [{ from: 1, to: 1 }, { from: 7, to: 7 }]],
  ["below an insertion right above them move whole", { from: 2, to: 3 }, [hunk(1, 0, 2, 5)], [{ from: 7, to: 8 }]],
  ["that were replaced stand within the new lines", { from: 5, to: 7 }, LATER, [{ from: 8, to: 8 }, { from: 9, to: 9 }]],
  ["that were deleted leave the gap where they were", { from: 9, to: 9 }, LATER, [{ from: 10.5, to: 10.5 }]],
  ["after every later change move by them all", { from: 10, to: 12 }, LATER, [{ from: 11, to: 13 }]],
] as const)("lines %s", (_, lines, later, now) => {
  expect(carriedForward(lines, later)).toEqual([...now]);
});

test.each([
  ["moves with the line before it", 2.5, LATER, [5.5]],
  ["moves with the line after it when the one before was replaced", 6.5, LATER, [8.5]],
  ["is where both its lines went when both were replaced", 5.5, LATER, [8]],
  ["before the first line is inside nothing", 0.5, LATER, []],
] as const)("a gap %s", (_, at, later, now) => {
  expect(carriedForward({ from: at, to: at }, later).map(({ from }) => from)).toEqual([...now]);
});
