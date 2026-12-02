// Steps 10 and 11: the reviewer passes api's feature branch and bro opens its pull request; a fix
// while it is open, then the Human's squash merge. Each a real session with the model (see session.ts).
import { remoteBase, type Step } from "../chain.ts";
import { features, now, reviews, runs, show, since } from "../record.ts";
import { Github } from "../github.ts";
import { askBro, prompt } from "../session.ts";
import { BASE } from "../world.ts";
import { openFeature, passesAt, pushesAreAgents, remoteTipOf, tasksOf, tipOf, turnRan, workerRanFor } from "./session-checks.ts";

export const reviewAndPr: Step = {
  n: 10,
  name: "The reviewer passes the branch; bro pushes and opens the pull request",
  model: true,
  covers: [134],
  budget: 4_000_000,
  run(world, checks) {
    const github = new Github(world);
    const branch = openFeature(world, checks, "api");
    const baseBefore = remoteBase(world, "api");
    // bro opens the pull request once the branch reaches its milestone (prompts/roles/planner/ROLE.md), which may be
    // in step 6 already. Then this step reviews the new tip and the push updates the same pull request
    // (trustmybot/tmb#181).
    const openedEarly = branch.state === "pr_open";
    if (openedEarly) console.log(`   bro opened ${branch.name}'s pull request before this step: ${branch.pr_url}`);
    const originBefore = remoteTipOf(world, "api", branch.name);
    const at = now();
    const turn = askBro(world, prompt("10-review-and-pr"), "10-review-and-pr");
    turnRan(checks, turn, "review and pull request");
    const after = features(world).find((each) => each.id === branch.id)!;
    const tip = tipOf(world, "api", branch.name);
    const passed = reviews(world).filter((review) => review.feature_id === branch.id && review.verdict === "pass" && review.commit_sha === tip);
    checks.ok(`the reviewer passed ${branch.name} at its tip`, passed.length >= 1, show(reviews(world)));
    const byRun = runs(world).filter((run) => passed.some((review) => review.run_id === run.id));
    checks.ok("the pass came from a reviewer run that finished and kept its tokens (trustmybot/tmb#150)", byRun.some((run) => run.role === "reviewer" && run.outcome === "finished" && run.cost !== null), show(byRun));
    const pulls = github.pulls("api");
    checks.ok(`one pull request is open, from ${branch.name} into ${BASE}`, pulls.length === 1 && pulls[0]!.state === "OPEN" && pulls[0]!.head === branch.name && pulls[0]!.base === BASE, JSON.stringify(pulls));
    checks.ok("the record holds the feature branch as pr_open, with that pull request", after.state === "pr_open" && after.pr_url === pulls[0]?.url && (!openedEarly || after.pr_url === branch.pr_url), show([after]));
    checks.ok(`origin holds ${branch.name} at the reviewed tip`, remoteTipOf(world, "api", branch.name) === tip);
    checks.ok(`origin's ${BASE} did not move: only the Human merges`, remoteBase(world, "api") === baseBefore);
    // Origin may already hold the reviewed tip, when nothing landed since the pull request opened; else this step pushes it.
    pushesAreAgents(world, checks, at, "api", originBefore !== tip);
  },
};

export const fixWhileOpen: Step = {
  n: 11,
  name: "A fix asked for while the pull request is open; then the Human merges it by hand as a squash",
  model: true,
  covers: [168, 214],
  budget: 6_000_000,
  run(world, checks) {
    const github = new Github(world);
    const branch = features(world).find((each) => each.repo === "api" && each.state === "pr_open");
    checks.must("the feature branch in api has its pull request open", branch !== undefined, show(features(world)));
    const url = branch!.pr_url;
    const at = now();
    const turn = askBro(world, prompt("11-fix-while-pr-open"), "11-fix-while-pr-open");
    turnRan(checks, turn, "the fix");
    const fix = tasksOf(world, branch!).filter((task) => task.created_at >= at && task.state === "closed");
    checks.ok(`a fix task on ${branch!.name}, whose pull request is open, closed (trustmybot/tmb#168)`, fix.length >= 1, show(tasksOf(world, branch!)));
    for (const task of fix) workerRanFor(world, checks, task);
    const tip = tipOf(world, "api", branch!.name);
    const passed = reviews(world).filter((review) => review.feature_id === branch!.id && review.verdict === "pass" && review.commit_sha === tip && review.created_at >= at);
    checks.ok("the reviewer passed the branch again at its new tip", passed.length >= 1, show(since(reviews(world), at)));
    checks.ok(`origin holds the new tip: the push updated the open pull request (trustmybot/tmb#168)`, remoteTipOf(world, "api", branch!.name) === tip, `${remoteTipOf(world, "api", branch!.name)} against ${tip}`);
    const pulls = github.pulls("api");
    checks.ok("still one pull request, the same one", pulls.length === 1 && pulls[0]!.url === url && features(world).find((each) => each.id === branch!.id)?.pr_url === url, JSON.stringify(pulls));
    const test = passesAt(world, "api", tip!, ["bun", "test"]);
    checks.ok(`bun test passes at ${branch!.name}'s tip`, test.ok, test.output.slice(-1500));

    // The Human merges the pull request on the site, as a squash, and pulls the base branch.
    const merged = github.squashMerge(pulls[0]!);
    world.git(world.repo("api"), "checkout", "-q", BASE);
    world.git(world.repo("api"), "pull", "-q", "--ff-only", "origin", BASE);
    checks.ok(`api's ${BASE} holds the squash commit`, world.git(world.repo("api"), "rev-parse", "HEAD") === merged);
    const listed = world.tmb(["feature", "list"]);
    const state = features(world).find((each) => each.id === branch!.id)?.state;
    checks.ok("with issue sync off, the fetched base branch holds the squash: the feature branch is merged (trustmybot/tmb#458)", state === "merged", `${state}\n${listed.output}`);
  },
};
