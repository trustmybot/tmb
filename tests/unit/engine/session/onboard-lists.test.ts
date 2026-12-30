// The lists a project's remotes hold: what is read and kept, what setup recommends with no question,
// an older session's card and what each answer to it writes, and what then follows the remote. The remote's answers are stubbed.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { DEFAULT_LABEL_LIST, type LabelList, labelsInForce, handleEvent, keptRemoteLists, readSettings, type RemoteLists, type RemoteListsReader, writeSetting } from "../../../../src/engine/index.ts";
import { onboardAnswer, onboardQuestions, settingsGet, settingsSet } from "../../../../src/engine/tools/handlers/index.ts";
import { listsReads } from "../../../../src/engine/session/index.ts";
import { olderSessionQuestions } from "../../../lib/setup-questions.ts";
import { context, HUMAN, PLANNER, project, questionUi, setUpEachTest, store } from "../../../lib/onboard-fixtures.ts";

setDefaultTimeout(30_000);
setUpEachTest();

/** What the test reads of the cards a host's question tool is given, and a host's limit on a card's header. */
type Cards = { cards: { questions: { header: string; question: string; options: { label: string; description: string }[] }[] }[] };
const HEADER_LENGTH = 12;

const lists = (names: string[], rest: Partial<RemoteLists> = {}): RemoteLists => ({
  labels: names.map((name) => ({ name, description: `${name}.` })),
  types: [{ name: "Bug", description: "Broken." }],
  fields: [],
  openMilestone: false,
  ...rest,
});
const OWN = lists(["needs design", "needs-triage", "area/web"]);
const STOCK = lists(["bug", "wontfix"]);
const TMB = lists(["status/triage", "theme/tech-debt"]);

function origin(dir: string, name: string): void {
  execFileSync("git", ["-C", dir, "remote", "add", "origin", `https://github.com/me/${name}.git`]);
}

/** A workspace of the named repos, each with an origin of its own name. */
function workspace(...names: string[]): void {
  for (const name of names) {
    mkdirSync(path.join(project, name));
    execFileSync("git", ["init", "-q", "-b", "main", path.join(project, name)]);
    origin(path.join(project, name), name);
  }
  writeSetting(store, HUMAN, "repos", Object.fromEntries(names.map((name) => [name, { base_branch: "main" }])));
}

/** A remote that answers by the repo's folder name, or the project's own as `.`; a repo it does not hold is unreadable. */
const remote =
  (answers: Record<string, RemoteLists>): RemoteListsReader =>
  async (dir) => {
    const found = answers[dir === project ? "." : path.basename(dir)];
    return found === undefined ? { ok: false, why: "no network" } : { ok: true, lists: found };
  };

const ask = (answers: Record<string, RemoteLists>, more: { unattended?: boolean } = {}) => onboardQuestions(store, PLANNER, {}, { ...context(more), remoteLists: remote(answers) });
/** The card an older session showed on the lists read, once settings_questions asked nothing about them. */
const cardOf = (result: Awaited<ReturnType<typeof ask>>) => {
  expect(result.ask).toBeUndefined();
  const layout = questionUi.layOut(olderSessionQuestions(store, project, { lists: listsReads(store, project, readSettings(store)) })) as Cards;
  return layout.cards.flatMap((card) => card.questions).filter((question) => question.header === "Lists");
};
const answer = (value: "remote" | "tmb") => onboardAnswer(store, PLANNER, { answers: { lists: value } }, context());

