// What tmb doctor and a planner's session start say of BoToB on this device. The program is a file that nothing can run; a probe stands in for its answers.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { botobCheck, botobEnrollmentCheck, failedBotobUpdateFinding, unregisteredChatsCheck } from "../../../src/cli/commands/doctor/botob-checks.ts";
import { oldBotobCheck } from "../../../src/cli/commands/doctor/update-checks.ts";
import { groupPostsCheck } from "../../../src/cli/commands/doctor/group-posts-check.ts";
import { hostFilesChecks } from "../../../src/cli/commands/doctor/wiring-checks.ts";
import { formatFindings, runDoctorCommand } from "../../../src/cli/commands/doctor/index.ts";
import { type DoctorEnv, LEFT_OUT_OF_QUICK_CHECKS } from "../../../src/cli/commands/doctor/types.ts";
import { botobAtStart, botobProgramIdentity, ChatRefusal, earlierApproval, type RuntimePorts } from "../../../src/cli/program/index.ts";
import { botobServiceIdentity, botobServiceName } from "../../../src/cli/program/botob-runtime.ts";
import { setUpdateMode, type SharedBotobOutcome, updateSharedBotob, writeJson } from "../../../src/cli/updates/index.ts";
import type { Settings } from "../../../src/engine/index.ts";
import { HOST_ADAPTERS, openRecord, readSettings, type TestRecord } from "../../lib/record.ts";
import { BTB_CAPABILITIES, BTB_CAPABILITIES_GROUPS, BTB_CAPABILITIES_V2, BTB_VERSION, capabilitiesAnswer, machHeader, runtimeAnswer } from "../../lib/shared-btb.ts";

setDefaultTimeout(30_000);

const AT = "2026-12-31T00:00:00.000Z";
const INSTALL = "run `tmb-dev botob install` in a terminal";
const THEN_RUNTIME = `${INSTALL}. If that does not help, look at what \`~/.local/bin/btb runtime --json\` says`;
const MISSING = "There is no BoToB program at `~/.local/bin/btb`.";

let home: string;
let stateDir: string;
let executable: string;
let probes: number;

beforeEach(() => {
  home = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-doctor-botob-")));
  stateDir = path.join(home, "state");
  executable = path.join(home, ".local", "bin", "btb");
  mkdirSync(path.dirname(executable), { recursive: true, mode: 0o755 });
  mkdirSync(path.join(stateDir, "botob-releases", "services"), { recursive: true, mode: 0o700 });
  place();
  probes = 0;
});

afterEach(() => rmSync(home, { recursive: true, force: true }));

function place(mode = 0o755, arch = "arm64"): void {
  writeFileSync(executable, machHeader(arch));
  chmodSync(executable, mode);
}

const env = (over: object = {}) => ({ platform: "darwin", installed: "/bin/tmb-dev", program: { name: "tmb-dev", channel: "dev" }, stateDir, path: path.dirname(executable), now: () => new Date(), adapters: [], codeGraph: { env: { HOME: home } }, ...over }) as unknown as DoctorEnv;
const answering = (answer: (command: string) => unknown = (command) => (command === "runtime" ? runtimeAnswer() : capabilitiesAnswer())): RuntimePorts => ({
  arch: "arm64",
  probe: (_file, args) => (probes++, Buffer.from(JSON.stringify(answer(args[0]!)))),
});
const silent: RuntimePorts = { arch: "arm64", probe: () => { throw new Error("no answer"); } };
const ended = (outcome: SharedBotobOutcome) => writeJson(path.join(stateDir, "botob-releases", "shared-btb.json"), { ...outcome, at: AT });
const failure = (over: Partial<Extract<SharedBotobOutcome, { status: "problem" }>> = {}): SharedBotobOutcome => ({ status: "problem", code: "program_unusable", passes: false, reason: "The release does not fit.", ...over });

