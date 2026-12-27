// The two tools the planner reads onboard's questionnaire and answers it with (trustmybot/tmb#535):
// settings_questions and settings_answer. The workflow is no question: the planner applies it with
// settings_set (the Human, 2026-12-01: "don't ask user questions, the Planner recommend").
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { OPERATIONS, onboardAnswer, onboardQuestions, settingsSet } from "../../../../../src/engine/tools/handlers/index.ts";
import { keepBackfillAccount, type Question, type TextLayout, readSettings, type RemoteLists, syncerRuns, syncOf, writeSetting } from "../../../../../src/engine/index.ts";
import { emptyRepo } from "../../../../lib/project.ts";
import { registerHostModels } from "../../../../../src/engine/workspace/index.ts";
import { ADVICE, type CardLayout, context, HUMAN, PLANNER, project, refusal, setUpEachTest, store, WORKER } from "../../session/onboard-fixtures.ts";

setDefaultTimeout(30_000);
setUpEachTest();

describe("settings_questions", () => {
  test("returns the Human's questions as one document, laid out for the host's question UI, with the recommended values and no workflow card", async () => {
    const result = await onboardQuestions(store, PLANNER, {}, context());
    const layout = result.ask as CardLayout;
    expect(layout.tool).toBe("made_up_question_tool");
    expect(layout.cards).toHaveLength(1);
    expect(layout.cards[0]!.questions.map((question) => question.header)).toEqual(["Issue sync"]);
    expect(result.recommended).toEqual({ base_branch: "trunk", checks: ["cargo test"] });
    expect(result.no_question).toContain("Apply `recommended` with settings_set");
    expect(result.no_question).not.toMatch(/branching|workflow/);
    expect(result.then).toContain("settings_answer in one call");
    // It is one JSON document: what the tool server sends is its text.
    expect(JSON.parse(JSON.stringify(result))).toEqual(result);
  });

  test("with no question UI, gives the questions as tmb words them, answered by id", async () => {
    const result = await onboardQuestions(store, PLANNER, {}, context({ ui: false }));
    const { how, text, ids } = result.ask as TextLayout;
    expect(how).toBe("Show the user the text as it is.");
    expect(Object.values(ids)).toEqual(["issue_sync"]);
    expect(text).toContain("  1. All activity");
    expect(result.then).toContain("each under its question's id");
  });

  test("the tool's description, the reference, the flow and the skill name the same cards", () => {
    const CARDS = [/account/i, /issue sync/i, /whose mentions count/i, /issue lists/i, /role( models|'s model)/i, /how each host is billed/i];
    /** The one line of a doc that starts with, or holds, `mark`. */
    const line = (file: string, mark: string): string => {
      const found = readFileSync(path.resolve(import.meta.dir, "../../../../..", file), "utf8").split("\n").filter((each) => each.includes(mark));
      expect(found, `${file}: ${mark}`).toHaveLength(1);
      return found[0]!;
    };
    const texts = {
      description: OPERATIONS.settings_questions.description,
      "the reference's list": line("docs/reference/README.md", "**It asks you "),
      "the reference's table": line("docs/reference/README.md", "| `settings_questions` | The onboarding questions"),
      flow: line("docs/flows/2_ONBOARD.md", "Planner asks the account"),
      skill: line("prompts/skills/tmb-onboarding/SKILL.md", "Wait for: the cards for the user"),
    };
    for (const [where, text] of Object.entries(texts)) expect(CARDS.filter((card) => !card.test(text)).map(String), where).toEqual([]);
  });

  test("takes as_text alone: no recommend and no repos", async () => {
    expect(Object.keys(OPERATIONS.settings_questions.inputSchema.properties ?? {})).toEqual(["as_text"]);
    await expect(onboardQuestions(store, PLANNER, { recommend: { workflow: { preset: "one-per-task", why: "x" } } }, context())).rejects.toMatchObject({ code: "invalid_input" });
    await expect(onboardQuestions(store, PLANNER, { repos: ["api"] }, context())).rejects.toMatchObject({ code: "invalid_input" });
  });

  test("in an unattended run, gives nothing to ask, and still has the planner apply the recommended values", async () => {
    const result = await onboardQuestions(store, PLANNER, {}, context({ unattended: true }));
    expect(result.ask).toEqual([]);
    expect(result.then).toContain("No one can answer in this run");
    expect(result.recommended).toEqual({ base_branch: "trunk", checks: ["cargo test"] });
    expect(result.no_question).toContain("Apply `recommended`");
  });
});

describe("settings_answer", () => {
  /** The Human's picks on the cards: each question's text with the label picked. */
  async function picks(labels: Record<string, string>): Promise<Record<string, string>> {
    const layout = (await onboardQuestions(store, PLANNER, {}, context())).ask as CardLayout;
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

  test("refuses an answer under workflow, workflow:<repo> or review_mode, storing nothing", () => {
    for (const id of ["workflow", "workflow:api", "review_mode", "review_mode:api"]) {
      const refused = refusal(() => onboardAnswer(store, PLANNER, { answers: { [id]: "one-per-task", issue_sync: "ignore" } }, context({ ui: false })));
      expect(refused.code).toBe("invalid_input");
      expect(refused.message).toBe(
        `${id.split(":", 1)[0]} is no question: there is nothing to choose. Nothing was stored.`,
      );
    }
    expect(readSettings(store)).toMatchObject({ sync: null });
    expect(store.listSettingChanges()).toEqual([]);
  });

  test("takes no recommend", () => {
    expect(refusal(() => onboardAnswer(store, PLANNER, { answers: { issue_sync: "ignore" }, recommend: {} }, context({ ui: false }))).code).toBe("invalid_input");
    expect(readSettings(store).sync).toBeNull();
  });

  test("with one bad answer, stores none of them", () => {
    const refused = refusal(() => onboardAnswer(store, PLANNER, { answers: { issue_sync: "sometimes" } }, context({ ui: false })));
    expect(refused.code).toBe("invalid_input");
    expect(refused.message).not.toContain("sometimes");
    expect(refused.message).toStartWith('Issue sync: what was given is not an answer to "How much of the GitHub repo should tmb bring in?"');
    expect(refused.message).toContain("Its answers are: All activity, Participating, Ignore.");
    expect(refused.message).toEndWith("Nothing was stored.");
    expect(readSettings(store).sync).toBeNull();
    expect(store.listSettingChanges()).toEqual([]);
    // A question that is not on the cards, and a call with no answer, are refused the same way.
    expect(refusal(() => onboardAnswer(store, PLANNER, { answers: { "Which colour?": "blue", issue_sync: "ignore" } }, context())).code).toBe("invalid_input");
    expect(refusal(() => onboardAnswer(store, PLANNER, { answers: { base_branch: "main", issue_sync: "ignore" } }, context({ ui: false }))).message).toContain("is not one of the questions settings_questions gave");
    expect(refusal(() => onboardAnswer(store, PLANNER, { answers: {} }, context())).message).toContain("needs at least one answer");
    expect(readSettings(store).sync).toBeNull();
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
  const ids = async () => ((await onboardQuestions(store, PLANNER, {}, context({ ui: "as-given" }))).ask as Question[]).map((question) => question.id);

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

  test("the planner is told that ignore brings in the least, and that sync.enabled = false brings in nothing", async () => {
    const { then } = await onboardQuestions(store, PLANNER, {}, plain());
    expect(then).toContain("ignore brings in the least, not nothing: the pull requests the user or tmb opened, and the issues tmb is asked to work on with their open parents and blockers.");
    expect(then).toContain("sync.enabled = false brings in nothing");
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

  test("participating with no account stores nothing, the other answers included, and says what to set", async () => {
    const ui = { ...plain(), modelAdvice: ADVICE };
    const refused = refusal(() => onboardAnswer(store, PLANNER, { answers: { "role_model:worker": "model-b", issue_sync: "participating" } }, ui));
    expect(refused.code).toBe("invalid_input");
    expect(refused.message).toBe(
      'sync.preset = "participating" needs the account setting, which says who takes part: set account to the user\'s login or logins, or choose another preset. Nothing was stored.',
    );
    expect(readSettings(store)).toMatchObject({ sync: null, role_models: null });
    expect(store.listSettingChanges()).toEqual([]);
    const { then } = await onboardQuestions(store, PLANNER, {}, plain());
    expect(then).toContain("If the user picks participating, settle their GitHub login first");
    writeSetting(store, HUMAN, "account", "octo");
    expect((await onboardQuestions(store, PLANNER, {}, plain())).then).not.toContain("GitHub login first");
  });

  test("participating stored says to ask whose mentions count, which settings_questions then holds", async () => {
    writeSetting(store, HUMAN, "account", "octo");
    expect(await ids()).toEqual(["issue_sync"]);
    const stored = answer({ issue_sync: "participating" });
    expect(stored).toMatchObject({ stored: ["Issue sync"], unchanged: [] });
    expect(stored.next).toBe("Call settings_questions again: it now also asks whose mentions count.");
    expect(await ids()).toEqual(["issue_sync", "mentions_from"]);
    expect(answer({ mentions_from: "members" })).toEqual({ stored: ["Mentions"], unchanged: [] });
    expect(sync()).toEqual({ preset: "participating", mentions_from: "members" });
    expect(answer({ issue_sync: "participating" })).toEqual({ stored: [], unchanged: ["Issue sync"] });
  });

  test("with no one to answer, participating stored asks for no second question", () => {
    writeSetting(store, HUMAN, "account", "octo");
    expect(answer({ issue_sync: "participating" }, { unattended: true })).toEqual({ stored: ["Issue sync"], unchanged: [] });
  });
});

describe("whose mentions tmb recommends", () => {
  const LISTS = { labels: [{ name: "own", description: null }], types: null, fields: null, openMilestone: null };
  const seen = (repo: string, login: string, role: string | null) =>
    store.accounts.recordSeen(HUMAN, store.mirror.repoId(HUMAN, repo), [{ login, role, at: "2026-12-01T00:00:00Z", readAt: "2026-12-01T00:00:00Z", news: true }], null);
  /** The recommended answer, and what the planner is told of it; `viewer` is the sign-in the lists' read names. */
  async function recommended(viewer?: RemoteLists["viewer"]) {
    const result = await onboardQuestions(store, PLANNER, {}, { ...context({ ui: "as-given" }), remoteLists: async () => ({ ok: true, lists: { ...LISTS, ...(viewer === undefined ? {} : { viewer }) } }) });
    const option = (result.ask as Question[]).find((question) => question.id === "mentions_from")!.options.find((each) => each.recommended)!;
    expect(result.then).toContain(`tmb recommends ${option.value} for whose mentions count, because ${option.reason}.`);
    return [option.value, option.reason];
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

  test("settings_questions gives no repos card and no repo's workflow card", async () => {
    workspace();
    const result = await onboardQuestions(store, PLANNER, {}, context({ ui: "as-given" }));
    expect((result.ask as Question[]).map((question) => question.id)).toEqual(["issue_sync"]);
    expect(result.no_question).toBeUndefined();
  });
});

describe("how each host is billed (trustmybot/tmb#838)", () => {
  const setUp = (...hosts: string[]) => writeSetting(store, HUMAN, "host_roles", Object.fromEntries(hosts.map((host) => [host, "planner"])));
  const asked = async () => ((await onboardQuestions(store, PLANNER, {}, context({ ui: "as-given" }))).ask as Question[]).filter((question) => question.topic === "Billing");
  const answer = (answers: Record<string, string>, more: { unattended?: boolean } = {}) => onboardAnswer(store, PLANNER, { answers }, context({ ui: false, ...more }));

  test("asks once for each host set up, with Subscription, API key and Not sure and none recommended", async () => {
    expect(await asked()).toEqual([]);
    setUp("host-a", "host-b");
    const cards = await asked();
    expect(cards.map((question) => [question.id, question.question])).toEqual([
      ["host_billing:host-a", "How is host-a billed?"],
      ["host_billing:host-b", "How is host-b billed?"],
    ]);
    for (const question of cards) {
      expect(question.options.map((option) => [option.value, option.label])).toEqual([["subscription", "Subscription"], ["api", "API key"], ["unknown", "Not sure"]]);
      expect(question.options.some((option) => option.recommended)).toBe(false);
    }
  });

  test("Not sure is an answer, so only a host set up later is asked about", async () => {
    setUp("host-a", "host-b");
    expect(answer({ "host_billing:host-a": "unknown" }).stored).toEqual(["Billing"]);
    expect(readSettings(store).host_billing).toEqual({ "host-a": "unknown" });
    expect((await asked()).map((question) => question.id)).toEqual(["host_billing:host-b"]);
    answer({ "host_billing:host-b": "api" });
    expect(await asked()).toEqual([]);
    setUp("host-a", "host-b", "host-c");
    expect((await asked()).map((question) => question.id)).toEqual(["host_billing:host-c"]);
    answer({ "host_billing:host-c": "subscription" });
    expect(readSettings(store).host_billing).toEqual({ "host-a": "unknown", "host-b": "api", "host-c": "subscription" });
  });

  test("an unattended run asks nothing and stores no answer", async () => {
    setUp("host-a");
    expect((await onboardQuestions(store, PLANNER, {}, context({ unattended: true }))).ask).toEqual([]);
    expect(refusal(() => answer({ "host_billing:host-a": "api", issue_sync: "ignore" }, { unattended: true })).code).toBe("refused");
    expect(readSettings(store)).toMatchObject({ host_billing: null, sync: null });
  });

  test("a model the host does not know is refused with the question, its answers and the models it knows, not what was typed", () => {
    registerHostModels("host-listing", { knownModels: ["model-a", "model-b"] });
    const listing = { ...context({ ui: false }), host: "host-listing", modelAdvice: ADVICE };
    for (const typed of ["sk-made-up-0000", "sk-made-up-0000:high", ":sk-made-up-", "session:sk-made-up-"]) {
      const { message } = refusal(() => onboardAnswer(store, PLANNER, { answers: { "role_model:worker": typed } }, listing));
      expect(message).not.toContain("sk-made-up");
      expect(message).toContain('"Model and effort for the worker?" Its answers are: Model A, mid effort, Model B, Same as this session, or a model, or model:effort.');
    }
    expect(refusal(() => onboardAnswer(store, PLANNER, { answers: { "role_model:worker": "sk-made-up-0000" } }, listing)).message).toEndWith("host-listing knows the models model-a, model-b. Nothing was stored.");
    expect(readSettings(store).role_models).toBeNull();
    expect(store.listSettingChanges()).toEqual([]);
  });

  test("a key pasted in place of an answer is refused, not repeated and not stored", () => {
    setUp("host-a");
    const error = refusal(() => answer({ "host_billing:host-a": "sk-pasted-0123456789" }));
    expect(error.code).toBe("invalid_input");
    expect(error.message).toContain("tmb takes no key");
    expect(error.message).not.toContain("sk-pasted");
    expect(readSettings(store).host_billing).toBeNull();
  });
});

describe("the account card", () => {
  /** An origin on GitHub, and the login a poll's batched ask named for it. */
  function signedIn(login: string, repo = project, remote = "octo/shop"): void {
    execFileSync("git", ["-C", repo, "remote", "add", "origin", `https://github.com/${remote}.git`]);
    keepBackfillAccount(store, `github.com/${remote}`, login);
  }
  const asked = async (more: { unattended?: boolean } = {}) => (await onboardQuestions(store, PLANNER, {}, context({ ui: "as-given", ...more }))).ask as Question[];
  const accountCard = async () => (await asked()).find((question) => question.id === "account");

  test("is not asked while no login is known", async () => {
    execFileSync("git", ["-C", project, "remote", "add", "origin", "https://github.com/octo/shop.git"]);
    expect(await accountCard()).toBeUndefined();
  });

  test("at a first onboarding, before any poll, proposes the login the same call's read of the lists names", async () => {
    execFileSync("git", ["-C", project, "remote", "add", "origin", "https://github.com/octo/shop.git"]);
    const lists: RemoteLists = { labels: [], types: null, fields: null, openMilestone: null };
    const first = async (viewer?: RemoteLists["viewer"]) => {
      const result = await onboardQuestions(store, PLANNER, {}, { ...context({ ui: "as-given" }), remoteLists: async () => ({ ok: true, lists: { ...lists, ...(viewer === undefined ? {} : { viewer }) } }) });
      return (result.ask as Question[]).find((question) => question.id === "account")?.options.map((option) => option.value);
    };
    expect(await first()).toBeUndefined();
    expect(await first({ login: "octo", belongs: true })).toEqual(["octo", "none"]);
    // A poll's login is the newer word on who gh is signed in as.
    keepBackfillAccount(store, "github.com/octo/shop", "octo-work");
    expect(await first({ login: "octo", belongs: true })).toEqual(["octo-work", "none"]);
  });

  test("proposes the login gh is signed in as, says what unset means, and taking it stores it", async () => {
    signedIn("Octo-Cat");
    const card = (await asked())[0]!;
    expect(card).toMatchObject({ id: "account", kind: "pick_one", humanOnly: true, asked: "everywhere" });
    expect(card.options.map((option) => [option.value, option.recommended ?? false, option.detail])).toEqual([
      ["Octo-Cat", true, "The login gh is signed in as"],
      ["none", false, "Every issue counts as yours"],
    ]);
    expect(onboardAnswer(store, PLANNER, { answers: { account: "Octo-Cat" } }, context({ ui: false }))).toEqual({ stored: ["Account"], unchanged: [] });
    expect(readSettings(store).account).toEqual(["Octo-Cat"]);
    expect(await accountCard()).toBeUndefined();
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
      const { message } = refusal(() => onboardAnswer(store, PLANNER, { answers: { account: bad, issue_sync: "ignore" } }, context({ ui: false })));
      expect(message).toContain("Account: what was given is not a GitHub login (letters, digits and hyphens, up to 39, not starting with a hyphen)");
      for (const word of ["a_login", pasted]) expect(message).not.toContain(word);
    }
    expect(readSettings(store)).toMatchObject({ account: null, sync: null });
  });

  test("left unset with participating picked is refused, and stores neither", () => {
    signedIn("octo");
    expect(refusal(() => onboardAnswer(store, PLANNER, { answers: { account: "none", issue_sync: "participating" } }, context({ ui: false }))).message).toContain('sync.preset = "participating" needs the account setting');
    expect(readSettings(store)).toMatchObject({ account: null, sync: null });
  });

  test("tells the planner to pass the card's answer with participating, and with no card to settle the login first", async () => {
    const then = async () => (await onboardQuestions(store, PLANNER, {}, context({ ui: false }))).then;
    expect(await then()).toContain("If the user picks participating, settle their GitHub login first");
    signedIn("octo");
    expect(await then()).toContain("pass the account card's answer in the same settings_answer call");
    expect(await then()).not.toContain("settle their GitHub login first");
  });

  test("an unattended run stores no account it is given", () => {
    signedIn("octo");
    expect(refusal(() => onboardAnswer(store, PLANNER, { answers: { account: "octo", issue_sync: "ignore" } }, context({ ui: false, unattended: true }))).code).toBe("refused");
    expect(readSettings(store)).toMatchObject({ account: null, sync: null });
  });

  test("recommends none of several logins, and in a workspace stores the default beside a repo's own", async () => {
    for (const repo of ["api", "web", "docs"]) emptyRepo(path.join(project, repo), "main");
    signedIn("api-login", path.join(project, "api"), "octo/api");
    signedIn("web-login", path.join(project, "web"), "octo/web");
    const repos = { api: { base_branch: "main" }, web: { base_branch: "main" }, docs: { base_branch: "main", account: "ann" } };
    writeSetting(store, HUMAN, "repos", repos);
    expect((await accountCard())!.options.map((option) => [option.value, option.recommended ?? false, option.detail])).toEqual([
      ["api-login", false, "One of the logins gh is signed in as"],
      ["web-login", false, "One of the logins gh is signed in as"],
      ["none", false, "Every issue counts as yours"],
    ]);
    onboardAnswer(store, PLANNER, { answers: { account: "web-login" } }, context({ ui: false }));
    expect(readSettings(store)).toMatchObject({ account: ["web-login"], repos: { docs: { account: ["ann"] } } });
    expect(readSettings(store).repos!.api!.account).toBeUndefined();
  });

  test("is not asked when account is set, or in an unattended run", async () => {
    signedIn("octo");
    expect(await asked({ unattended: true })).toEqual([]);
    writeSetting(store, HUMAN, "account", "ann");
    expect(await accountCard()).toBeUndefined();
  });

  test("in a workspace a repo's own account stands: only the logins of the repos without one are proposed", async () => {
    for (const repo of ["api", "web"]) emptyRepo(path.join(project, repo), "main");
    signedIn("api-login", path.join(project, "api"), "octo/api");
    signedIn("web-login", path.join(project, "web"), "octo/web");
    writeSetting(store, HUMAN, "repos", { api: { base_branch: "main", account: "ann" }, web: { base_branch: "main" } });
    expect((await accountCard())!.options.map((option) => option.value)).toEqual(["web-login", "none"]);
    writeSetting(store, HUMAN, "repos", { api: { base_branch: "main", account: "ann" }, web: { base_branch: "main", account: "bo" } });
    expect(await accountCard()).toBeUndefined();
  });
});
