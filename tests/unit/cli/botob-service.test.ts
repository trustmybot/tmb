import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { botobReceiptLookup, botobResumeDelivery, botobService, type BotobServiceOptions, RECEIPT_TIMEOUT_MS, SEND_TIMEOUT_MS } from "../../../src/cli/program/botob-service.ts";

setDefaultTimeout(30_000);

const eventKey = "event:one.17_ab-c";
const credential = "0123456789abcdef0123456789abcdef";
const bindingRef = "fedcba9876543210fedcba9876543210";
const alice = { name: "alice", bindingRef };
const bob = { name: "bob", bindingRef };
let root: string;
let scope: string;
let log: string;
let options: BotobServiceOptions;

beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-botob-service-")));
  scope = path.join(root, "project");
  mkdirSync(scope);
  log = path.join(scope, "calls.jsonl");
  options = {
    executable: path.join(root, "verified-btb"),
    credentialFile: path.join(root, "service.key"),
    service: "test-service",
    scope,
    home: root,
    botobHome: path.join(root, "data"),
    integrationNoMigrate: true,
  };
  writeFileSync(options.credentialFile, credential + "\n", { mode: 0o600 });
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

function installFixture(body: string): void {
  const script = path.join(root, "fixture.ts");
  writeFileSync(script, `
    import { appendFileSync } from "node:fs";
    const raw = await Bun.stdin.text();
    const request = JSON.parse(raw);
    const command = process.argv[2];
    const names = request.recipients.map(target => typeof target === "string" ? target : target.name);
    appendFileSync("calls.jsonl", JSON.stringify({
      command, args: process.argv.slice(3), cwd: process.cwd(), bytes: Buffer.byteLength(raw), request,
      home: process.env.HOME, botobHome: process.env.BTB_HOME, path: process.env.PATH,
      parentValue: process.env.TMB_TEST_SERVICE_PARENT_VALUE ?? null,
      credentialInEnv: Object.values(process.env).includes(request.credential),
    }) + "\\n");
    ${body}
  `);
  const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
  writeFileSync(options.executable, "#!/bin/sh\nexec " + quote(process.execPath) + " " + quote(script) + ' "$@"\n', { mode: 0o700 });
}

function calls() {
  return existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").map(line => JSON.parse(line)) : [];
}

function enqueueAll(): void {
  installFixture(`
    console.log(JSON.stringify({ version: 2, server_ready: true,
      results: names.map(recipient => ({ recipient, enqueue: "queued", delivery: "queued" }))
    }));
  `);
}

test("runs the absolute client in the exact scope and confines authentication to stdin", () => {
  enqueueAll();
  const staleBin = path.join(root, "stale");
  mkdirSync(staleBin);
  const staleLog = path.join(root, "stale-called");
  writeFileSync(path.join(staleBin, "btb"), '#!/bin/sh\ntouch "$HOME/stale-called"\n', { mode: 0o700 });
  const oldPath = process.env.PATH;
  const oldValue = process.env.TMB_TEST_SERVICE_PARENT_VALUE;
  try {
    process.env.PATH = staleBin;
    process.env.TMB_TEST_SERVICE_PARENT_VALUE = "ambient secret";
    expect(botobService(options).notify(eventKey, [alice])).toEqual([
      { recipient: "alice", status: "queued", delivery: "queued" },
    ]);
  } finally {
    if (oldPath === undefined) delete process.env.PATH;
    else process.env.PATH = oldPath;
    if (oldValue === undefined) delete process.env.TMB_TEST_SERVICE_PARENT_VALUE;
    else process.env.TMB_TEST_SERVICE_PARENT_VALUE = oldValue;
  }
  expect(existsSync(staleLog)).toBe(false);
  expect(calls()).toEqual([expect.objectContaining({
    command: "service-notify", args: ["--no-migrate"], cwd: scope, home: root, botobHome: options.botobHome,
    path: "/usr/bin:/bin", parentValue: null, credentialInEnv: false,
    request: {
      version: 2, service: options.service, credential, event_key: eventKey,
      recipients: [{ name: alice.name, expected_binding_ref: bindingRef }],
    },
  })]);
});

test("separates conditional enqueue outcomes, delivery and server startup", () => {
  installFixture(`
    console.log(JSON.stringify({ version: 2, server_ready: false, results: [
      { recipient: names[0], enqueue: "queued", delivery: "host_written" },
      { recipient: names[1], enqueue: "duplicate", delivery: "dispatching" },
      { recipient: names[2], enqueue: "target_changed" },
      { recipient: names[3], enqueue: "not_enrolled" },
    ] }));
  `);
  expect(botobService(options).notify(eventKey, [alice, bob, { name: "charlie", bindingRef }, { name: "dana", bindingRef }])).toEqual([
    { recipient: "alice", status: "queued", delivery: "host_written" },
    { recipient: "bob", status: "duplicate", delivery: "dispatching" },
    { recipient: "charlie", status: "target_changed" },
    { recipient: "dana", status: "not_enrolled" },
  ]);
  expect(calls()).toHaveLength(1);
});

