// Which open work falls to a session that owns areas: the labels the Human gave it.
import { AREA_GROUP } from "../workspace/index.ts";

/** Whether the labels carry one the session owns. */
export const inAreas = (labels: readonly string[], areas: readonly string[]): boolean => labels.some((label) => areas.includes(label));

/** Whether the labels name any area at all; an issue with none is every session's. */
export const hasArea = (labels: readonly string[]): boolean => labels.some((label) => label.startsWith(`${AREA_GROUP}/`));
