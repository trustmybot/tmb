// The two tools of onboard's questionnaire (trustmybot/tmb#535): settings_questions, which gives tmb's
// defaults and the questions the planner may pick, and settings_answer, which takes older cards' answers too. The workflow is no question: the planner applies it with
// settings_set (the Human, 2026-12-01: "don't ask user questions, the Planner recommend").
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { OPERATIONS, onboardAnswer, onboardQuestions, settingsSet } from "../../../../../src/engine/tools/handlers/index.ts";
import { DEFAULT_LABEL_LIST, keepBackfillAccount, type Question, type TextLayout, readSettings, type RemoteLists, syncerRuns, syncOf, writeSetting } from "../../../../../src/engine/index.ts";
import { emptyRepo } from "../../../../lib/project.ts";
import { LOGINS, olderSessionQuestions, severalLogins, type Shown, signedIn as signedInTo } from "../../../../lib/setup-questions.ts";
import { configFilePath, registerHostModels, type RoleModel } from "../../../../../src/engine/workspace/index.ts";
import { ADVICE, type CardLayout, context, HUMAN, PLANNER, project, questionUi, refusal, setUpEachTest, store, WORKER } from "../../../../lib/onboard-fixtures.ts";

setDefaultTimeout(30_000);
setUpEachTest();

/** A PATH that starts with Rust's tools, so the suggestions are the same on every machine. */
const machinePath = process.env.PATH;
let tools: string;
beforeAll(() => {
  tools = mkdtempSync(path.join(tmpdir(), "tmb-onboard-tools-"));
  for (const tool of ["cargo", "cargo-clippy", "cargo-fmt"]) writeFileSync(path.join(tools, tool), "#!/bin/sh\n", { mode: 0o755 });
  process.env.PATH = `${tools}${path.delimiter}${machinePath}`;
});
afterAll(() => {
  process.env.PATH = machinePath;
  rmSync(tools, { recursive: true, force: true });
});