describe("doctor on the shared program", () => {
  const old = (answer: object) => answering((command) => (command === "runtime" ? runtimeAnswer(answer) : capabilitiesAnswer()));

  test.each<[string, () => RuntimePorts, string]>([
    ["a missing program", () => (rmSync(executable), answering()), INSTALL],
    ["one that others can write", () => (chmodSync(executable, 0o777), answering()), `correct the owner and the permissions of \`~/.local/bin/btb\` and of its folder, or move the file away. Then ${INSTALL}`],
    ["one for another processor", () => (place(0o755, "x64"), answering()), `move \`~/.local/bin/btb\` away. Then ${INSTALL}`],
    ["an outdated one", () => answering(() => capabilitiesAnswer(BTB_CAPABILITIES.slice(0, 1))), INSTALL],
    ["one that gives no answer", () => silent, `${INSTALL}. If it still gives no answer, move \`~/.local/bin/btb\` away and run that again`],
    ["a store that does not fit", () => old({ store: { state: "present", schema: 9 }, compatibility: { client_store: "incompatible", server_store: "not_applicable" } }), THEN_RUNTIME],
    ["a server that does not fit", () => old({ server: { state: "active", pid: 2, version: "0.1.0", build_id: null, schema: 9 }, compatibility: { client_store: "compatible", server_store: "incompatible" } }), THEN_RUNTIME],
  ])("names %s and what the owner does", (_, prepare, say) => {
    const found = botobCheck(env(), prepare());
    expect(found).toEqual([{ check: "BoToB", scope: "machine", status: "warn", summary: expect.stringMatching(/^tmb cannot use BoToB: \S.*\.$/), fix: { say } }]);
  });

  test("tells a failed install of the same cause once, and one of another cause beside the state", () => {
    chmodSync(executable, 0o777);
    ended(failure({ code: "place_unusable", reason: "The place cannot be used." }));
    expect(JSON.stringify(botobCheck(env(), answering()))).not.toContain("The place cannot be used.");

    rmSync(executable);
    ended(failure());
    const found = botobCheck(env(), answering());
    expect(found).toHaveLength(1);
    expect(found[0]!.summary).toBe(`tmb cannot use BoToB: ${MISSING} Also, the last install or update of BoToB, at ${AT}, failed: The release does not fit.`);
    expect(found[0]!.fix!.say).toBe(`do what the reason of that failure says. Then ${INSTALL}`);
  });

  test("runs no program while the BoToB folder is refused, and still looks at the file", () => {
    const refused = env({ codeGraph: { env: { HOME: home, BTB_HOME: "relative" } } });
    expect(botobCheck(refused, answering())).toEqual([]);
    rmSync(executable);
    expect(botobCheck(refused, answering())).toMatchObject([{ status: "warn", fix: { say: INSTALL } }]);
    expect(probes).toBe(0);
  });

  test.each<[SharedBotobOutcome, string]>([
    [{ status: "installed", version: "0.2.0" }, `BoToB 0.2.0 was installed at ${AT}`],
    [{ status: "updated", version: "0.2.0", from: "0.1.0" }, `BoToB was updated from 0.1.0 to 0.2.0 at ${AT}`],
    [{ status: "current", version: "0.2.0" }, `BoToB 0.2.0 was up to date at ${AT}`],
  ])("of a usable one names the version and the time of the last run: %j", (outcome, summary) => {
    expect(botobCheck(env(), answering())).toEqual([]);
    ended(outcome);
    expect(botobCheck(env(), answering())).toEqual([{ check: "BoToB", scope: "machine", status: "ok", summary }]);
  });

  test.each([
    [true, "auto", "TMB tries again at its next look"],
    [true, "notify", "the update mode is notify, so `tmb-dev update` tries again"],
    [false, "auto", "does not pass by itself"],
  ])("says of a failure that passes by itself (%p), in mode %s: %s", (passes, mode, say) => {
    setUpdateMode(stateDir, mode);
    ended(failure({ passes }));
    expect(botobCheck(env(), answering())).toEqual([
      expect.objectContaining({ status: "warn", summary: `the last install or update of BoToB, at ${AT}, failed: The release does not fit.`, fix: { say: expect.stringContaining(say) } }),
    ]);
  });

  describe("with a writer lock", () => {
    const lock = () => path.join(home, ".btb.tmb-writer.lock");
    const hold = (minutes: number) => {
      const since = new Date(Date.now() - minutes * 60_000);
      mkdirSync(lock());
      utimesSync(lock(), since, since);
      return since.toISOString();
    };

    test("names one older than 10 minutes with its path and remedy, removes nothing, and leaves a young one out", () => {
      hold(9);
      expect(botobCheck(env(), answering())).toEqual([]);
      rmSync(lock(), { recursive: true });
      const since = hold(11);
      expect(botobCheck(env(), answering())).toEqual([{
        check: "BoToB", scope: "machine", status: "warn",
        summary: `BoToB's writer lock ${JSON.stringify(lock())} has been held since ${since}, and tmb sends and registers nothing through BoToB while it is there`,
        fix: { say: `stop every tmb process that uses BoToB, then remove that empty folder with \`rmdir ${lock()}\`` },
      }]);
      expect(existsSync(lock())).toBe(true);
    });

    test("names it once beside old copies", () => {
      hold(11);
      writeFileSync(path.join(home, ".btb.tmb-active.json"), "{}");
      const told = [...botobCheck(env(), answering()), ...oldBotobCheck(env(), answering())];
      expect(told.map(({ check }) => check)).toEqual(["BoToB", "old BoToB files"]);
      expect(JSON.stringify(told).split("rmdir")).toHaveLength(2);
      expect(JSON.stringify(told[1])).not.toContain(lock());
    });
  });

  describe("with the PATH of a shell", () => {
    const folder = (name: string) => path.join(home, name, "bin");
    const other = () => path.join(folder(".cargo"), "btb");
    const ran = () => path.join(home, "ran");
    const onPath = (...folders: string[]) => botobCheck(env({ path: folders.join(path.delimiter) }), answering());
    const shared = () => path.dirname(executable);

    beforeEach(() => {
      mkdirSync(folder(".cargo"), { recursive: true });
      writeFileSync(other(), `#!/bin/sh\ntouch '${ran()}'\n`, { mode: 0o755 });
    });
    afterEach(() => expect(existsSync(ran())).toBe(false));

    test("warns of another copy that comes first, with what it means and both ways to settle it, and leaves it alone", () => {
      const before = readFileSync(other(), "utf8");
      expect(onPath(path.join(home, "absent"), folder(".cargo"), shared())).toEqual([{
        check: "BoToB", scope: "machine", status: "warn",
        summary: `the first \`btb\` on the PATH is another file, \`${other()}\`: commands typed as \`btb\`, and the servers they start, use that one and not tmb's \`~/.local/bin/btb\``,
        fix: { say: `put \`~/.local/bin\` before \`${folder(".cargo")}\` on the PATH, or remove \`${other()}\` if you no longer need it` },
      }]);
      expect(readFileSync(other(), "utf8")).toBe(before);
    });

    test("says nothing when the shared one comes first, or a link to it", () => {
      expect(onPath(shared(), folder(".cargo"))).toEqual([]);
      mkdirSync(folder("links"), { recursive: true });
      symlinkSync(executable, path.join(folder("links"), "btb"));
      expect(onPath(folder("links"), folder(".cargo"))).toEqual([]);
    });

    test("passes over a file that nobody can run and a folder that cannot be entered, as a shell does", () => {
      chmodSync(other(), 0o644);
      expect(onPath(folder(".cargo"), shared())).toEqual([]);
      chmodSync(folder(".cargo"), 0);
      try {
        expect(onPath(folder(".cargo"), shared())).toEqual([]);
      } finally {
        chmodSync(folder(".cargo"), 0o755);
      }
    });

    test("with none on the PATH it says so without a warning", () => {
      for (const folders of [[], [path.join(home, "absent")]]) {
        expect(onPath(...folders)).toEqual([{ check: "BoToB", scope: "machine", status: "ok", summary: "no `btb` is on the PATH, so a shell runs it only by its path, `~/.local/bin/btb`, as tmb does" }]);
      }
    });

    test("names only the missing shared program while that is missing", () => {
      rmSync(executable);
      for (const folders of [[folder(".cargo")], []]) expect(onPath(...folders)).toMatchObject([{ summary: `tmb cannot use BoToB: ${MISSING}` }]);
    });
  });

  test("is left out of a session start, which counts a failed install from its file alone", () => {
    expect([LEFT_OUT_OF_QUICK_CHECKS.has("BoToB"), LEFT_OUT_OF_QUICK_CHECKS.has("BoToB enrollment")]).toEqual([true, true]);
    expect(failedBotobUpdateFinding(env())).toEqual([]);
    ended(failure());
    expect(failedBotobUpdateFinding(env())).toMatchObject([{ status: "warn" }]);
    expect(failedBotobUpdateFinding(env({ platform: "linux" }))).toEqual([]);
  });
});

