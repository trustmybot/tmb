// The front with tmb's own tool server as its engines (meta-engine.ts), where the unit tests under
// tests/unit/cli/updates/ use stand-ins: a call's `_meta` records it under the host's session, a
// session moves to another build with its subscription and is told which tools changed, and a call the engine refuses for a newer
// record runs once more (docs/flows/1_INSTALL.md, "Hot update").
import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { PassThrough } from "node:stream";
import { createInterface } from "node:readline";
import { CLIENT_CAPABILITIES_META_KEY, CLIENT_INFO_META_KEY, PROTOCOL_VERSION_META_KEY, SERVER_INFO_META_KEY, SUBSCRIPTION_ID_META_KEY } from "@modelcontextprotocol/server";
import { HOST_ADAPTERS } from "../../../src/adapters/index.ts";
import { type FrontOptions, runFront } from "../../../src/cli/updates/tool-front.ts";
import { openRecord, type TestRecord } from "../../lib/record.ts";

setDefaultTimeout(30_000);

const ENGINE = path.join(import.meta.dir, "meta-engine.ts");
const STAND_IN = path.join(import.meta.dir, "../../unit/cli/updates/stall-engine.ts");
const OWN = "1.0.0";
const INSTALLED = "2.0.0";
const MODERN = "2026-07-28";
const META = { [PROTOCOL_VERSION_META_KEY]: MODERN, [CLIENT_INFO_META_KEY]: { name: "test", version: "1" }, [CLIENT_CAPABILITIES_META_KEY]: {} };

type ListedTool = { name: string; inputSchema: { properties: Record<string, unknown> } };

type Message = {
  id?: unknown;
  method?: string;
  params?: { notifications?: Record<string, unknown>; _meta?: Record<string, unknown> };
  result?: { isError?: boolean; capabilities?: { tools?: { listChanged?: boolean } }; content?: { text: string }[]; tools?: ListedTool[]; _meta?: Record<string, unknown> };
  error?: unknown;
};

let record: TestRecord;
/** The fronts a test opened, ended after it so none leaves an engine running, also when it failed. */
const fronts: (() => Promise<number>)[] = [];

beforeEach(() => {
  record = openRecord();
});

afterEach(async () => {
  for (const end of fronts.splice(0)) await end();
  record.close();
});

const engine = (version: string) => [process.execPath, ENGINE, record.dir, version];
const texts = (answer: Message) => (answer.result?.content ?? []).map((part) => part.text);
const text = (answer: Message) => texts(answer).join("\n");
const movedLine = (from: string, to: string) => `tmb moved this session from ${from} to ${to}.`;

/** A front with `ownEngine` whose installed version is read from `installedVersion`. Every message to the host lands in `seen`. */
function front(ownEngine: string[], installedEngine: string[] | null, installedVersion: () => string | null, options?: Pick<FrontOptions, "env" | "reloadTools" | "directSkillPath">) {
  const input = new PassThrough();
  const output = new PassThrough();
  const seen: Message[] = [];
  const waiters: { matches: (message: Message) => boolean; resolve: (message: Message) => void }[] = [];
  createInterface({ input: output }).on("line", (line) => {
    const message = JSON.parse(line) as Message;
    seen.push(message);
    for (const waiter of waiters) if (waiter.matches(message)) waiter.resolve(message);
  });
  const next = (matches: (message: Message) => boolean) => new Promise<Message>((resolve) => waiters.push({ matches, resolve }));
  const versions: string[] = [];
  const failures: string[] = [];
  const done = runFront({
    ownEngine,
    installedEngine,
    installedVersion,
    env: { ...process.env, TMB_NO_UPDATE: "1" },
    onVersion: (version) => versions.push(version),
    onWait: () => {},
    onMoveFailed: (reason) => failures.push(reason),
    restartHost: "restart it",
    reloadTools: "a new chat",
    program: "tmb",
    ...options,
    input,
    output,
  });
  const end = () => {
    input.end();
    return done;
  };
  fronts.push(end);
  const send = (message: Record<string, unknown>) => input.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  const ask = (id: number, method: string, params: Record<string, unknown> = {}) => {
    const answer = next((message) => message.id === id && message.method === undefined);
    send({ id, method, params });
    return answer;
  };
  return { seen, next, send, ask, end, versions, failures };
}