describe("settings_questions", () => {
  const LISTS: RemoteLists = { labels: [{ name: "own", description: null }], types: null, fields: null, openMilestone: null };

  test("gives no card in a new project with one login, five local models and three hosts, searches no model server, and recommends the account, sync and lists", async () => {
    execFileSync("git", ["-C", project, "remote", "add", "origin", "https://github.com/octo/shop.git"]);
    writeSetting(store, HUMAN, "host_roles", { "host-a": "planner", "host-b": "planner", "host-c": "planner" });
    registerHostModels("host-a", { takesServer: true });
    try {
      let searches = 0;
      const models = Array.from({ length: 5 }, (_, at) => ({ model: `m-${at}`, toolsKnown: true }));
      const on = {
        ...context(),
        modelAdvice: ADVICE,
        localModels: async () => (searches++, [{ name: "Ollama", url: "http://127.0.0.1:11434", models, excluded: [] }]),
        remoteLists: async () => ({ ok: true as const, lists: { ...LISTS, viewer: { login: "octo", belongs: true } } }),
      };
      const result = await onboardQuestions(store, PLANNER, {}, on);
      expect(result.ask).toBeUndefined();
      expect(result.may_ask!.map(({ group, questions }) => [group, questions.map(({ id }) => id)])).toEqual([
        ["remote", ["base_branch", "account", "issue_sync", "lists"]],
        ["workspace", ["checks", "shared_folders"]],
      ]);
      expect(result.then).toContain("Else ask nothing, and never fill a group for its own sake");
      expect(result.recommended).toEqual({ account: ["octo"], sync: { preset: "all-activity" }, labels: "remote", base_branch: "trunk", checks: ["cargo test", "cargo fmt --check", "cargo clippy"] });
      expect(result.no_question).toContain("Set `account`, `sync`, `labels` as given");
      expect(result.no_question).toContain("Tell the user what you applied and why, and that you change any of it when they ask.");
      expect(searches).toBe(0);
      expect(JSON.parse(JSON.stringify(result))).toEqual(result);

      settingsSet(store, PLANNER, { ...result.recommended }, context());
      const again = await onboardQuestions(store, PLANNER, {}, on);
      expect(again).toMatchObject({ may_ask: [{ group: "workspace", questions: [{ id: "shared_folders" }] }], recommended: {} });
      expect(again.no_question).toBeUndefined();
    } finally {
      registerHostModels("host-a", {});
    }
  });

  test("says of each question what tmb sets, null for no value, and what it found", async () => {
    severalLogins(store, project);
    const [remote] = (await onboardQuestions(store, PLANNER, {}, context())).may_ask!;
    expect(remote!.questions.slice(0, 2)).toEqual([
      { id: "account", question: "Which GitHub login is yours?", sets: null, found: [`gh is signed in as several logins: ${LOGINS.join(", ")}`] },
      { id: "issue_sync", question: "How much of the GitHub repo should tmb bring in?", sets: "all-activity", found: [expect.any(String)] },
    ]);
  });

  test("says that the planner is to name the shared folders", async () => {
    const [workspace] = (await onboardQuestions(store, PLANNER, {}, context())).may_ask!;
    expect(workspace).toEqual({
      group: "workspace",
      questions: [
        { id: "checks", question: "Which commands must pass before work is accepted?", sets: ["cargo test", "cargo fmt --check", "cargo clippy"], found: ["it is usual for Rust, and not tried here yet"] },
        { id: "shared_folders", question: "Which folders should each copy of the code share?", sets: null, found: [expect.stringContaining("install step")] },
      ],
    });
  });

  test("a project with no remote has no remote group, and one of its ids is refused", async () => {
    const { may_ask } = await onboardQuestions(store, PLANNER, {}, context());
    expect(may_ask!.map(({ group }) => group)).toEqual(["workspace"]);
    await expect(onboardQuestions(store, PLANNER, { ask: ["base_branch"] }, context())).rejects.toThrow("base_branch: no question that may be asked now. They are checks, shared_folders.");
  });

  test("lays out the ids picked in their groups, the remote's first and in rank order, and keeps recommending the rest", async () => {
    severalLogins(store, project);
    const result = await onboardQuestions(store, PLANNER, { ask: ["checks:web", "issue_sync", "account"] }, context());
    expect(result.may_ask).toBeUndefined();
    const ask = result.ask as Shown<CardLayout>;
    expect(ask.map(({ group, show }) => [group, show.cards.flatMap((card) => card.questions).map((question) => question.header)])).toEqual([
      ["remote", ["Account", "Issue sync"]],
      ["workspace", ["web checks"]],
    ]);
    expect(ask[0]!.show.tool).toBe("made_up_question_tool");
    expect(result.no_question).toContain("Apply `recommended` with settings_set, without what you ask the user.");
    expect(result.then).toContain("all of them before you store anything, then pass all their answers to settings_answer in one call, or some earlier where a group's how says so");
    // It is one JSON document: what the tool server sends is its text.
    expect(JSON.parse(JSON.stringify(result))).toEqual(result);
  });

  test("takes four of each group, and refuses a fifth of one and an unknown id", async () => {
    severalLogins(store, project);
    const remote = ["account", "issue_sync"];
    const four = ["checks:api", "checks:web", "shared_folders:api", "shared_folders:web"];
    const { ask } = await onboardQuestions(store, PLANNER, { ask: [...four, ...remote] }, context({ ui: "as-given" }));
    expect((ask as Shown<Question[]>).map(({ show }) => show.map(({ id }) => id))).toEqual([remote, four]);
    for (const id of ["workflow", "role_model:worker", "host_billing:host-a", "push_gate"]) {
      await expect(onboardQuestions(store, PLANNER, { ask: [id] }, context())).rejects.toThrow(`${id}: no question that may be asked now. They are account, issue_sync, checks:api`);
    }
    writeSetting(store, HUMAN, "repos", { api: { base_branch: "main" }, web: { base_branch: "main" }, docs: { base_branch: "main" } });
    await expect(onboardQuestions(store, PLANNER, { ask: [...four, "checks:docs"] }, context())).rejects.toThrow("the workspace group takes at most 4 questions, and 5 are picked");
  });

  test("the base branch, checks and shared folders picked are stored by settings_answer, for the project or for a repo of a workspace", async () => {
    execFileSync("git", ["-C", project, "remote", "add", "origin", "https://github.com/octo/shop.git"]);
    const ids = ["base_branch", "checks", "shared_folders"];
    const { ask } = await onboardQuestions(store, PLANNER, { ask: ids }, context({ ui: false }));
    expect((ask as Shown<TextLayout>).flatMap(({ show }) => Object.values(show.ids))).toEqual(ids);
    const given = { base_branch: "release", checks: ["cargo test", "make lint"], shared_folders: ["node_modules"] };
    expect(onboardAnswer(store, PLANNER, { answers: given }, context({ ui: false }))).toEqual({ stored: ["Base branch", "Checks", "Shared folders"], unchanged: [] });
    expect(readSettings(store)).toMatchObject(given);
    expect(onboardAnswer(store, PLANNER, { answers: { base_branch: "release", checks: "No checks" } }, context({ ui: false }))).toEqual({ stored: ["Checks"], unchanged: ["Base branch"] });
    expect(readSettings(store).checks).toEqual([]);

    writeSetting(store, HUMAN, "repos", { api: { base_branch: "dev", account: "ann" }, web: { base_branch: "dev" } });
    onboardAnswer(store, PLANNER, { answers: { "base_branch:web": "main", "checks:web": ["make"], "shared_folders:api": ["node_modules"] } }, context({ ui: false }));
    expect(readSettings(store).repos).toEqual({ api: { base_branch: "dev", account: ["ann"], shared_folders: ["node_modules"] }, web: { base_branch: "main", checks: ["make"] } });
  });

  test("a base branch name git does not allow is refused by settings_answer and settings_set, for the project and a repo, and one stored before stays", () => {
    const on = context({ ui: false });
    for (const name of ["main, dev", "main (stored now): Where pull requests go today, dev", "a..b", "@{-1}"]) {
      expect(refusal(() => onboardAnswer(store, PLANNER, { answers: { base_branch: name } }, on)).message, name).toMatch(/base branch.*Nothing was stored/i);
      expect(refusal(() => settingsSet(store, PLANNER, { base_branch: name }, on)).message, name).toContain("the base branch must be one name that git allows");
    }
    expect(readSettings(store).base_branch).toBeNull();
    expect(onboardAnswer(store, PLANNER, { answers: { base_branch: "a b", checks: "make" } }, on)).toMatchObject({ stored: ["Checks"], refused: [{ id: "base_branch" }] });
    onboardAnswer(store, PLANNER, { answers: { base_branch: "release/1.0" } }, on);
    expect(readSettings(store).base_branch).toBe("release/1.0");
    expect(settingsSet(store, PLANNER, { base_branch: "team/dev" }, on).changed).toEqual(["base_branch"]);

    const file = configFilePath(store.folder);
    writeFileSync(file, readFileSync(file, "utf8").replace('"team/dev"', '"old name"'));
    settingsSet(store, PLANNER, { checks: ["make lint"] }, on);
    expect(onboardAnswer(store, PLANNER, { answers: { base_branch: "old name" } }, on)).toEqual({ stored: [], unchanged: ["Base branch"] });
    expect(readSettings(store)).toMatchObject({ base_branch: "old name", checks: ["make lint"] });

    writeSetting(store, HUMAN, "repos", { api: { base_branch: "dev" } });
    expect(refusal(() => onboardAnswer(store, PLANNER, { answers: { "base_branch:api": "main, dev" } }, on)).message).toContain("the repo api's base branch must be one name");
    expect(refusal(() => settingsSet(store, PLANNER, { repos: { api: { base_branch: "main, dev" } } }, on)).message).toContain("the repo api's base branch must be one name");
    onboardAnswer(store, PLANNER, { answers: { "base_branch:api": "release/2" } }, on);
    expect(readSettings(store).repos).toEqual({ api: { base_branch: "release/2" } });
  });

  test("an unattended run is asked nothing, whatever it picks", async () => {
    severalLogins(store, project);
    for (const input of [{}, { ask: ["account"] }]) {
      const result = await onboardQuestions(store, PLANNER, input, context({ unattended: true }));
      expect(result).toMatchObject({ may_ask: [], recommended: {} });
      expect(result.ask).toBeUndefined();
    }
  });

  test("keeps a sync the user set, by a preset, sync off or a kind's own keys", async () => {
    for (const sync of [{ preset: "ignore" }, { enabled: false }, { pull_requests: { enabled: false } }] as const) {
      writeSetting(store, HUMAN, "sync", sync as never);
      expect((await onboardQuestions(store, PLANNER, {}, context())).recommended.sync).toBeUndefined();
    }
    writeSetting(store, HUMAN, "sync", { mentions_from: "members" });
    const { sync } = (await onboardQuestions(store, PLANNER, {}, context())).recommended;
    settingsSet(store, PLANNER, { sync }, context());
    expect(readSettings(store).sync).toEqual({ preset: "all-activity", mentions_from: "members" });
  });

  test("recommends tmb's own lists where the remote holds only stock ones, as settings_set takes them", async () => {
    execFileSync("git", ["-C", project, "remote", "add", "origin", "https://github.com/octo/shop.git"]);
    const stock = { ...LISTS, labels: [{ name: "bug", description: null }] };
    const { labels } = (await onboardQuestions(store, PLANNER, {}, { ...context(), remoteLists: async () => ({ ok: true, lists: stock }) })).recommended;
    expect(labels).toEqual(DEFAULT_LABEL_LIST);
    settingsSet(store, PLANNER, { labels }, context());
    expect(readSettings(store).labels).toEqual(DEFAULT_LABEL_LIST);
  });

  test("the tool's description, the reference, the flow and the skill name the same defaults, and none names billing as asked", () => {
    const DEFAULTS = [/account/i, /issue sync/i, /whose mentions count/i, /issue lists/i];
    /** The one line of a doc that holds `mark`. */
    const line = (file: string, mark: string): string => {
      const found = readFileSync(path.resolve(import.meta.dir, "../../../../..", file), "utf8").split("\n").filter((each) => each.includes(mark));
      expect(found, `${file}: ${mark}`).toHaveLength(1);
      return found[0]!;
    };
    const texts = {
      description: OPERATIONS.settings_questions.description,
      "the reference's list": line("docs/reference/README.md", "**It sets without asking "),
      "the reference's table": line("docs/reference/README.md", "| `settings_questions` | "),
      flow: line("docs/flows/2_ONBOARD.md", "Planner sets the defaults"),
      skill: line("prompts/skills/tmb-onboarding/SKILL.md", "Wait for: tmb's `recommended` values"),
    };
    for (const [where, text] of Object.entries(texts)) {
      expect(DEFAULTS.filter((one) => !one.test(text)).map(String), where).toEqual([]);
      expect(text, where).not.toMatch(/billed|billing/);
    }
  });

  test("takes the ids to ask and as_text: no recommend and no repos", async () => {
    expect(Object.keys(OPERATIONS.settings_questions.inputSchema.properties ?? {})).toEqual(["ask", "as_text"]);
    await expect(onboardQuestions(store, PLANNER, { recommend: { workflow: { preset: "one-per-task", why: "x" } } }, context())).rejects.toMatchObject({ code: "invalid_input" });
    await expect(onboardQuestions(store, PLANNER, { repos: ["api"] }, context())).rejects.toMatchObject({ code: "invalid_input" });
  });

  test("in an unattended run, gives nothing to ask, and still has the planner apply the recommended values", async () => {
    const result = await onboardQuestions(store, PLANNER, {}, context({ unattended: true }));
    expect(result.ask).toBeUndefined();
    expect(result.then).toContain("No one can answer in this run");
    expect(result.recommended).toEqual({ base_branch: "trunk", checks: ["cargo test", "cargo fmt --check", "cargo clippy"] });
    expect(result.no_question).toContain("Apply `recommended`");
  });
});