describe("doctor on the approval of enrollment", () => {
  const look = (wakeFrom: string[] | null, over: object = {}) => botobEnrollmentCheck(env(over), home, { wake_from: wakeFrom } as Settings);
  const marker = () => `${botobServiceIdentity(path.join(stateDir, "botob-releases"), home, path.join(home, ".btb"))!.credentialFile}.enrollment`;

  const earlier = (command: string) => `BoToB may hold an earlier approval, which it does not replace: run \`~/.local/bin/btb enrollment-revoke ${home}\` in a terminal to take it back, then \`${command}\` in the project's folder asks anew. That also ends the approval for any other tmb setup that uses it; names already registered stay.`;

  test.each([["warn", ["octo"], "tmb-dev update"], ["ok", [], "tmb-dev botob install"], ["ok", null, "tmb-dev botob install"]] as const)("a project without it gets a %s finding with wake_from %j, and the command that asks for it: %s", (status, wakeFrom, command) => {
    expect(look(wakeFrom === null ? null : [...wakeFrom])).toEqual([{
      check: "BoToB enrollment", scope: "project", status,
      summary: "tmb has no record that you approved BoToB enrollment for this project, so it registers no Codex chat of this project in BoToB. This is only what this tmb recorded, not what BoToB holds",
      fix: { say: `run \`${command}\` in a terminal in the project's folder, which asks you to approve it. If that is not confirmed, ${earlier(command)}` },
    }]);
  });

  test("a recorded one gives no finding, and a record that others can read does not count", () => {
    writeFileSync(marker(), "", { mode: 0o600 });
    expect(look(["octo"])).toEqual([]);
    chmodSync(marker(), 0o644);
    expect(look(["octo"])).toMatchObject([{ status: "warn", fix: { say: expect.stringContaining(`move \`${marker()}\` out of its folder. Then run \`tmb-dev update\``) } }]);
    expect(look(["octo"])[0]!.fix!.say).toContain(earlier("tmb-dev update"));
  });

  test("the service's repair names its own earlier approval", () => {
    expect(earlierApproval("service", { env: { HOME: home }, stateDir }, home, "tmb-dev update")).toContain(`\`~/.local/bin/btb service-revoke ${botobServiceName(home, path.join(home, ".btb"))}\``);
  });

  test("folders that are not private are named as such, not as a missing approval", () => {
    chmodSync(path.dirname(marker()), 0o755);
    expect(look(["octo"])).toMatchObject([{ summary: expect.stringContaining("is not a private folder of yours"), fix: { say: expect.stringContaining("mode 0700") } }]);
    chmodSync(path.join(stateDir, "botob-releases"), 0o755);
    expect(look(["octo"])).toMatchObject([{ summary: expect.stringContaining("could not check") }]);
  });
});

