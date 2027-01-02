import { afterEach, beforeEach, expect, setDefaultTimeout, setSystemTime, spyOn, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { probeSubscriptionQuota, readSubscriptionQuota, recordClaudeQuota } from "../../../src/adapters/index.ts";
import { isGateway, LOCAL_RUN } from "../../../src/adapters/claude-code/host.ts";
import { statusLineSource } from "../../../src/adapters/claude-code/subscription.ts";

setDefaultTimeout(30_000);

const source = statusLineSource("claude", [], isGateway);

let home: string;
let env: NodeJS.ProcessEnv;
const resets = Math.floor(Date.now() / 1000) + 600;
const auth = { loggedIn: true, authMethod: "claude.ai", apiProvider: "firstParty", subscriptionType: "max", email: "private@example.org", orgId: "private-org" };
const status = JSON.stringify({ token: "private-token", rate_limits: {
  five_hour: { used_percentage: 0, resets_at: resets },
  seven_day: { used_percentage: 42.5, resets_at: resets + 7200 },
} });
const cliAccount = { email: auth.email, apiProvider: "firstParty", subscriptionType: "Claude Max" };
const cliLimits = {
  five_hour: { utilization: 15, utilization_precise: 15.1, resets_at: new Date(resets * 1000 + 501).toISOString() },
  seven_day: { utilization: 42.5, resets_at: new Date((resets + 7200) * 1000).toISOString() },
};
const cliUsage = { subscription_type: "max", rate_limits_available: true, rate_limits: cliLimits };
const cliEnv = () => ({
  ...env, CLAUDE_ACCOUNT: JSON.stringify({ account: cliAccount }), CLAUDE_USAGE: JSON.stringify(cliUsage),
});
const statesFile = () => path.join(home, ".tmb-quota", "claude-code-states.json");
function claudeReport(session_id: string, total_api_duration_ms: number, used = 42.5) {
  return JSON.stringify({ ...JSON.parse(status.replace("42.5", String(used))), session_id, cost: { total_api_duration_ms } });
}
const record = (report: string) => source.recordSnapshot(report, env, async () => auth);
const readClaude = () => source.readSnapshot(env, async () => auth);
const account = { type: "chatgpt", email: auth.email, planType: "plus" };
const limits = {
  primary: { usedPercent: 100, windowDurationMins: 10080, resetsAt: resets },
  secondary: { usedPercent: 15, windowDurationMins: 300, resetsAt: resets },
};

beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), "quota-"));
  env = { PATH: home, HOME: home, AUTH: JSON.stringify(auth), ACCOUNT: JSON.stringify(account), LIMITS: JSON.stringify(limits) };
  for (const command of ["claude", "codex"]) {
    writeFileSync(path.join(home, command), `#!${process.execPath}
      import { appendFileSync } from "node:fs";
      import { createInterface } from "node:readline";
      if (process.env.HANG) await Bun.sleep(60000);
      const args = process.argv.slice(2).join(" ");
      if (${command === "claude"} && process.env.CHECK_CLAUDE_ENV) {
        appendFileSync(process.env.HOME + "/claude-env", JSON.stringify({
          command: args === "auth status --json" ? "auth status" : "usage",
          hasToken: Object.hasOwn(process.env, "CLAUDE_CODE_OAUTH_TOKEN"),
          hasParentSession: Object.hasOwn(process.env, "CLAUDECODE"),
        }) + "\\n");
      }
      if (args === "auth status --json") {
        console.log(process.env.AUTH);
        process.exit(Number(process.env.AUTH_EXIT ?? 0));
      }
      if (process.env.CLAUDE_USAGE && ${command === "claude"}) {
        const expected = ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
          "--setting-sources", "", "--strict-mcp-config", "--no-session-persistence"];
        if (JSON.stringify(process.argv.slice(2)) !== JSON.stringify(expected)) process.exit(5);
        console.log(JSON.stringify({ type: "system", subtype: "init" }));
        const requests = [{ subtype: "initialize" }, { subtype: "get_usage", skip_behaviors: true }];
        for await (const line of createInterface({ input: process.stdin })) {
          appendFileSync(process.env.HOME + "/claude-requests", line + "\\n");
          const { type, request_id, request } = JSON.parse(line);
          if (type !== "control_request" || typeof request_id !== "string" ||
              JSON.stringify(request) !== JSON.stringify(requests.shift())) process.exit(6);
          const usage = request.subtype === "get_usage";
          const fault = usage && process.env.CLAUDE_FAULT;
          if (fault === "timeout") await Bun.sleep(60000);
          if (fault === "control request") console.log(JSON.stringify({ type: "control_request", request_id }));
          console.log(JSON.stringify({ type: "control_response", response: {
            request_id: fault === "unknown id" ? "unknown" : request_id,
            subtype: fault === "error" ? "error" : "success",
            response: JSON.parse(usage ? process.env.CLAUDE_USAGE : process.env.CLAUDE_ACCOUNT),
          } }));
        }
        process.exit(0);
      }
      if (args !== "app-server") process.exit(2);
      const methods = ["initialize", "initialized", "account/read", "account/rateLimits/read"];
      for await (const line of createInterface({ input: process.stdin })) {
        const { id, method, params } = JSON.parse(line);
        if (method !== methods.shift()) process.exit(3);
        if (method === "initialized") continue;
        if (method === "account/read" && JSON.stringify(params) !== '{"refreshToken":false}') process.exit(4);
        const result = method === "initialize" ? {userAgent:"fixture"} :
          method === "account/read" ? {account:JSON.parse(process.env.ACCOUNT)} :
          {rateLimits:JSON.parse(process.env.LIMITS)};
        if (method === "account/read" && process.env.BEFORE) console.log(process.env.BEFORE);
        console.log(JSON.stringify({id,result}));
        if (method === "account/read" && process.env.AFTER) console.log(process.env.AFTER);
      }
    `, { mode: 0o700 });
  }
});
afterEach(() => {
  setSystemTime();
  rmSync(home, { recursive: true, force: true });
});

const fiveHours = 5 * 3_600_000;
const agyCommand = (model: string) => ["agy", "--agent", "worker", "--model", model, "--print", "task_id=sample"];

function agyReport(now: number) {
  return { status: "SUCCESS", command: { name: "usage", data: { groups: [
    { name: "Gemini Models", buckets: [
      { id: "gemini-5h", window: "5h", remaining_fraction: 0.93, reset_time: new Date(now + 3_600_000).toISOString() },
      { id: "gemini-weekly", window: "weekly", remaining_fraction: 0.58, reset_time: new Date(now + 86_400_000).toISOString() },
    ] },
    { name: "Claude and GPT Models", buckets: [
      { id: "3p-5h", window: "5h", remaining_fraction: 0.2, reset_time: new Date(now + 3_600_000).toISOString() },
      { id: "3p-weekly", window: "weekly", remaining_fraction: 0.5, reset_time: new Date(now + 86_400_000).toISOString() },
    ] },
  ] } } };
}

function agyEnv(report: unknown): NodeJS.ProcessEnv {
  writeFileSync(path.join(home, "agy"), `#!${process.execPath}
    if (JSON.stringify(process.argv.slice(2)) !== '["usage","--json"]') process.exit(2);
    if (process.env.AGY_DELAY) await Bun.sleep(Number(process.env.AGY_DELAY));
    console.log(process.env.AGY_REPORT);
    process.exit(Number(process.env.AGY_EXIT ?? 0));
  `, { mode: 0o700 });
  return { ...env, AGY_REPORT: JSON.stringify(report) };
}

async function withShortProbeDeadline(run: (deadlines: number[]) => Promise<void>) {
  const deadlines: number[] = [];
  const schedule = globalThis.setTimeout;
  const shortenedTimer = new Proxy(schedule, {
    apply(target, receiver, args: Parameters<typeof schedule>) {
      const delay = args[1];
      if (delay !== undefined && delay >= 3_000) {
        deadlines.push(delay);
        args[1] = 1_000;
      }
      return Reflect.apply(target, receiver, args);
    },
  });
  const timer = spyOn(globalThis, "setTimeout").mockImplementation(shortenedTimer);
  try {
    await run(deadlines);
  } finally {
    timer.mockRestore();
  }
}

test.each([
  ["antigravity", "agy", "agy usage --json"],
  ["codex", "codex", "codex app-server"],
  ["claude-code", "claude", "claude-code get_usage"],
] as const)("%s reads usage only from absolute PATH entries", async (host, command, quotaSource) => {
  const login = { ...cliEnv(), ...agyEnv(agyReport(Date.now())) };
  const relative = path.relative(process.cwd(), home);
  expect(path.isAbsolute(relative)).toBe(false);
  expect(await probeSubscriptionQuota(host, { ...login, PATH: relative }))
    .toHaveProperty("reason", expect.stringContaining("absolute path"));
  mkdirSync(path.join(home, "decoy"));
  writeFileSync(path.join(home, "decoy", command), `#!${process.execPath}\nprocess.exit(1);\n`, { mode: 0o700 });
  expect(await probeSubscriptionQuota(host, { ...login, PATH: [path.join(relative, "decoy"), home].join(path.delimiter) }))
    .toMatchObject({ source: quotaSource, program: path.join(home, command) });
});

test("Claude refuses a fresh status line reading when no absolute PATH entry has its executable", async () => {
  await recordClaudeQuota(status, env);
  expect(await readSubscriptionQuota("claude-code", env)).toHaveProperty("source", "claude-code statusLine");
  const relative = path.relative(process.cwd(), home);
  expect(await readSubscriptionQuota("claude-code", { ...env, PATH: relative }))
    .toHaveProperty("reason", expect.stringContaining("absolute path"));
});