describe("one repo", () => {
  test("with its own lists follows them by default, as an older card recommends first", async () => {
    origin(project, "app");
    const result = await ask({ ".": OWN });
    expect(result.recommended).toMatchObject({ labels: "remote", types: "remote" });
    const [card, ...others] = cardOf(result);
    expect(others).toEqual([]);
    expect(card!.question).toBe(
      "tmb found: this repo: 3 labels, 1 type; needs-triage counts as tmb's status/triage. Which issue lists should tmb use? Nothing on GitHub changes.",
    );
    expect(card!.options).toEqual([
      { label: "The lists on GitHub (Recommended)", description: "Your own lists, as they are" },
      { label: "tmb's own lists", description: "tmb's default labels, on this machine alone" },
    ]);
    expect(card!.header.length).toBeLessThanOrEqual(HEADER_LENGTH);
    expect(keptRemoteLists(store, "github.com/me/app")!.lists).toEqual(OWN);
  });

  test("picking the remote's writes the word, not the lists, and is not asked again", async () => {
    origin(project, "app");
    await ask({ ".": OWN });
    expect(answer("remote")).toEqual({ stored: ["Lists"], unchanged: [] });
    const settings = readSettings(store);
    expect([settings.labels, settings.types, settings.fields]).toEqual(["remote", "remote", null]);
    expect(labelsInForce(store, settings).list.other).toEqual({ "needs design": "needs design." });
    expect(cardOf(await ask({ ".": OWN }))).toEqual([]);
  });

  test("with stock lists takes tmb's by default; picking tmb's writes the default list", async () => {
    origin(project, "app");
    const result = await ask({ ".": STOCK });
    expect(result.recommended.labels).toEqual(DEFAULT_LABEL_LIST);
    expect(result.recommended.types).toBeUndefined();
    const [card] = cardOf(result);
    expect(card!.options.map((option) => option.label)).toEqual(["tmb's own lists (Recommended)", "The lists on GitHub"]);
    answer("tmb");
    expect(readSettings(store).labels).toEqual(DEFAULT_LABEL_LIST);
    expect(readSettings(store).types).toBeNull();
    expect(cardOf(await ask({ ".": STOCK }))).toEqual([]);
  });

  test("with tmb's labels is asked nothing, and is recommended to follow them", async () => {
    origin(project, "app");
    const result = await ask({ ".": TMB });
    expect(cardOf(result)).toEqual([]);
    expect(result.recommended).toMatchObject({ labels: "remote", types: "remote" });
    expect(result.no_question).toContain("`labels`, `types` as given");
    const { labels, types } = result.recommended;
    const view = settingsSet(store, PLANNER, { labels, types }, context());
    expect(view.settings.labels).toBe("remote");
    expect(Object.keys(settingsGet(store, PLANNER, {}, context()).labels.list.groups)).toEqual(["status", "theme"]);
  });

  test("does not overwrite types already set", async () => {
    origin(project, "app");
    writeSetting(store, HUMAN, "types", { Epic: "Big." });
    await ask({ ".": OWN });
    answer("remote");
    expect(readSettings(store).types).toEqual({ Epic: "Big." });
  });

  test("with no remote is not asked, and is named", async () => {
    const result = await ask({ ".": OWN });
    expect(cardOf(result)).toEqual([]);
    expect(result.unread_lists).toContain("this repo (it has no GitHub remote)");
  });

  test("whose remote fails, hangs or throws is not asked, is named, and fails nothing", async () => {
    origin(project, "app");
    expect((await ask({})).unread_lists).toContain("this repo (no network)");
    const hangs = await onboardQuestions(store, PLANNER, {}, { ...context(), remoteLists: () => new Promise(() => {}), remoteListsTimeoutMs: 20 });
    expect(hangs.unread_lists).toContain("did not answer within");
    const throws = await onboardQuestions(store, PLANNER, {}, { ...context(), remoteLists: () => Promise.reject(new Error("boom")) });
    expect(throws.unread_lists).toContain("boom");
    expect(cardOf(throws)).toEqual([]);
  });

  test("in an unattended run is not read", async () => {
    origin(project, "app");
    let reads = 0;
    const result = await onboardQuestions(store, PLANNER, {}, { ...context({ unattended: true }), remoteLists: async () => (reads++, { ok: true, lists: TMB }) });
    expect(reads).toBe(0);
    expect(result.recommended.labels).toBeUndefined();
  });

  test("has the session start say the lists are not set, only once lists were read", async () => {
    origin(project, "app");
    const start = () => handleEvent({ type: "session-start", projectDir: project, unattended: false }).context;
    expect(start()).not.toContain("Which issue lists to use");
    await ask({ ".": OWN });
    expect(start()).toContain("Which issue lists to use");
    answer("tmb");
    expect(start()).not.toContain("Which issue lists to use");
  });
});

