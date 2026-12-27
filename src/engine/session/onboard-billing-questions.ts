// Onboard's questions on how each host set up in the project is billed (trustmybot/tmb#838): the Human's answer,
// which a run keeps where its host's own session file does not say, as tmb looks at no login, key or environment to find out.
import type { Question } from "./questionnaire.ts";
import { onboardQuestionId } from "./onboard-question-ids.ts";
import { HOST_BILLINGS, type HostBilling, hostNameOf, hostsWithNoBilling, type Settings } from "../workspace/index.ts";

const LABELS: Record<HostBilling, string> = { subscription: "Subscription", api: "API key", unknown: "Not sure" };
const DETAILS: Record<HostBilling, string> = {
  subscription: "You signed in with a plan that covers its use",
  api: "Each use is billed, and tmb never needs the key",
  unknown: "Its runs say unknown unless its session file says, and tmb does not ask again",
};

/** One question for each host with no answer yet, Not sure being one; it has no recommended option, as tmb cannot tell before a run. */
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