test("receipt uses v1 and only looks up the original names and key", () => {
  installFixture(`
    console.log(JSON.stringify({ version: 1, results: [
      { recipient: names[0], status: "recorded", delivery: "host_accepted" },
      { recipient: names[1], status: "unknown" },
      { recipient: names[2], status: "recorded", delivery: "ambiguous" },
    ] }));
  `);
  const lookup = botobReceiptLookup(options);
  expect(lookup).not.toHaveProperty("notify");
  expect(lookup.receipt(eventKey, ["alice", "bob", "charlie"])).toEqual([
    { recipient: "alice", status: "recorded", delivery: "host_accepted" },
    { recipient: "bob", status: "unknown" },
    { recipient: "charlie", status: "recorded", delivery: "ambiguous" },
  ]);
  expect(calls()).toEqual([expect.objectContaining({
    command: "service-receipt",
    request: { version: 1, service: options.service, credential, event_key: eventKey, recipients: ["alice", "bob", "charlie"] },
  })]);
});

test("splits large batches for both operations and preserves one event key and recipient order", () => {
  installFixture(`
    const results = command === "service-notify"
      ? names.map(recipient => ({ recipient, enqueue: "queued", delivery: "queued" }))
      : names.map(recipient => ({ recipient, status: "unknown" }));
    console.log(JSON.stringify({ version: request.version, results }));
  `);
  const targets = Array.from({ length: 130 }, (_, index) => ({ name: String(index).padEnd(64, "a"), bindingRef }));
  const names = targets.map(({ name }) => name);
  const client = botobService(options);
  const largestKey = ":".repeat(128);
  expect(client.notify(largestKey, targets).map(result => result.recipient)).toEqual(names);
  expect(client.receipt(largestKey, names).map(result => result.recipient)).toEqual(names);
  const sent = calls();
  expect(sent.map(call => call.request.recipients.length)).toEqual([64, 64, 2, 64, 64, 2]);
  expect(sent.every(call => call.bytes <= 16 * 1024 && call.request.event_key === largestKey)).toBe(true);
  expect(sent.flatMap(call => call.request.recipients)).toEqual([
    ...targets.map(({ name }) => ({ name, expected_binding_ref: bindingRef })),
    ...names,
  ]);
});

test("rejects an invalid scope, key, name, duplicate or reference before issuing a command", () => {
  enqueueAll();
  const alias = path.join(root, "scope-alias");
  symlinkSync(scope, alias);
  expect(botobService({ ...options, scope: alias }).notify(eventKey, [alice])[0]?.status).toBe("not_sent");
  expect(botobService({ ...options, executable: "btb" }).notify(eventKey, [alice])[0]?.status).toBe("not_sent");
  const client = botobService(options);
  for (const invalidKey of ["", "x".repeat(129), "bad key", "trailing\n"]) {
    expect(client.notify(invalidKey, [alice])[0]?.status).toBe("not_sent");
  }
  for (const targets of [[alice, alice], [{ ...alice, name: "btb" }], [{ ...alice, bindingRef: "no reference" }]]) {
    expect(client.notify(eventKey, targets).every(result => result.status === "not_sent")).toBe(true);
  }
  expect(client.receipt(eventKey, [])).toEqual([]);
  expect(calls()).toEqual([]);
});

test("refuses permissive, oversized and symlinked credential files before starting the client", () => {
  enqueueAll();
  const client = botobService(options);
  chmodSync(options.credentialFile, 0o640);
  expect(client.notify(eventKey, [alice])[0]?.status).toBe("not_sent");
  chmodSync(options.credentialFile, 0o600);
  writeFileSync(options.credentialFile, credential.repeat(10));
  expect(client.receipt(eventKey, ["alice"])[0]?.status).toBe("not_sent");
  const other = path.join(root, "other.key");
  writeFileSync(other, credential, { mode: 0o600 });
  rmSync(options.credentialFile);
  symlinkSync(other, options.credentialFile);
  expect(client.notify(eventKey, [alice])[0]?.status).toBe("not_sent");
  expect(calls()).toEqual([]);
});

test("recognizes revoked credentials even with exit zero and returns no secret", () => {
  installFixture(`
    console.error(request.credential);
    console.log(JSON.stringify({ version: request.version, error: "unauthorized", detail: request.credential }));
  `);
  const unprotected = botobService({ ...options, integrationNoMigrate: false });
  expect(unprotected.notify(eventKey, [alice])).toEqual([{ recipient: "alice", status: "not_sent" }]);
  expect(calls()).toEqual([]);
  const client = botobService(options);
  expect(client.notify(eventKey, [alice, bob])).toEqual([
    { recipient: "alice", status: "unauthorized" },
    { recipient: "bob", status: "unauthorized" },
  ]);
  expect(client.receipt(eventKey, ["bob"])).toEqual([{ recipient: "bob", status: "unauthorized" }]);
  expect(calls().map(call => [call.command, call.args])).toEqual([
    ["service-notify", ["--no-migrate"]], ["service-receipt", []],
  ]);
});

