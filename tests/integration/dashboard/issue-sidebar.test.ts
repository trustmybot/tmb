// An issue page's sidebar: it shows the issue's assignees, labels, type, priority, relationships,
// pull requests and participants from the record, and the user changes them through the engine's
// issue_update as the user, with a refusal shown in words. Issue sync is off before the server starts.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { IssueDetail, IssueOptions, Row } from "../../../src/dashboard/web/api/index.ts";
import type { Actor } from "../../../src/engine/record/index.ts";
import { openProjectStore, type Store, writeSetting } from "../../../src/engine/index.ts";
import { gitRepo } from "../../lib/project.ts";
import { renderSteps } from "./api-fixtures.ts";
import type { NewIssueAction, NewIssueView } from "./new-issue-render.ts";
import { SEED, type SeededIds, seedRecord } from "./record.ts";
import { type RunningDashboard, spawnDashboard } from "./server.ts";
import { SYNC_OFF } from "../../lib/values.ts";
import { usingStore } from "../../lib/record.ts";

setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const PLANNER: Actor = { kind: "agent", role: "planner", host: "claude-code" };
const SYNCER: Actor = { kind: "tmb", source: "syncer", remote: "octocat" };
const REMOTE = "github.com/o/r";

let project: string;
let server: RunningDashboard;
let ids: SeededIds;
/** The issue the tests change, and the issues it is linked to, by title. */
const made: Record<string, string> = {};

function withStore<T>(use: (store: Store) => T): T {
  return usingStore(openProjectStore(project, { create: false }), use);
}

function pullRequest(store: Store, number: number, data: Record<string, unknown>): void {
  store.mirror.createMirrored(SYNCER, "pull_request", {
    url: `https://${REMOTE}/pull/${number}`,
    repo_id: store.getIssue(ids.issueId)!.repoId,
    author: "octocat",
    state: "open",
    remote: REMOTE,
    remote_id: `PR${number}`,
    remote_updated_at: SEED.mirroredOpened,
    ...data,
  });
}

beforeAll(async () => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-dashboard-sidebar-")));
  gitRepo(project, { "src/a.ts": "export const a = 1;\n" });
  ids = seedRecord(project);
  withStore((store) => {
    writeSetting(store, HUMAN, "sync", SYNC_OFF);
    writeSetting(store, HUMAN, "base_branch", "main");
    writeSetting(store, HUMAN, "account", "mona");
    const issue = (title: string, state: "open" | "closed" = "open") => {
      made[title] = store.createIssue(HUMAN, { title, body: "" });
      if (state === "closed") store.updateIssue(HUMAN, made[title]!, { state });
      return made[title]!;
    };
    const centre = issue("Centre");
    const link = (from: string, kind: "parent" | "blocked_by" | "duplicate_of", to: string, stage?: "validation") => store.linkIssues(from, kind, to, PLANNER, stage);
    link(centre, "parent", issue("Its parent"));
    for (const [title, state] of [["Sub one", "closed"], ["Sub two", "open"], ["Sub three", "closed"]] as const) link(issue(title, state), "parent", centre);
    link(centre, "blocked_by", issue("Its blocker"), "validation");
    link(issue("Waits for it"), "blocked_by", centre);
    link(centre, "duplicate_of", issue("Its original"));
    link(issue("Its copy"), "duplicate_of", centre);
    link(centre, "blocked_by", issue("Unlinked again"));
    store.unlinkIssues(centre, "blocked_by", made["Unlinked again"]!, PLANNER);
    issue("Plain");
    store.mirror.createMirrored(SYNCER, "milestone", { title: "On the remote", state: "open", repo_id: store.registerRepo(HUMAN, null), remote: REMOTE, remote_id: "M1", remote_updated_at: SEED.mirroredOpened });
    issue("Target of a link");
    pullRequest(store, 11, { feature_id: ids.featureId, link_source: "tmb", checks: "failure" });
    pullRequest(store, 12, { task_id: ids.taskId, link_source: "tmb", draft: 1, checks: "pending" });
    pullRequest(store, 13, { closes: [7], state: "merged", checks: "success" });
    // Closes issue 17, whose number only ends like the mirrored issue's.
    pullRequest(store, 14, { closes: [17], state: "closed" });
  });
  server = await spawnDashboard(project);
}, 60_000);

afterAll(() => {
  server?.process.kill("SIGTERM");
  rmSync(project, { recursive: true, force: true });
});

const get = async <T>(route: string): Promise<T> => {
  const res = await fetch(new URL(`api/${route}`, server.url));
  expect(res.status).toBe(200);
  return (await res.json()) as T;
};
const detail = (id: string) => get<IssueDetail>(`issues/${id}`);

async function edit(id: string, body: Row): Promise<{ status: number; body: Row }> {
  const { token } = await get<{ token: string }>("token");
  const { issue } = await detail(id);
  const res = await fetch(new URL(`api/issues/${id}/edit`, server.url), {
    method: "POST",
    headers: { "content-type": "application/json", "x-tmb-token": token },
    body: JSON.stringify({ updated_at: issue.updated_at, ...body }),
  });
  return { status: res.status, body: (await res.json()) as Row };
}