describe("the front with tmb's own tool server", () => {
  test("a call's _meta reaches the engine, which records the call under the session it names", async () => {
    const host = front(engine("0.0.0-meta"), null, () => null);
    const opening = await host.ask(1, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
    expect(opening.error).toBeUndefined();
    host.send({ method: "notifications/initialized" });
    const call = await host.ask(2, "tools/call", { name: "issue_create", arguments: { title: "Through the front" }, _meta: { sessionId: "host-front" } });
    expect(call.result?.isError).toBeFalsy();
    const issueId = (JSON.parse(call.result!.content![0]!.text) as { id: string }).id;
    expect(await host.end()).toBe(0);

    const db = new Database(record.path, { readonly: true });
    try {
      expect(db.query("SELECT host, host_session_id FROM sessions").all()).toEqual([{ host: "test-host", host_session_id: "host-front" }]);
      const recorded = db.query("SELECT s.host_session_id FROM events e JOIN sessions s ON s.id = e.actor_session WHERE e.record_id = ?").all(issueId);
      expect(recorded.length).toBeGreaterThan(0);
      for (const row of recorded) expect(row).toEqual({ host_session_id: "host-front" });
    } finally {
      db.close();
    }
  });

  test("a session with a subscription moves to the installed build at its next tool call", async () => {
    let installed = OWN;
    const host = front(engine(OWN), engine(INSTALLED), () => installed);
    const discovered = await host.ask(0, "server/discover", { _meta: META });
    expect(discovered.result!.capabilities!.tools!.listChanged).toBe(true);
    const acknowledged = host.next((message) => message.method === "notifications/subscriptions/acknowledged");
    host.send({ id: 1, method: "subscriptions/listen", params: { _meta: META, notifications: { toolsListChanged: true } } });
    expect((await acknowledged).params!.notifications).toEqual({ toolsListChanged: true });
    installed = INSTALLED;
    const call = (id: number, title: string) => host.ask(id, "tools/call", { name: "issue_create", arguments: { title }, _meta: META });
    const moved = await call(2, "after the move");
    expect(host.failures).toEqual([]);
    expect(moved.result!.isError).toBeFalsy();
    expect((moved.result!._meta![SERVER_INFO_META_KEY] as { version: string }).version).toBe(INSTALLED);
    expect(texts(moved).at(-1)).toBe(movedLine(OWN, INSTALLED));
    expect(host.versions).toEqual([OWN, INSTALLED]);
    // A later call reaches the host after everything the new engine said about the subscription.
    await call(3, "one more");
    expect(host.seen.filter((message) => message.method === "notifications/subscriptions/acknowledged")).toHaveLength(1);
    const changed = host.seen.filter((message) => message.method === "notifications/tools/list_changed");
    expect(changed).toHaveLength(1);
    expect(changed[0]!.params!._meta![SUBSCRIPTION_ID_META_KEY]).toBe(1);
    expect(host.seen.filter((message) => message.id === 1)).toEqual([]);
    expect(await host.end()).toBe(0);
  });

  for (const [id, skillPath, reload] of [
    ["codex", ".agents/skills/<name>/SKILL.md", "A new Codex session"],
    ["claude-code", ".claude/skills/<name>/SKILL.md", "`/compact`, or a subagent started now,"],
  ] as const) {
    test(`gives ${id} its own recovery guidance once when skill_search is missing`, async () => {
      const adapter = HOST_ADAPTERS.find((candidate) => candidate.id === id)!;
      const directSkillPath = path.relative(record.dir, adapter.projectSkills!.skillFile(record.dir, "<name>"));
      expect(directSkillPath.split(path.sep).join("/")).toBe(skillPath);
      const tool = { name: "skill_search", inputSchema: { type: "object" } };
      const toolFile = path.join(record.dir, "tools.json");
      writeFileSync(toolFile, JSON.stringify({ [OWN]: [[]], [INSTALLED]: [[tool]] }));
      let installed = OWN;
      const host = front([process.execPath, STAND_IN, OWN], [process.execPath, STAND_IN, INSTALLED], () => installed, {
        env: { ...process.env, STALL_ENGINE_TOOLS: toolFile },
        reloadTools: adapter.reloadTools,
        directSkillPath,
      });
      await host.ask(1, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: id, version: "1" } });
      host.send({ method: "notifications/initialized" });
      installed = INSTALLED;
      expect((await host.ask(2, "tools/list")).result as unknown).toEqual({ tools: [tool] });
      const call = (requestId: number) => host.ask(requestId, "tools/call", { name: "echo", arguments: {} });
      const [version, note] = texts(await call(3));
      expect(version).toBe(INSTALLED);
      expect(note).toContain("- New tools: skill_search");
      expect(note).toContain(`If skill_search is missing and you know the skill name, read \`${directSkillPath}\` directly.`);
      expect(note).toEndWith(`${reload} loads the full new definitions.`);
      expect(texts(await call(4))).toEqual([INSTALLED]);
    });
  }

  // In both protocols: a host that opens with `initialize`, and one that opens with `server/discover`.
  for (const protocol of ["initialize", "server/discover"] as const) {
    const modern = protocol === "server/discover";

    test(`a fresh list moves the engine and the next tool call reports the change (${protocol})`, async () => {
      let installed = OWN;
      const host = front(engine(OWN), [...engine(INSTALLED), "new-input"], () => installed);
      const ask = (id: number, method: string, params: Record<string, unknown>) => host.ask(id, method, modern ? { ...params, _meta: META } : params);
      if (modern) await ask(1, protocol, {});
      else {
        await ask(1, protocol, { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
        host.send({ method: "notifications/initialized" });
      }
      const call = (id: number, more: Record<string, unknown> = {}) => ask(id, "tools/call", { name: "issue_create", arguments: { title: `call ${id}`, ...more } });
      const listedInputs = async (id: number) => {
        const list = await ask(id, "tools/list", {});
        expect(list.error).toBeUndefined();
        expect(list.result?.content).toBeUndefined();
        return list.result!.tools!.find(({ name }) => name === "issue_create")!.inputSchema.properties;
      };
      expect((await listedInputs(2)).urgency).toBeUndefined();
      installed = INSTALLED;
      expect((await listedInputs(3)).urgency).toEqual({ type: "integer", description: "How soon it is needed, in days." });
      const denied = await call(4, { urgency: 2, role: "reviewer" });
      expect(denied.result?.isError).toBe(true);
      expect(texts(denied)[0]).toContain("issue.create");
      expect(texts(denied)[1]).toBe(
        `${movedLine(OWN, INSTALLED)} The tool definitions changed:
- issue_create:
  - new input urgency (integer, optional): How soon it is needed, in days.
The host may still show the old definition of a tool this conversation already loaded; a call may use the inputs named here all the same. a new chat loads the full new definitions.`,
      );
      // The input the line names is taken, and the change is told once.
      const after = await call(5, { urgency: 2 });
      expect(after.result?.isError).toBeFalsy();
      expect(texts(after)).toHaveLength(1);
      expect(host.failures).toEqual([]);
      expect(await host.end()).toBe(0);
    });

    test(`a call refused for a newer record is marked, so it runs again (${protocol})`, async () => {
      let installed = OWN;
      /** Installs INSTALLED at the first read of the installed version for which this holds. */
      let lands: (() => boolean) | null = null;
      const host = front(engine(OWN), [process.execPath, STAND_IN, INSTALLED, ...(modern ? [MODERN] : [])], () => {
        if (lands?.()) installed = INSTALLED;
        return installed;
      });
      const ask = (id: number, method: string, params: Record<string, unknown>) => host.ask(id, method, modern ? { ...params, _meta: META } : params);
      if (modern) await ask(1, protocol, {});
      else {
        await ask(1, protocol, { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
        host.send({ method: "notifications/initialized" });
      }
      const call = (id: number, title: string) => ask(id, "tools/call", { name: "issue_create", arguments: { title } });
      expect((await call(2, "before the update")).result?.isError).toBeFalsy();
      const db = new Database(record.path);
      const { user_version: version } = db.query("PRAGMA user_version").get() as { user_version: number };
      db.run(`PRAGMA user_version = ${version + 1}`);
      db.close();
      const refused = await call(3, "no newer build yet");
      expect(refused.result?.isError).toBe(true);
      expect(texts(refused)[0]).toContain("This write was refused; anything written before it stays. Call issue_create again once this session runs a tmb that reads the record");
      // The version the installed file reports is read once before the call, and once more when it is refused.
      let asked = 0;
      lands = () => asked++ > 0;
      expect(texts(await call(4, "after it"))).toEqual([INSTALLED, expect.stringMatching(new RegExp(`^tmb ran this call twice: .* on ${INSTALLED.replaceAll(".", "\\.")};`))]);
      expect(await host.end()).toBe(0);
    });
  }
});
