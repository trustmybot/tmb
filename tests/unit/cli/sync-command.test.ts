// `tmb sync` polls every repo's remote now, on recorded answers: it passes the floor, never a live
// claim, prints one line per repo and exits 1 only when a remote could not be read. No network.
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { SyncCommand, type SyncCommandOptions } from "../../../src/cli/commands/sync.ts";
import { Updater } from "../../../src/cli/updates/updater.ts";
import { updaterOptions } from "../../../src/cli/updates/updater-options.ts";
import { UnknownActionError, UsageError } from "../../../src/cli/program/command.ts";
import { type ProcessPorts, Runtime } from "../../../src/cli/program/runtime.ts";
import type { Actor } from "../../../src/engine/index.ts";
import type { Ask, GhListen } from "../../../src/syncer/index.ts";
import { withHome } from "../../lib/agy-conversation.ts";
import { forgetAmounts, totals, writeTranscript } from "../../lib/older-usage.ts";
import { openSplitSession, price, priceFetch } from "../../lib/prices.ts";
import { dir, emptySyncRow, everyList, graphqlStandIn, issueNode, nothingChanged, recordedAsk, recordFile, REMOTE, set, setUpEachTest, withStore } from "../../lib/sync-fixtures.ts";
import { SYNC_OFF } from "../../lib/values.ts";
import { routeOutsideChanges, runTool } from "../../lib/record.ts";
import { IssuesStandIn, refusal } from "../../lib/issues-stand-in.ts";

setDefaultTimeout(30_000);
setUpEachTest();

/** Runs `tmb sync` in the test's project with the given asks; returns its exit code and its lines. */
async function sync(options: SyncCommandOptions, args: string[] = [], env: NodeJS.ProcessEnv = process.env): Promise<{ code: number; lines: string[] }> {
  let out = "";
  const ports = {
    env,
    stdin: { isTTY: false },
    stdout: { write: (text: string) => ((out += text), true), isTTY: false },
    stderr: { write: () => true, isTTY: false },
    execPath: process.execPath,
    pid: process.pid,
    ppid: process.ppid,
    platform: process.platform,
    cwd: () => dir,
    main: Bun.main,
    readStdin: async () => "",
    once: () => undefined,
    exit: () => undefined,
  } as unknown as ProcessPorts;
  const code = await new SyncCommand(new Runtime(ports), options).run(args);
  return { code, lines: out.split("\n").filter((line) => line !== "") };
}