describe("doctor on main chats that tmb registers by itself", () => {
  let record: TestRecord;
  beforeEach(() => void (record = openRecord({ host_roles: { loud: "planner", quiet: "planner" } })));
  afterEach(() => record.close());

  const open = (hostSessionId: string, over: object = {}) => record.store.openSession({ host: "loud", hostSessionId, role: "planner", launchFolder: ".", ...over });
  const look = (ids: readonly string[], over: object = {}, capabilities = BTB_CAPABILITIES_V2) => {
    const adapters = [{ id: "loud", name: "Loud", botobEnrollment: { capability: "claude_enrollment_v2" }, toolCallSessionId: () => null }, { id: "quiet", name: "Quiet", toolCallSessionId: () => null }];
    const sessions = ids.flatMap((id) => adapters.map(({ id: host }) => ({ host, id })));
    return unregisteredChatsCheck(env({ adapters, connections: () => ({ sessions, unnamed: false }), ...over }), record.dir, record.store, answering((command) => (command === "runtime" ? runtimeAnswer() : capabilitiesAnswer(capabilities))));
  };
  const BY_HAND = "joins BoToB by hand, with `~/.local/bin/btb join <name>` run in the chat";

  test("names an open one that is not registered in one line, with when it will be, and none once it is", () => {
    const id = open("a");
    open("other", { host: "quiet" });
    open("worker", { role: "worker" });
    expect(look(["a", "other", "worker"])).toEqual([{
      check: "BoToB enrollment", scope: "project", status: "ok",
      summary: `tmb has not registered this open main chat in BoToB since it last started: ${id}`,
      details: [`a chat opened in the project's own folder registers at its next prompt, or ${BY_HAND}`],
    }]);
    for (const over of [{ platform: "linux" }, { installed: null }, { program: { name: "tmb", channel: "stable" } }]) expect(look(["a"], over)).toEqual([]);
    record.store.botobDelivery.saveBinding({ sessionId: id, hostSessionId: "a", name: "cc-a", bindingRef: "r", scope: realpathSync(record.dir), verifiedAt: new Date().toISOString() });
    expect(look(["a"])).toEqual([]);
  });

  test("names a BoToB that cannot register them as the cause, and the update that brings one that can", () => {
    const id = open("a");
    expect(look(["a"], {}, BTB_CAPABILITIES)).toMatchObject([{
      status: "ok",
      summary: `tmb has not registered this open main chat in BoToB since it last started: ${id}, as BoToB ${BTB_VERSION} lacks \`claude_enrollment_v2\`, which tmb's next update of BoToB brings`,
      details: [`a chat opened in the project's own folder registers at the first prompt after tmb's next update of BoToB, which \`tmb-dev update\` does now, or ${BY_HAND}`],
    }]);
    expect(botobCheck(env(), answering())).toEqual([]);
  });

  test("gives the reason of the last try that did not succeed, and when tmb tries again", () => {
    const chat = "5dc26009-2d7d-45f6-b08b-6130dbec0311";
    const id = open(chat);
    const at = Date.now();
    const refusal = new ChatRefusal(path.join(stateDir, "botob-releases"), "loud", chat);
    const keep = (over: object = {}) => refusal.keep({ count: 2, at, reason: "binding_conflict", program: botobProgramIdentity(home), ...over });
    const told = (over: object = {}, capabilities = BTB_CAPABILITIES_V2) => { const [found] = look([chat], over, capabilities); return [found!.summary, found!.details!.join("\n")]; };
    const NEXT = `a chat opened in the project's own folder registers at its next prompt, or ${BY_HAND}`;
    const summary = `tmb has not registered this open main chat in BoToB since it last started: ${id}. The last try for ${id}, at ${new Date(at).toISOString()}, failed: The chat's BoToB name is bound to another place, such as an earlier process of the same chat.`;

    keep({ count: 1 });
    expect(told()).toEqual([summary, NEXT]);
    keep();
    expect(told()).toEqual([summary, `tmb tries ${id} again at its first prompt after ${new Date(at + 60 * 60_000).toISOString()}, or sooner once the chat is resumed or BoToB is updated, or it ${BY_HAND}`]);
    expect(told({ now: () => new Date(at + 60 * 60_000) })).toEqual([summary, NEXT]);
    keep({ program: "another" });
    expect(told()).toEqual([summary, NEXT]);

    keep({ reason: "capability_missing" });
    const [cause, say] = told({}, BTB_CAPABILITIES);
    expect(cause).toEndWith("which tmb's next update of BoToB brings");
    expect(say).toContain("registers at the first prompt after tmb's next update of BoToB");
  });

  test("names the chat and how to fix a store BoToB could not open or make", () => {
    const chat = "5dc26009-2d7d-45f6-b08b-6130dbec0311";
    const id = open(chat);
    const at = Date.now();
    new ChatRefusal(path.join(stateDir, "botob-releases"), "loud", chat).keep({
      count: 1, at, reason: "store_unavailable", program: botobProgramIdentity(home),
    });
    const [finding] = look([chat]);
    expect(finding!.summary).toContain(`The last try for ${id}, at ${new Date(at).toISOString()}, failed: BoToB could not open or make its store.`);
    expect(finding!.summary).toContain("Check that its data folder (`~/.btb`, unless `BTB_HOME` names another) is yours, that you can write to it, and that it holds only BoToB's files.");
  });

  test("names a registered chat that started again since, by the moment its start hook kept, until it is registered again", () => {
    const chat = "5dc26009-2d7d-45f6-b08b-6130dbec0311";
    const id = open(chat);
    const register = (at: number) => record.store.botobDelivery.saveBinding({ sessionId: id, hostSessionId: chat, name: `cc-${chat}`, bindingRef: "r", scope: realpathSync(record.dir), verifiedAt: new Date(at).toISOString() });
    const now = Date.now();
    register(now + 1);
    expect(look([chat])).toEqual([]);
    open(chat);
    new ChatRefusal(path.join(stateDir, "botob-releases"), "loud", chat).keepStart(now + 2);
    expect(look([chat])[0]!.summary).toBe(`tmb has not registered this open main chat in BoToB since it last started: ${id}`);
    register(now + 2);
    expect(look([chat])).toEqual([]);
  });

  const IF_OWN = `a chat whose launch folder tmb does not know: if that is the project's own folder, it registers at its next prompt, else it ${BY_HAND}`;

  test("tells a chat without a launch folder that it registers if it was opened in the project's own", () => {
    const id = open("c", { launchFolder: null });
    expect(look(["c"])).toMatchObject([{ summary: `tmb has not registered this open main chat in BoToB since it last started: ${id}`, details: [IF_OWN] }]);
    open("a");
    open("b", { launchFolder: "src" });
    expect(look(["a", "b", "c"])[0]!.details).toEqual([`a chat opened in the project's own folder registers at its next prompt, or ${BY_HAND}`, IF_OWN, "one opened in another folder only joins by hand"]);
  });

  test("gives the reason of the last try of a chat without a launch folder, which blames no folder, and its wait", () => {
    const chat = "5dc26009-2d7d-45f6-b08b-6130dbec0311";
    const id = open(chat, { launchFolder: null });
    const at = Date.now();
    const keep = (count: number, reason: "session_unverified" | "enrollment_disabled") =>
      new ChatRefusal(path.join(stateDir, "botob-releases"), "loud", chat).keep({ count, at, reason, program: botobProgramIdentity(home) });
    const failed = `. The last try for ${id}, at ${new Date(at).toISOString()}, failed: `;
    keep(1, "session_unverified");
    const [first] = look([chat]);
    expect(first!.summary).toEndWith(`${failed}BoToB could not verify the chat as a main chat the user opened. Some versions of BoToB also say so of one whose agent works in a subfolder.`);
    expect(first!.details).toEqual([IF_OWN]);
    keep(2, "enrollment_disabled");
    const [second] = look([chat]);
    expect(second!.summary).toEndWith(`${failed}BoToB does not take chats of the folder that the agent worked in, which may be another than the one the chat was opened in.`);
    expect(second!.details).toEqual([`tmb tries ${id} again at its first prompt after ${new Date(at + 60 * 60_000).toISOString()}, or sooner once the chat is resumed or BoToB is updated, or it ${BY_HAND}`]);
  });

  test("prints that advice in plain output too", () => {
    open("a");
    open("c", { launchFolder: null });
    const plain = formatFindings(look(["a", "c"]));
    expect(plain).toContain(`\n      a chat opened in the project's own folder registers at its next prompt, or ${BY_HAND}\n      ${IF_OWN}\n`);
  });

  test("tells a chat of another folder, which only joins by hand", () => {
    open("b", { launchFolder: "src" });
    expect(look(["b"])[0]!.details).toEqual([`one opened in another folder ${BY_HAND}`]);
    open("a");
    expect(look(["a", "b"])[0]).toMatchObject({ summary: expect.stringContaining("these open main chats"), details: [expect.stringContaining("next prompt"), "one opened in another folder only joins by hand"] });
  });
});