describe("settings_answer", () => {
  /** The Human's picks on an older session's cards: each question's text with the label picked. */
  async function picks(labels: Record<string, string>): Promise<Record<string, string>> {
    const layout = questionUi.layOut(olderSessionQuestions(store, project)) as CardLayout;
    const answers: Record<string, string> = {};
    for (const question of layout.cards.flatMap((card) => card.questions)) {
      const topic = Object.keys(labels).find((name) => question.header === name || question.header.startsWith(`${name} `));
      const option = topic === undefined ? undefined : question.options.find((candidate) => candidate.label.startsWith(labels[topic]!));
      if (option !== undefined) answers[question.question] = option.label;
    }
    return answers;
  }

  test("stores every answer in one call, recorded as the caller's", async () => {
    const result = onboardAnswer(store, PLANNER, { answers: await picks({ "Issue sync": "Ignore" }) }, context());
    expect(result).toEqual({ stored: ["Issue sync"], unchanged: [] });
    expect(readSettings(store)).toMatchObject({ sync: { preset: "ignore" } });
    expect(store.listSettingChanges().map((change) => change.createdBy)).toEqual([PLANNER]);
    // The same answer again changes nothing.
    expect(onboardAnswer(store, PLANNER, { answers: await picks({ "Issue sync": "Ignore" }) }, context())).toEqual({ stored: [], unchanged: ["Issue sync"] });
  });

  test("takes answers by question id too", () => {
    onboardAnswer(store, PLANNER, { answers: { issue_sync: "ignore" } }, context({ ui: false }));
    expect(readSettings(store).sync).toEqual({ preset: "ignore" });
    onboardAnswer(store, PLANNER, { answers: { issue_sync: "all-activity" } }, context({ ui: false }));
    expect(readSettings(store).sync).toEqual({ preset: "all-activity" });
  });

  test("refuses an answer under workflow, workflow:<repo> or review_mode, and stores the one beside it", () => {
    for (const id of ["workflow", "workflow:api", "review_mode", "review_mode:api"]) {
      const refused = refusal(() => onboardAnswer(store, PLANNER, { answers: { [id]: "one-per-task" } }, context({ ui: false })));
      expect(refused.code).toBe("invalid_input");
      expect(refused.message).toBe(
        `${id.split(":", 1)[0]} is no question: there is nothing to choose. Nothing was stored.`,
      );
    }
    expect(store.listSettingChanges()).toEqual([]);
    expect(onboardAnswer(store, PLANNER, { answers: { workflow: "one-per-task", issue_sync: "ignore" } }, context({ ui: false }))).toEqual({
      stored: ["Issue sync"],
      unchanged: [],
      refused: [{ why: "workflow is no question: there is nothing to choose." }],
    });
  });

  test("takes no recommend", () => {
    expect(refusal(() => onboardAnswer(store, PLANNER, { answers: { issue_sync: "ignore" }, recommend: {} }, context({ ui: false }))).code).toBe("invalid_input");
    expect(readSettings(store).sync).toBeNull();
  });

  test("with no answer it can store, is an error that says why", () => {
    const refused = refusal(() => onboardAnswer(store, PLANNER, { answers: { issue_sync: "sometimes" } }, context({ ui: false })));
    expect(refused.code).toBe("invalid_input");
    expect(refused.message).not.toContain("sometimes");
    expect(refused.message).toStartWith('Issue sync: what was given is not an answer to "How much of the GitHub repo should tmb bring in?"');
    expect(refused.message).toContain("Its answers are: All activity, Participating, Ignore.");
    expect(refused.message).toEndWith("Nothing was stored.");
    expect(readSettings(store).sync).toBeNull();
    expect(store.listSettingChanges()).toEqual([]);
    // A question that is not on the cards, and a call with no answer, are refused the same way.
    expect(refusal(() => onboardAnswer(store, PLANNER, { answers: { "Which colour?": "blue" } }, context())).code).toBe("invalid_input");
    expect(refusal(() => onboardAnswer(store, PLANNER, { answers: { "base_branch:api": "main" } }, context({ ui: false }))).message).toContain("is not one of the questions settings_questions gave");
    expect(refusal(() => onboardAnswer(store, PLANNER, { answers: {} }, context())).message).toContain("needs at least one answer");
    expect(readSettings(store).sync).toBeNull();
  });

  test("with refused answers among several, stores the others, names each refused one with why and its answers, and has those alone asked again", async () => {
    severalLogins(store, project);
    const ids = ["account", "issue_sync", "checks:api", "checks:web"];
    const on = { ...context({ ui: false }), shownQuestions: new Map() };
    await onboardQuestions(store, PLANNER, { ask: ids }, on);
    const result = onboardAnswer(store, PLANNER, { answers: { account: "not a_login!", issue_sync: "ignore", "checks:api": "make lint", "checks:web": ["No checks", "make"] } }, on);
    expect(result).toMatchObject({ stored: ["Issue sync", "api checks"], unchanged: [], refused: [{ id: "account" }, { id: "checks:web" }] });
    expect(result.refused![0]!.why).toContain(`Its answers are: ${LOGINS.join(", ")}, Leave it unset, or another login, or several with commas.`);
    expect(result.refused![1]!.why).toBe('web checks: "No checks" is picked alone, not with another answer. Its answers are: No checks, or another shell command.');
    expect(JSON.stringify(result)).not.toContain("a_login");
    expect(result.next).toBe('Ask the user again only what was refused: call settings_questions with ask ["account","checks:web"]. Ask no other question again.');
    expect(readSettings(store)).toMatchObject({ account: null, sync: { preset: "ignore" }, repos: { api: { checks: ["make lint"] } } });
    const again = await onboardQuestions(store, PLANNER, { ask: ["account"] }, context({ ui: "as-given" }));
    expect((again.ask as Shown<Question[]>).flatMap(({ show }) => show.map(({ id }) => id))).toEqual(["account"]);
  });

  test("a refused question last shown as text is asked again as text", async () => {
    severalLogins(store, project);
    const on = { ...context(), shownQuestions: new Map() };
    await onboardQuestions(store, PLANNER, { ask: ["account", "issue_sync"], as_text: true }, on);
    expect(onboardAnswer(store, PLANNER, { answers: { account: "not a_login!", issue_sync: "3" } }, on)).toMatchObject({ stored: ["Issue sync"], next: expect.stringContaining('ask ["account"] and as_text true.') });
  });

  test("a question settings_questions does not ask is asked again in a message", () => {
    writeSetting(store, HUMAN, "sync", { preset: "ignore" });
    const { next } = onboardAnswer(store, PLANNER, { answers: { issue_sync: "monthly", base_branch: "main" } }, context({ ui: false }));
    expect(next).toContain("pass each answer under its id: issue_sync.");
    expect(next).not.toContain("settings_questions");
  });

  test("in an unattended run, stores the answers it is given", () => {
    expect(onboardAnswer(store, PLANNER, { answers: { issue_sync: "ignore" } }, context({ ui: false, unattended: true }))).toEqual({ stored: ["Issue sync"], unchanged: [] });
  });

  test("is the planner's: another role is refused", () => {
    expect(refusal(() => OPERATIONS.settings_answer.run(store, WORKER, { answers: { issue_sync: "ignore" } }, context())).message).toContain("the worker may not");
    expect(readSettings(store).sync).toBeNull();
  });
});