async function page(id: string, actions: NewIssueAction[]): Promise<NewIssueView[]> {
  const child = Bun.spawn([process.execPath, path.join(import.meta.dir, "new-issue-render.ts"), server.url, `#/issues/${id}`, JSON.stringify(actions)], { stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  if (code !== 0) throw new Error(err);
  return JSON.parse(out) as NewIssueView[];
}

const lastActor = (id: string) => withStore((store) => store.history(id).at(-1)!.actor);

describe("what the sidebar shows", () => {
  test("its sections stand in GitHub's order, then the record's own, and an empty one says None", async () => {
    const [view] = await page(made["Plain"]!, [{ wait: "Choose labels" }]);
    expect(Object.keys(view!.sections)).toEqual(["Assignees", "Labels", "Type", "Priority", "Milestone", "Relationships", "Development", "Planner", "Participants", "Sync", "Recorded By", "Id"]);
    expect(view!.sections["Sync"]).toBe("SyncLocal");
    expect(view!.sections).toMatchObject({ Relationships: "RelationshipsAddNone" });
    expect(view!.sections["Development"]).toBe("DevelopmentPull RequestsNone");
    for (const field of ["Assignees", "Labels", "Type", "Priority", "Milestone"]) expect(view!.sections[field]).toContain(`${field}: `);
    expect(view!.selects).toBe(0);
  });

  test("the values the issue has, and each participant once, a planner with no session as Planner", async () => {
    const [view] = await page(ids.issueId, [{ wait: "Participants" }]);
    const { sections } = view!;
    expect(sections["Assignees"]).toContain("zax");
    expect(sections["Labels"]).toContain("uidashboard");
    expect(sections["Type"]).toContain("feature");
    expect(sections["Priority"]).toContain("High");
    expect(sections["Milestone"]).toContain(SEED.milestone);
    expect(sections["Participants"]).toBe("ParticipantsPlannerUser");
  });

  test("each relationship as a link with its state, sub-issues closed of total in words, and no removed link", async () => {
    const { relationships } = await detail(made["Centre"]!);
    expect(relationships.links.map((l) => [l.kind, l.title, l.stage])).toEqual([["parent", "Its parent", null], ["blocked_by", "Its blocker", "validation"], ["duplicate_of", "Its original", null]]);
    expect(relationships.linked.map((l) => [l.kind, l.title, l.state])).toEqual([
      ["parent", "Sub one", "closed"],
      ["parent", "Sub two", "open"],
      ["parent", "Sub three", "closed"],
      ["blocked_by", "Waits for it", "open"],
      ["duplicate_of", "Its copy", "open"],
    ]);
    const [view] = await page(made["Centre"]!, [{ wait: "Participants" }]);
    const text = view!.sections["Relationships"]!;
    for (const part of ["ParentIts parent", "Sub-issues2 of 3 closed", "Sub one", "Blocked byIts blockerblocks validation", "BlocksWaits for it", "Duplicate ofIts original", "DuplicatesIts copy"]) expect(text).toContain(part);
    expect(text).not.toContain("Unlinked again");
  });

  test("a linked issue and a search match show the circle of their status and priority by name, a match as one focus stop, and no state badge", async () => {
    const [centre, started, urgent, dropped] = withStore((store) => {
      const issue = (title: string, fields?: Parameters<Store["updateIssue"]>[2]) => {
        const id = store.createIssue(HUMAN, { title, body: "" });
        if (fields) store.updateIssue(HUMAN, id, fields);
        return id;
      };
      const ids = [issue("Circled"), issue("Circle started", { status: "in_progress", priority: "high" }), issue("Circle urgent", { status: "todo", priority: "urgent" }), issue("Circle dropped", { status: "not_planned" })] as const;
      store.linkIssues(ids[0], "parent", ids[1], PLANNER);
      store.linkIssues(ids[0], "blocked_by", ids[2], PLANNER);
      store.linkIssues(ids[3], "parent", ids[0], PLANNER);
      return ids;
    });
    const section = '[data-sidebar-section="Relationships"]';
    const named = (name: string) => `[role="img"][aria-label="${name}"][title="${name}"]`;
    const linked = (id: string, name: string) => `${section} li:has(${named(name)}):has(a[href="#/issues/${id}"])`;
    const match = (name: string) => `${section} [aria-label="Issues found"] button > span:first-child ${named(name)}`;
    const matches = `${section} [aria-label="Issues found"] button`;
    const stopsInside = `${matches} :is(a, button, input, [tabindex])`;
    const circles = { [linked(started, "In progress, high priority")]: ["Circle started"], [linked(urgent, "Todo, urgent priority")]: ["Circle urgent"], [linked(dropped, "Not planned, no priority")]: ["Circle dropped"] };
    const found = { ...circles, [match("In progress, high priority")]: [""], [match("Todo, urgent priority")]: [""], [match("Not planned, no priority")]: [""], [matches]: ["Circle started", "Circle urgent", "Circle dropped"], [stopsInside]: [] };
    const [rendered] = renderSteps(server.url, [
      {
        hash: `#/issues/${centre}`,
        press: ['[aria-label="Add a relationship"]'],
        fill: [{ selector: '[aria-label="Search issues by title"]', value: "circle " }],
        texts: ["Pick an issue to link it"],
        selectors: Object.keys(found),
      },
    ]);
    expect(rendered!.found).toEqual(found);
  });

  test("the pull requests of its feature branches and tasks, with state and checks in words", async () => {
    const [view] = await page(ids.issueId, [{ wait: "Participants" }]);
    expect(view!.sections["Development"]).toContain("Pull Requestso/r#11openchecks failedOnly cites this issueo/r#12draftchecks pendingOnly cites this issue");
    const [first] = (await detail(ids.issueId)).pull_requests;
    expect(view!.links["o/r#11"]).toBe(`#/pulls/${first!.id}`);
  });

  test("a mirrored issue shows the pull request that closes its number, and no other", async () => {
    const { pull_requests } = await detail(ids.mirroredIssueId);
    expect(pull_requests).toMatchObject([{ url: `https://${REMOTE}/pull/13`, state: "merged", draft: false, checks: "success" }]);
  });

  test("the assignee choices are the names the repo's issues use and the project's account", async () => {
    expect((await get<IssueOptions>("issues/new")).assignees).toEqual(["mona", "zax"]);
  });
});

describe("a mirrored issue", () => {
  const FIELDS = { assignees: ["mona"], labels: ["area/tests"], type: "feature", priority: "high" };

  test("names each field the engine refuses to change, and asking changes nothing", async () => {
    const recorded = () => withStore((store) => ({ issue: store.getIssue(ids.mirroredIssueId), events: store.history(ids.mirroredIssueId).length }));
    const before = recorded();
    const { changed_on_remote } = await detail(ids.mirroredIssueId);
    const refused: string[] = [];
    for (const [field, value] of Object.entries(FIELDS)) if ((await edit(ids.mirroredIssueId, { [field]: value })).status !== 200) refused.push(field);
    expect(changed_on_remote.sort()).toEqual(refused.sort());
    expect(refused).toHaveLength(4);
    expect(recorded()).toEqual(before);
    expect((await detail(made["Plain"]!)).changed_on_remote).toEqual([]);
  });

  test("shows its assignees, labels, type and priority with no control and a named link after each name to change it on GitHub, and its milestone with a menu", async () => {
    const [view] = await page(ids.mirroredIssueId, [{ wait: "Milestone: " }]);
    for (const field of ["Assignees", "Labels", "Type", "Priority"]) expect(view!.sections[field]).toBe(`${field}None`);
    expect(Object.keys(view!.menus)).toEqual(["Milestone"]);
    const inTitle = '[data-sidebar-section] h3 a[data-tour="changed-on-remote"][target="_blank"][rel="noreferrer noopener"]';
    const [rendered] = renderSteps(server.url, [{ hash: `#/issues/${ids.mirroredIssueId}`, texts: ["mirrored from"], selectors: [inTitle] }]);
    expect(rendered!.found[inTitle]).toEqual(["", "", "", ""]);
    expect(rendered!.links.filter(({ name }) => name.endsWith(" on GitHub"))).toEqual(["Assignees", "Labels", "Type", "Priority"].map((field) => ({ name: `Change ${field} on GitHub`, href: SEED.mirroredUrl })));
  });

  test("its Milestone menu offers only the remote's milestones, while a local issue's offers every one", async () => {
    const [mirrored] = await page(ids.mirroredIssueId, [{ wait: "Milestone: " }]);
    expect(mirrored!.menus["Milestone"]).toEqual(["None", "On the remote"]);
    const [local] = await page(made["Plain"]!, [{ wait: "Milestone: " }]);
    expect(local!.menus["Milestone"]).toEqual(["None", "On the remote", SEED.milestone]);
  });
});

describe("what the user changes there", () => {
  test("labels, type, priority and milestone save as they are chosen, and the page shows each with no reload", async () => {
    const id = made["Unlinked again"]!;
    const views = await page(id, [
      { menu: "Labels", pick: "area/tests" },
      { wait: "Labels saved" },
      { menu: "Type", pick: "feature" },
      { wait: "Type saved" },
      { menu: "Priority", pick: "Urgent" },
      { wait: "Priority saved" },
      { menu: "Milestone", pick: SEED.milestone },
      { wait: "Milestone saved" },
    ]);
    const last = views.at(-1)!;
    expect(last.alerts).toEqual([]);
    expect(last.sections["Labels"]).toStartWith("Labelsarea/tests");
    expect(last.sections["Type"]).toContain("Type: feature");
    expect(last.sections["Priority"]).toContain("Priority: Urgent");
    expect(last.sections["Milestone"]).toContain(`Milestone: ${SEED.milestone}`);
    expect((await detail(id)).issue).toMatchObject({ labels: ["area/tests"], type: "feature", priority: "urgent", milestone: SEED.milestone });
    expect(lastActor(id)).toEqual(HUMAN);

    await page(id, [
      { menu: "Labels", pick: "area/tests" },
      { wait: "Labels saved" },
      { menu: "Milestone", pick: "None" },
      { wait: "Milestone saved" },
    ]);
    const { issue } = await detail(id);
    expect(issue["milestone"]).toBeNull();
    expect(issue["labels"]).not.toContain("area/tests");
  });

  test("a wheel saves once, when it is kept, and only another value; Escape drops it, and the focus goes back to its button", async () => {
    const id = made["Its copy"]!;
    const views = await page(id, [
      { menu: "Priority", pick: "High", through: ["Urgent", "Low"], end: "Escape" },
      { menu: "Priority", pick: "None", through: ["Medium"], end: "Enter" },
      { menu: "Priority", pick: "Low", through: ["High", "Medium"], end: "Enter" },
      { wait: "Priority saved" },
      { menu: "Priority", pick: "Medium", through: ["Urgent"] },
      { wait: "Priority: Medium" },
      { menu: "Priority", pick: "Urgent", onDisabled: "Add Note" },
      { wait: "Priority: Urgent" },
    ]);
    expect(views[0]!.menus["Priority"]).toEqual(["None", "Urgent", "High", "Medium", "Low"]);
    expect(views.slice(0, 2).map(({ writes, focused }) => [writes, focused])).toEqual(Array(2).fill([[], "Priority: None"]));
    expect(views[2]!.focused).toStartWith("Priority: ");
    expect(views.at(-1)!.writes.map(({ body }) => body["priority"])).toEqual(["low", "medium", "urgent"]);
    expect((await detail(id)).issue["priority"]).toBe("urgent");
  });

  test("a choice made on an issue changed elsewhere is not saved, says so, and shows the issue as it is", async () => {
    const id = made["Waits for it"]!;
    const view = (
      await page(id, [
        { wait: "Choose labels" },
        { issueEditedElsewhere: id, fields: { priority: "low" } },
        { menu: "Priority", pick: "High" },
        { wait: "changed elsewhere" },
      ])
    ).at(-1)!;
    expect(view.statuses.join()).toContain("This issue changed elsewhere, so your choice was not saved: High.");
    expect(view.sections["Priority"]).toContain("Priority: Low");
    expect(view.alerts).toEqual([]);
    expect((await detail(id)).issue["priority"]).toBe("low");
  });

  test("assignees, labels, type and priority, each recorded as the user's", async () => {
    const id = made["Plain"]!;
    const views = await page(id, [
      { menu: "Assignees", pick: "ZAzax" },
      { wait: "Assignees saved" },
      { menu: "Assignees", pick: "MOmona" },
      { wait: "ZAzaxMOmona" },
      { menu: "Labels", pick: "area/tests" },
      { wait: "Labels saved" },
      { menu: "Type", pick: "feature" },
      { wait: "Type saved" },
      { menu: "Priority", pick: "Urgent" },
      { wait: "Priority saved" },
    ]);
    expect(views.at(-1)!.alerts).toEqual([]);
    const { issue } = await detail(id);
    expect(issue).toMatchObject({ assignees: ["zax", "mona"], labels: ["area/tests"], type: "feature", priority: "urgent" });
    expect(lastActor(id)).toEqual(HUMAN);
  });

  test("a type and a priority go back to none, and an assignee is taken off", async () => {
    const id = made["Its copy"]!;
    expect((await edit(id, { type: "feature", priority: "low", assignees: ["zax", "mona"] })).status).toBe(200);
    await page(id, [
      { menu: "Type", pick: "None" },
      { wait: "Type saved" },
      { menu: "Priority", pick: "None" },
      { wait: "Priority saved" },
      { menu: "Assignees", pick: "ZAzax" },
      { wait: "Assignees saved" },
    ]);
    expect((await detail(id)).issue).toMatchObject({ type: null, priority: null, assignees: ["mona"] });
  });

  test("a refused change says the engine's reason in that section and keeps the choice", async () => {
    // Its own labels are outside the project's list, so any changed list that keeps them is refused.
    const before = (await detail(ids.issueId)).issue;
    const view = (await page(ids.issueId, [{ menu: "Labels", pick: "area/tests" }, { wait: "the labels are refused" }])).at(-1)!;
    expect(view.sections["Labels"]).toContain("the labels are refused and nothing was written");
    expect(view.sections["Labels"]).toStartWith("Labelsuidashboard");
    expect(view.sections["Labels"]).toContain("Not saved: ui, dashboard, area/tests.");
    expect((await detail(ids.issueId)).issue).toEqual(before);
  });

  test("a refused list of labels is put right one label at a time", async () => {
    const id = withStore((store) => store.createIssue(HUMAN, { title: "Holds old labels", body: "", labels: ["old one", "old two"] }));
    const views = await page(id, [
      { menu: "Labels", pick: "area/tests" },
      { wait: "Not saved: old one, old two, area/tests." },
      { menu: "Labels", pick: "old one" },
      { wait: "Not saved: old two, area/tests." },
      { menu: "Labels", pick: "old two" },
      { wait: "Labels saved" },
    ]);
    expect(views.at(-1)!.alerts).toEqual([]);
    expect((await detail(id)).issue["labels"]).toContain("area/tests");
  });

  for (const when of ["before the refused pick", "after it"] as const) {
    test(`a label somebody else added ${when} stays when the refused list is put right`, async () => {
      const id = withStore((store) => store.createIssue(HUMAN, { title: `Marked ${when}`, body: "", labels: ["old one"] }));
      // The edit route refuses a list that keeps the old label, so theirs goes to the record itself.
      const other = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch: () => {
          withStore((store) => store.updateIssue(PLANNER, id, { labels: ["old one", "decision/needs-human"] }));
          return new Response("ok", { headers: { "access-control-allow-origin": "*" } });
        },
      });
      const theirs: NewIssueAction = { recordEditedElsewhere: String(other.url) };
      const refused: NewIssueAction[] = [{ menu: "Labels", pick: "area/tests" }, { wait: "Not saved: old one, area/tests." }];
      const readAgain: NewIssueAction[] = [{ menu: "Assignees", pick: "MOmona" }, { wait: "Assignees saved" }];
      const orders: Record<typeof when, NewIssueAction[]> = {
        "before the refused pick": [theirs, ...refused],
        "after it": [...refused, theirs, ...readAgain],
      };
      try {
        const view = (await page(id, [{ wait: "Choose labels" }, ...orders[when], { menu: "Labels", pick: "old one" }, { wait: "Labels saved" }])).at(-1)!;
        expect(view.alerts).toEqual([]);
        expect((await detail(id)).issue["labels"]).toEqual(["decision/needs-human", "area/tests", "status/triage"]);
      } finally {
        await other.stop(true);
      }
    });
  }

  test("a mirrored issue's labels are refused with what to do instead", async () => {
    const refused = await edit(ids.mirroredIssueId, { priority: "high" });
    expect(refused.status).toBe(409);
    expect(refused.body.message).toContain("Change them on the remote");
  });

  test("a link found by title is added and removed, as the user", async () => {
    const id = made["Plain"]!;
    const views = await page(id, [
      { click: "Add a relationship" },
      { menu: "Relationship", pick: "Blocked by" },
      { menu: "Blocked stage", pick: "Integration" },
      { type: "Search issues by title", text: "target of" },
      { click: "Target of a link" },
      { wait: "blocks integration" },
    ]);
    expect(views.at(-1)!.sections["Relationships"]).toContain("Blocked byTarget of a linkblocks integration");
    expect((await detail(id)).relationships.links).toMatchObject([{ kind: "blocked_by", id: made["Target of a link"], stage: "integration" }]);
    const link = withStore((store) => store.getIssue(id)!.links.find((l) => l.targetId === made["Target of a link"])!);
    expect(lastActor(link.id)).toEqual(HUMAN);

    await page(id, [{ click: "Remove blocked by Target of a link" }, { wait: "RelationshipsAddNone" }]);
    expect((await detail(id)).relationships.links).toEqual([]);
    expect(withStore((store) => store.history(link.id)).map((event) => event.actor)).toEqual([HUMAN, HUMAN]);
  });

  test("a parent and a duplicate-of are added and removed through the edit route", async () => {
    const id = made["Sub two"]!;
    const target = made["Target of a link"]!;
    expect((await edit(id, { link: [{ kind: "duplicate_of", target }, { kind: "parent", target }] })).status).toBe(200);
    expect((await detail(id)).relationships.links.filter((l) => l.id === target).map((l) => l.kind).sort()).toEqual(["duplicate_of", "parent"]);
    expect((await edit(id, { unlink: [{ kind: "duplicate_of", target }, { kind: "parent", target }] })).status).toBe(200);
    expect((await detail(id)).relationships.links.map((l) => l.title)).toEqual(["Centre"]);
  });

  test("a sub-issue is added and removed on its parent's page, and holds the link itself", async () => {
    const parent = made["Its original"]!;
    const child = made["Target of a link"]!;
    const views = await page(parent, [
      { click: "Add a relationship" },
      { menu: "Relationship", pick: "Sub-issue" },
      { type: "Search issues by title", text: "target of" },
      { click: "Target of a link" },
      { wait: "0 of 1 closed" },
    ]);
    expect(views.at(-1)!.sections["Relationships"]).toContain("Sub-issues0 of 1 closedTarget of a link");
    expect((await detail(child)).relationships.links).toMatchObject([{ kind: "parent", id: parent }]);
    const link = withStore((store) => store.getIssue(child)!.links.find((l) => l.targetId === parent)!);
    expect(lastActor(link.id)).toEqual(HUMAN);

    const removed = await page(parent, [{ click: "Remove sub-issue Target of a link" }, { wait: "RelationshipsAddDuplicates" }]);
    expect(removed.at(-1)!.alerts).toEqual([]);
    expect((await detail(child)).relationships.links).toEqual([]);
  });

  test("a blocked issue is added with its stage and removed on the blocker's page, and holds the link itself", async () => {
    const blocker = made["Its parent"]!;
    const blocked = made["Target of a link"]!;
    await page(blocker, [
      { click: "Add a relationship" },
      { menu: "Relationship", pick: "Blocks" },
      { menu: "Blocked stage", pick: "Validation" },
      { type: "Search issues by title", text: "target of" },
      { click: "Target of a link" },
      { wait: "BlocksTarget of a linkblocks validation" },
    ]);
    expect((await detail(blocked)).relationships.links).toMatchObject([{ kind: "blocked_by", id: blocker, stage: "validation" }]);

    const removed = await page(blocker, [{ click: "Remove blocked issue Target of a link" }, { wait: "CentreDevelopment" }]);
    expect(removed.at(-1)!.sections["Relationships"]).not.toContain("Target of a link");
    expect((await detail(blocked)).relationships.links).toEqual([]);
  });

  test("a link the engine refuses says why and keeps the search", async () => {
    const view = (
      await page(made["Its blocker"]!, [
        { click: "Add a relationship" },
        { menu: "Relationship", pick: "Blocked by" },
        { type: "Search issues by title", text: "centre" },
        { click: "Centre" },
        { wait: "two issues never block each other" },
      ])
    ).at(-1)!;
    expect(view.alerts.join()).toContain("two issues never block each other");
    expect(view.values["Search issues by title"]).toBe("centre");
    expect((await detail(made["Its blocker"]!)).relationships.links).toEqual([]);
  });
});