describe("doctor on hooks that a host skips", () => {
  let record: TestRecord;
  let asked: string[];
  const untrusted = { why: "untrusted", events: ["UserPromptSubmit", "Stop"], fix: "trust them." };
  beforeEach(() => {
    record = openRecord();
    asked = [];
    mkdirSync(path.join(home, ".btb"), { mode: 0o700 });
    writeFileSync(path.join(home, ".btb", "groups-in-use"), "");
  });
  afterEach(() => record.close());

  const host = (...answer: object[]) => ({ id: "loud", name: "Loud", skippedHooks: async (folder: string) => (asked.push(folder), answer) });
  const there = (answer: object[], over: object = {}) => env({ cwd: record.dir, adapters: [host(...answer), { id: "quiet", name: "Quiet" }], ...over });
  const WARNING = {
    check: "BoToB group posts", scope: "project", status: "warn",
    summary: "Loud says that these hooks of tmb's are not trusted, so it does not run them: UserPromptSubmit, Stop. A chat there gets the unread posts of its BoToB groups only from a trusted hook",
    fix: { say: "trust them." },
  };

  test("names their events and what the user does once there are groups, and nothing when the host names none", async () => {
    expect(await groupPostsCheck(there([untrusted]))).toEqual([WARNING as never]);
    expect(asked).toHaveLength(1);
    expect(await groupPostsCheck(there([]))).toEqual([]);
  });

  test("tells a turned-off hook for group posts apart, and how to turn it on", async () => {
    const off = { why: "turned_off", events: ["UserPromptSubmit"], fix: "turn it on." };
    expect(await groupPostsCheck(there([off]))).toEqual([{
      check: "BoToB group posts", scope: "project", status: "warn",
      summary: "Loud says that tmb's hook for the posts of BoToB groups is turned off, so a chat there gets no unread posts of its BoToB groups: UserPromptSubmit",
      fix: { say: "turn it on." },
    }]);
    expect(await groupPostsCheck(there([untrusted, off]))).toHaveLength(2);
  });

  test("names waiting messages too for a host whose hook gives them", async () => {
    const posts = { hook: "botob-posts", maxBytes: 9_000, givesMessages: true };
    const off = { why: "turned_off", events: ["UserPromptSubmit"], fix: "turn it on." };
    const told = await groupPostsCheck(env({ cwd: record.dir, adapters: [{ ...host(untrusted, off), botobGroupPosts: posts }], connections: () => ({ sessions: [], unnamed: false }) }));
    expect(told.map(({ summary }) => summary)).toEqual([
      "Loud says that these hooks of tmb's are not trusted, so it does not run them: UserPromptSubmit, Stop. A chat there gets the unread posts of its BoToB groups and the text of its waiting BoToB messages only from a trusted hook",
      "Loud says that tmb's hook for the posts of BoToB groups is turned off, so a chat there gets no unread posts of its BoToB groups and no text of its waiting BoToB messages: UserPromptSubmit",
    ]);
  });

  test("claims waiting messages on Codex and not on Claude Code", () => {
    expect(HOST_ADAPTERS.filter(({ botobGroupPosts }) => botobGroupPosts?.givesMessages).map(({ id }) => id)).toEqual(["codex"]);
  });

  test("asks no host when BoToB's folder cannot be read", async () => {
    chmodSync(path.join(home, ".btb"), 0);
    try {
      expect(await groupPostsCheck(there([untrusted]))).toEqual([]);
    } finally {
      chmodSync(path.join(home, ".btb"), 0o700);
    }
    expect(asked).toEqual([]);
  });

  test("asks no host without groups, where no BoToB comes with tmb or outside a project", async () => {
    for (const over of [{ platform: "linux" }, { installed: null }, { program: { name: "tmb", channel: "stable" } }, { cwd: home }, { codeGraph: { env: { HOME: home, BTB_HOME: "relative" } } }]) {
      expect(await groupPostsCheck(there([untrusted], over))).toEqual([]);
    }
    rmSync(path.join(home, ".btb", "groups-in-use"));
    expect(await groupPostsCheck(there([untrusted]))).toEqual([]);
    mkdirSync(path.join(home, ".btb", "groups-in-use"));
    expect(await groupPostsCheck(there([untrusted]))).toEqual([]);
    expect(asked).toEqual([]);
  });

  describe("on chats opened in another folder", () => {
    const direct = { id: "loud", name: "Loud", botobEnrollment: { capability: "claude_enrollment_v2" }, botobGroupPosts: { hook: "botob-posts", maxBytes: 9_000 }, toolCallSessionId: () => null };
    const plain = { id: "quiet", name: "Quiet", toolCallSessionId: () => null };
    const open = (hostSessionId: string, over: object = {}) => record.store.openSession({ host: "loud", hostSessionId, role: "planner", launchFolder: "src", ...over });
    const look = (ids: readonly string[], over: object = {}) => {
      const sessions = ids.flatMap((id) => [direct, plain].map(({ id: host }) => ({ host, id })));
      return groupPostsCheck(env({ cwd: record.dir, adapters: [direct, plain], connections: () => ({ sessions, unnamed: false }), ...over }));
    };
    const fix = (resumed = "this one") => ({ say: `open a new chat in the project's own folder, \`${record.dir}\`; resuming ${resumed} there does not help, as tmb keeps the folder in which it first saw a chat opened` });

    test("names an open one once, also when it joined BoToB by hand, and what the user does", async () => {
      const id = open("a");
      const expected = [{
        check: "BoToB group posts", scope: "project", status: "warn",
        summary: `this open main chat was opened in another folder than the project's own, so it gets no unread posts of BoToB groups, also after joining BoToB by hand: ${id}`,
        fix: fix(),
      }];
      expect(await look(["a"])).toEqual(expected as never);
      record.store.botobDelivery.saveBinding({ sessionId: id, hostSessionId: "a", name: "by-hand", bindingRef: "r", scope: realpathSync(record.dir), verifiedAt: new Date().toISOString() });
      const [told, ...rest] = await look(["a"]);
      expect(rest).toEqual([]);
      expect(told).toMatchObject({ summary: expect.stringContaining("gets no unread posts"), fix: fix() });
    });

    test.each(["claude-code", "codex"])("names one of %s", async (host) => {
      const real = HOST_ADAPTERS.find(({ id }) => id === host)!;
      const id = open("a", { host });
      const adapter = { id: host, name: real.name, botobGroupPosts: real.botobGroupPosts, toolCallSessionId: () => null };
      const found = await look(["a"], { adapters: [adapter], connections: () => ({ sessions: [{ host, id: "a" }], unnamed: false }) });
      expect(found).toHaveLength(1);
      expect(found[0]!.summary).toContain(`so it gets no unread posts of BoToB groups${host === "codex" ? ", and on Codex no text of waiting BoToB messages" : ""}, also after`);
      expect(found[0]!.summary).toEndWith(`: ${id}`);
      expect(found[0]!.fix).toEqual(fix());
    });

    test("names several in one finding", async () => {
      open("a");
      open("b", { launchFolder: ".worktrees/x" });
      const found = await look(["a", "b"]);
      expect(found).toHaveLength(1);
      expect(found[0]!.summary).toStartWith("these open main chats were opened in another folder than the project's own, so they get no unread posts");
      expect(found[0]!.fix).toEqual(fix("these"));
    });

    test("names none opened in the project's own folder or an unknown one, closed, of a role or of another host, and none without groups", async () => {
      open("own", { launchFolder: "." });
      open("unknown", { launchFolder: null });
      open("worker", { role: "worker" });
      open("other", { host: "quiet" });
      open("closed");
      record.store.sessions.endSession("loud", "closed");
      expect(await look(["own", "unknown", "worker", "other"])).toEqual([]);
      open("a");
      expect(await look(["a"])).toHaveLength(1);
      rmSync(path.join(home, ".btb", "groups-in-use"));
      expect(await look(["a"])).toEqual([]);
    });
  });

  describe("on a shared program that is too old for posts", () => {
    const look = (capabilities: readonly string[], over: object = {}) => botobCheck(env(over), answering((command) => (command === "runtime" ? runtimeAnswer() : capabilitiesAnswer(capabilities))));

    test("says that no chat gets posts until tmb has updated it, and asks the program no more often than without groups", () => {
      expect(look(BTB_CAPABILITIES_V2)).toEqual([{
        check: "BoToB group posts", scope: "machine", status: "warn",
        summary: `BoToB ${BTB_VERSION} lacks \`group_unread\`, so no chat gets the unread posts of its BoToB groups until tmb has updated BoToB`,
        fix: { say: "`tmb-dev update`, which updates BoToB too" },
      }]);
      const withGroups = probes;
      expect(look(BTB_CAPABILITIES_GROUPS)).toEqual([]);
      rmSync(path.join(home, ".btb", "groups-in-use"));
      probes = 0;
      expect(look(BTB_CAPABILITIES_V2)).toEqual([]);
      expect(probes).toBe(withGroups);
    });

    test("names the hosts whose chats get no waiting messages either", () => {
      const adapters = [{ name: "Loud", botobGroupPosts: { hook: "botob-posts", maxBytes: 9_000, givesMessages: true } }, { name: "Quiet", botobGroupPosts: { hook: "botob-posts", maxBytes: 9_000 } }];
      expect(look(BTB_CAPABILITIES_V2, { adapters })[0]!.summary).toBe(`BoToB ${BTB_VERSION} lacks \`group_unread\`, so no chat gets the unread posts of its BoToB groups, and no Loud chat the text of its waiting BoToB messages, until tmb has updated BoToB`);
    });

    test("says only that it cannot be used when it cannot", () => {
      expect(botobCheck(env(), silent).map(({ check }) => check)).toEqual(["BoToB"]);
    });
  });

  describe("on a hooks file without the hook for group posts", () => {
    const GAP = "/there/hooks.json does not wire the UserPromptSubmit hook of tmb's";
    const look = (gaps: string[], over: object = {}) => {
      const adapters = [{ id: "loud", name: "Loud", wiringGaps: () => gaps, groupPostsGap: () => GAP }];
      return hostFilesChecks(env({ cwd: record.dir, adapters, tmbCommand: ["tmb-dev"], ...over }), record.dir, { store: record.store, settings: { ...readSettings(record.store), host_roles: { loud: "planner" } } as Settings })
        .filter(({ summary }) => summary.startsWith("Loud"));
    };
    const TOLD = {
      check: "host files", scope: "project", status: "warn", summary: "Loud's files differ from what this tmb wires",
      details: [`${GAP}, so no Loud chat of this project gets the unread posts of its BoToB groups`],
      fix: { say: "`tmb-dev init --host loud`" },
    };

    test.each([["the shared one, which is a gap anyway", [GAP]], ["the project's own, which is none", []]])("says once of %s that no posts arrive, and what adds the hook", (_, gaps) => {
      expect(look(gaps)).toEqual([TOLD as never]);
    });

    test("names waiting messages too for a host whose hook gives them", () => {
      const adapters = [{ id: "loud", name: "Loud", wiringGaps: () => [GAP], groupPostsGap: () => GAP, botobGroupPosts: { hook: "botob-posts", maxBytes: 9_000, givesMessages: true } }];
      expect(look([], { adapters })[0]!.details).toEqual([`${GAP}, so no Loud chat of this project gets the unread posts of its BoToB groups and the text of its waiting BoToB messages`]);
    });

    test("keeps the other gaps, and without groups says nothing of posts", () => {
      expect(look(["another gap", GAP])[0]!.details).toEqual(["another gap", ...TOLD.details]);
      rmSync(path.join(home, ".btb", "groups-in-use"));
      expect(look([GAP])[0]!.details).toEqual([GAP]);
      expect(look([])).toMatchObject([{ status: "ok" }]);
    });
  });

  test("is printed by the command", async () => {
    const out: string[] = [];
    rmSync(executable);
    await runDoctorCommand([], there([untrusted], { version: "1.2.0", tmbCommand: ["tmb-dev"], copiesPrices: false, isRunning: () => false, versionOf: () => null, gh: () => ({ installed: true, signedIn: true }) }), { out: (text) => out.push(text), err: () => {}, ask: null });
    expect(out.join("\n")).toContain(`! BoToB group posts: ${WARNING.summary}\n      fix: trust them.`);
  });
});