describe("how much of the remote comes in", () => {
  const plain = () => context({ ui: false });
  const answer = (answers: Record<string, string>, more: { unattended?: boolean } = {}) => onboardAnswer(store, PLANNER, { answers }, context({ ui: false, ...more }));
  const sync = () => readSettings(store).sync;
  const recommendedSync = async () => (await onboardQuestions(store, PLANNER, {}, plain())).recommended.sync;

  test("a named preset is stored as settings_set stores it: the covered keys go, the separate ones stay", () => {
    const before = { mentions_from: "members", issues: { enabled: false, filter: ["assigned"], state: "all" }, labels: { enabled: false }, releases: { enabled: true } } as const;
    writeSetting(store, HUMAN, "account", "octo");
    for (const preset of ["all-activity", "participating", "ignore"] as const) {
      writeSetting(store, HUMAN, "sync", before);
      settingsSet(store, PLANNER, { sync: { preset } }, plain());
      const bySet = sync();
      writeSetting(store, HUMAN, "sync", before);
      expect(answer({ issue_sync: preset }).stored).toEqual(["Issue sync"]);
      expect(sync()).toEqual(bySet);
      expect(sync()).toEqual({ preset, mentions_from: "members", issues: { state: "all" }, releases: { enabled: true } });
    }
  });

  test("picking custom, offered only while it is in force, changes nothing", () => {
    expect(refusal(() => answer({ issue_sync: "custom" })).message).toContain("is not an answer");
    const byOldCard = { issues: { enabled: false }, pull_requests: { enabled: false } };
    for (const custom of [byOldCard, { preset: "custom", ...byOldCard }] as const) {
      writeSetting(store, HUMAN, "sync", custom);
      expect(answer({ issue_sync: "custom" })).toEqual({ stored: [], unchanged: ["Issue sync"] });
      expect(sync()).toEqual(custom);
    }
  });

  test("while sync is off, a preset picked turns it on by dropping the false, and changes nothing more than it would with sync on", () => {
    writeSetting(store, HUMAN, "account", "octo");
    const before = { mentions_from: "members", issues: { state: "all" }, releases: { enabled: true } } as const;
    for (const preset of ["all-activity", "participating", "ignore"] as const) {
      for (const had of [{}, { preset }, { preset: "ignore" }] as const) {
        writeSetting(store, HUMAN, "sync", { ...before, ...had, enabled: false });
        expect(answer({ issue_sync: preset }).stored).toEqual(["Issue sync"]);
        expect(sync()).toEqual({ ...before, preset });
      }
    }
    for (const custom of [{ issues: { filter: ["assigned"] } }, { preset: "custom", labels: { enabled: false } }, { labels: { enabled: false } }] as const) {
      writeSetting(store, HUMAN, "sync", { ...custom, enabled: false } as never);
      expect(answer({ issue_sync: "custom" }).stored).toEqual(["Issue sync"]);
      expect(sync()).toMatchObject(custom);
      expect(sync()).not.toHaveProperty("enabled");
      expect(syncerRuns(readSettings(store))).toBe(true);
    }
  });

  test("ignore is stored with no account, and an enabled = true stays whatever is picked", () => {
    expect(answer({ issue_sync: "ignore" }).stored).toEqual(["Issue sync"]);
    expect(syncerRuns(readSettings(store))).toBe(true);
    writeSetting(store, HUMAN, "sync", { enabled: true });
    answer({ issue_sync: "all-activity" });
    expect(sync()).toEqual({ enabled: true, preset: "all-activity" });
  });

  test("picking custom where nothing answered the question yet keeps every value and records the answer", () => {
    writeSetting(store, HUMAN, "sync", { labels: { enabled: false } });
    const before = syncOf(readSettings(store));
    expect(answer({ issue_sync: "custom" }).stored).toEqual(["Issue sync"]);
    expect(sync()).toEqual({ preset: "custom", labels: { enabled: false } });
    expect(syncOf(readSettings(store))).toEqual(before);
  });

  test("participating with no account is refused, says what to set, and leaves the other answers stored", () => {
    const ui = { ...plain(), modelAdvice: ADVICE };
    const refused = refusal(() => onboardAnswer(store, PLANNER, { answers: { issue_sync: "participating" } }, ui));
    expect(refused.code).toBe("invalid_input");
    expect(refused.message).toBe(
      'sync.preset = "participating" needs the account setting, which says who takes part: set account to the user\'s login or logins, or choose another preset. Nothing was stored.',
    );
    expect(store.listSettingChanges()).toEqual([]);
    expect(onboardAnswer(store, PLANNER, { answers: { "role_model:worker": "model-b", issue_sync: "participating" } }, ui)).toMatchObject({
      stored: ["Worker model"],
      refused: [{ id: "issue_sync", why: expect.stringMatching(/needs the account setting.* Its answers are: All activity, Participating, Ignore\.$/) }],
    });
    expect(readSettings(store)).toMatchObject({ sync: null, role_models: { "host-a": { worker: { model: "model-b" } } } });
  });

  test("participating stored says that settings_questions then recommends whose mentions count", async () => {
    writeSetting(store, HUMAN, "account", "octo");
    const stored = answer({ issue_sync: "participating" });
    expect(stored).toMatchObject({ stored: ["Issue sync"], unchanged: [] });
    expect(stored.next).toBe("Call settings_questions again: its `recommended` now holds whose mentions count.");
    expect(await recommendedSync()).toEqual({ mentions_from: "anyone" });
    expect(answer({ mentions_from: "members" })).toEqual({ stored: ["Mentions"], unchanged: [] });
    expect(sync()).toEqual({ preset: "participating", mentions_from: "members" });
    expect(await recommendedSync()).toBeUndefined();
    expect(answer({ issue_sync: "participating" })).toEqual({ stored: [], unchanged: ["Issue sync"] });
  });

  test("with no one to answer, participating stored says nothing more", () => {
    writeSetting(store, HUMAN, "account", "octo");
    expect(answer({ issue_sync: "participating" }, { unattended: true })).toEqual({ stored: ["Issue sync"], unchanged: [] });
  });
});

