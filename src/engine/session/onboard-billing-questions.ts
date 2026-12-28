// The questions on how each host set up in the project is billed (trustmybot/tmb#838), which setup no longer asks
// (trustmybot/tmb#1275): they are built only to read an answer to a card an older session shows.
import type { Question } from "./questionnaire.ts";
import { onboardQuestionId } from "./onboard-question-ids.ts";
import { HOST_BILLINGS, type HostBilling, hostNameOf, hostsWithNoBilling, type Settings } from "../workspace/index.ts";

const LABELS: Record<HostBilling, string> = { subscription: "Subscription", api: "API key", unknown: "Not sure" };
const DETAILS: Record<HostBilling, string> = {
  subscription: "You signed in with a plan that covers its use",
  api: "Each use is billed, and tmb never needs the key",
  unknown: "tmb goes by its session file and asks no more",
};

/** One question for each host with no answer yet, Not sure being one. */
export function hostBillingQuestions(settings: Settings): Question[] {
  return hostsWithNoBilling(settings).map((host) => ({
    id: onboardQuestionId("host_billing", host),
    topic: "Billing",
    leadIn: "",
    question: `How is ${hostNameOf(host)} billed?`,
    kind: "pick_one",
    options: HOST_BILLINGS.map((billing) => ({ value: billing, label: LABELS[billing], detail: DETAILS[billing] })),
    found: [],
    other: null,
    humanOnly: true,
    asked: "everywhere",
  }));
}