describe("a workspace", () => {
  test("of repos that differ gets each repo's own default, and an older card names those that hold the same together", async () => {
    workspace("api", "web", "old", "gone", "kit");
    const result = await ask({ api: OWN, web: OWN, old: STOCK, kit: TMB });
    const [card, ...others] = cardOf(result);
    expect(others).toEqual([]);
    expect(card!.question).toContain("tmb found: api, web: 3 labels, 1 type; old: 2 labels, 1 type; needs-triage counts");
    expect(card!.question).not.toContain("kit");
    expect(card!.options[0]!.description).toBe("Own lists are kept, stock repos take tmb's");
    expect(result.unread_lists).toContain("gone (no network)");
    expect(Object.keys(result.recommended.repos!).toSorted()).toEqual(["api", "kit", "old", "web"]);
    for (const name of ["api", "web", "kit"]) expect(result.recommended.repos![name]).toMatchObject({ base_branch: "main", labels: "remote", types: "remote" });
    expect(result.recommended.repos!.old).toEqual({ base_branch: "main", labels: DEFAULT_LABEL_LIST });
    answer("remote");
    const repos = readSettings(store).repos!;
    expect(labelsInForce(store, readSettings(store), "api").list.other).toHaveProperty("needs design");
    expect([repos.api!.labels, repos.web!.types]).toEqual(["remote", "remote"]);
    expect(repos.old!.labels).toEqual(DEFAULT_LABEL_LIST);
    expect(repos.old!.types).toBeUndefined();
    expect(repos.gone!.labels).toBeUndefined();
    expect(repos.kit!.labels).toBeUndefined();
    expect(readSettings(store).labels).toBeNull();
    settingsSet(store, PLANNER, { repos: result.recommended.repos }, context());
    expect(readSettings(store).repos!.kit!.labels).toBe("remote");
    expect(readSettings(store).repos!.api!.labels).toBe("remote");
  });

  test("of stock repos alone gives each its own stock lists when the remote's are picked", async () => {
    workspace("api", "web");
    await ask({ api: STOCK, web: lists(["bug"]) });
    answer("remote");
    const repos = readSettings(store).repos!;
    expect([repos.api!.labels, repos.web!.labels]).toEqual(["remote", "remote"]);
    expect(Object.keys(labelsInForce(store, readSettings(store), "api").list.other!)).toEqual(["bug", "wontfix"]);
    expect(Object.keys(labelsInForce(store, readSettings(store), "web").list.other!)).toEqual(["bug"]);
  });
});

test("the card names the first differing groups, repos and triage labels, and counts the rest", async () => {
  const many = Array.from({ length: 20 }, (_, index) => `repo${index + 10}`);
  const same = Array.from({ length: 10 }, (_, index) => `same${index}`);
  workspace(...many, ...same);
  const answers = Object.fromEntries([
    ...many.map((name, index) => [name, lists(["needs triage", ...Array.from({ length: index + 1 }, (_, n) => `own${n}`)])]),
    ...same.map((name) => [name, lists(["a"])]),
  ]);
  const [card] = cardOf(await ask(answers));
  expect(card!.question.length).toBeLessThan(500);
  expect(card!.question).toContain("26 more repos with other lists");
  const [again] = cardOf(await ask(Object.fromEntries(Object.keys(answers).map((name) => [name, OWN]))));
  expect(again!.question).toContain("and 26 more: 3 labels, 1 type");
});