describe("a choice made while another change of the issue is being saved", () => {
  const issueNamed = (title: string) => withStore((store) => store.createIssue(HUMAN, { title, body: "" }));
  /** What the page sent, in order, without the time each was made over. */
  const sentIn = (view: NewIssueView) => view.writes.map(({ path: at, body: { updated_at: _, ...fields } }) => [at.split("/").at(-1), fields]);
  const mostAtOnce = (views: NewIssueView[]) => Math.max(...views.map(({ running }) => running));

  test("is saved too, after it, and each field says Saving… until its own is", async () => {
    const id = issueNamed("Slow to save");
    const views = await page(id, [
      { wait: "Choose labels" },
      { holdWrites: true },
      { menu: "Assignees", pick: "ZAzax" },
      { menu: "Labels", pick: "area/tests" },
      { waitForWrites: 1 },
      { release: "oldest" },
      { wait: "Assignees saved" },
      { release: "oldest" },
      { wait: "Labels saved" },
    ]);
    expect(views[4]!.sections["Assignees"]).toStartWith("AssigneesSaving…ZAzax");
    expect(views[4]!.sections["Labels"]).toStartWith("LabelsSaving…area/tests");
    expect(views[4]!.writes).toHaveLength(1);
    expect(views[6]!.sections["Labels"]).toStartWith("LabelsSaving…area/tests");
    expect(sentIn(views.at(-1)!)).toEqual([["edit", { assignees: ["zax"] }], ["edit", { labels: ["area/tests"] }]]);
    expect(mostAtOnce(views)).toBe(1);
    const { issue } = await detail(id);
    expect(issue).toMatchObject({ assignees: ["zax"], labels: expect.arrayContaining(["area/tests"]) });
    expect(views.at(-1)!.alerts).toEqual([]);
  });

  test("goes out as one write of the last value per field, and closing the page asks first while one is not sent", async () => {
    const id = issueNamed("Chosen again and again");
    const views = await page(id, [
      { wait: "Choose labels" },
      { holdWrites: true },
      { menu: "Type", pick: "feature" },
      { menu: "Priority", pick: "Low" },
      { menu: "Labels", pick: "area/tests" },
      { menu: "Priority", pick: "High" },
      { release: "oldest" },
      { wait: "Type saved" },
      { release: "oldest" },
      { wait: "Priority saved" },
      { release: "oldest" },
      { wait: "Labels saved" },
    ]);
    expect(views[5]!.sections["Priority"]).toStartWith("PrioritySaving…Priority: High");
    expect(sentIn(views.at(-1)!).slice(0, 2)).toEqual([["edit", { type: "feature" }], ["edit", { priority: "high" }]]);
    expect(sentIn(views.at(-1)!)).toHaveLength(3);
    expect(mostAtOnce(views)).toBe(1);
    expect([views[2]!, views[5]!, views.at(-1)!].map(({ warnsOnLeave }) => warnsOnLeave)).toEqual([false, true, false]);
    expect((await detail(id)).issue).toMatchObject({ type: "feature", priority: "high", labels: expect.arrayContaining(["area/tests"]) });
  });

  test("two of one list, the second made before the first is saved, are both saved", async () => {
    const id = issueNamed("Two assignees");
    const views = await page(id, [
      { wait: "Choose labels" },
      { holdWrites: true },
      { menu: "Assignees", pick: "ZAzax" },
      { menu: "Assignees", pick: "MOmona" },
      { release: "oldest" },
      { release: "oldest" },
      { wait: "Assignees saved" },
    ]);
    expect(sentIn(views.at(-1)!)).toEqual([["edit", { assignees: ["zax"] }], ["edit", { assignees: ["zax", "mona"] }]]);
    expect((await detail(id)).issue["assignees"]).toEqual(["zax", "mona"]);
  });

  test("goes out when the one before it is refused, which says so on its own field and shows the saved value", async () => {
    const id = withStore((store) => store.createIssue(HUMAN, { title: "Holds an old label", body: "", labels: ["old one"] }));
    const views = await page(id, [
      { wait: "Choose labels" },
      { holdWrites: true },
      { menu: "Labels", pick: "area/tests" },
      { menu: "Assignees", pick: "ZAzax" },
      { release: "oldest" },
      { wait: "Not saved: old one, area/tests." },
      { release: "oldest" },
      { wait: "Assignees saved" },
    ]);
    const { sections } = views.at(-1)!;
    expect(sections["Labels"]).toStartWith("Labelsold one");
    expect(sections["Labels"]).toContain("the labels are refused");
    expect(sections["Assignees"]).not.toContain("Not saved");
    expect((await detail(id)).issue).toMatchObject({ labels: ["old one"], assignees: ["zax"] });
  });

  test("is made over the issue as it is by then, but never over another value of its own field", async () => {
    const id = issueNamed("Changed elsewhere too");
    const views = await page(id, [
      { wait: "Choose labels" },
      { holdWrites: true },
      { menu: "Type", pick: "feature" },
      { menu: "Priority", pick: "High" },
      { menu: "Assignees", pick: "ZAzax" },
      { issueEditedElsewhere: id, fields: { priority: "low" } },
      { release: "oldest" },
      { wait: "your choice was not saved: feature." },
      { wait: "your choice was not saved: High." },
      { release: "oldest" },
      { wait: "Assignees saved" },
    ]);
    expect(sentIn(views.at(-1)!)).toEqual([["edit", { type: "feature" }], ["edit", { assignees: ["zax"] }]]);
    expect(views.at(-1)!.sections["Priority"]).toContain("Priority: Low");
    expect((await detail(id)).issue).toMatchObject({ type: null, priority: "low", assignees: ["zax"] });
  });

  describe("of a list somebody else changes meanwhile", () => {
    const holding = (title: string, assignees: string[]) => withStore((store) => store.createIssue(HUMAN, { title, body: "", assignees }));
    const elsewhere = (id: string, assignees: string[]): NewIssueAction => ({ issueEditedElsewhere: id, fields: { assignees } });
    const pickMona: NewIssueAction[] = [{ menu: "Assignees", pick: "MOmona" }];
    const listsSent = (view: NewIssueView) => view.writes.map(({ body }) => body["assignees"]);
    const timesSent = (view: NewIssueView) => new Set(view.writes.map(({ body }) => body["updated_at"])).size;

    test("is saved beside what they added and removed, with one write", async () => {
      const id = holding("Two people at once", ["zax", "gone"]);
      const view = (await page(id, [{ wait: "gone" }, elsewhere(id, ["zax", "ann"]), ...pickMona, { wait: "Assignees saved" }])).at(-1)!;
      expect(listsSent(view)).toEqual([["zax", "ann", "mona"]]);
      expect((await detail(id)).issue["assignees"]).toEqual(["zax", "ann", "mona"]);
    });

    test("is worked out again over a new read when the issue changed on the way", async () => {
      const id = holding("Changed on the way", ["zax"]);
      const view = (await page(id, [{ wait: "ZAzax" }, { holdWrites: true }, ...pickMona, { waitForWrites: 1 }, elsewhere(id, ["ann"]), { release: "oldest" }, { waitForWrites: 2 }, { release: "oldest" }, { wait: "Assignees saved" }])).at(-1)!;
      expect(listsSent(view)).toEqual([["zax", "mona"], ["ann", "mona"]]);
      expect(timesSent(view)).toBe(2);
      expect((await detail(id)).issue["assignees"]).toEqual(["ann", "mona"]);
    });

    test("is refused after three sends that each came too late, and nothing of theirs is lost", async () => {
      const id = holding("Changed again and again", ["zax"]);
      const late = (sends: number, assignees: string[]): NewIssueAction[] => [{ waitForWrites: sends }, elsewhere(id, assignees), { release: "oldest" }];
      const view = (await page(id, [{ wait: "ZAzax" }, { holdWrites: true }, ...pickMona, ...late(1, ["ann"]), ...late(2, ["ben"]), ...late(3, ["cat"]), { wait: "your choice was not saved" }])).at(-1)!;
      expect(listsSent(view)).toEqual([["zax", "mona"], ["ann", "mona"], ["ben", "mona"]]);
      expect(timesSent(view)).toBe(3);
      expect(view.running).toBe(0);
      expect((await detail(id)).issue["assignees"]).toEqual(["cat"]);
    });

    for (const { menu, field, first, second } of [
      { menu: "Assignees", field: "assignees", first: { pick: "MOmona", value: "mona" }, second: { pick: "ZAzax", value: "zax" } },
      { menu: "Labels", field: "labels", first: { pick: "area/tests", value: "area/tests" }, second: { pick: "decision/needs-human", value: "decision/needs-human" } },
    ] as const) {
      /** Picks both, the second while the first is being saved, and has somebody else set the list once the first is saved. */
      const pickBoth = async (id: string, theirs: string[]) => {
        const views = await page(id, [
          { wait: "Choose labels" },
          { holdWrites: true },
          { menu, pick: first.pick },
          { menu, pick: second.pick },
          { release: "oldest" },
          { waitForWrites: 2 },
          { issueEditedElsewhere: id, fields: { [field]: theirs } },
          { release: "oldest" },
          { waitForWrites: 3 },
          { release: "oldest" },
          { wait: `${menu} saved` },
        ]);
        expect(views.at(-1)!.alerts).toEqual([]);
        return (await detail(id)).issue[field] as string[];
      };

      test(`a second pick of ${field} leaves their removal of the first, saved one`, async () => {
        const saved = await pickBoth(issueNamed(`Cleared ${field}`), []);
        expect(saved).toContain(second.value);
        expect(saved).not.toContain(first.value);
      });

      test(`a second pick of ${field} leaves their return of what the first took off`, async () => {
        const id = withStore((store) => store.createIssue(HUMAN, { title: `Returned ${field}`, body: "", [field]: [first.value] }));
        expect(await pickBoth(id, [first.value])).toEqual(expect.arrayContaining([first.value, second.value]));
      });
    }

    test("is not sent and counts as saved when they made the same choice", async () => {
      const id = holding("The same choice", ["zax"]);
      const view = (await page(id, [{ wait: "ZAzax" }, elsewhere(id, ["zax", "mona"]), ...pickMona, { wait: "Assignees saved" }])).at(-1)!;
      expect(view.writes).toEqual([]);
      expect(view.sections["Assignees"]).toContain("MOmona");
    });
  });

  test("Close Issue waits for it, and closes the issue it left", async () => {
    const id = issueNamed("Closed meanwhile");
    const views = await page(id, [
      { wait: "Choose labels" },
      { holdWrites: true },
      { menu: "Type", pick: "feature" },
      { click: "Close Issue" },
      { menu: "Priority", pick: "High" },
      { waitForWrites: 1 },
      { release: "oldest" },
      { release: "oldest" },
      { release: "oldest" },
      { wait: "Priority saved" },
    ]);
    expect(views[5]!.writes).toHaveLength(1);
    expect(sentIn(views.at(-1)!)).toEqual([["edit", { type: "feature" }], ["close", {}], ["edit", { priority: "high" }]]);
    expect(mostAtOnce(views)).toBe(1);
    expect(views.at(-1)!.alerts).toEqual([]);
    expect((await detail(id)).issue).toMatchObject({ type: "feature", state: "closed", priority: "high" });
  });

  test("the title and body editor waits for it, and saves over the issue it left", async () => {
    const id = issueNamed("Retitled meanwhile");
    const views = await page(id, [
      { wait: "Choose labels" },
      { click: "Edit" },
      { type: "Title", text: "Retitled" },
      { holdWrites: true },
      { menu: "Type", pick: "feature" },
      { click: "Save" },
      { waitForWrites: 1 },
      { release: "oldest" },
      { release: "oldest" },
      { wait: "Retitledbacklog" },
    ]);
    expect(views[6]!.writes).toHaveLength(1);
    expect(views.map(({ text }) => text).join()).not.toContain("changed since you started editing");
    expect(sentIn(views.at(-1)!)).toEqual([["edit", { type: "feature" }], ["edit", { title: "Retitled" }]]);
    expect((await detail(id)).issue).toMatchObject({ title: "Retitled", type: "feature" });
  });
});