test("Antigravity selects the model's quota group at dispatch", async () => {
  const now = Date.now();
  setSystemTime(new Date(now));
  const reading = await probeSubscriptionQuota("antigravity", { ...agyEnv(agyReport(now)), GEMINI_API_KEY: "fixture-key" });
  const identity = { program: path.join(home, "agy"), account: "antigravity-account-not-reported", source: "agy usage --json", observedAt: now };
  const { recheck, ...initial } = reading;
  expect(initial).toEqual(identity);
  expect(recheck?.(agyCommand("gemini-helium-medium"))).toEqual({
    ...identity, five_hour: { used: 7, resetAt: now + 3_600_000 }, weekly: { used: 42, resetAt: now + 86_400_000 },
  });
  expect(recheck?.(agyCommand("claude-sonnet"))).toEqual({
    ...identity, five_hour: { used: 80, resetAt: now + 3_600_000 }, weekly: { used: 50, resetAt: now + 86_400_000 },
  });
  expect(recheck?.(["agy", "--agent", "worker", "--print", "task_id=sample"])).toHaveProperty("reason", expect.stringContaining("Set the role's model"));
});

test.each([
  ["both windows", { remaining_fraction: 1, reset_time: undefined }, { used: 0, duration: fiveHours }],
  ["only the weekly window", {}, { used: 7, duration: 3_600_000 }],
] as const)("Antigravity reads unused quota with no reset for %s", async (_case, fiveHourOverride, fiveHourExpected) => {
  const now = Date.now();
  setSystemTime(new Date(now));
  const report = agyReport(now);
  const [fiveHour, weekly] = report.command.data.groups[0]!.buckets;
  Object.assign(fiveHour!, fiveHourOverride);
  Object.assign(weekly!, { remaining_fraction: 1, reset_time: undefined });
  const { recheck } = await probeSubscriptionQuota("antigravity", agyEnv(report));
  const quota = recheck?.(agyCommand("gemini-helium-medium"));
  expect(quota).toHaveProperty("five_hour", { used: fiveHourExpected.used, resetAt: now + fiveHourExpected.duration });
  expect(quota).toHaveProperty("weekly", { used: 0, resetAt: now + 7 * 86_400_000 });
});

test("Antigravity refuses a third-party model when its quota group has no buckets", async () => {
  const report = agyReport(Date.now());
  report.command.data.groups[1] = { name: "Third-Party Models", buckets: [] };
  const { recheck } = await probeSubscriptionQuota("antigravity", agyEnv(report));
  expect(recheck?.(agyCommand("claude-sonnet"))).toHaveProperty("reason", "Missing Antigravity 3p quota group");
});

test("Antigravity names the missing quota group or window", async () => {
  const report = agyReport(Date.now());
  const groups = report.command.data.groups;
  groups.pop();
  groups[0]!.buckets.pop();
  const { recheck } = await probeSubscriptionQuota("antigravity", agyEnv(report));
  expect(recheck?.(agyCommand("claude-sonnet"))).toHaveProperty("reason", expect.stringContaining("3p quota group"));
  expect(recheck?.(agyCommand("gemini-helium-medium"))).toHaveProperty("reason", expect.stringContaining("gemini-weekly"));
});

test.each([
  ["missing fraction", { remaining_fraction: undefined }],
  ["string fraction", { remaining_fraction: "1" }],
  ["null fraction", { remaining_fraction: null }],
  ["negative fraction", { remaining_fraction: -0.01 }],
  ["fraction over one", { remaining_fraction: 1.01 }],
  ["missing reset at fraction 0.99", { remaining_fraction: 0.99, reset_time: undefined }],
  ["null reset at fraction 1", { remaining_fraction: 1, reset_time: null }],
  ["empty reset at fraction 1", { remaining_fraction: 1, reset_time: "" }],
  ["non-string reset", { reset_time: 4288300000 }],
  ["invalid reset", { reset_time: "unknown" }],
  ["past reset", { reset_time: "2000-01-01T00:00:00Z" }],
  ["wrong window", { window: "weekly" }],
] as const)("Antigravity refuses %s", async (_case, override) => {
  const report = agyReport(Date.now());
  Object.assign(report.command.data.groups[0]!.buckets[0]!, override);
  const { recheck } = await probeSubscriptionQuota("antigravity", agyEnv(report));
  expect(recheck?.(agyCommand("gemini-helium-medium"))).toHaveProperty("reason", expect.stringContaining("gemini-5h"));
});

test.each([
  ["2027-02-29T00:00:00Z", null],
  ["2027-02-28T24:00:00Z", null],
  ["2027-03-01T00:00:00+00:00", null],
  ["2027-03-01 00:00:00Z", null],
  ["2027-03-01T00:00:00Z", 0],
  ["2027-03-01T00:00:00.123456Z", 123],
] as const)("Antigravity validates the UTC reset %s", async (reset_time, milliseconds) => {
  const now = Date.UTC(2027, 1, 28, 23);
  setSystemTime(new Date(now));
  const report = agyReport(now);
  Object.assign(report.command.data.groups[0]!.buckets[0]!, { reset_time, remaining_fraction: 1 });
  const { recheck } = await probeSubscriptionQuota("antigravity", agyEnv(report));
  const quota = recheck?.(agyCommand("gemini-helium-medium"));
  if (milliseconds === null) expect(quota).toHaveProperty("reason", "Invalid or expired Antigravity reset for gemini-5h");
  else expect(quota).toHaveProperty("five_hour", { used: 0, resetAt: Date.UTC(2027, 2, 1) + milliseconds });
});

test.each([
  [0, 1, 60_000, true],
  [0, 1, 60_001, false],
  [0, 0.99, 1, false],
  [1, 1, 1, false],
] as const)("Antigravity validates reset horizon for window %d, fraction %d and skew %d", async (index, remaining, skew, accepted) => {
  const now = Date.now();
  setSystemTime(new Date(now));
  const report = agyReport(now);
  const bucket = report.command.data.groups[0]!.buckets[index]!;
  const end = now + (index === 0 ? fiveHours : 7 * 86_400_000);
  Object.assign(bucket, { remaining_fraction: remaining, reset_time: new Date(end + skew).toISOString() });
  const { recheck } = await probeSubscriptionQuota("antigravity", agyEnv(report));
  const quota = recheck?.(agyCommand("gemini-helium-medium"));
  if (accepted) expect(quota).toHaveProperty("five_hour", { used: 0, resetAt: end });
  else expect(quota).toHaveProperty("reason", expect.stringContaining(bucket.id));
});

test("Antigravity refuses duplicate buckets, failed responses, wrong commands and malformed output", async () => {
  const report = agyReport(Date.now());
  const duplicate = structuredClone(report);
  const buckets = duplicate.command.data.groups[0]!.buckets;
  buckets.push(buckets[0]!);
  for (const invalid of [duplicate, { ...report, status: "ERROR" }, { ...report, command: { ...report.command, name: "models" } },
    { status: "SUCCESS", command: { name: "usage", data: { groups: {} } } }, [report]]) {
    expect(await probeSubscriptionQuota("antigravity", agyEnv(invalid))).toHaveProperty("reason");
  }
  expect(await probeSubscriptionQuota("antigravity", { ...agyEnv(report), AGY_REPORT: "not JSON" })).toHaveProperty("reason");
});

test.each([{ GEMINI_API_KEY: "fixture-key" }, { AGY_ADC_AUTH: "1" }])(
  "Antigravity refuses an unsuccessful usage command with %j", async extra => {
    const report = { status: "ERROR", message: "no quota summary is available for this account" };
    expect(await probeSubscriptionQuota("antigravity", { ...agyEnv(report), ...extra, AGY_EXIT: "1" })).toHaveProperty("reason");
  });

test("Antigravity cannot use valid windows printed by an unsuccessful command", async () => {
  expect(await probeSubscriptionQuota("antigravity", { ...agyEnv(agyReport(Date.now())), AGY_EXIT: "1" })).toHaveProperty("reason");
});

test("all three hosts stop a hung quota command at the same ten-second deadline", () => withShortProbeDeadline(async (deadlines) => {
  const login = agyEnv(agyReport(Date.now()));
  const results = await Promise.all([
    probeSubscriptionQuota("antigravity", { ...login, AGY_DELAY: "60000" }),
    readSubscriptionQuota("codex", { ...env, HANG: "1" }),
    readSubscriptionQuota("claude-code", { ...env, HANG: "1" }),
  ]);
  expect(deadlines).toEqual([10_000, 10_000, 10_000]);
  for (const result of results) expect(result).toHaveProperty("reason");
}));

test.each([{}, { ANTHROPIC_BASE_URL: "https://api.anthropic.com" }])(
  "Claude reads both windows with only two control requests (%j)", async (extra) => {
    const now = Date.now();
    setSystemTime(new Date(now));
    const quota = await probeSubscriptionQuota("claude-code", { ...cliEnv(), ...extra });
    expect(quota).toEqual({
      program: path.join(home, "claude"),
      account: "b9c8222988acad6f7764ff1c95ee2a7de66fa289dbe998a8c39b06f5d6bc8140",
      source: "claude-code get_usage", observedAt: now,
      five_hour: { used: 15, resetAt: resets * 1000 },
      weekly: { used: 42.5, resetAt: (resets + 7200) * 1000 },
    });
    expect(readFileSync(path.join(home, "claude-requests"), "utf8").trim().split("\n").map(line => JSON.parse(line)))
      .toEqual([
        { type: "control_request", request_id: expect.any(String), request: { subtype: "initialize" } },
        { type: "control_request", request_id: expect.any(String), request: { subtype: "get_usage", skip_behaviors: true } },
      ]);
  });

