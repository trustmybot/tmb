// Whether a pull request goes into the base branch of the work it is linked to, so that its merge can put the work there. A trace
// (docs/architecture/TRAJECTORY.md, "When a trace calls work merged") and the dashboard's tasks of a pull request both read it.
import type { PullRequestLinkSource } from "./values.ts";

/** The base branch of a repo by its path; null when none is known. */
export type BaseOfRepo = (repo: string) => string | null;

/** A pull request by one of its links to work: how that link was made, and the base branch of the work's feature branch, null when it is on none. */
export type LinkToWork = { link_source: PullRequestLinkSource | null; base_branch: string | null; feature_base: string | null; repo: string };

/** Whether a pull request can deliver the work it is linked to: tmb linked it, or it goes into the work's own base branch. Any other link by evidence only traces, and an unknown base proves nothing. */
export const canDeliver = ({ link_source, base_branch, feature_base, repo }: LinkToWork, baseOfRepo: BaseOfRepo): boolean =>
  link_source === "tmb" || (base_branch !== null && base_branch === (feature_base ?? baseOfRepo(repo)));

/** What of the settings names a repo's base branch: the project's own, or each repo's in a workspace of several. */
type BaseSettings = { base_branch: string | null; repos: Readonly<Record<string, { base_branch?: string }>> | null };

/** Each repo's base branch by the settings in force, which `read` gives, null when they cannot be read. They are read once, and only when a base is asked for. */
export function basesBySettings(read: () => BaseSettings | null): BaseOfRepo {
  let settings: BaseSettings | null | undefined;
  return (repo) => {
    if (settings === undefined) settings = read();
    if (settings === null) return null;
    return (settings.repos === null ? settings.base_branch : settings.repos[repo]?.base_branch) ?? null;
  };
}