describe("a body saved with a title while the issue moves on", () => {
  const TEXT = "One\nTwo\nThree";
  const make = (title: string) => withStore((store) => store.createIssue(HUMAN, { title, body: TEXT }));
  const save: NewIssueAction[] = [{ click: "Edit" }, { type: "Title", text: "Retitled" }, { type: "Body", text: "Mine\nTwo\nThree" }, { holdWrites: true }, { click: "Save" }];
  const late = (sends: number, id: string, fields: Record<string, string | string[]>): NewIssueAction[] => [{ waitForWrites: sends }, { issueEditedElsewhere: id, fields }, { release: "oldest" }];
  const sent = (view: NewIssueView) => view.writes.map(({ body: { updated_at: _, ...fields } }) => fields);
  const SAVE = { title: "Retitled", body: "Mine\nTwo\nThree", base: { body: TEXT } };

  test("is sent again over a new read, and what the others wrote stands", async () => {
    const id = make("Moves on once");
    const view = (await page(id, [...save, ...late(1, id, { body: "One\nTwo\nTheirs" }), { waitForWrites: 2 }, { release: "oldest" }, { wait: "Retitledbacklog" }])).at(-1)!;
    expect(sent(view)).toEqual([SAVE, SAVE]);
    expect(new Set(view.writes.map(({ body }) => body["updated_at"])).size).toBe(2);
    expect((await detail(id)).issue).toMatchObject({ title: "Retitled", body: "Mine\nTwo\nTheirs" });
  });

  test("is refused after three sends that each came too late, and the form keeps what was typed", async () => {
    const id = make("Moves on and on");
    const view = (await page(id, [...save, ...late(1, id, { assignees: ["ann"] }), ...late(2, id, { assignees: ["ben"] }), ...late(3, id, { assignees: ["cat"] }), { wait: "changed since this page read it" }])).at(-1)!;
    expect(sent(view)).toHaveLength(3);
    expect(view.values).toMatchObject({ Title: "Retitled", Body: SAVE.body });
    expect((await detail(id)).issue).toMatchObject({ title: "Moves on and on", body: TEXT });
  });

  test("is not sent again once the title changed elsewhere, which stays", async () => {
    const id = make("Theirs to rename");
    const view = (await page(id, [...save, ...late(1, id, { title: "Theirs" }), { wait: "Changed elsewhere since you were shown it (title)" }])).at(-1)!;
    expect(sent(view)).toHaveLength(1);
    expect(view.values).toMatchObject({ Title: "Retitled", Body: SAVE.body });
    expect((await detail(id)).issue).toMatchObject({ title: "Theirs", body: TEXT });
  });
});

test("a feature branch tmb found merged itself shows its newest pull request as merged", async () => {
  withStore((store) => store.updateFeature(PLANNER, ids.featureId, { state: "merged" }));
  expect((await detail(ids.issueId)).pull_requests.map((p) => [p.url.split("/").at(-1), p.state])).toEqual([["11", "merged"], ["12", "open"]]);
});