describe("tmb sync", () => {
  test("polls now and prints what changed, then passes the floor a second time", async () => {
    const first = recordedAsk(everyList());
    const read = await sync({ askFor: () => first.ask });
    expect(read.code).toBe(0);
    expect(read.lines).toHaveLength(1);
    expect(read.lines[0]).toMatch(new RegExp(`^\\. \\(${REMOTE}\\): changed, [1-9]\\d* created, 0 updated, \\d+ skipped$`));

    // Inside the floor the last poll left: the request still reads the remote.
    const second = recordedAsk(nothingChanged());
    const again = await sync({ askFor: () => second.ask });
    expect(second.asked.length).toBeGreaterThan(0);
    expect(again).toEqual({ code: 0, lines: [`. (${REMOTE}): unchanged, 0 created, 0 updated, 0 skipped`] });
  });

  test("counts the posts GitHub refused and those that still wait, also while sync is off", async () => {
    set("account", "me");
    set("sync", { issues: { direction: "bidirectional", push: ["issues", "notes"] } });
    const github = new IssuesStandIn();
    github.inTheWay = { opening: () => refusal(422, "Validation Failed") };
    await withStore(async (store) => {
      const { id } = (await runTool("issue_create", store, { kind: "human" }, { title: "Mine" }, { projectDir: dir })) as { id: string };
      await runTool("issue_note", store, { kind: "human" }, { issue_id: id, kind: "note", body: "A thought" }, { projectDir: dir });
    });
    const { code, lines } = await sync({ askFor: () => github.ask, sendFor: () => github.send });
    expect(code).toBe(0);
    expect(lines).toEqual([expect.stringMatching(/, 1 post refused, 1 post waiting \(`\S+ sync pending` says why\)$/)]);
    set("sync", { enabled: false, issues: { direction: "bidirectional", push: ["issues", "notes"] } });
    expect((await sync({ askFor: () => github.ask })).lines).toEqual([expect.stringMatching(/^\.: off: sync is off, 1 post refused, 1 post waiting /)]);
  });

  test("counts the local issues and the comments it posted", async () => {
    set("account", "me");
    set("sync", { issues: { direction: "bidirectional", push: ["issues", "notes"] } });
    const github = new IssuesStandIn();
    await withStore(async (store) => {
      const { id } = (await runTool("issue_create", store, { kind: "human" }, { title: "Mine" }, { projectDir: dir })) as { id: string };
      await runTool("issue_note", store, { kind: "human" }, { issue_id: id, kind: "note", body: "A thought" }, { projectDir: dir });
    });
    const { code, lines } = await sync({ askFor: () => github.ask, sendFor: () => github.send });
    expect({ code, lines }).toEqual({ code: 0, lines: [`. (${REMOTE}): changed, 0 created, 2 updated, 0 skipped, 1 issue posted, 1 comment posted`] });
    expect(github.issues).toHaveLength(1);
  });

  test("another poll's live claim is reported with its end and left in place, and exits 0", async () => {
    const until = new Date(Date.now() + 60_000).toISOString();
    withStore((store) => store.mirror.claim(REMOTE, ["issues"], "other@host", until, new Date().toISOString(), false));
    const asked = recordedAsk(everyList());
    const { code, lines } = await sync({ askFor: () => asked.ask });
    expect(code).toBe(0);
    expect(asked.asked).toEqual([]);
    expect(lines).toEqual([expect.stringContaining(`held until ${until}`)]);
    withStore((store) => expect(store.mirror.syncRows(REMOTE).find((row) => row.list === "issues")).toMatchObject({ claimedBy: "other@host", claimUntil: until }));
  });

  test("a repo whose own sync has no effect, on a remote another repo decides for, gets one line more", async () => {
    for (const name of ["api", "web"]) {
      spawnSync("git", ["init", "-q", join(dir, name)]);
      spawnSync("git", ["-C", join(dir, name), "remote", "add", "origin", `https://${REMOTE}.git`]);
    }
    const repos = (web: Record<string, unknown>) => set("repos", { api: { base_branch: "main" }, web: { base_branch: "main", sync: web } });
    repos({ issues: { state: "all" } });
    const asked = recordedAsk(everyList());
    const { code, lines } = await sync({ askFor: () => asked.ask });
    expect(code).toBe(0);
    expect(lines).toEqual([
      expect.stringMatching(/^api \(/),
      expect.stringMatching(/^web \(/),
      `web: its own sync has no effect on what is read: api is on ${REMOTE} too, and a remote is read by the settings of the first of its repos, by path, whose sync is on`,
    ]);
    repos({ issues: { state: "open" } });
    expect((await sync({ askFor: () => asked.ask })).lines).toHaveLength(2);
  });

  test("sync off says why and exits 0", async () => {
    set("sync", SYNC_OFF);
    const asked = recordedAsk(everyList());
    const { code, lines } = await sync({ askFor: () => asked.ask });
    expect(code).toBe(0);
    expect(asked.asked).toEqual([]);
    expect(lines).toEqual([".: off: sync is off"]);
  });

  test("an origin not on GitHub says there is nothing to sync and exits 0", async () => {
    spawnSync("git", ["-C", dir, "remote", "set-url", "origin", "/srv/git/project.git"]);
    const asked = recordedAsk(everyList());
    const { code, lines } = await sync({ askFor: () => asked.ask });
    expect(code).toBe(0);
    expect(asked.asked).toEqual([]);
    expect(lines).toEqual([".: not_github: origin names no GitHub repository, so there is nothing to sync"]);
  });

  test("a remote that could not be read says why and exits 1", async () => {
    const noNetwork: Ask = async () => ({ sent: false, why: "no_network", said: "could not resolve api.github.com" });
    const { code, lines } = await sync({ askFor: () => noNetwork });
    expect(code).toBe(1);
    expect(lines).toEqual([expect.stringMatching(new RegExp(`^\\. \\(${REMOTE}\\): no_network: `))]);
  });

  test("takes no arguments but the listen action", async () => {
    await expect(sync({}, ["extra"])).rejects.toThrow(UnknownActionError);
  });
});

describe("tmb sync prices", () => {
  const priceRows = () => withStore((store) => store.prices.pricesOf(["a", "b"]));

  test("copies at once, whatever the time of the last copy and with TMB_NO_UPDATE=1, and prints one line", async () => {
    const before = process.env.TMB_NO_UPDATE;
    process.env.TMB_NO_UPDATE = "1";
    try {
      withStore((store) => openSplitSession(store, "a"));
      const fetch = priceFetch({ prices: [price({ model: "a" }), price({ model: "b" })] });
      expect(await sync({ prices: { fetch } }, ["prices"])).toEqual({ code: 0, lines: ["prices: rows added: 1, exchange days added: 1, runs and sessions split: 0"] });
      expect(await sync({ prices: { fetch } }, ["prices"])).toEqual({ code: 0, lines: ["prices: rows added: 0, exchange days added: 0, runs and sessions split: 0"] });
      expect(priceRows().map((row) => row.model)).toEqual(["a"]);
    } finally {
      if (before === undefined) delete process.env.TMB_NO_UPDATE;
      else process.env.TMB_NO_UPDATE = before;
    }
  });

  test("splits an older run's usage from its Claude Code transcript, and prints how many it split", async () => {
    const at = "2026-12-21T10:00:00.000Z";
    const id = withStore((store) => store.appendRun({ kind: "agent", role: "worker", host: "claude-code" }, { role: "worker", startedAt: at, endedAt: at, cost: [totals("a", 5)] }));
    forgetAmounts(recordFile());
    const file = writeTranscript(process.env.CLAUDE_CONFIG_DIR!, { project: "sync-prices", session: "s1", agent: "x" }, [{ at, model: "a", input: 5 }]);
    try {
      const fetch = priceFetch({ prices: [price({ model: "a" })] });
      expect(await withHome(dir, () => sync({ prices: { fetch } }, ["prices"]))).toEqual({ code: 0, lines: ["prices: rows added: 1, exchange days added: 1, runs and sessions split: 1"] });
      expect(withStore((store) => store.getRun(id)!.amount)).toMatchObject({ lines: [{ model: "a", day: "2026-12-21" }], missing: [] });
    } finally {
      rmSync(file);
    }
  });

  test("a failed search for older usage's split is told on the line of the copied prices, and exits 0", async () => {
    withStore((store) => {
      openSplitSession(store, "a");
      store.appendRun({ kind: "tmb", source: "lifecycle" }, { role: "worker", startedAt: "2026-12-21T09:00:00.000Z", endedAt: "2026-12-21T11:00:00.000Z", cost: [totals("a", 5)] });
    });
    forgetAmounts(recordFile());
    const splitsOf = () => {
      throw new Error("broken");
    };
    expect(await sync({ prices: { fetch: priceFetch({ prices: [price({ model: "a" })] }), splitsOf } }, ["prices"])).toEqual({
      code: 0,
      lines: ["prices: rows added: 1, exchange days added: 1, runs and sessions split: 0; could not split the older usage: broken"],
    });
  });

  test("a file that cannot be read says why on one line and exits 1", async () => {
    const { code, lines } = await sync({ prices: { fetch: priceFetch(null), wait: async () => undefined } }, ["prices"]);
    expect(code).toBe(1);
    expect(lines).toEqual([expect.stringMatching(/^prices: not copied: could not read the price file at .*: the answer was 503$/)]);
  });

  test("takes no arguments of its own", async () => {
    await expect(sync({}, ["prices", "now"])).rejects.toThrow("sync prices takes no arguments, got now");
  });
});

describe("tmb sync backfill", () => {
  const hold = (): void => {
    set("sync", { issues: { state: "all" } });
    set("account", "octocat");
    withStore((store) => {
      for (const [remote_id, number, remote_author] of [["I1", 1, "octocat"], ["I2", 2, "bob"]] as const) {
        store.mirror.createMirrored({ kind: "tmb", source: "syncer" }, "issue", { title: "t", body: "", state: "closed", remote: REMOTE, remote_id, remote_url: `https://${REMOTE}/issues/${number}`, remote_author });
      }
    });
  };

  test("with no kind lists each with what it owes and costs, and --dry-run says what it would do; neither asks the remote", async () => {
    hold();
    const asks = recordedAsk([]);
    expect(await sync({ askFor: () => asks.ask }, ["backfill"])).toEqual({ code: 0, lines: [expect.stringMatching(/^github-fields: 1 item owed, 1 request: the commit ids, size/), expect.stringMatching(/^pull-request-links: 0 items owed, 0 requests: the tasks/), expect.stringMatching(/^change-accounts: 0 items owed, 0 requests: the newest timeline/), expect.stringMatching(/^list-fields: 1 item owed, 1 request: the author, description, title/)] });
    const { code, lines } = await sync({ askFor: () => asks.ask }, ["backfill", "github-fields", "--dry-run"]);
    expect({ code, lines }).toEqual({ code: 0, lines: [`github-fields (${REMOTE}): would read 1 item in 1 request; 1 left, as another account wrote them (--author <login> covers one)`] });
    expect(asks.asked).toEqual([]);
  });

  test("says what it read, left and still owes, and exits 1 when the remote refused", async () => {
    hold();
    const refusing = recordedAsk([["graphql", { sent: true, status: 500, headers: {}, body: "{}" }]]);
    const stopped = await sync({ askFor: () => refusing.ask }, ["backfill", "github-fields"]);
    expect(stopped.code).toBe(1);
    expect(stopped.lines[0]).toMatch(/: read 0 items in 1 request; 1 left, .*; 1 still owed; stopped: failed: the remote answered 500$/);
    const asks = recordedAsk([["graphql", graphqlStandIn({ I1: issueNode(null), I2: issueNode(null) })]]);
    const read = await sync({ askFor: () => asks.ask }, ["backfill", "github-fields", "--author", "bob"]);
    expect(read).toEqual({ code: 0, lines: [`github-fields (${REMOTE}): read 2 items in 1 request; 0 left, as another account wrote them (--author <login> covers one); 0 still owed`] });
  });

  test("pull-request-links says what it would link, then what it linked, by what, and names each ambiguous one, asking nothing", async () => {
    set("account", "octocat");
    withStore((store) => {
      const [HUMAN, syncer] = [{ kind: "human" }, { kind: "tmb", source: "syncer" }] as const;
      store.createFeature(HUMAN, { name: "feat/a", baseBranch: "dev", baseCommit: "abc1234" });
      const issueId = store.createIssue(HUMAN, { title: "goal" });
      for (const title of ["one", "two"]) store.appendTask(HUMAN, { issueId, title, branch: "old/b" });
      for (const [number, head_branch, author] of [[1, "feat/a", "octocat"], [2, "old/b", "octocat"], [3, "x", "octocat"], [4, "y", "bob"]] as const) {
        store.mirror.createMirrored(syncer, "pull_request", { repo_id: store.mirror.repoId(syncer, "."), url: `https://${REMOTE}/pull/${number}`, state: "merged", remote: REMOTE, remote_id: `P${number}`, author, head_branch, head_remote: REMOTE });
      }
    });
    const asks = recordedAsk([]);
    const backfill = (...options: string[]) => sync({ askFor: () => asks.ask }, ["backfill", "pull-request-links", ...options]);
    const rest = "0 by commit and 1 by branch name in 0 requests; 1 ambiguous and 1 with no evidence, left unlinked; 1 left, as another account wrote them (--author <login> covers one)";
    const ambiguous = `  ambiguous: https://${REMOTE}/pull/2: its head branch names task "one", task "two"`;
    const unread = "  not read: the commit list of 3 pull requests, matched by head commit and branch name only; tmb sync backfill github-fields reads it";
    expect(await backfill("--dry-run")).toEqual({ code: 0, lines: [`pull-request-links (${REMOTE}): would leave linked: 0 by tmb, ${rest}`, ambiguous, unread] });
    expect(await backfill()).toEqual({ code: 0, lines: [`pull-request-links (${REMOTE}): linked: 0 by tmb, ${rest}`, ambiguous, unread] });
    set("sync", { pull_requests: { enabled: false } });
    const off = "pull request sync is off (sync.pull_requests.enabled is false)";
    expect(await backfill()).toEqual({ code: 1, lines: [`backfill: ${off}, so no pull request was linked`] });
    expect((await sync({ askFor: () => asks.ask }, ["backfill", "github-fields"])).lines[1]).toBe(`  no pull request was read: ${off}`);
    expect(asks.asked).toEqual([]);
  });

  test("--decline keeps the no with what was owed, and asks nothing", async () => {
    hold();
    const asks = recordedAsk([]);
    expect(await sync({ askFor: () => asks.ask }, ["backfill", "github-fields", "--decline"])).toEqual({ code: 0, lines: ["github-fields: declined at 1 item owed; the planner names it again only once more is owed"] });
    expect(asks.asked).toEqual([]);
  });

  test("refuses an unknown kind, an option with no kind, and a no with another option", async () => {
    await expect(sync({}, ["backfill", "nothing"])).rejects.toThrow("no backfill named nothing; the kinds are github-fields, pull-request-links, change-accounts, list-fields");
    await expect(sync({}, ["backfill", "--dry-run"])).rejects.toThrow(UsageError);
    await expect(sync({}, ["backfill", "github-fields", "--decline", "--author", "bob"])).rejects.toThrow(UsageError);
  });
});

describe("tmb sync listen", () => {
  // Stand-ins for every process: no real gh, and the first check runs at once.
  const noGh: GhListen = () => {
    throw new Error("no test runs gh");
  };
  const tickAtOnce = (_ms: number, tick: () => void): (() => void) => {
    queueMicrotask(tick);
    return () => undefined;
  };

  test("runs the listener in the foreground until it ends, and says why it ended", async () => {
    const { code, lines } = await sync({ listener: { gh: noGh, every: tickAtOnce, id: "1@test" } }, ["listen"]);
    expect(code).toBe(0);
    // No row names it, as when startListener did not spawn it: it ends at its first check.
    expect(lines).toEqual(["listener 1@test started", "listener ended (claim): its claim was cleared"]);
    withStore((store) => expect(store.mirror.syncRows(REMOTE)).toEqual([]));
  });

  test("while wake_from names someone it stays as long as a session's tool server is connected", async () => {
    const env = { ...process.env, HOME: dir, TMB_STATE_DIR: join(dir, "state"), TMB_UPDATE_FILE: join(dir, "tmb"), TMB_NO_UPDATE: "", TMB_RELEASES_URL: "http://127.0.0.1:9", TMB_RELEASES_API: "http://127.0.0.1:9" };
    writeFileSync(env.TMB_UPDATE_FILE, "build");
    const updater = new Updater(updaterOptions("0.0.0", false, env));
    const host = "claude-code";
    const connect = (id: string): void => updater.startSession(dir, process.pid, { hostSession: { host, id } });
    set("wake_from", ["octo"]);
    withStore((store) => store.openSession({ host, hostSessionId: "idle-one", role: "planner" }));
    connect("idle-one");
    const LEASE_MS = 10 * 60_000;
    let now = new Date("2026-12-06T10:00:00.000Z");
    // The row as a start hook leaves it.
    withStore((store) => store.mirror.putSyncRow({ ...emptySyncRow(REMOTE, "listener"), claimedBy: "1@test", claimUntil: new Date(now.getTime() + LEASE_MS).toISOString(), resume: String(LEASE_MS) }));
    let renewed: string | null | undefined;
    const twoChecks = (_ms: number, tick: () => void): (() => void) => {
      queueMicrotask(() => {
        now = new Date(now.getTime() + LEASE_MS);
        tick();
        renewed = withStore((store) => store.mirror.syncRows(REMOTE).find((row) => row.list === "listener")?.claimUntil);
        // Its server is gone and another session's runs, so the first is closed, however recent its last event.
        connect("another");
        now = new Date(now.getTime() + LEASE_MS);
        tick();
      });
      return () => undefined;
    };
    const { lines } = await sync({ listener: { gh: noGh, id: "1@test", every: twoChecks, now: () => now, readComments: async () => [] } }, ["listen"], env);
    expect(renewed).toBe("2026-12-06T10:20:00.000Z");
    expect(lines.at(-1)).toBe("listener ended (lease): its lease ran out at 2026-12-06T10:20:00.000Z");
  });

  test.skipIf(process.platform === "win32")("hands the listener the hosts' own commands that wake a session, with no word of the comment", async () => {
    const [bin, out] = [join(dir, "bin"), join(dir, "arguments")];
    mkdirSync(bin);
    writeFileSync(join(bin, "codex"), `#!/bin/sh\nprintf '%s\\n' "$@" > '${out}.part'\n/bin/mv '${out}.part' '${out}'\n`);
    chmodSync(join(bin, "codex"), 0o755);
    set("account", "zax");
    set("wake_from", ["octo"]);
    const syncer: Actor = { kind: "tmb", source: "syncer" };
    const at = new Date().toISOString();
    withStore((store) => {
      const issueId = store.createIssue({ kind: "human" }, { title: "Export" });
      routeOutsideChanges(store, store.openSession({ host: "codex", hostSessionId: "thread-1", role: "planner" }));
      store.mirror.createMirrored(syncer, "comment", { issue_id: issueId, kind: "comment", body: "@zax the secret", mentioned: true, remote: REMOTE, remote_id: "C1", remote_author: "octo", author_association: "MEMBER", remote_created_at: at, remote_updated_at: at });
      store.mirror.putSyncRow({ ...emptySyncRow(REMOTE, "listener"), claimedBy: "1@test", claimUntil: "2999-01-01T00:00:00.000Z" });
    });
    const oneCheck = (_ms: number, tick: () => void): (() => void) => {
      queueMicrotask(() => {
        tick();
        withStore((store) => store.mirror.putSyncRow(emptySyncRow(REMOTE, "listener")));
        tick();
      });
      return () => undefined;
    };
    const before = process.env.PATH;
    // The stand-in comes first on the search path, so the real program is out of reach.
    process.env.PATH = `${bin}${delimiter}${before}`;
    try {
      await sync({ listener: { gh: noGh, id: "1@test", every: oneCheck, signs: {}, readComments: async () => [] } }, ["listen"]);
    } finally {
      process.env.PATH = before;
    }
    for (const end = Date.now() + 10_000; !existsSync(out) && Date.now() < end; ) await Bun.sleep(20);
    const given = readFileSync(out, "utf8");
    expect(given).toStartWith("queue\n--thread\nthread-1\n--message\nSent by tmb, not typed by the user");
    expect(given).not.toContain("secret");
  });

  test("hands the listener the BoToB provider of the project, made as the tool server's is", async () => {
    const scope = realpathSync(dir);
    set("account", "zax");
    set("wake_from", ["octo"]);
    set("botob", { enabled: true, deliver_requests: true });
    const at = new Date().toISOString();
    withStore((store) => {
      const issueId = store.createIssue({ kind: "human" }, { title: "Export" });
      const sessionId = store.openSession({ host: "codex", hostSessionId: "thread-1", role: "planner" });
      routeOutsideChanges(store, sessionId);
      store.botobDelivery.saveBinding({ sessionId, hostSessionId: "thread-1", name: "bound", bindingRef: "reference", scope, verifiedAt: at });
      store.mirror.createMirrored({ kind: "tmb", source: "syncer" }, "comment", { issue_id: issueId, kind: "comment", body: "@zax the secret", mentioned: true, remote: REMOTE, remote_id: "C1", remote_author: "octo", author_association: "MEMBER", remote_created_at: at, remote_updated_at: at });
      store.mirror.putSyncRow({ ...emptySyncRow(REMOTE, "listener"), claimedBy: "1@test", claimUntil: "2999-01-01T00:00:00.000Z" });
    });
    const oneCheck = (_ms: number, tick: () => void): (() => void) => {
      queueMicrotask(() => {
        tick();
        withStore((store) => store.mirror.putSyncRow(emptySyncRow(REMOTE, "listener")));
        tick();
      });
      return () => undefined;
    };
    const env = { ...process.env, TMB_STATE_DIR: join(dir, "state") };
    const asked: unknown[] = [];
    const sent: unknown[] = [];
    const botobProvider: SyncCommandOptions["botobProvider"] = (options) => {
      asked.push(options);
      return () => ({
        notify: (_key, targets) => (sent.push(targets), targets.map(({ name }) => ({ recipient: name, status: "queued", delivery: "queued" }))),
        receipt: () => [],
      });
    };
    await sync({ botobProvider, listener: { gh: noGh, id: "1@test", every: oneCheck, signs: {}, wakers: () => undefined, readComments: async () => [] } }, ["listen"], env);
    // A run from source is no installed dev build, so the real one gives no provider.
    expect(asked).toEqual([{ projectDir: expect.any(String), stateDir: join(dir, "state"), env, installedDev: false }]);
    expect(sent).toEqual([[{ name: "bound", bindingRef: "reference" }]]);
  });

  test("does nothing while sync is off", async () => {
    set("sync", SYNC_OFF);
    const { code, lines } = await sync({ listener: { gh: noGh, every: tickAtOnce } }, ["listen"]);
    expect(code).toBe(0);
    expect(lines).toEqual(["listener ended (off): sync is off"]);
  });

  test("takes no arguments of its own", async () => {
    await expect(sync({}, ["listen", "now"])).rejects.toThrow(UsageError);
  });

  test("its usage says tmb starts it, never the Human, and plain tmb sync is still the poll", () => {
    const usage = new SyncCommand(null as unknown as Runtime).usage();
    expect(usage).toContain("tmb sync listen");
    expect(usage).toContain("never typed by the user");
    expect(usage).toContain("Poll every repo's remote now");
  });
});
