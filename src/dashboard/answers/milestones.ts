import type { Row } from "./rows.ts";

/** One of GET /api/milestones: a milestone with its issues counted; `due_on` is a day as YYYY-MM-DD, `repo` is null for one of the project folder, and a mirrored one names its `remote`, such as github.com/owner/name. */
export type Milestone = {
  id: string;
  title: string;
  description: string;
  due_on: string | null;
  state: "open" | "closed";
  updated_at: string;
  repo: string | null;
  mirrored: boolean;
  remote: string | null;
  open_issues: number;
  closed_issues: number;
};

/** GET /api/milestones/:id: the milestone, and its issues as the Issues list reads them, open ones first, then newest first. */
export type MilestoneDetail = { milestone: Milestone; issues: Row[] };