test.each([
  ["2027-02-29T00:00:00+00:00", false],
  ["2027-02-28T24:00:00+00:00", false],
  ["2027-03-01T00:00:00.123456+00:00", true],
] as const)("Claude validates the UTC reset %s", async (resets_at, accepted) => {
  setSystemTime(new Date(Date.UTC(2027, 1, 28, 23)));
  const reading = await probeSubscriptionQuota("claude-code", {
    ...cliEnv(), CLAUDE_USAGE: JSON.stringify({ ...cliUsage, rate_limits: { five_hour: { utilization: 0, resets_at } } }),
  });
  if (accepted) expect(reading).toHaveProperty("five_hour", { used: 0, resetAt: Date.UTC(2027, 2, 1) });
  else expect(reading).toHaveProperty("reason");
});

test("Claude reads quota with the environment token and parent session marker absent from both commands", async () => {
  const login = { ...cliEnv(), CLAUDE_CODE_OAUTH_TOKEN: "made-up-token", CLAUDECODE: "1", CHECK_CLAUDE_ENV: "1" };
  const original = { ...login };
  expect(await readSubscriptionQuota("claude-code", login)).toMatchObject({
    source: "claude-code get_usage", five_hour: { used: 15 }, weekly: { used: 42.5 },
  });
  expect(readFileSync(path.join(home, "claude-env"), "utf8").trim().split("\n").map(line => JSON.parse(line))).toEqual([
    { command: "auth status", hasToken: false, hasParentSession: false },
    { command: "usage", hasToken: false, hasParentSession: false },
  ]);
  expect(login).toEqual(original);
});

test.each([
  { AUTH: JSON.stringify({ loggedIn: false, diagnostic: "made-up-token" }), AUTH_EXIT: "1" },
  { AUTH: JSON.stringify({ ...auth, authMethod: "oauth_token" }) },
])("Claude advises subscription sign-in when there is only an environment token (%j)", async (extra) => {
  const token = "made-up-token";
  const login = { ...cliEnv(), ...extra };
  const quota = await readSubscriptionQuota("claude-code", { ...login, CLAUDE_CODE_OAUTH_TOKEN: token });
  expect(quota).toEqual({
    reason: "Quota Balancer does not use CLAUDE_CODE_OAUTH_TOKEN. Sign in with claude auth login.",
  });
  expect(JSON.stringify(quota)).not.toContain(token);
  expect(await readSubscriptionQuota("claude-code", login)).toEqual({
    reason: "Cannot verify current subscription quota. Check host sign-in and refresh usage.",
  });
});

test.each([
  {}, { AUTH_EXIT: "1" }, { AUTH: "made-up-token" }, { AUTH: JSON.stringify({ ...auth, email: "" }) },
])("Claude keeps the generic refusal for other failures (%j)", async (extra) => {
  expect(await readSubscriptionQuota("claude-code", { ...env, ...extra, CLAUDE_CODE_OAUTH_TOKEN: "made-up-token" })).toEqual({
    reason: "Cannot verify current subscription quota. Check host sign-in and refresh usage.",
  });
});

test("Claude refuses status line reports with an environment token", async () => {
  const login = { ...env, CLAUDE_CODE_OAUTH_TOKEN: "made-up-token" };
  await expect(recordClaudeQuota(status, login)).rejects.toThrow(
    /^Cannot record subscription quota\. Check sign-in, status line input and snapshot permissions\.$/,
  );
  expect(await readSubscriptionQuota("claude-code", env)).toHaveProperty("reason");
});

test("Claude maps a single weekly window", async () => {
  const reading = await readSubscriptionQuota("claude-code", {
    ...cliEnv(), CLAUDE_USAGE: JSON.stringify({ ...cliUsage, rate_limits: { ...cliLimits, five_hour: null } }),
  });
  expect(reading).toHaveProperty("weekly.used", 42.5);
  expect(reading).not.toHaveProperty("five_hour");
});

test.each([
  ["five_hour", "five_hour", "weekly"],
  ["seven_day", "weekly", "five_hour"],
] as const)("Claude uses a fresh snapshot when the CLI lacks %s", async (cliWindow, missing, present) => {
  const now = Date.now();
  setSystemTime(new Date(now - 5 * 60_000));
  await recordClaudeQuota(status, env);
  setSystemTime(new Date(now));
  const reading = await probeSubscriptionQuota("claude-code", {
    ...cliEnv(), CLAUDE_USAGE: JSON.stringify({ ...cliUsage, rate_limits: { ...cliLimits, [cliWindow]: null } }),
  });
  expect(reading).toMatchObject({ source: "claude-code statusLine", [present]: { used: present === "five_hour" ? 0 : 42.5 } });
  expect(reading).toHaveProperty(missing);
  expect(typeof reading.recheck).toBe("function");
  await recordClaudeQuota(status.replace("42.5", "90"), env);
  expect(reading.recheck?.([])).toMatchObject({ source: "claude-code statusLine", observedAt: now, weekly: { used: 90 } });
});

test.each(["expires", "disappears", "changes account"] as const)(
  "Claude falls back to partial CLI quota when the chosen snapshot %s before recheck", async (scenario) => {
    const now = Date.now();
    setSystemTime(new Date(now - 300_000));
    await recordClaudeQuota(status, env);
    setSystemTime(new Date(now));
    const reading = await probeSubscriptionQuota("claude-code", {
      ...cliEnv(), CLAUDE_USAGE: JSON.stringify({ ...cliUsage, rate_limits: { ...cliLimits, seven_day: null } }),
    });
    expect(reading).toMatchObject({ source: "claude-code statusLine", weekly: { used: 42.5 } });
    if (scenario === "expires") setSystemTime(new Date(now + 1));
    if (scenario === "disappears") rmSync(path.join(home, ".tmb-quota", "claude-code.json"));
    if (scenario === "changes account") {
      await recordClaudeQuota(status.replace("42.5", "90"), { ...env, AUTH: JSON.stringify({ ...auth, orgId: "other-org" }) });
    }
    expect(reading.recheck?.([])).toEqual({
      program: path.join(home, "claude"),
      account: expect.stringMatching(/^[a-f0-9]{64}$/u), source: "claude-code get_usage", observedAt: now,
      five_hour: { used: 15, resetAt: resets * 1000 },
    });
  },
);

test.each(["absent", "stale", "future", "other account", "missing weekly"] as const)(
  "Claude keeps partial CLI quota when the snapshot is %s", async (scenario) => {
    const now = Date.now();
    setSystemTime(new Date(now + (scenario === "stale" ? -300_001 : scenario === "future" ? 1 : 0)));
    const report = JSON.parse(status);
    if (scenario === "missing weekly") delete report.rate_limits.seven_day;
    if (scenario !== "absent") {
      await recordClaudeQuota(JSON.stringify(report), scenario === "other account"
        ? { ...env, AUTH: JSON.stringify({ ...auth, orgId: "other-org" }) } : env);
    }
    setSystemTime(new Date(now));
    const reading = await probeSubscriptionQuota("claude-code", {
      ...cliEnv(), CLAUDE_USAGE: JSON.stringify({ ...cliUsage, rate_limits: { ...cliLimits, seven_day: null } }),
    });
    expect(reading).toMatchObject({ source: "claude-code get_usage", five_hour: { used: 15 } });
    expect(reading).not.toHaveProperty("weekly");
    expect(reading.recheck).toBeUndefined();
  },
);

test("Claude keeps complete CLI quota when a fresh snapshot exists", async () => {
  await recordClaudeQuota(status.replace("42.5", "90"), env);
  const reading = await probeSubscriptionQuota("claude-code", cliEnv());
  expect(reading).toMatchObject({ source: "claude-code get_usage", five_hour: { used: 15 }, weekly: { used: 42.5 } });
  expect(reading.recheck).toBeUndefined();
});

test("Claude scores windows that have not begun over their full duration", async () => {
  const now = Date.now();
  setSystemTime(new Date(now));
  const unused = { utilization: 0, resets_at: null };
  expect(await readSubscriptionQuota("claude-code", {
    ...cliEnv(), CLAUDE_USAGE: JSON.stringify({ ...cliUsage, rate_limits: { five_hour: unused, seven_day: unused } }),
  })).toMatchObject({
    observedAt: now,
    five_hour: { used: 0, resetAt: (Math.floor(now / 1000) + 5 * 3600) * 1000 },
    weekly: { used: 0, resetAt: (Math.floor(now / 1000) + 7 * 24 * 3600) * 1000 },
  });
});

test.each([
  { utilization: null }, { utilization: -1 }, { utilization: 101 }, { utilization: "0" },
  { resets_at: null }, { resets_at: "invalid" }, { resets_at: new Date(0).toISOString() },
  { resets_at: new Date(Date.now() + 6 * 3600_000).toISOString() },
])("Claude refuses an invalid CLI window with no snapshot (%j)", async (change) => {
  const rate_limits = { ...cliLimits, five_hour: { ...cliLimits.five_hour, ...change } };
  expect(await readSubscriptionQuota("claude-code", {
    ...cliEnv(), CLAUDE_USAGE: JSON.stringify({ ...cliUsage, rate_limits }),
  })).toHaveProperty("reason");
});

