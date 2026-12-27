// session_start's input (ADAPTERS.md "Where Codex does not run tmb's hooks"): its caller does not know its role yet,
// so the tool takes none, and a wrong word for it must not cost the planner its prompt.
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { ToolSession } from "../../../../src/engine/tools/server.ts";
import { SESSION_START_TOOL } from "../../../../src/engine/tools/session-start.ts";
import { writeSetting } from "../../../../src/engine/index.ts";
import { openRecord, type TestRecord } from "../../../lib/record.ts";

setDefaultTimeout(30_000);

const HOST = "test-host";
const HUMAN = { kind: "human" } as const;
const START_TEXT = "the session start hook's text";

let record: TestRecord;
let tools: ToolSession;

beforeEach(() => {
  record = openRecord();
  const u = undefined;
  const unrunHooks = { remedy: "trust them.", startText: async () => START_TEXT, isSubagentCall: () => false };
  tools = new ToolSession(record.dir, HOST, u, u, u, u, u, u, u, u, u, u, u, u, u, u, u, u, u, u, u, u, u, u, u, u, u, u, u, u, u, unrunHooks);
});

afterEach(() => {
  tools.close();
  record.close();
});

async function start(args?: Record<string, unknown>): Promise<{ refused: boolean; text: string }> {
  const { isError, content } = await tools.call(SESSION_START_TOOL, args);
  return { refused: isError === true, text: (content[0] as { text: string }).text };
}

test.each([[undefined], [{}], [{ role: "bro" }], [{ role: "planner" }], [{ role: "main agent" }], [{ role: "" }], [{ role: null }]])("%j gives the start text", async (args) => {
  const { refused, text } = await start(args);
  expect(text).toEndWith(START_TEXT);
  expect(refused).toBe(false);
});

test.each(["worker", "reviewer", "curator", "designer"])("a call as the %s, which a subagent runs, is refused", async (role) => {
  record.store.createRole(HUMAN, { name: "designer", purpose: "Draws screens.", prompt: "You draw screens." });
  const { refused, text } = await start({ role });
  expect(refused).toBe(true);
  expect(text).toContain("go on with your own role");
  expect(text).not.toContain(START_TEXT);
});

test("a host whose own role is the reviewer gets its start text when it names it", async () => {
  writeSetting(record.store, HUMAN, "host_roles", { [HOST]: "reviewer" });
  expect(await start({ role: "reviewer" })).toMatchObject({ refused: false });
  expect(await start({ role: "worker" })).toMatchObject({ refused: true });
});

test("the server's instructions say who bro is, and to call it even after a bare greeting", () => {
  expect(tools.instructions()).toBe(
    `You are bro, this project's planner ("@bro" is you), but ${HOST} skipped tmb's hooks, so your prompt is missing. At the user's first message, even a bare greeting, call the tool session_start of this server before you answer. Not if you were started as a worker or reviewer.`,
  );
});

test("on a host whose main agent is the reviewer, the server's instructions name that role and never the planner", () => {
  writeSetting(record.store, HUMAN, "host_roles", { [HOST]: "reviewer" });
  const instructions = tools.instructions()!;
  expect(instructions).toStartWith(`You are this project's reviewer, but ${HOST} skipped tmb's hooks`);
  expect(instructions).toContain(SESSION_START_TOOL);
  expect(instructions).not.toMatch(/bro|planner/);
  expect(instructions.length).toBeLessThanOrEqual(280);
});

test("its listed input schema has no field", () => {
  const listed = tools.tools().find(({ name }) => name === SESSION_START_TOOL)!;
  expect(listed.inputSchema).toEqual({ type: "object", properties: {}, required: [], additionalProperties: false });
});
