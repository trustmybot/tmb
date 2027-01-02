import { spawn } from "node:child_process";
import { withoutHandOverVariables } from "../engine/index.ts";
import { programCall } from "./common/index.ts";
import { type QuotaProbe, statusLineOf, type SubscriptionQuota } from "./host-adapter.ts";
import { HOST_ID as serverHost, readServerQuota } from "./codex/subscription.ts";

// Bound the whole conversation, including startup. Never forward diagnostics or parse errors.
const probe: QuotaProbe = (program, args, env, start) => new Promise((resolve, reject) => {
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
  const timer = setTimeout(() => finish(), 3000);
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
      finish(code === 0 && !receive ? JSON.parse(output) : undefined);
    } catch {
      finish();
    }
  });
});

export async function readSubscriptionQuota(host: string, env: NodeJS.ProcessEnv): Promise<SubscriptionQuota | { reason: string }> {
  try {
    const source = statusLineOf(host);
    if (source) return await source.readSnapshot(env, probe);
    if (host === serverHost) return await readServerQuota(env, probe);
    return { reason: "Host has no subscription quota source" };
  } catch {
    return { reason: "Cannot verify current subscription quota. Check host sign-in and refresh usage." };
  }
}

type Reading = SubscriptionQuota | { reason: string };

export async function probeSubscriptionQuota(host: string, env: NodeJS.ProcessEnv): Promise<Reading & { recheck?: () => Reading }> {
  const quota = await readSubscriptionQuota(host, env);
  const source = statusLineOf(host);
  if (!source || "reason" in quota) return quota;
  return { ...quota, recheck: () => {
    try {
      return source.recheckSnapshot(env, quota.account);
    } catch {
      return { reason: "Cannot recheck subscription quota. Check host sign-in and refresh usage." };
    }
  } };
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