test.each([
  ["error answer", { CLAUDE_FAULT: "error" }],
  ["unknown request ID", { CLAUDE_FAULT: "unknown id" }],
  ["control request", { CLAUDE_FAULT: "control request" }],
  ["timeout", { CLAUDE_FAULT: "timeout" }],
  ["changed shape", { CLAUDE_USAGE: JSON.stringify({ subscription_type: "max", rateLimits: cliLimits }) }],
  ["unavailable limits", { CLAUDE_USAGE: JSON.stringify({ ...cliUsage, rate_limits_available: false, rate_limits: null }) }],
  ["no windows", { CLAUDE_USAGE: JSON.stringify({ ...cliUsage, rate_limits: { five_hour: null, seven_day: null } }) }],
] as const)("Claude falls back to a snapshot on %s", (_scenario, extra) => withShortProbeDeadline(async () => {
  const login = { ...cliEnv(), ...extra };
  expect(await readSubscriptionQuota("claude-code", login)).toHaveProperty("reason");
  await recordClaudeQuota(status, login);
  const reading = await probeSubscriptionQuota("claude-code", login);
  expect(reading).toMatchObject({ source: "claude-code statusLine", weekly: { used: 42.5 } });
  expect(typeof reading.recheck).toBe("function");
  await recordClaudeQuota(status.replace("42.5", "90"), login);
  expect(reading.recheck?.([])).toHaveProperty("weekly.used", 90);
}));

test.each([
  ["email", { CLAUDE_ACCOUNT: JSON.stringify({ account: { ...cliAccount, email: "other@example.org" } }) }],
  ["provider", { CLAUDE_ACCOUNT: JSON.stringify({ account: { ...cliAccount, apiProvider: "bedrock" } }) }],
  ["token source", { CLAUDE_ACCOUNT: JSON.stringify({ account: { apiProvider: "firstParty", tokenSource: "fixture" } }) }],
  ["API key source", { CLAUDE_ACCOUNT: JSON.stringify({ account: { ...cliAccount, apiKeySource: "fixture" } }) }],
  ["plan", { CLAUDE_USAGE: JSON.stringify({ ...cliUsage, subscription_type: "team" }) }],
] as const)("Claude refuses a different %s even with a snapshot", async (_field, extra) => {
  await recordClaudeQuota(status, env);
  expect(await readSubscriptionQuota("claude-code", { ...cliEnv(), ...extra })).toHaveProperty("reason");
});

test("app-server verifies subscription and maps windows by duration", async () => {
  const start = Date.now();
  const result = await readSubscriptionQuota("codex", env);
  expect(result).toEqual({ program: path.join(home, "codex"), account: expect.stringMatching(/^[a-f0-9]{64}$/u), source: "codex app-server", observedAt: expect.any(Number),
    five_hour: { used: 15, resetAt: resets * 1000 }, weekly: { used: 100, resetAt: resets * 1000 } });
  if ("observedAt" in result) expect(result.observedAt).toBeGreaterThanOrEqual(start);
});

const workspacePlan = "self_serve_business_prolite";
const ready = { reason: "workspaceRoutingReady", authMode: "chatgpt", planType: workspacePlan };
const update = { method: "account/updated", params: ready };

const remote = { method: "remoteControl/status/changed", params: {
  status: "disabled", serverName: "fixture", installationId: "installation", environmentId: null,
} };
const skills = { method: "skills/changed", params: {} };

test.each([undefined, 0, 1_800_000_000_000, Number.MAX_SAFE_INTEGER])(
  "Codex reads weekly-only quota through background notifications and routing readiness (emittedAtMs: %s)", async (emittedAtMs) => {
    env.ACCOUNT = JSON.stringify({ ...account, planType: workspacePlan });
    env.LIMITS = JSON.stringify({ planType: workspacePlan, secondary: limits.primary });
    env.BEFORE = [remote, skills, update].map((message) => JSON.stringify({ ...message, emittedAtMs })).join("\n");
    env.AFTER = JSON.stringify({ ...skills, emittedAtMs });
    const quota = await readSubscriptionQuota("codex", env);
    expect(quota).toMatchObject({ weekly: { used: 100, resetAt: resets * 1000 } });
    expect(quota).not.toHaveProperty("five_hour");
  });

for (const order of ["before", "after", "without"]) {
  test(`Codex accepts weekly-only workspace quota (routing readiness: ${order})`, async () => {
    env.ACCOUNT = JSON.stringify({ ...account, planType: workspacePlan });
    env.LIMITS = JSON.stringify({ limitId: "codex", planType: workspacePlan, primary: null, secondary: limits.primary });
    if (order !== "without") env[order.toUpperCase()] = JSON.stringify(update);
    const quota = await readSubscriptionQuota("codex", env);
    expect(quota).toMatchObject({ weekly: { used: 100, resetAt: resets * 1000 } });
    expect(quota).not.toHaveProperty("five_hour");
  });
}

test("Codex accepts only matching routing readiness during the account check", async () => {
  const params = { ...ready, planType: account.planType };
  const matching = { ...update, params };
  env.BEFORE = JSON.stringify(matching);
  expect(await readSubscriptionQuota("codex", env)).toHaveProperty("weekly.used", 100);
  for (const invalid of [
    ...[null, "1", false, -1, 0.5, Number.MAX_SAFE_INTEGER + 1].map((emittedAtMs) => ({ ...matching, emittedAtMs })),
    { ...remote, emittedAtMs: 1, id: 2 }, { ...skills, emittedAtMs: 1, extra: true },
    { ...matching, emittedAtMs: 1, params: { ...params, reason: "accountChanged" } },
    { ...update, emittedAtMs: 1 }, { ...matching, emittedAtMs: 1, params: { ...params, planType: "unknown" } },
    { ...remote, id: 2 }, { ...skills, id: null }, { ...remote, result: {} }, { ...skills, error: {} },
    { method: skills.method }, { ...skills, params: [] }, { ...skills, params: { account: {} } },
    { ...remote, params: null }, { ...remote, params: {} }, { ...remote, params: { ...remote.params, status: 1 } },
    { ...remote, method: "remoteControl/unknown" }, { ...skills, method: "skills/unknown" },
    update, { method: "account/unknown" }, { method: update.method }, { ...matching, id: 2 },
    { ...matching, result: {} }, { ...matching, error: {} },
    ...[null, {}, { reason: ready.reason, authMode: ready.authMode }, { ...params, reason: "accountChanged" }, { ...params, reason: "unknown" },
      { ...params, authMode: "apiKey" }, { ...params, planType: null }, { ...params, workspaceId: "other" }]
      .map((params) => ({ ...update, params })),
  ]) {
    const message = JSON.stringify(invalid);
    for (const sequence of [{ BEFORE: message }, { BEFORE: JSON.stringify(matching), AFTER: message }]) {
      expect(await readSubscriptionQuota("codex", { ...env, ...sequence })).toHaveProperty("reason");
    }
  }
  env.LIMITS = JSON.stringify({ ...limits, planType: workspacePlan });
  expect(await readSubscriptionQuota("codex", env)).toHaveProperty("reason");
});

test("unknown accounts, invalid limits and unsupported hosts yield only safe reasons", async () => {
  for (const override of [
    ...[{ type: "apiKey" }, { planType: "unknown" }, { email: "" }].map((change) => ({ ACCOUNT: JSON.stringify({ ...account, ...change }) })),
    ...[{ usedPercent: -1 }, { usedPercent: 101 }, { usedPercent: "0" }, { resetsAt: 1 }, { resetsAt: resets * 1000 },
      { windowDurationMins: 60 }].map((change) => ({ LIMITS: JSON.stringify({ primary: { ...limits.primary, ...change } }) })),
    { LIMITS: "{}" }, { LIMITS: "private-invalid" },
  ]) {
    const result = await readSubscriptionQuota("codex", { ...env, ...override });
    expect(result).toEqual({ reason: expect.any(String) });
    expect(JSON.stringify(result)).not.toContain("private");
  }
  expect(await readSubscriptionQuota("antigravity", env)).toHaveProperty("reason");
  expect(await readSubscriptionQuota("other", env)).toHaveProperty("reason");
});

test("Claude Team and Ultra logins can record and read usage", async () => {
  for (const subscriptionType of ["team", "ultra"]) {
    const login = { ...env, AUTH: JSON.stringify({ ...auth, subscriptionType }) };
    await recordClaudeQuota(status, login);
    expect(await readSubscriptionQuota("claude-code", login)).toHaveProperty("weekly.used", 42.5);
  }
});

test("repeats from two idle Claude sessions leave the last answer's time in place", async () => {
  const now = Date.now();
  setSystemTime(new Date(now));
  const first = claudeReport("private-first-session", 100, 90);
  const second = claudeReport("private-second-session", 50);
  await record(first);
  setSystemTime(new Date(now + 10));
  await record(first);
  expect((await readClaude()).observedAt).toBe(now);
  await record(second);
  expect((await readClaude()).observedAt).toBe(now + 10);
  for (const report of [first, second, first]) {
    setSystemTime(new Date(Date.now() + 30));
    await record(report);
    expect(await readClaude()).toMatchObject({ observedAt: now + 10, weekly: { used: 90 } });
  }
});

