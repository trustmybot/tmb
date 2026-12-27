// Integration: the push hook's question on the cards of Claude Code and Antigravity, whose adapters also
// place an answer whose card's text changed: a yes covers only the repos its card named (trustmybot/tmb#1318).
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { askQuestion } from "../../../src/adapters/antigravity/ask-question.ts";
import { askUserQuestion } from "../../../src/adapters/claude-code/ask-user-question.ts";
import { type QuestionUi, writeSetting } from "../../../src/engine/index.ts";
import type { Store } from "../../../src/engine/record/index.ts";
import { onboardAnswer, onboardQuestions } from "../../../src/engine/tools/handlers/index.ts";
import { emptyRepo } from "../../lib/project.ts";
import { openCopiedProjectStore } from "../../lib/record.ts";
import type { Shown } from "../../lib/setup-questions.ts";

setDefaultTimeout(30_000);

const HUSKY = '#!/bin/sh\necho "lint: ok"\n';
const PLANNER = { kind: "agent", role: "planner", host: "test" } as const;
let project: string;
let store: Store;
const hookOf = (repo: string) => path.join(project, repo, ".git", "hooks", "pre-push");
const husky = (repo: string) => writeFileSync(hookOf(repo), HUSKY, { mode: 0o755 });

beforeEach(() => {
  project = mkdtempSync(path.join(tmpdir(), "tmb-push-gate-card-"));
  const opened = openCopiedProjectStore(project);
  if (!opened.ok) throw opened.error;
  store = opened.store;
  for (const repo of ["api", "web", "docs"]) emptyRepo(path.join(project, repo), "main");
  writeSetting(store, { kind: "human" }, "repos", { api: { base_branch: "main" }, web: { base_branch: "main" }, docs: { base_branch: "main" } });
  husky("api");
  husky("web");
});

afterEach(() => {
  store.close();
  rmSync(project, { recursive: true, force: true });
});

const UIS: [string, QuestionUi][] = [["Claude Code", askUserQuestion], ["Antigravity", askQuestion]];

test.each(UIS)("on %s, a yes covers the repos its card named and no other, whatever changed since", async (_, questionUi) => {
  const context = { projectDir: project, questionUi, wiredProgram: () => "tmb" };
  const { ask } = await onboardQuestions(store, PLANNER, { ask: ["push_gate:api,web"] }, context);
  const [text] = Object.keys((ask as Shown<{ ids: Record<string, string> }>)[0]!.show.ids);
  husky("docs");
  const { push_gate } = onboardAnswer(store, PLANNER, { answers: { [text!]: "Yes, add the line" } }, context);
  expect(push_gate).toMatchObject([{ dir: path.join(project, "api"), on: true }, { dir: path.join(project, "web"), on: true }]);
  expect(readFileSync(hookOf("docs"), "utf8")).toBe(HUSKY);
});