describe("a planner's session start", () => {
  const start = (over: object = {}) => botobAtStart(env(over), home);

  test("says nothing of a usable program, and of a missing one each time, without running it", () => {
    expect(start()).toBeNull();
    rmSync(executable);
    for (let n = 0; n < 2; n += 1) expect(start()).toEqual({ state: "unusable", problem: `Tell the user: ${MISSING} To repair it, ${INSTALL}.` });
  });

  test("names an unsafe program once as one cause, though the last install failed of it too", () => {
    rmSync(executable);
    symlinkSync(path.join(home, "elsewhere"), executable);
    ended(failure({ code: "place_unusable", reason: "The place cannot be used." }));
    expect(start()).toMatchObject({ state: "unusable", problem: expect.stringContaining("or move the file away. Then run `tmb-dev botob install`") });
    expect(JSON.stringify(start())).not.toContain("The place cannot be used.");
  });

  test("tells the owner's problem until it was told, and again only when it is another one", () => {
    const tell = () => {
      const found = start();
      if (found !== null && found.state !== "unavailable") found.markTold?.();
      return found;
    };
    ended(failure());
    expect(start()).toMatchObject({ state: "usable", problem: `Tell the user: The last install or update of BoToB failed: The release does not fit. After that, ${INSTALL}.` });
    expect(tell()).not.toBeNull();
    expect(tell()).toBeNull();
    ended(failure({ version: "0.3.0" }));
    expect(tell()).not.toBeNull();
    ended(failure({ version: "0.3.0", code: "checksum_mismatch", reason: "The file differs." }));
    expect(tell()).toMatchObject({ problem: expect.stringContaining("The file differs.") });
    expect(tell()).toBeNull();
  });

  test("and doctor both say of a program without a readable answer to move it away and then install", async () => {
    const outcome = await updateSharedBotob(
      { stateRoot: path.join(stateDir, "botob-releases"), channel: "dev", platform: "darwin", arch: "arm64", env: { HOME: home }, botobHome: path.join(home, ".btb") },
      { client: async () => ({ stdout: "", exitCode: 1, timedOut: false }), release: () => { throw new Error("looked for a release"); } },
    );
    expect(outcome).toMatchObject({ code: "answer_unreadable" });
    const inOrder = /try again, and if it still gives none, move `~\/\.local\/bin\/btb` away .*run `tmb-dev botob install` in a terminal/;
    expect(start()).toMatchObject({ state: "usable", problem: expect.stringMatching(inOrder) });
    expect(botobCheck(env(), silent)).toMatchObject([{
      summary: "tmb cannot use BoToB: The BoToB at `~/.local/bin/btb` gave no runtime diagnostics that TMB can read.",
      fix: { say: `${INSTALL}. If it still gives no answer, move \`~/.local/bin/btb\` away and run that again` },
    }]);
    const [answersAgain] = botobCheck(env(), answering());
    expect(`${answersAgain!.summary} ${answersAgain!.fix!.say}`).toMatch(inOrder);
  });

  test("leaves a problem that passes by itself to doctor", () => {
    ended(failure({ passes: true }));
    expect(start()).toBeNull();
  });
});