for (const order of ["receipt", "reverse"] as const) {
  for (const change of ["reset shift", "usage change", "weekly added"] as const) {
    test(`Claude dates both windows at first receipt with ${change} (${order} completion)`, async () => {
      const now = Date.now();
      const first = JSON.parse(claudeReport("session", 100));
      const second = JSON.parse(claudeReport("session", 100));
      if (change === "reset shift") {
        second.rate_limits.five_hour.resets_at += 1;
        second.rate_limits.seven_day.resets_at += 1;
      }
      if (change === "usage change") {
        second.rate_limits.five_hour.used_percentage = 10;
        second.rate_limits.seven_day.used_percentage = 90;
      }
      if (change === "weekly added") delete first.rate_limits.seven_day;

      setSystemTime(new Date(now));
      const entered = Promise.withResolvers<void>();
      const gate = Promise.withResolvers<typeof auth>();
      const earlier = source.recordSnapshot(JSON.stringify(first), env, () => {
        entered.resolve();
        return gate.promise;
      });
      await entered.promise;
      if (order === "receipt") {
        gate.resolve(auth);
        await earlier;
      }
      setSystemTime(new Date(now + 2000));
      await record(JSON.stringify(second));
      const repeat = await readClaude();
      const { observedAt: newestWindowAt } = JSON.parse(readFileSync(path.join(home, ".tmb-quota", "claude-code.json"), "utf8"));

      // Another session reports the same measurements in the same millisecond as the repeat.
      second.session_id = "other-session";
      await record(JSON.stringify(second));
      gate.resolve(auth);
      await earlier;
      expect(newestWindowAt).toBe(now);
      expect(repeat).toMatchObject({
        observedAt: now,
        five_hour: { used: second.rate_limits.five_hour.used_percentage },
        weekly: { used: second.rate_limits.seven_day.used_percentage },
      });
      expect((await readClaude()).observedAt).toBe(now + 2000);
    });
  }
}

test("a late equal Claude report preserves other readings from the same millisecond", async () => {
  const now = (resets - 600) * 1000;
  const report = JSON.stringify({ session_id: "session", cost: { total_api_duration_ms: 100 }, rate_limits: {
    five_hour: { used_percentage: 90, resets_at: resets },
  } });
  const otherReport = JSON.stringify({ rate_limits: {
    five_hour: { used_percentage: 20, resets_at: resets + 301 },
    seven_day: { used_percentage: 50, resets_at: resets + 302 },
  } });
  setSystemTime(new Date(now));
  const gate = Promise.withResolvers<typeof auth>();
  const earlier = source.recordSnapshot(report, env, () => gate.promise);
  setSystemTime(new Date(now + 2000));
  await record(report);
  await record(otherReport);
  gate.resolve(auth);
  await earlier;

  expect(await readClaude()).toMatchObject({ observedAt: now + 2000, five_hour: { resetAt: resets * 1000 } });
  setSystemTime(new Date(resets * 1000));
  expect(await readClaude()).toMatchObject({ observedAt: now + 2000, five_hour: { used: 20 }, weekly: { used: 50 } });

  // Refresh five-hour usage to expose the weekly reading's time on its own.
  setSystemTime(new Date(resets * 1000 + 1000));
  await record(JSON.stringify({ rate_limits: { five_hour: { used_percentage: 25, resets_at: resets + 301 } } }));
  expect((await readClaude()).observedAt).toBe(now + 2000);
});

for (const order of ["receipt", "reverse"]) {
  test(`equal Claude reports use the first receipt inside a merged peak (${order} completion)`, async () => {
    const now = (resets - 600) * 1000;
    const report = JSON.stringify({ rate_limits: { five_hour: { used_percentage: 20, resets_at: resets } } });
    setSystemTime(new Date(now - 1000));
    await record(JSON.stringify({ rate_limits: { five_hour: { used_percentage: 90, resets_at: resets + 10 } } }));
    setSystemTime(new Date(now));
    const gate = Promise.withResolvers<typeof auth>();
    const earlier = source.recordSnapshot(report, env, () => gate.promise);
    if (order === "receipt") {
      gate.resolve(auth);
      await earlier;
    }
    setSystemTime(new Date(now + 2000));
    await record(report);
    expect((await readClaude()).observedAt).toBe(now);
    gate.resolve(auth);
    await earlier;
    expect(await readClaude()).toMatchObject({ observedAt: now, five_hour: { used: 90, resetAt: (resets + 10) * 1000 } });
  });
}

test("new Claude answers refresh usage even when the percentages are unchanged", async () => {
  const now = Date.now();
  setSystemTime(new Date(now));
  await record(claudeReport("session", 0));
  for (const [offset, used] of [[10, 43], [20, 43]] as const) {
    setSystemTime(new Date(now + offset));
    await record(claudeReport("session", offset / 2, used));
    expect(await readClaude()).toMatchObject({ observedAt: now + offset, weekly: { used } });
  }
});

test.each([[100, 101], [101, 100]])("Claude keeps the higher total for simultaneous receipts (%i then %i)", async (first, second) => {
  const now = Date.now();
  setSystemTime(new Date(now));
  await record(claudeReport("session", first));
  await record(claudeReport("session", second));

  setSystemTime(new Date(now + 2000));
  await record(claudeReport("session", 101));
  expect((await readClaude()).observedAt).toBe(now);
});

test("a lower Claude total received later is a new answer", async () => {
  const now = Date.now();
  setSystemTime(new Date(now));
  await record(claudeReport("session", 100));
  const lower = claudeReport("session", 50, 90);
  setSystemTime(new Date(now + 10));
  await record(lower);
  expect(await readClaude()).toMatchObject({ observedAt: now + 10, weekly: { used: 90 } });
  setSystemTime(new Date(now + 20));
  await record(lower);
  expect(await readClaude()).toMatchObject({ observedAt: now + 10, weekly: { used: 90 } });
});

for (const sameTotal of [false, true]) {
  test(`an earlier Claude receipt takes the lock second (same total=${sameTotal})`, async () => {
    const now = Date.now();
    const initial = JSON.parse(claudeReport("session", 100));
    const later = JSON.stringify({
      ...initial, cost: { total_api_duration_ms: sameTotal ? 100 : 200 },
      rate_limits: { seven_day: initial.rate_limits.seven_day },
    });
    delete initial.rate_limits.seven_day;
    initial.rate_limits.five_hour.used_percentage = 90;

    const folder = path.join(home, ".tmb-quota");
    mkdirSync(folder, { mode: 0o700 });
    const lock = path.join(folder, "claude-code.json.lock");
    writeFileSync(lock, String(process.pid));
    setSystemTime(new Date(now));
    const earlier = record(JSON.stringify(initial));
    rmSync(lock);

    setSystemTime(new Date(now + 10));
    const gate = Promise.withResolvers<typeof auth>();
    const laterSave = source.recordSnapshot(later, env, () => gate.promise);
    await earlier;
    gate.resolve(auth);
    await laterSave;
    expect(await readClaude()).toMatchObject({ observedAt: now, five_hour: { used: 90 } });

    // A repeat exposes a replaced state, and refreshing five-hour usage exposes the weekly time.
    setSystemTime(new Date(now + 20));
    await record(later);
    await record(JSON.stringify({ rate_limits: initial.rate_limits }));
    expect((await readClaude()).observedAt).toBe(sameTotal ? now : now + 10);
  });
}

test("a failed Claude sign-in check still dates the next repeat", async () => {
  const now = Date.now();
  const report = claudeReport("session", 100);
  setSystemTime(new Date(now));
  await expect(source.recordSnapshot(report, env, async () => ({ loggedIn: false }))).rejects.toThrow("Unverified subscription");
  await expect(readClaude()).rejects.toThrow();
  setSystemTime(new Date(now + 10));
  await record(report);
  expect((await readClaude()).observedAt).toBe(now);
});

test("Claude reports without a usable session or API duration date identical readings once", async () => {
  const now = Date.now();
  setSystemTime(new Date(now));
  await record(status);
  setSystemTime(new Date(now + 10));
  await record(claudeReport("session", -1));
  expect((await readClaude()).observedAt).toBe(now);
  await record(status.replace("42.5", "80"));
  setSystemTime(new Date(now + 20));
  await record(claudeReport("", 50));
  expect(await readClaude()).toMatchObject({ observedAt: now + 10, weekly: { used: 80 } });
});

test("Claude dates repeats as new after the states file is lost or damaged", async () => {
  const now = Date.now();
  setSystemTime(new Date(now));
  const initial = claudeReport("private-session", 100);
  await record(initial);
  rmSync(statesFile());
  expect((await readClaude()).observedAt).toBe(now);
  setSystemTime(new Date(now + 10));
  await record(initial);
  expect((await readClaude()).observedAt).toBe(now + 10);

  writeFileSync(statesFile(), '{"damaged":');
  setSystemTime(new Date(now + 20));
  await record(initial);
  setSystemTime(new Date(now + 30));
  await record(initial);
  expect(await readClaude()).toMatchObject({ observedAt: now + 20, weekly: { used: 42.5 } });
  await record(claudeReport("private-session", 102, 43));
  expect((await readClaude()).observedAt).toBe(now + 30);
  expect(readFileSync(statesFile(), "utf8")).not.toContain("private-session");
});

test.skipIf(process.platform === "win32")("Claude replaces unsafe states without following symlinks", async () => {
  const now = Date.now();
  setSystemTime(new Date(now));
  const report = claudeReport("session", 100);
  await record(report);
  chmodSync(statesFile(), 0o644);
  setSystemTime(new Date(now + 10));
  await record(report);
  expect(statSync(statesFile()).mode & 0o777).toBe(0o600);
  expect((await readClaude()).observedAt).toBe(now + 10);
  const target = path.join(home, "leave-alone");
  writeFileSync(target, "original");
  rmSync(statesFile());
  symlinkSync(target, statesFile());
  setSystemTime(new Date(now + 20));
  await record(report);
  expect(readFileSync(target, "utf8")).toBe("original");
  expect(statSync(statesFile()).mode & 0o777).toBe(0o600);
  expect((await readClaude()).observedAt).toBe(now + 20);
});

