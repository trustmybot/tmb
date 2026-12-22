// The Week or Day switch of every chart over time, kept in the address. With none chosen it shows
// the one the reads took for the period's length, so it appears once they answer.
import { goQuery } from '../../shared/index.ts';
import { SegmentedControl } from '../code/index.ts';
import { GRANULARITY_CHOICES, GRANULARITY_PARAM, type InsightScope, useGranularity } from './reads.ts';

export function GranularityControl({ scope }: { scope: InsightScope }) {
  const granularity = useGranularity(scope);
  if (granularity === undefined) return null;
  return <SegmentedControl label="Charts over time by" segments={GRANULARITY_CHOICES} value={granularity} onChange={(next) => goQuery({ [GRANULARITY_PARAM]: next })} />;
}
