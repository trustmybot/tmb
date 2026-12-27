// failed_review_list: the failed reviews of every feature branch in a period, with what blocked each,
// so an agent learns from them with a tool and never with a query of its own.
import type { Actor, FailedReview, Store } from "../../record/index.ts";
import { HandlerError } from "../errors.ts";
import { type InputSchema, NOT_BLANK, validateInput } from "../input.ts";
import { isReviewHiddenFrom } from "./panel-review.ts";
import { periodFields, type PeriodInput, periodOf } from "./period.ts";
import { findingsOf } from "./review-inputs.ts";

const FAILED_REVIEWS_PAGE = 20;
const FAILED_REVIEWS_PAGE_MAX = 100;
/** The most characters of one blocking finding, its mark of a cut included. */
const FINDING_SHOWN_MAX = 400;

export const failedReviewListSchema: InputSchema = {
  type: "object",
  properties: {
    ...periodFields("those given"),
    feature: { type: "string", description: "Only this feature branch's, as feature_list names it.", pattern: NOT_BLANK },
    limit: { type: "integer", description: `At most this many; ${FAILED_REVIEWS_PAGE} when left out.`, minimum: 1, maximum: FAILED_REVIEWS_PAGE_MAX },
    offset: { type: "integer", description: "How many to skip, for the next page.", minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
  },
  required: [],
  additionalProperties: false,
};

export type FailedReviewView = {
  id: string;
  at: string;
  feature: string;
  repo: string | null;
  commit: string;
  /** Which failed review of its branch it is, from 1, whatever the period. */
  round: number;
  /** Each finding that blocked, cut to FINDING_SHOWN_MAX and then ending in an ellipsis. */
  blocking: string[];
  /** How many findings did not block. */
  notes: number;
};

/** `total` counts the failed reviews of the whole period, and `findings` their blocking findings. */
export type FailedReviewList = { failedReviews: FailedReviewView[]; total: number; findings: number; more?: string; nextOffset?: number };

function shownFinding(text: string): string {
  const chars = Array.from(text);
  return chars.length <= FINDING_SHOWN_MAX ? text : `${chars.slice(0, FINDING_SHOWN_MAX - 1).join("")}…`;
}

const blockingOf = ({ review }: FailedReview): string[] => findingsOf(review).filter((finding) => finding.blocking).map((finding) => finding.text);

export function failedReviewList(store: Store, actor: Actor, input: unknown): FailedReviewList {
  const { since, until, feature: name, limit = FAILED_REVIEWS_PAGE, offset = 0 } = validateInput<PeriodInput & { feature?: string; limit?: number; offset?: number }>("failed_review_list", failedReviewListSchema, input);
  const period = periodOf({ since, until });
  const named = name === undefined ? undefined : store.findFeature(name);
  if (named === null) throw new HandlerError("not_found", `no feature branch ${name} in the record; feature_list lists them`);
  const isHidden = isReviewHiddenFrom(store, actor);
  const failed = store.reviews.listFailedReviews({ ...period, featureId: named?.id }).filter(({ review }) => !isHidden(review));
  const failedReviews = failed.slice(offset, offset + limit).map((each): FailedReviewView => {
    const { review, round } = each;
    const feature = store.getFeature(review.featureId!)!;
    const blocking = blockingOf(each);
    return { id: review.id, at: review.createdAt, feature: feature.name, repo: feature.repo, commit: review.commitSha, round, blocking: blocking.map(shownFinding), notes: findingsOf(review).length - blocking.length };
  });
  const list = { failedReviews, total: failed.length, findings: failed.reduce((sum, each) => sum + blockingOf(each).length, 0) };
  const next = offset + failedReviews.length;
  if (next >= failed.length) return list;
  return { ...list, more: `${failed.length - next} more failed reviews are not shown; list again with offset ${next} for the next ones.`, nextOffset: next };
}