test("Claude bounds states by evicting the oldest first and drops states older than eight days", async () => {
  const now = Date.now();
  for (let i = 0; i <= 128; i++) {
    setSystemTime(new Date(now + i));
    await record(claudeReport(`session-${i}`, 100));
  }
  expect(Object.keys(JSON.parse(readFileSync(statesFile(), "utf8")))).toHaveLength(128);
  setSystemTime(new Date(now + 129));
  await record(claudeReport("session-128", 100));
  expect((await readClaude()).observedAt).toBe(now + 128);
  await record(claudeReport("session-0", 100));
  expect((await readClaude()).observedAt).toBe(now + 129);

  const later = now + 9 * 24 * 60 * 60 * 1000;
  setSystemTime(new Date(later));
  await record(claudeReport("session-128", 100).replaceAll(/"resets_at":\d+/g, `"resets_at":${Math.ceil(later / 1000) + 600}`));
  expect((await readClaude()).observedAt).toBe(later);
  expect(Object.keys(JSON.parse(readFileSync(statesFile(), "utf8")))).toHaveLength(1);
});

test("statusLine stores only normalized private usage and matches the current login", async () => {
  await recordClaudeQuota(status, env);
  await recordClaudeQuota(status, env);
  const folder = path.join(home, ".tmb-quota");
  expect(readdirSync(folder).sort()).toEqual(["claude-code-states.json", "claude-code.json"]);
  const file = path.join(folder, "claude-code.json");
  const text = readFileSync(file, "utf8");
  expect(text).not.toContain("private");
  expect(text).not.toContain("rate_limits");
  if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
  const result = await readSubscriptionQuota("claude-code", env);
  expect(result).toEqual({ program: path.join(home, "claude"), account: JSON.parse(text).account, source: "claude-code statusLine", observedAt: JSON.parse(text).observedAt,
    five_hour: { used: 0, resetAt: resets * 1000 }, weekly: { used: 42.5, resetAt: (resets + 7200) * 1000 } });
  for (const change of [{ orgId: "other" }, { email: "other" }, { subscriptionType: null }, { loggedIn: false },
    { authMethod: "api_key" }, { apiProvider: "bedrock" }, { apiKeySource: "ANTHROPIC_API_KEY" }, { email: "" }]) {
    expect(await readSubscriptionQuota("claude-code", { ...env, AUTH: JSON.stringify({ ...auth, ...change }) })).toHaveProperty("reason");
  }
  const saved = JSON.parse(text);
  saved.five_hour.resetAt = 1000;
  writeFileSync(file, JSON.stringify(saved));
  expect(await readSubscriptionQuota("claude-code", env)).toHaveProperty("reason");
});

test("malformed status and uncertain sign-in cannot write a snapshot or leak input", async () => {
  for (const input of ["private-invalid", "{}", status.replace("42.5", "101"), status.replace(String(resets), "1")]) {
    await expect(recordClaudeQuota(input, env)).rejects.toThrow(/^Cannot record subscription quota\.[^]*permissions\.$/);
  }
  await expect(recordClaudeQuota(status, { ...env, AUTH: "private-invalid" })).rejects.toThrow("Cannot record");
  expect(await readSubscriptionQuota("claude-code", env)).toHaveProperty("reason");
});

for (const [name, address] of [
  ["ANTHROPIC_BASE_URL", "https://api.anthropic.com"],
  ["CLAUDE_CODE_API_BASE_URL", "https://api.anthropic.com/v1/"],
] as const) {
  test(`Claude records and reads subscription quota with Anthropic's address in ${name}`, async () => {
    const firstParty = { ...env, [name]: address };
    await recordClaudeQuota(status, firstParty);
    const result = await readSubscriptionQuota("claude-code", firstParty);
    expect(result).toMatchObject({
      five_hour: { used: 0, resetAt: resets * 1000 },
      weekly: { used: 42.5, resetAt: (resets + 7200) * 1000 },
    });
    expect(result).toEqual(await readSubscriptionQuota("claude-code", env));
    const otherAccount = { ...firstParty, AUTH: JSON.stringify({ ...auth, orgId: "other" }) };
    expect(await readSubscriptionQuota("claude-code", otherAccount)).toHaveProperty("reason");
  });

  test(`Claude refuses alternate and invalid addresses in ${name}`, async () => {
    await recordClaudeQuota(status, env);
    for (const address of ["https://api.anthropic.com.example.invalid", "invalid private address", " "]) {
      const overridden = { ...env, [name]: address };
      await expect(recordClaudeQuota(status, overridden)).rejects.toThrow(/^Cannot record subscription quota\. Check sign-in, status line input and snapshot permissions\.$/);
      expect(await readSubscriptionQuota("claude-code", overridden)).toEqual({
        reason: "Cannot verify current subscription quota. Check host sign-in and refresh usage.",
      });
    }
  });
}

test("ambient keys and alternate providers invalidate even an existing snapshot", async () => {
  await recordClaudeQuota(status, env);
  const otherOverrides = LOCAL_RUN.unsetEnv.filter(name => name !== "CLAUDE_CODE_ENTRYPOINT" && name !== "CLAUDE_CODE_OAUTH_TOKEN");
  for (const name of [...otherOverrides, "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "TMB_ANTHROPIC_API_KEY"]) {
    const overridden = { ...env, [name]: "private" };
    await expect(recordClaudeQuota(status, overridden)).rejects.toThrow("Cannot record");
    expect(await readSubscriptionQuota("claude-code", { ...overridden, CLAUDE_CODE_OAUTH_TOKEN: "made-up-token" }), name).toEqual({
      reason: "Cannot verify current subscription quota. Check host sign-in and refresh usage.",
    });
  }
  for (const name of ["OPENAI_API_KEY", "TMB_OPENAI_API_KEY", "CODEX_API_KEY", "OPENAI_BASE_URL", "CODEX_MODEL_PROVIDER"]) {
    expect(await readSubscriptionQuota("codex", { ...env, [name]: "private" })).toHaveProperty("reason");
  }
});

test("the Claude status line recorder stops a hung auth command", () => withShortProbeDeadline(async (deadlines) => {
  await expect(recordClaudeQuota(status, { ...env, HANG: "1" })).rejects.toThrow("Cannot record");
  expect(deadlines).toEqual([10_000]);
}));

for (const delayed of [false, true]) {
  test(`a weekly peak survives in either publication order (delayed=${delayed})`, async () => {
    const now = Date.now();
    setSystemTime(new Date(now));
    const gate = Promise.withResolvers<typeof auth>();
    const earlier = source.recordSnapshot(status.replace("42.5", "99"), env, () => gate.promise);
    if (!delayed) {
      gate.resolve(auth);
      await earlier;
    }
    setSystemTime(new Date(now + 10));
    await source.recordSnapshot(status.replace("42.5", "90"), env, async () => auth);
    gate.resolve(auth);
    await earlier;
    const quota = await readSubscriptionQuota("claude-code", env);
    expect(quota).toHaveProperty("weekly.used", 99);
    expect(quota).toHaveProperty("observedAt", now + 10);
  });
}

for (const live of ["weekly", "five_hour"] as const) {
  const key = live === "weekly" ? "seven_day" : live;
  const sibling = live === "weekly" ? "five_hour" : "weekly";
  const other = sibling === "weekly" ? "seven_day" : sibling;
  test(`recheck bounds ${live} freshness by the first live reset`, async () => {
    const reset = resets * 1000;
    const report = (used_percentage: number, resets_at: number) =>
      source.recordSnapshot(JSON.stringify({ rate_limits: { [key]: { used_percentage, resets_at } } }), env, async () => auth);
    setSystemTime(new Date(reset - 400_000));
    await report(80, resets + 600);
    setSystemTime(new Date(reset - 10_000));
    await report(10, resets);
    const { account } = await source.readSnapshot(env, async () => auth);
    setSystemTime(new Date(reset - 1));
    const quota = source.recheckSnapshot(env, account);
    expect(quota[live]).toEqual({ used: 80, resetAt: reset + 600_000, scoringResetAt: reset });
    expect(quota.observedAt).toBe(reset - 10_000);
    expect(quota.validUntil).toBe(reset);
    setSystemTime(new Date(reset));
    expect(source.recheckSnapshot(env, account).observedAt).toBe(reset - 400_000);
  });
  for (const delayed of [false, true]) {
    test(`overlapping ${live} peaks expire independently (delayed=${delayed})`, async () => {
      const now = (resets - 600) * 1000;
      const report = (used_percentage: number, offset: number, name: string = key) =>
        JSON.stringify({ rate_limits: { [name]: { used_percentage, resets_at: resets + offset } } });
      setSystemTime(new Date(now));
      await source.recordSnapshot(report(99, 0), env, async () => auth);
      setSystemTime(new Date(now + 10));
      const gate = Promise.withResolvers<typeof auth>();
      const pending = source.recordSnapshot(report(1, 301), env, () => gate.promise);
      setSystemTime(new Date(now + 20));
      await source.recordSnapshot(report(1, 603, other), env, async () => auth);
      if (!delayed) {
        gate.resolve(auth);
        await pending;
      }
      setSystemTime(new Date(now + 30));
      await source.recordSnapshot(report(90, 0), env, async () => auth);
      gate.resolve(auth);
      await pending;
      const read = () => source.readSnapshot(env, async () => auth);
      expect((await read())[live]?.used).toBe(99);
      expect((await read()).observedAt).toBe(now + 20);
      for (const [used, offset] of [[70, 602], [91, 301], [10, 602], [3, 0]] as const) {
        await source.recordSnapshot(report(used, offset), env, async () => auth);
      }
      expect((await read())[live]?.used).toBe(99);
      setSystemTime(new Date(resets * 1000));
      expect((await read())[live]?.used).toBe(91);
      setSystemTime(new Date((resets + 301) * 1000));
      expect((await read())[live]?.used).toBe(70);
      setSystemTime(new Date((resets + 602) * 1000));
      expect((await read())[live]).toBeUndefined();
    });
  }
  for (const changedReset of [false, true]) {
    test(`all publication orders merge partial ${live} observations (changedReset=${changedReset})`, async () => {
      const now = Date.now();
      const reports = [
        { [key]: { used_percentage: changedReset ? 99 : 89, resets_at: resets },
          [other]: { used_percentage: 98, resets_at: resets } },
        { [key]: { used_percentage: 90, resets_at: resets + (changedReset ? 301 : 0) } },
        { [other]: { used_percentage: 1, resets_at: resets + 302 } },
      ];
      for (const order of [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]]) {
        const writes = reports.map((rate_limits, index) => {
          setSystemTime(new Date(now + index * 10));
          const gate = Promise.withResolvers<typeof auth>();
          const done = source.recordSnapshot(JSON.stringify({ rate_limits }), env, () => gate.promise);
          return { gate, done };
        });
        for (const index of order) {
          const write = writes[index]!;
          write.gate.resolve(auth);
          await write.done;
        }
        const quota = await source.readSnapshot(env, async () => auth);
        expect(quota[live]?.used).toBe(changedReset ? 99 : 90);
        expect(quota[live]?.resetAt).toBe(resets * 1000);
        expect(quota[live]?.scoringResetAt).toBe(changedReset ? (resets + 301) * 1000 : undefined);
        expect(quota[sibling]?.scoringResetAt).toBe((resets + 302) * 1000);
        expect(quota[sibling]?.used).toBe(98);
        expect(quota.observedAt).toBe(now + 10);
        setSystemTime(new Date(now + 30));
        await source.recordSnapshot(JSON.stringify({ rate_limits: reports[1] }), env, async () => auth);
        expect((await source.readSnapshot(env, async () => auth)).observedAt).toBe(now + 10);
        rmSync(path.join(home, ".tmb-quota", "claude-code.json"));
      }
    });
  }
}

