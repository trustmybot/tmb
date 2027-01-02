import { spawn } from "node:child_process";
import { withoutHandOverVariables } from "../engine/index.ts";
import { programCall } from "./common/index.ts";
import { type QuotaProbe, statusLineOf, type SubscriptionQuota } from "./host-adapter.ts";
import { HOST_ID as usageHost, readUsageQuota } from "./antigravity/subscription.ts";
import { HOST_ID as serverHost, readServerQuota } from "./codex/subscription.ts";

// Bound the whole conversation, including startup. Never forward diagnostics or parse errors.
const PROBE_TIMEOUT_MS = 3_000;
const probe: QuotaProbe = (program, args, env, start, acceptExit, options) => new Promise((resolve, reject) => {
  const call = programCall(program, args);
  const child = spawn(call.file, call.args, {
    env: withoutHandOverVariables(env), stdio: ["pipe", "pipe", "ignore"],
    detached: process.platform !== "win32", windowsHide: true, windowsVerbatimArguments: call.verbatim,
  });
  let settled = false;
  function stop() {
    child.stdin.destroy();
    try {
      if (child.pid !== undefined && process.platform !== "win32") process.kill(-child.pid, "SIGKILL");
      else child.kill("SIGKILL");
    } catch {
      // The host has already exited.
    }
  }
  function finish(result?: unknown) {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    process.off("exit", stop);
    stop();
    if (result === undefined) reject(new Error("Quota probe failed"));
    else resolve(result);
  }
  const timer = setTimeout(() => finish(), options?.timeoutMs ?? PROBE_TIMEOUT_MS);
  process.once("exit", stop);
  child.on("error", () => finish());
  child.stdin.on("error", () => finish());
  child.stdout.on("error", () => finish());
  const receive = start?.((message) => child.stdin.write(JSON.stringify(message) + "\n"));
  if (!receive) child.stdin.end();
  let output = "";
  let size = 0;
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
    if (settled) return;
    size += chunk.length;
    if (size > 1_048_576) return finish();
    output += chunk;
    if (!receive) return;
    try {
      const lines = output.split("\n");
      output = lines.pop()!;
      for (const line of lines) {
        const result = receive(JSON.parse(line));
        if (result !== undefined) return finish(result);
      }
    } catch {
      finish();
    }
  });
  child.once("close", (code) => {
    if (settled) return;
    try {
      if (receive || code === null || (code !== 0 && !acceptExit)) return finish();
      const result: unknown = JSON.parse(output);
      finish(code === 0 || acceptExit?.(code, result) ? result : undefined);
    } catch {
      finish();
    }
  });
});

type Reading = SubscriptionQuota | { reason: string };

export async function readSubscriptionQuota(host: string, env: NodeJS.ProcessEnv): Promise<Reading> {
  const { recheck, ...quota } = await probeSubscriptionQuota(host, env);
  return quota;
}

export async function probeSubscriptionQuota(host: string, env: NodeJS.ProcessEnv): Promise<Reading & { recheck?: (argv: readonly string[]) => Reading }> {
  try {
    const source = statusLineOf(host);
    if (source) {
      const reading = await source.readQuota(env, probe);
      if ("reason" in reading) return reading;
      const { quota, recheck } = reading;
      if (!recheck) return quota;
      return { ...quota, recheck: () => {
        try {
          return recheck();
        } catch {
          return { reason: "Cannot recheck subscription quota. Check host sign-in and refresh usage." };
        }
      } };
    }
    if (host === serverHost) return await readServerQuota(env, probe);
    if (host === usageHost) return await readUsageQuota(env, probe);
    return { reason: "Host has no subscription quota source" };
  } catch {
    return { reason: "Cannot verify current subscription quota. Check host sign-in and refresh usage." };
  }
}

export async function recordStatusLine(host: string, stdin: string, env: NodeJS.ProcessEnv): Promise<void> {
  try {
    const source = statusLineOf(host);
    if (!source) throw new Error("No status line");
    await source.recordSnapshot(stdin, env, probe);
  } catch {
    throw new Error("Cannot record subscription quota. Check sign-in, status line input and snapshot permissions.");
  }
}