describe("whose mentions tmb recommends", () => {
  const LISTS = { labels: [{ name: "own", description: null }], types: null, fields: null, openMilestone: null };
  const seen = (repo: string, login: string, role: string | null) =>
    store.accounts.recordSeen(HUMAN, store.mirror.repoId(HUMAN, repo), [{ login, role, at: "2026-12-01T00:00:00Z", readAt: "2026-12-01T00:00:00Z", news: true }], null);
  /** The recommended value, and why, as the planner is told; `viewer` is the sign-in the lists' read names. */
  async function recommended(viewer?: RemoteLists["viewer"]) {
    const result = await onboardQuestions(store, PLANNER, {}, { ...context({ ui: "as-given" }), remoteLists: async () => ({ ok: true, lists: { ...LISTS, ...(viewer === undefined ? {} : { viewer }) } }) });
    expect(result.ask).toBeUndefined();
    return [result.recommended.sync?.mentions_from, /mentions_from is so because (.*?)\./.exec(result.no_question!)?.[1]];
  }
  const MEMBERS = ["members", "the account belongs to the project"];
  const OUTSIDE = ["anyone", "the account does not belong to the project"];
  const UNKNOWN = ["anyone", "the account's role in the project is not known"];
  const participating = (account: string | string[] = "Octo") => {
    writeSetting(store, HUMAN, "account", account);
    writeSetting(store, HUMAN, "sync", { preset: "participating" });
  };
  const origin = (dir: string, name: string) => execFileSync("git", ["-C", dir, "remote", "add", "origin", `https://github.com/me/${name}.git`]);

  test("by the role the record holds of the account, whatever its case", async () => {
    participating();
    expect(await recommended()).toEqual(UNKNOWN);
    seen(".", "octo", null);
    expect(await recommended()).toEqual(UNKNOWN);
    for (const role of ["OWNER", "MEMBER", "COLLABORATOR"]) {
      seen(".", "octo", role);
      expect(await recommended()).toEqual(MEMBERS);
    }
    for (const role of ["CONTRIBUTOR", "NONE"]) {
      seen(".", "octo", role);
      expect(await recommended()).toEqual(OUTSIDE);
    }
  });

  test("with several logins, by any of them that belongs", async () => {
    participating(["octo", "octo-work"]);
    seen(".", "octo", "NONE");
    expect(await recommended()).toEqual(OUTSIDE);
    seen(".", "octo-work", "MEMBER");
    expect(await recommended()).toEqual(MEMBERS);
  });

  test("by the sign-in the read of the lists names while the record has no role, only when it is the account's", async () => {
    origin(project, "app");
    participating();
    expect(await recommended({ login: "someone-else", belongs: true })).toEqual(UNKNOWN);
    expect(await recommended({ login: "octo", belongs: true })).toEqual(MEMBERS);
    expect(await recommended({ login: "octo", belongs: false })).toEqual(OUTSIDE);
    // A later read that names no sign-in keeps the last, and the record's role wins over it.
    expect(await recommended()).toEqual(OUTSIDE);
    seen(".", "octo", "MEMBER");
    expect(await recommended()).toEqual(MEMBERS);
  });

  test("in a workspace, members only when it holds in every repo whose role is known", async () => {
    writeSetting(store, HUMAN, "repos", { api: { base_branch: "dev" }, web: { base_branch: "main" } });
    participating();
    expect(await recommended()).toEqual(UNKNOWN);
    seen("api", "octo", "MEMBER");
    expect(await recommended()).toEqual(MEMBERS);
    seen("web", "octo", "NONE");
    expect(await recommended()).toEqual(OUTSIDE);
    // The repo's own account is the one that belongs there (trustmybot/tmb#1048).
    writeSetting(store, HUMAN, "repos", { api: { base_branch: "dev" }, web: { base_branch: "main", account: "sam" } });
    expect(await recommended()).toEqual(MEMBERS);
    seen("web", "sam", "NONE");
    expect(await recommended()).toEqual(OUTSIDE);
  });
});