function bothClaudeWindows(used_percentage: number, resets_at: number) {
  const reading = { used_percentage, resets_at };
  return JSON.stringify({ rate_limits: { five_hour: reading, seven_day: reading } });
}

test("20 reports with one-second reset shifts keep one peak in each Claude window", async () => {
  const now = (resets - 600) * 1000;
  for (let index = 0; index < 20; index++) {
    setSystemTime(new Date(now + index * 1000));
    await record(bothClaudeWindows(10, resets + index));
  }
  const peak = { used: 10, resetAt: (resets + 19) * 1000 };
  const quota = await readClaude();
  expect(quota.five_hour).toEqual(peak);
  expect(quota.weekly).toEqual(peak);
  expect(quota.observedAt).toBe(now + 19_000);
  expect(quota.validUntil).toBeUndefined();
});

for (const order of [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]]) {
  test(`Claude keeps a live reading across a reset span over five minutes (order=${order})`, async () => {
    const reports = [bothClaudeWindows(20, resets + 400), bothClaudeWindows(40, resets + 290), bothClaudeWindows(80, resets)];
    setSystemTime(new Date((resets - 600) * 1000));
    for (const index of order) await record(reports[index]!);

    setSystemTime(new Date(resets * 1000));
    const quota = await readClaude();
    expect(quota.five_hour?.used).toBeGreaterThanOrEqual(20);
    expect(quota.five_hour?.used).toBeLessThanOrEqual(40);
    expect(quota.weekly).toEqual(quota.five_hour);
  });
}

test("one-second Claude reset shifts over five minutes keep a live reported percentage", async () => {
  const now = (resets - 600) * 1000;
  for (let offset = 0; offset <= 310; offset++) {
    setSystemTime(new Date(now + offset * 1000));
    await record(bothClaudeWindows(10, resets + offset));
  }

  const quota = await readClaude();
  expect(quota.five_hour?.used).toBe(10);
  expect(quota.weekly).toEqual(quota.five_hour);
  expect(quota.validUntil).toBe((resets + 300) * 1000);
  setSystemTime(new Date(quota.validUntil!));
  expect((await readClaude()).five_hour).toEqual({ used: 10, resetAt: (resets + 310) * 1000 });
});

test("Claude keeps both windows with 16 merged peaks and long percentages within 4096 bytes", async () => {
  const now = (resets - 600) * 1000;
  for (let index = 0; index < 16; index++) {
    setSystemTime(new Date(now + index * 2000));
    const reset = resets + index * 600;
    await record(bothClaudeWindows(50.12345678912345, reset));
    setSystemTime(new Date(now + index * 2000 + 1000));
    await record(bothClaudeWindows(1.2345678901234567, reset + 250));
  }
  const file = path.join(home, ".tmb-quota", "claude-code.json");
  expect(statSync(file).size).toBeLessThanOrEqual(4096);
  const saved = JSON.parse(readFileSync(file, "utf8"));
  expect(saved.five_hour).toHaveLength(16);
  expect(saved.weekly).toHaveLength(16);

  // With the first peak expired there is space for a reading near the second peak.
  const reset = resets + 500;
  setSystemTime(new Date(resets * 1000));
  await record(bothClaudeWindows(90, reset));
  setSystemTime(new Date(reset * 1000));
  expect((await readClaude()).validUntil).toBe((resets + 600) * 1000);
});

for (const gap of [300, 301]) {
  test(`Claude retains the high reading at its own reset with a ${gap}-second gap`, async () => {
    const now = (resets - 600) * 1000;
    setSystemTime(new Date(now));
    await record(bothClaudeWindows(80, resets));
    setSystemTime(new Date(now + 1000));
    await record(bothClaudeWindows(10, resets + gap - 1));
    setSystemTime(new Date(now + 2000));
    await record(bothClaudeWindows(20, resets + gap));

    const quota = await readClaude();
    const peak = { used: 80, resetAt: resets * 1000 };
    expect(quota.five_hour).toEqual(gap === 300 ? peak : { ...peak, scoringResetAt: (resets + gap) * 1000 });
    expect(quota.weekly).toEqual(quota.five_hour);
    expect(quota.observedAt).toBe(now + 2000);
    expect(quota.validUntil).toBe(gap === 300 ? undefined : resets * 1000);
    setSystemTime(new Date(resets * 1000));
    if (gap === 300) await expect(readClaude()).rejects.toThrow("Missing quota");
    else expect((await readClaude()).five_hour).toEqual({ used: 20, resetAt: (resets + gap) * 1000 });
  });
}

for (const reverse of [false, true]) {
  test(`Claude bounds distinct resets by merging the closest pair (reverse=${reverse})`, async () => {
    const now = (resets - 600) * 1000;
    const reports = Array.from({ length: 17 }, (_, index) => ({
      reset: resets + index * 600 - (index === 9 ? 299 : 0),
      used: index === 8 ? 50.12345678912345 : 1.2345678901234567,
    }));
    for (const [index, { reset, used }] of (reverse ? reports.toReversed() : reports).entries()) {
      setSystemTime(new Date(now + index * 1000));
      await record(bothClaudeWindows(used, reset));
    }
    const file = path.join(home, ".tmb-quota", "claude-code.json");
    expect(statSync(file).size).toBeLessThanOrEqual(4096);
    const { reset: earlier, used } = reports[8]!;
    const later = reports[9]!.reset;
    const quota = await readClaude();
    expect(quota.five_hour).toMatchObject({ used, resetAt: later * 1000 });
    expect(quota.weekly).toEqual(quota.five_hour);
    setSystemTime(new Date(earlier * 1000));
    expect((await readClaude()).five_hour).toMatchObject({ used, resetAt: later * 1000 });
    setSystemTime(new Date(later * 1000));
    expect((await readClaude()).five_hour?.used).toBe(reports[10]!.used);
    const saved = JSON.parse(readFileSync(file, "utf8"));
    expect(saved.five_hour).toHaveLength(16);
    expect(saved.weekly).toHaveLength(16);
  });
}

test("Claude reads and merges nearby peaks from a snapshot without spans", async () => {
  const now = (resets - 600) * 1000;
  setSystemTime(new Date(now));
  await record(bothClaudeWindows(80, resets));
  const file = path.join(home, ".tmb-quota", "claude-code.json");
  const saved = JSON.parse(readFileSync(file, "utf8"));
  saved.observedAt = now + 1000;
  saved.weekly = [
    { used: 20, resetAt: (resets + 300) * 1000 },
    { used: 80, resetAt: resets * 1000, observedAt: now },
  ];
  writeFileSync(file, JSON.stringify(saved));
  setSystemTime(new Date(saved.observedAt));
  const quota = await readClaude();
  expect(quota.weekly).toEqual({ used: 80, resetAt: resets * 1000 });
  expect(quota.validUntil).toBeUndefined();
});

test("a legacy Claude overflow peak stays at 100% until its saved reset", async () => {
  const now = (resets - 600) * 1000;
  setSystemTime(new Date(now));
  await record(status.replace("42.5", "100"));
  setSystemTime(new Date(now + 1000));
  await record(bothClaudeWindows(10, resets + 7500));

  const resetAt = (resets + 7200) * 1000;
  expect((await readClaude()).weekly).toEqual({ used: 100, resetAt });
  setSystemTime(new Date(resetAt));
  expect((await readClaude()).weekly).toBeUndefined();
});

