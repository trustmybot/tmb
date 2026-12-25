// What the Insights page's address, its reads and its calendar share about the periods they compare:
// how many there may be, how long one drawn by the hour may be, and the parameters that name each.

/** The most periods a user may pick on the Insights page. */
export const MAX_PERIODS = 6;

/** The longest period, in days, whose charts over time may draw a column for each hour. */
export const MAX_HOURLY_DAYS = 3;

export type PeriodParamNames = { days: string; from: string; to: string };

/** The parameters that name a period, by its place from 0: Period 2, which the single period is too, keeps `days`, `from` and `to`. */
export function periodParamNames(place: number): PeriodParamNames {
  const prefix = place === 1 ? "" : `p${place + 1}_`;
  return { days: `${prefix}days`, from: `${prefix}from`, to: `${prefix}to` };
}