describe("in a workspace", () => {
  const workspace = () => writeSetting(store, HUMAN, "repos", { api: { base_branch: "dev" }, web: { base_branch: "main" } });

  test("settings_questions lays out no card and recommends no project-wide base branch", async () => {
    workspace();
    const result = await onboardQuestions(store, PLANNER, {}, context({ ui: "as-given" }));
    expect(result.ask).toBeUndefined();
    expect(result.recommended).toEqual({ sync: { preset: "all-activity" } });
  });
});

describe("how each host is billed, which only an older session's card asks", () => {
  const setUp = (...hosts: string[]) => writeSetting(store, HUMAN, "host_roles", Object.fromEntries(hosts.map((host) => [host, "planner"])));
  const answer = (answers: Record<string, string>, more: { unattended?: boolean } = {}) => onboardAnswer(store, PLANNER, { answers }, context({ ui: false, ...more }));

  test("is asked of no host, and an answer to an older card is refused as an unknown id, without its value", async () => {
    setUp("host-a");
    expect(JSON.stringify(await onboardQuestions(store, PLANNER, {}, context({ ui: "as-given" })))).not.toMatch(/billing|billed/);
    for (const unattended of [false, true]) {
      for (const given of ["api", "sk-pasted-0123456789"]) {
        const error = refusal(() => answer({ "host_billing:host-a": given }, { unattended }));
        expect(error.code).toBe("invalid_input");
        expect(error.message).toContain("an answer is under an id that is not one of the questions");
        expect(error.message).not.toMatch(/host_billing|sk-pasted/);
      }
    }
    expect(store.listSettingChanges("host_billing")).toEqual([]);
  });

  test("the model suggestions accept other hosted names and pasted keys are refused without repeating them", () => {
    registerHostModels("host-listing", { knownModels: ["model-a", "model-b"] });
    const listing = { ...context({ ui: false }), host: "host-listing", modelAdvice: ADVICE };
    const key = "sk-proj-" + "a1".repeat(24);
    for (const typed of [key, `${key}:high`, `:${key}`, `session:${key}`]) {
      const { message } = refusal(() => onboardAnswer(store, PLANNER, { answers: { "role_model:worker": typed } }, listing));
      expect(message).not.toContain(key);
      expect(message).toContain('"Model and effort for the worker?"');
    }
    expect(readSettings(store).role_models).toBeNull();
    expect(store.listSettingChanges()).toEqual([]);
    expect(onboardAnswer(store, PLANNER, { answers: { "role_model:worker": "astra:high" } }, listing).stored).toEqual(["Worker model"]);
    expect(readSettings(store).role_models?.["host-listing"]?.worker).toEqual({ model: "astra", effort: "high" });
  });

});