test("a damaged reset cannot erase a valid peak or refresh its timestamp", async () => {
  const now = (resets - 600) * 1000;
  setSystemTime(new Date(now));
  await source.recordSnapshot(status, env, async () => auth);
  const file = path.join(home, ".tmb-quota", "claude-code.json");
  const saved = JSON.parse(readFileSync(file, "utf8"));
  saved.weekly = [saved.weekly, { ...saved.weekly, observedAt: now + 10, used: 100, token: "private" }];
  writeFileSync(file, JSON.stringify(saved));
  await expect(source.readSnapshot(env, async () => auth)).rejects.toThrow("Invalid window time");
  setSystemTime(new Date(now + 20));
  await source.recordSnapshot(JSON.stringify({ rate_limits: { five_hour: JSON.parse(status).rate_limits.five_hour } }), env, async () => auth);
  const quota = await source.readSnapshot(env, async () => auth);
  expect(quota.weekly?.used).toBe(42.5);
  expect(quota.observedAt).toBe(now);
  expect(readFileSync(file, "utf8")).not.toContain("private");
});

for (const reverse of [false, true]) {
  test(`simultaneous reports retain each cap (reverse=${reverse})`, async () => {
    setSystemTime(new Date());
    const reports = [status.replace('"used_percentage":0', '"used_percentage":95').replace("42.5", "89"), status.replace("42.5", "90")];
    for (const report of reverse ? reports.reverse() : reports) await source.recordSnapshot(report, env, async () => auth);
    const quota = await source.readSnapshot(env, async () => auth);
    expect(quota.weekly?.used).toBe(90);
    expect(quota.five_hour?.used).toBe(95);
  });
}

test("tied reports preserve a missing window and the higher reading across changed resets, isolated by login", async () => {
  const now = Date.now();
  setSystemTime(new Date(now));
  const partial = JSON.stringify({ rate_limits: { seven_day: { used_percentage: 95, resets_at: resets + 1 } } });
  await source.recordSnapshot(partial, env, async () => auth);
  await source.recordSnapshot(status, env, async () => auth);
  const quota = await source.readSnapshot(env, async () => auth);
  expect(quota.five_hour?.used).toBe(0);
  expect(quota.weekly).toEqual({ used: 95, resetAt: (resets + 1) * 1000, scoringResetAt: (resets + 7200) * 1000 });
  const other = async () => ({ ...auth, orgId: "other" });
  setSystemTime(new Date(now + 10));
  await source.recordSnapshot(status, env, other);
  expect(await source.readSnapshot(env, other)).toMatchObject({ observedAt: now, weekly: { used: 42.5 } });
  await expect(source.readSnapshot(env, async () => auth)).rejects.toThrow("Account mismatch");
});

test("a delayed former login cannot replace a newer account with a damaged sibling", async () => {
  const gate = Promise.withResolvers<typeof auth>();
  const earlier = source.recordSnapshot(status.replace("42.5", "99"), env, () => gate.promise);
  setSystemTime(new Date(Date.now() + 10));
  const other = async () => ({ ...auth, orgId: "other" });
  await source.recordSnapshot(status, env, other);
  const file = path.join(home, ".tmb-quota", "claude-code.json");
  const saved = JSON.parse(readFileSync(file, "utf8"));
  writeFileSync(file, JSON.stringify({ ...saved, five_hour: { ...saved.five_hour, used: 101 } }));
  gate.resolve(auth);
  await earlier;
  expect(JSON.parse(readFileSync(file, "utf8")).account).toBe(saved.account);
  await source.recordSnapshot(status, env, other);
  expect((await source.readSnapshot(env, other)).weekly?.used).toBe(42.5);
  await expect(source.readSnapshot(env, async () => auth)).rejects.toThrow("Account mismatch");
});

test("a corrected clock allows refresh of a future snapshot", async () => {
  const now = Date.now();
  setSystemTime(new Date(now + 60_000));
  await source.recordSnapshot(status, env, async () => auth);
  setSystemTime(new Date(now));
  await source.recordSnapshot(status.replace("42.5", "90"), env, async () => auth);
  expect((await source.readSnapshot(env, async () => auth)).weekly?.used).toBe(90);
});

test("refresh replaces truncated JSON and invalid newer observations without leaking private data", async () => {
  const now = Date.now();
  setSystemTime(new Date(now));
  await source.recordSnapshot(status, env, async () => auth);
  const file = path.join(home, ".tmb-quota", "claude-code.json");
  const saved = JSON.parse(readFileSync(file, "utf8"));
  for (const broken of ['{"private":', ...[{ account: "private" }, { source: "private" }, { weekly: { ...saved.weekly, used: 101 } },
    { five_hour: { used: 0, resetAt: 1 } }].map(change => JSON.stringify({ ...saved, ...change }))]) {
    writeFileSync(file, broken);
    setSystemTime(new Date(now - 10));
    const refresh = source.recordSnapshot(status.replace("42.5", "90"), env, async () => auth);
    setSystemTime(new Date(now));
    await refresh;
    expect((await source.readSnapshot(env, async () => auth)).weekly?.used).toBe(90);
    expect(readFileSync(file, "utf8")).not.toContain("private");
  }
});

test.skipIf(process.platform === "win32")("refresh rejects a dangling snapshot symlink", async () => {
  await source.recordSnapshot(status, env, async () => auth);
  const file = path.join(home, ".tmb-quota", "claude-code.json");
  rmSync(file);
  symlinkSync(path.join(home, "missing"), file);
  await expect(source.recordSnapshot(status, env, async () => auth)).rejects.toThrow("Unsafe quota file");
});

for (const live of ["weekly", "five_hour"] as const) {
  for (const gap of [0, 10]) test(`delayed report preserves live ${live} cap after sibling reset (gap=${gap})`, async () => {
    const now = (resets - 600) * 1000;
    setSystemTime(new Date(now));
    const key = live === "weekly" ? "seven_day" : live;
    const other = live === "weekly" ? "five_hour" : "seven_day";
    const gate = Promise.withResolvers<typeof auth>();
    const earlier = source.recordSnapshot(JSON.stringify({ rate_limits: {
      [key]: { used_percentage: 89, resets_at: resets },
    } }), env, () => gate.promise);
    setSystemTime(new Date(now + gap));
    await source.recordSnapshot(JSON.stringify({ rate_limits: {
      [key]: { used_percentage: 90, resets_at: resets },
      [other]: { used_percentage: 2, resets_at: resets - 599 },
    } }), env, async () => auth);
    setSystemTime(new Date(now + 1001));
    gate.resolve(auth);
    await earlier;
    const result = await source.readSnapshot(env, async () => auth);
    expect(result[live]?.used).toBe(90);
    expect(result.observedAt).toBe(now + gap);
  });
}

test("later lower usage cannot erase a peak or refresh a missing window", async () => {
  const now = Date.now();
  setSystemTime(new Date(now));
  await source.recordSnapshot(status.replace("42.5", "90"), env, async () => auth);
  setSystemTime(new Date(now + 10));
  await source.recordSnapshot(status, env, async () => auth);
  expect((await source.readSnapshot(env, async () => auth)).weekly?.used).toBe(90);
  setSystemTime(new Date(now + 300_011));
  await source.recordSnapshot(JSON.stringify({ rate_limits: { five_hour: JSON.parse(status).rate_limits.five_hour } }), env, async () => auth);
  expect((await source.readSnapshot(env, async () => auth)).observedAt).toBe(now + 10);
});

test("a cap published during Claude authentication is visible to that reader", async () => {
  await source.recordSnapshot(status, env, async () => auth);
  const gate = Promise.withResolvers<typeof auth>();
  const reading = source.readSnapshot(env, () => gate.promise);
  await source.recordSnapshot(status.replace("42.5", "90"), env, async () => auth);
  gate.resolve(auth);
  expect((await reading).weekly?.used).toBe(90);
});

for (const field of ["accountId", "workspaceId"]) {
  test(`Codex binds the public ${field} when supplied`, async () => {
    const read = async (id: string) => {
      const result = await readSubscriptionQuota("codex", { ...env, ACCOUNT: JSON.stringify({ ...account, [field]: id }) });
      if ("reason" in result) throw new Error(result.reason);
      return result.account;
    };
    expect(await read("one")).not.toBe(await read("two"));
  });
}

test("the synchronous recheck sees new usage and refuses a changed account", async () => {
  await source.recordSnapshot(status, env, async () => auth);
  const reading = await probeSubscriptionQuota("claude-code", env);
  await source.recordSnapshot(status.replace("42.5", "90"), env, async () => auth);
  expect(reading.recheck?.([])).toHaveProperty("weekly.used", 90);
  await source.recordSnapshot(status, env, async () => ({ ...auth, orgId: "another" }));
  expect(reading.recheck?.([])).toHaveProperty("reason");
});

test("Codex uses each live reset even when usage is unchanged", async () => {
  setSystemTime(new Date((resets - 600) * 1000));
  for (const resetsAt of [resets, resets - 300, resets + 600]) {
    env.LIMITS = JSON.stringify({ primary: { ...limits.primary, usedPercent: 50, resetsAt } });
    expect(await readSubscriptionQuota("codex", env)).toMatchObject({ weekly: { used: 50, resetAt: resetsAt * 1000 } });
  }
});
