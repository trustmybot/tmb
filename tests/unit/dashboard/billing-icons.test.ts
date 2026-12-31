// The billing filter's choices on every page that has one: the same icons, and none where a chip leaves a billing unmarked.
import { expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";

setDefaultTimeout(30_000);

type Field = { key: string; mark?: (value: string) => ReactNode };

const VIEWS = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "views");
// Non-literal paths keep the pages, which the dashboard's own tsconfig checks, out of the root typecheck.
const load = (file: string) => import(path.join(VIEWS, file));

const PAGES: Record<string, () => Promise<Field[]>> = {
  Issues: async () => (await load("issues/IssueList.tsx")).ISSUE_FILTERS,
  "Pull Requests": async () => (await load("pulls/PullRequestsView.tsx")).PULL_REQUEST_FILTERS,
  Tasks: async () => (await load("tasks/TasksView.tsx")).taskFilters([]),
  Runs: async () => (await load("runs/RunsView.tsx")).RUN_FILTERS,
  Insights: async () => (await load("insights/filters.ts")).FILTER_FIELDS,
};

test.each(Object.entries(PAGES))("%s marks an API and a local model each by its icon, and no other billing", async (_page, fieldsOf) => {
  const mark = (await fieldsOf()).find(({ key }) => key === "billing")?.mark;
  expect(mark).toBeDefined();
  const icon = (billing: string) => renderToStaticMarkup(mark!(billing));
  expect(icon("API")).toStartWith("<svg");
  expect(icon("OpenRouter API")).toBe(icon("API"));
  expect(icon("Local")).toStartWith("<svg");
  expect(icon("Local")).not.toBe(icon("API"));
  expect([icon("Subscription"), icon("Not recorded")]).toEqual(["", ""]);
});
