// Onboard's question ids: the questionnaire's name, the kinds of question it holds, and the id
// each question takes from its kind and the repo, folder, role or host it is about.
/** The questionnaire's name, and the kinds of question it holds: a question's id is its kind, or `<kind>:<repo, folder, role or host>`. */
export const ONBOARD = "onboard";
export const ONBOARD_KINDS = ["account", "issue_sync", "mentions_from", "lists", "role_model", "local_model", "host_billing", "base_branch", "checks", "shared_folders", "push_gate"] as const;
export type OnboardKind = (typeof ONBOARD_KINDS)[number];

/** A question's id: its kind, and the repo, folder, role or host it is about when it is not about the whole project. */
export function onboardQuestionId(kind: OnboardKind, about: string | null = null): string {
  return about === null ? kind : `${kind}:${about}`;
}

/** The kind and the repo, folder, role or host a question id names; null for an id that is not onboard's. */
export function onboardQuestionOf(id: string): { kind: OnboardKind; about: string | null } | null {
  const at = id.indexOf(":");
  const kind = at === -1 ? id : id.slice(0, at);
  if (!ONBOARD_KINDS.includes(kind as OnboardKind)) return null;
  return { kind: kind as OnboardKind, about: at === -1 ? null : id.slice(at + 1) };
}