describe("the model of a role that the user's own key pays for", () => {
  const ON_OPENROUTER = { model: "z-ai/glm-5", provider: "openrouter", served_by: "coreweave", quantization: "fp8", billing: "api", max_usd: 3 } as const;
  const { served_by: _company, quantization: _weights, ...UNPINNED } = ON_OPENROUTER;
  const { billing: _billing, max_usd: _limit, ...UNBILLED } = ON_OPENROUTER;

  test.each<[string, RoleModel, string, RoleModel]>([
    ["the host's own model leaves OpenRouter with all that came with it", ON_OPENROUTER, "model-b", { model: "model-b" }],
    ["an own model with its effort does too", UNBILLED, "model-a:mid", { model: "model-a", effort: "mid" }],
    ["another OpenRouter model keeps all but the pin", ON_OPENROUTER, "qwen/qwen4-35b", { ...UNPINNED, model: "qwen/qwen4-35b" }],
    ["another OpenRouter model keeps the provider, and the billing it implies, of a pair that says none", UNBILLED, "qwen/qwen4-35b", { model: "qwen/qwen4-35b", provider: "openrouter", billing: "api" }],
    ["the same OpenRouter model at another effort keeps the pin", ON_OPENROUTER, "z-ai/glm-5:high", { ...ON_OPENROUTER, effort: "high" }],
    ["billing on the API with no provider stays with any model", { model: "model-a", billing: "api", max_usd: 3 }, "model-b", { model: "model-b", billing: "api", max_usd: 3 }],
  ])("%s", (_, before, typed, after) => {
    registerHostModels("host-a", { takesApiKey: true });
    try {
      writeSetting(store, HUMAN, "role_models", { "host-a": { worker: before } });
      const { stored } = onboardAnswer(store, PLANNER, { answers: { "role_model:worker": typed } }, { ...context({ ui: false }), modelAdvice: ADVICE });
      expect(stored).toEqual(["Worker model"]);
      expect(readSettings(store).role_models).toEqual({ "host-a": { worker: after } });
    } finally {
      registerHostModels("host-a", {});
    }
  });

  test.each<[string, RoleModel, boolean]>([
    ["is not said to have no server while OpenRouter serves it", ON_OPENROUTER, false],
    ["is said to have no server with no provider", { model: "model-a" }, true],
  ])("another model typed for it %s", (_, before, isSaid) => {
    registerHostModels("host-a", { takesApiKey: true, takesServer: true });
    try {
      writeSetting(store, HUMAN, "role_models", { "host-a": { worker: before } });
      const { stored, next = "" } = onboardAnswer(store, PLANNER, { answers: { "role_model:worker": "qwen/qwen4-35b" } }, { ...context({ ui: false }), modelAdvice: ADVICE });
      expect(stored).toEqual(["Worker model"]);
      expect(next.includes("is stored as qwen/qwen4-35b with no server")).toBe(isSaid);
    } finally {
      registerHostModels("host-a", {});
    }
  });
});

