// Onboard's questions on the remote: which logins are the Human's, how much comes in (the sync
// preset), and under `participating` whose mentions count.
import type { Question } from "./questionnaire.ts";
import { onboardQuestionId } from "./onboard-question-ids.ts";
import { inOrder } from "./onboard-options.ts";
import { DEFAULT_SYNC_PRESET, type MentionsFrom, NAMED_PRESETS, SYNC_DEFAULTS, syncAnswered, type SyncPreset, syncPresetOf, type SyncSettings, type SyncState } from "../workspace/index.ts";

const PRESET_LABELS: Record<SyncPreset, string> = { "all-activity": "All activity", participating: "Participating", ignore: "Ignore", custom: "Custom" };

/** `state` holds under every preset and has no question here, so the clause says what it leaves out. */
const ALL_ACTIVITY_DETAILS: Record<SyncState, string> = {
  open: "Everyone's work, closed issues only if you ask",
  closed: "Everyone's work, but only closed issues",
  all: "Everyone's work, closed issues too",
};

/** What each answer means, one short clause. */
const PRESET_DETAILS: Record<Exclude<SyncPreset, "all-activity">, string> = {
  participating: "What you opened, joined, or were asked or named in",
  ignore: "Your pull requests, and the issues tmb works on",
  custom: "What you set yourself, kept as it is",
};

/** The answer that leaves the account unset. */
export const NO_ACCOUNT = "none";

/**
 * Which logins are the Human's, proposing those `gh` is signed in as; null while none is known. A
 * login of several is not recommended over another, as any may be an agent's own.
 */
export function accountQuestion(logins: readonly string[]): Question | null {
  if (logins.length === 0) return null;
  const proposal = logins.length === 1 ? { detail: "The login gh is signed in as", recommended: true as const, reason: "gh is signed in as it" } : { detail: "One of the logins gh is signed in as" };
  return {
    id: onboardQuestionId("account"),
    topic: "Account",
    leadIn: "",
    question: "Which GitHub login is yours?",
    kind: "pick_one",
    options: [
      ...logins.map((login) => ({ value: login, label: login, ...proposal })),
      { value: NO_ACCOUNT, label: "Leave it unset", detail: "Every issue counts as yours" },
    ],
    found: [],
    other: "another login, or several with commas",
    humanOnly: true,
    asked: "everywhere",
  };
}

/** Whether nothing says yet how much comes in, so setup sets the default preset. A covered key written by hand, which makes the preset `custom`, says it. */
export function syncUnset(sync: SyncSettings | null): boolean {
  return !syncAnswered(sync) && syncPresetOf(sync) !== "custom";
}

/** How much of the repo comes in. `custom` is no choice to start from, so it is offered only while it is in force. */
export function issueSyncQuestion(sync: SyncSettings | null): Question {
  const inForce = syncPresetOf(sync);
  // While sync is off, every answer turns it on, so none is what is stored.
  const isStored = (preset: SyncPreset): boolean => preset === inForce && (preset === "custom" || syncAnswered(sync)) && sync?.enabled !== false;
  const presets: SyncPreset[] = [...NAMED_PRESETS, ...(inForce === "custom" ? [inForce] : [])];
  return {
    id: onboardQuestionId("issue_sync"),
    topic: "Issue sync",
    leadIn: "",
    question: "How much of the GitHub repo should tmb bring in?",
    kind: "pick_one",
    options: inOrder(
      presets.map((preset) => ({
        value: preset,
        label: PRESET_LABELS[preset],
        detail: preset === "all-activity" ? ALL_ACTIVITY_DETAILS[sync?.issues?.state ?? SYNC_DEFAULTS.issues.state] : PRESET_DETAILS[preset],
        ...(preset === DEFAULT_SYNC_PRESET ? { recommended: true as const, reason: "your agents see all the open work, whoever it is for" } : {}),
        ...(isStored(preset) ? { stored: true as const } : {}),
      })),
    ),
    found: [],
    other: null,
    humanOnly: true,
    asked: "everywhere",
  };
}

const MENTIONS_LABELS: Record<MentionsFrom, string> = { anyone: "Anyone", members: "Members only" };
const MENTIONS_DETAILS: Record<MentionsFrom, string> = {
  anyone: "A stranger's mention brings an item in too",
  members: "Only you, owners, members and collaborators",
};

/** Whose mentions count, or null while the preset in force is not `participating`. `accountBelongs` says whether the account is the project's; null when that is not known. */
export function mentionsQuestion(sync: SyncSettings | null, accountBelongs: boolean | null): Question | null {
  if (syncPresetOf(sync) !== "participating") return null;
  const recommended: MentionsFrom = accountBelongs === true ? "members" : SYNC_DEFAULTS.mentions_from;
  const reason =
    accountBelongs === null ? "the account's role in the project is not known" : accountBelongs ? "the account belongs to the project" : "the account does not belong to the project";
  return {
    id: onboardQuestionId("mentions_from"),
    topic: "Mentions",
    leadIn: "",
    question: "Whose mentions of you should bring an item in?",
    kind: "pick_one",
    options: inOrder(
      (["anyone", "members"] as const).map((from) => ({
        value: from,
        label: MENTIONS_LABELS[from],
        detail: MENTIONS_DETAILS[from],
        ...(from === recommended ? { recommended: true as const, reason } : {}),
        ...(from === sync?.mentions_from ? { stored: true as const } : {}),
      })),
    ),
    found: [],
    other: null,
    humanOnly: true,
    asked: "everywhere",
  };
}
