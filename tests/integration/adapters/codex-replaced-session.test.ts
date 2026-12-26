// A paid Codex run whose session file another program replaces, from the file on disk to the end of the run.
import { expect, setDefaultTimeout, test } from "bun:test";
import { copyFileSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { watchThread } from "../../../src/adapters/codex/rollout.ts";
import type { HostRunReader } from "../../../src/adapters/index.ts";
import { PaidRun } from "../../../src/cli/commands/paid-run.ts";
import { isolateCodexHome } from "../../lib/codex-home.ts";

setDefaultTimeout(30_000);
isolateCodexHome();

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const THREAD = "0198c0de-0000-7000-8000-000000000001";

test("a run whose session file is replaced by a copy is ended a minute after tmb last saw the first file", async () => {
  const file = path.join(process.env.CODEX_HOME!, "sessions", "2026", "12", "26", `rollout-2026-12-26T10-00-00-${THREAD}.jsonl`);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify({ type: "session_meta", payload: { id: THREAD, model_provider: "p" } })}\n`);
  let now = 0;
  const rule = { variable: "A", hostVariable: "A", vendorVariable: "B", spending: { provider: "openai", vendor: "OpenAI", watch: watchThread } };
  const reader = { hostSessionId: () => THREAD } as unknown as HostRunReader;
  const run = new PaidRun({ projectDir: "/none", host: "Codex", rule, maxUsd: 5, paidProvider: "p", reader, now: () => now });
  const tickAt = async (ms: number) => {
    now = ms;
    await Bun.sleep(0);
    return run.onTick();
  };
  expect(await tickAt(0)).toBeUndefined();
  expect(await tickAt(HOUR)).toBeUndefined();

  copyFileSync(file, `${file}.copy`);
  renameSync(`${file}.copy`, file);
  expect(await tickAt(HOUR + MINUTE - 1)).toBeUndefined();
  expect(await tickAt(HOUR + MINUTE)).toEqual({ cause: "failed", detail: "the session file Codex kept of the run is gone or cannot be read, so nothing could keep its limit and tmb ended it" });
});