test("tells a request BoToB did not record apart from an uncertain one, for a notification alone", () => {
  installFixture('console.log(JSON.stringify({ version: request.version, error: "not_submitted" }));');
  const client = botobService(options);
  expect(client.notify(eventKey, [alice, bob])).toEqual([
    { recipient: "alice", status: "not_submitted" },
    { recipient: "bob", status: "not_submitted" },
  ]);
  expect(client.receipt(eventKey, ["alice"])).toEqual([{ recipient: "alice", status: "unknown" }]);
});

function installResumeFixture(body: string): void {
  writeFileSync(options.executable, `#!/bin/sh
printf '%s|%s|%s|%s|%s|%s' "$*" "$PWD" "$HOME" "$BTB_HOME" "$PATH" "$(/bin/cat)" > "$HOME/resumed"
/usr/bin/env > "$HOME/resume-env"
${body}
`, { mode: 0o700 });
}

test("asks to resume delivery without migration, input or credential", () => {
  installResumeFixture(`echo '{"version":1,"result":"delivery","server":"started"}'`);
  botobResumeDelivery(options);
  expect(readFileSync(path.join(root, "resumed"), "utf8")).toBe(`resume-delivery --json --no-migrate|${scope}|${root}|${options.botobHome}|/usr/bin:/bin|`);
  expect(readFileSync(path.join(root, "resume-env"), "utf8")).not.toContain(credential);
});

test.each([
  ["unavailable", `echo '{"version":1,"result":"delivery","server":"unavailable"}'; exit 1`],
  ["a malformed answer", "echo nonsense"],
  ["a timeout", "exec /bin/sleep 20"],
])("a resumption that ends in %s is over within its time limit, without an error", (_, body) => {
  installResumeFixture(body);
  const start = performance.now();
  expect(botobResumeDelivery(options, 1_000)).toBeUndefined();
  expect(performance.now() - start).toBeLessThan(10_000);
  expect(existsSync(path.join(root, "resumed"))).toBe(true);
});

test("a send outlives BoToB's longest wait before not_submitted, where a receipt lookup ends after 5 seconds", () => {
  const botobWaitsMs = 35_000;
  expect(SEND_TIMEOUT_MS).toBeGreaterThan(botobWaitsMs);
  expect(RECEIPT_TIMEOUT_MS).toBe(5_000);
  writeFileSync(options.executable, `#!/bin/sh
/bin/sleep 1
case "$1" in
  service-notify) echo '{"version":2,"error":"not_submitted"}' ;;
  *) echo '{"version":1,"error":"unauthorized"}' ;;
esac
`, { mode: 0o700 });
  const scale = 10;
  const client = botobService(options, SEND_TIMEOUT_MS / scale, RECEIPT_TIMEOUT_MS / scale);
  expect(client.notify(eventKey, [alice])).toEqual([{ recipient: "alice", status: "not_submitted" }]);
  expect(client.receipt(eventKey, ["alice"])).toEqual([{ recipient: "alice", status: "unknown" }]);
});

test.each([
  ["malformed output", 'console.log(request.credential)'],
  ["a zero-exit store error", 'console.log(JSON.stringify({ version: 2, error: "store_unavailable" }))'],
  ["a submission error with results", 'console.log(JSON.stringify({ version: 2, error: "not_submitted", results: [] }))'],
  ["a submission error with readiness", 'console.log(JSON.stringify({ version: 2, error: "not_submitted", server_ready: false }))'],
  ["a submission error of another version", 'console.log(JSON.stringify({ version: 1, error: "not_submitted" }))'],
  ["a submission error with a nonzero exit", 'console.log(JSON.stringify({ version: 2, error: "not_submitted" })); process.exit(1)'],
  ["an error it does not know", 'console.log(JSON.stringify({ version: 2, error: "not_submitted_yet" }))'],
  ["wrong version", 'console.log(JSON.stringify({ version: 1, results: [] }))'],
  ["missing result", 'console.log(JSON.stringify({ version: 2, results: [{recipient: "alice", enqueue: "not_enrolled"}] }))'],
  ["wrong recipient order", 'console.log(JSON.stringify({ version: 2, results: names.reverse().map(recipient => ({recipient, enqueue: "not_enrolled"})) }))'],
  ["invalid delivery", 'console.log(JSON.stringify({ version: 2, results: names.map(recipient => ({recipient, enqueue: "queued", delivery: "read"})) }))'],
  ["invalid readiness", 'console.log(JSON.stringify({ version: 2, server_ready: "false", results: names.map(recipient => ({recipient, enqueue: "not_enrolled"})) }))'],
  ["excess output", 'process.stdout.write("a".repeat(128 * 1024))'],
  ["nonzero exit", 'process.exit(1)'],
  ["timeout", 'await Bun.sleep(5000)'],
])("keeps %s uncertain and sends once", (label, script) => {
  installFixture(script);
  expect(botobService(options, label === "timeout" ? 500 : 5_000).notify(eventKey, [alice, bob])).toEqual([
    { recipient: "alice", status: "unknown" },
    { recipient: "bob", status: "unknown" },
  ]);
  expect(calls()).toHaveLength(1);
});