describe("the account", () => {
  const signedIn = (login: string, repo = project, remote = "octo/shop") => signedInTo(store, repo, remote, login);
  const listed = async () => (await onboardQuestions(store, PLANNER, {}, context())).may_ask!.flatMap(({ questions }) => questions).find(({ id }) => id === "account");
  const recommended = async (more: { unattended?: boolean } = {}) => (await onboardQuestions(store, PLANNER, {}, context(more))).recommended.account;
  const accountCard = async () => ((await onboardQuestions(store, PLANNER, { ask: ["account"] }, context({ ui: "as-given" }))).ask as Shown<Question[]>)[0]!.show[0]!;

  test("is neither listed nor recommended while no login is known", async () => {
    execFileSync("git", ["-C", project, "remote", "add", "origin", "https://github.com/octo/shop.git"]);
    expect(await listed()).toBeUndefined();
    expect(await recommended()).toBeUndefined();
  });

  test("at a first onboarding, before any poll, is the login the same call's read of the lists names", async () => {
    execFileSync("git", ["-C", project, "remote", "add", "origin", "https://github.com/octo/shop.git"]);
    const lists: RemoteLists = { labels: [], types: null, fields: null, openMilestone: null };
    const first = async (viewer?: RemoteLists["viewer"]) => {
      const result = await onboardQuestions(store, PLANNER, {}, { ...context({ ui: "as-given" }), remoteLists: async () => ({ ok: true, lists: { ...lists, ...(viewer === undefined ? {} : { viewer }) } }) });
      expect(result.ask).toBeUndefined();
      return result.recommended.account;
    };
    expect(await first()).toBeUndefined();
    expect(await first({ login: "octo", belongs: true })).toEqual(["octo"]);
    // A poll's login is the newer word on who gh is signed in as.
    keepBackfillAccount(store, "github.com/octo/shop", "octo-work");
    expect(await first({ login: "octo", belongs: true })).toEqual(["octo-work"]);
  });

  test("is the one login gh is signed in as, recommended with no question, and an older card's answer stores it", async () => {
    signedIn("Octo-Cat");
    expect(await listed()).toMatchObject({ sets: "Octo-Cat", found: ["gh is signed in as it"] });
    expect(await recommended()).toEqual(["Octo-Cat"]);
    expect(await recommended({ unattended: true })).toBeUndefined();
    expect(onboardAnswer(store, PLANNER, { answers: { account: "Octo-Cat" } }, context({ ui: false }))).toEqual({ stored: ["Account"], unchanged: [] });
    expect(readSettings(store).account).toEqual(["Octo-Cat"]);
    expect(await recommended()).toBeUndefined();
  });

  test("takes other logins, stored before the preset that needs them in the same call", () => {
    signedIn("octo");
    onboardAnswer(store, PLANNER, { answers: { issue_sync: "participating", account: "ann, ann-work" } }, context({ ui: false }));
    expect(readSettings(store)).toMatchObject({ account: ["ann", "ann-work"], sync: { preset: "participating" } });
  });

  test("left unset stores nothing, and refuses what is no login", () => {
    signedIn("octo");
    expect(onboardAnswer(store, PLANNER, { answers: { account: "none" } }, context({ ui: false }))).toEqual({ stored: [], unchanged: ["Account"] });
    expect(readSettings(store).account).toBeNull();
    expect(refusal(() => onboardAnswer(store, PLANNER, { answers: { account: ["octo", "ann"] } }, context({ ui: false }))).message).toContain("Account");
    // Built from parts, so no text of a key's shape is in the repo.
    const pasted = ["ghp", "x".repeat(36)].join("_");
    for (const bad of ["not a_login!", ",", `octo, ${pasted}`]) {
      const { message } = refusal(() => onboardAnswer(store, PLANNER, { answers: { account: bad, issue_sync: "participating" } }, context({ ui: false })));
      expect(message).toContain("Account: what was given is not a GitHub login (letters, digits and hyphens, up to 39, not starting with a hyphen)");
      for (const word of ["a_login", pasted]) expect(message).not.toContain(word);
    }
    expect(readSettings(store)).toMatchObject({ account: null, sync: null });
  });

  test("left unset with participating picked has participating refused, and stores neither", () => {
    signedIn("octo");
    expect(onboardAnswer(store, PLANNER, { answers: { account: "none", issue_sync: "participating" } }, context({ ui: false }))).toMatchObject({
      stored: [],
      unchanged: ["Account"],
      refused: [{ id: "issue_sync", why: expect.stringContaining('sync.preset = "participating" needs the account setting') }],
    });
    expect(readSettings(store)).toMatchObject({ account: null, sync: null });
  });

  test("an unattended run stores no account it is given", () => {
    signedIn("octo");
    expect(refusal(() => onboardAnswer(store, PLANNER, { answers: { account: "octo", issue_sync: "ignore" } }, context({ ui: false, unattended: true }))).code).toBe("refused");
    expect(readSettings(store)).toMatchObject({ account: null, sync: null });
  });

  test("is listed with no value with several logins, none recommended, and in a workspace stores the default beside a repo's own", async () => {
    for (const repo of ["api", "web", "docs"]) emptyRepo(path.join(project, repo), "main");
    signedIn("api-login", path.join(project, "api"), "octo/api");
    signedIn("web-login", path.join(project, "web"), "octo/web");
    const repos = { api: { base_branch: "main" }, web: { base_branch: "main" }, docs: { base_branch: "main", account: "ann" } };
    writeSetting(store, HUMAN, "repos", repos);
    expect(await recommended()).toBeUndefined();
    expect((await accountCard()).options.map((option) => [option.value, option.recommended ?? false, option.detail])).toEqual([
      ["api-login", false, "One of the logins gh is signed in as"],
      ["web-login", false, "One of the logins gh is signed in as"],
      ["none", false, "Every issue counts as yours"],
    ]);
    onboardAnswer(store, PLANNER, { answers: { account: "web-login" } }, context({ ui: false }));
    expect(readSettings(store)).toMatchObject({ account: ["web-login"], repos: { docs: { account: ["ann"] } } });
    expect(readSettings(store).repos!.api!.account).toBeUndefined();
  });

  test("is not listed when account is set", async () => {
    signedIn("octo");
    writeSetting(store, HUMAN, "account", "ann");
    expect(await listed()).toBeUndefined();
  });

  test("in a workspace a repo's own account stands: only the logins of the repos without one count", async () => {
    for (const repo of ["api", "web"]) emptyRepo(path.join(project, repo), "main");
    signedIn("api-login", path.join(project, "api"), "octo/api");
    signedIn("web-login", path.join(project, "web"), "octo/web");
    writeSetting(store, HUMAN, "repos", { api: { base_branch: "main", account: "ann" }, web: { base_branch: "main" } });
    expect(await listed()).toMatchObject({ sets: "web-login" });
    expect(await recommended()).toEqual(["web-login"]);
    writeSetting(store, HUMAN, "repos", { api: { base_branch: "main", account: "ann" }, web: { base_branch: "main", account: "bo" } });
    expect(await listed()).toBeUndefined();
    expect(await recommended()).toBeUndefined();
  });
});
