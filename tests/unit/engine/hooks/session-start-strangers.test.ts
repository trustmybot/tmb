// The session start names a stranger's issue or pull request by its writer, role and link, never by its title,
// in each section that names one; a member's keeps its title. The dashboard's shared entries keep every title.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { writeSetting } from "../../../../src/engine/index.ts";
import type { Store } from "../../../../src/engine/record/index.ts";
import { pendingExceptions, TITLES_WITHHELD_LINE } from "../../../../src/engine/session/index.ts";
import { mirrorRow } from "../../../lib/mirrored-rows.ts";
import { context, HUMAN, onboarded, setUpEachTest, type Shared, withStore } from "./session-start-fixtures.ts";

setDefaultTimeout(30_000);

const shared: Shared = { project: "" };
setUpEachTest(shared);

const REMOTE = "github.com/o/r";
const link = (kind: "issues" | "pull", number: number) => `https://${REMOTE}/${kind}/${number}`;
const issue = (store: Store, number: number, login: string, role: string, data: Record<string, unknown> = {}) =>
  mirrorRow(store, REMOTE, "issue", `I${number}`, { title: `quokka ${number}`, body: "", remote_url: link("issues", number), remote_author: login, author_association: role, ...data });
const withheld = (address: string) => `(title withheld: opened by "sam" (NONE), "${address}")`;

/** An issue in each section that names one, each by `login`: open and lacking a type, a goal above a branch's blocked issue, merged with outcomes missing, and closed with a task left; and a pull request lacking a type. */
function everySection(login: string, role: string): Record<"open" | "goal" | "served" | "merged" | "closed", string> {
  let ids!: ReturnType<typeof everySection>;
  withStore((store) => {
    onboarded(store);
    writeSetting(store, HUMAN, "account", "carol");
    writeSetting(store, HUMAN, "required", { type: true, labels: true });
    const [open, goal, served, merged, closed] = [1, 2, 3, 4, 5].map((number) => issue(store, number, login, role, number === 5 ? { state: "closed" } : {})) as [string, string, string, string, string];
    store.linkIssues(served, "parent", goal, HUMAN);
    store.linkIssues(served, "blocked_by", open, HUMAN);
    const featureId = store.createFeature(HUMAN, { name: "feat/x", baseBranch: "main", baseCommit: "a".repeat(40) });
    store.appendTask(HUMAN, { issueId: served, title: "Serve", featureId, state: "in_progress" });
    store.appendTask(HUMAN, { issueId: closed, title: "Left", state: "in_progress" });
    const mergedFeature = store.createFeature(HUMAN, { name: "feat/y", baseBranch: "main", baseCommit: "a".repeat(40) });
    const task = store.appendTask(HUMAN, { issueId: merged, title: "Done", featureId: mergedFeature, state: "in_progress" });
    store.updateTask(HUMAN, task, { state: "done", move: { cause: "folded", causeRef: null }, commitSha: "b".repeat(40) });
    store.updateFeature(HUMAN, mergedFeature, { state: "merged" });
    mirrorRow(store, REMOTE, "pull_request", "P9", { url: link("pull", 9), state: "open", title: "quokka 9", labels: [], author: login, author_association: role });
    ids = { open, goal, served, merged, closed };
  });
  return ids;
}

describe("a stranger's title at session start", () => {
  test("is left out of every section, with the writer, role and link in its place, and the planner is told once how to read it", () => {
    const { open, goal, served, merged, closed } = everySection("sam", "NONE");
    const told = context();
    expect(told).not.toContain("quokka");
    expect(told).toContain(`- ${open} ${withheld(link("issues", 1))}`);
    expect(told).toContain(`issue ${served} ${withheld(link("issues", 3))} (goal: ${goal} ${withheld(link("issues", 2))})`);
    expect(told).toContain(`blocked: ${served} ${withheld(link("issues", 3))}`);
    expect(told).toContain(`newest first ${merged} ${withheld(link("issues", 4))}`);
    expect(told).toContain(`issue ${closed} ${withheld(link("issues", 5))} (${link("issues", 5)}) is closed`);
    expect(told).toContain(`- ${link("issues", 1)} ${withheld(link("issues", 1))}: `);
    expect(told).toContain(`- ${link("pull", 9)} ${withheld(link("pull", 9))}: `);
    expect(told.split(TITLES_WITHHELD_LINE)).toHaveLength(2);
    expect(TITLES_WITHHELD_LINE).toContain("only after the Human's yes");
    withStore((store) => expect(pendingExceptions(store).map(({ workName }) => workName)).toContain("quokka 4"));
  });

  test("a member's stays in every section, and nothing is said of titles withheld", () => {
    const { open, merged, closed } = everySection("mia", "MEMBER");
    const told = context();
    for (const line of [`- ${open} quokka 1`, `(goal: `, `newest first ${merged} quokka 4`, `issue ${closed} "quokka 5"`, `${link("pull", 9)} "quokka 9"`]) expect(told).toContain(line);
    expect(told).not.toContain("title withheld");
    expect(told).not.toContain(TITLES_WITHHELD_LINE);
  });
});
