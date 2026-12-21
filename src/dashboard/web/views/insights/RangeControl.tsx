import type { InsightRange } from '../../api/index.ts';
import { SegmentedControl } from '../code/index.ts';
import { hrefWithRange, RANGES } from './reads.ts';

const SEGMENTS = RANGES.map((range) => ({ value: String(range), label: `${range} days` }));

export function RangeControl({ range }: { range: InsightRange }) {
  return (
    <SegmentedControl
      label="Range"
      segments={SEGMENTS}
      value={String(range)}
      onChange={(value) => {
        window.location.hash = hrefWithRange(Number(value) as InsightRange);
      }}
    />
  );
}
