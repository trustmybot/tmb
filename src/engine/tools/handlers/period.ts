// The period a list of the record takes, `since` inclusive and `until` exclusive, so that one period's end is the next one's start.
import { isDay } from "../../record/index.ts";
import { HandlerError } from "../errors.ts";
import type { InputSchema } from "../input.ts";

/** The period's two input fields, for the schema of a tool that lists `those`, such as "those that ended". */
export const periodFields = (those: string): InputSchema["properties"] => ({
  since: { type: "string", description: `Only ${those} from this ISO date or date and time on; UTC unless it names an offset, a date alone being its start.` },
  until: { type: "string", description: `Only ${those} before this one, written as since is.` },
});

export type PeriodInput = { since?: string; until?: string };

const TIME = /^(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:\d{2})?$/;

/** The moment a field names, in milliseconds; refuses a value that names none. */
function momentOf(name: keyof PeriodInput, value: string): number {
  const time = TIME.exec(value);
  const at = isDay(value) ? Date.parse(value) : time !== null && isDay(time[1]!) ? Date.parse(time[2] === undefined ? `${value}Z` : value) : Number.NaN;
  if (Number.isNaN(at)) throw new HandlerError("invalid_input", `${name} must be an ISO date such as 2027-01-18, or a date and time such as 2027-01-18T09:30:00Z, got ${JSON.stringify(value)}`);
  return at;
}

/** The period an input names, as UTC times; refuses a value that is no date, and a since not before until. */
export function periodOf({ since, until }: PeriodInput): PeriodInput {
  const from = since === undefined ? undefined : momentOf("since", since);
  const to = until === undefined ? undefined : momentOf("until", until);
  if (from !== undefined && to !== undefined && from >= to) {
    throw new HandlerError("invalid_input", `since must be before until, got since ${JSON.stringify(since)} and until ${JSON.stringify(until)}; until is not part of the period, so for one day pass the next day as until`);
  }
  return {
    ...(from === undefined ? {} : { since: new Date(from).toISOString() }),
    ...(to === undefined ? {} : { until: new Date(to).toISOString() }),
  };
}