describe("where no BoToB comes with tmb", () => {
  const nothing = { codeGraph: { env: new Proxy({}, { get: () => { throw new Error("looked for btb"); } }) } };

  test.each(["linux", "win32"])("on %s doctor has one ok finding and the start one state, with no look for btb", (platform) => {
    rmSync(executable);
    ended(failure());
    const there = env({ platform, ...nothing });
    expect(botobCheck(there, silent)).toEqual([{ check: "BoToB", scope: "machine", status: "ok", summary: "messaging between planners through BoToB is not available on this system yet" }]);
    expect(botobEnrollmentCheck(there, home, { wake_from: ["octo"] } as Settings)).toEqual([]);
    expect(botobAtStart(there, home)).toEqual({ state: "unavailable" });
    expect(existsSync(path.join(stateDir, "botob-releases", "shared-btb-told.json"))).toBe(false);
  });

  test.each([["rc", { program: { name: "tmb-rc", channel: "rc" } }], ["stable", { program: { name: "tmb", channel: "stable" } }], ["a source run", { installed: null }]])("%s says nothing of it", (_, over) => {
    rmSync(executable);
    for (const platform of ["darwin", "linux"]) {
      const there = env({ ...over, platform });
      expect([botobCheck(there, silent), botobEnrollmentCheck(there, home, { wake_from: ["octo"] } as Settings), botobAtStart(there, home)]).toEqual([[], [], null]);
    }
  });
});
