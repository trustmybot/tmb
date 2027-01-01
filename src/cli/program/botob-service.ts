import { spawnSync } from "node:child_process";
import { closeSync, constants, fstatSync, openSync, readSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { BOTOB_DELIVERY_STATES, BOTOB_EVENT_KEY, type BotobEnqueueResult, type BotobReceiptResult, type BotobService, type BotobServiceDelivery, type BotobServiceUnavailable } from "../../engine/index.ts";

const REQUEST_BYTES = 16 * 1024;
const MAX_RECIPIENTS = 64;
const OUTPUT_BYTES = 64 * 1024;
export const RECEIPT_TIMEOUT_MS = 5_000;
/**
 * Longer than BoToB's waits for a store it cannot use, before it says that it recorded nothing: 10 s for a server it cannot verify and 5 s for
 * its setup lock. Rarer sums, with 5 s each to open the store and to write in it and 10 s to start its server, are left uncertain on purpose,
 * as the caller holds the writer lock for the whole send.
 */
export const SEND_TIMEOUT_MS = 20_000;
const RESUME_TIMEOUT_MS = 5_000;
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const REFERENCE = /^[0-9a-f]{32}$/;
const DELIVERY: ReadonlySet<string> = new Set(BOTOB_DELIVERY_STATES);

type JsonObject = Record<string, unknown>;
type RequestRecipient = string | { name: string; expected_binding_ref: string };
type Operation = "service-notify" | "service-receipt";
/** How an operation's answer is read: each recipient's own result, or the error that stands for them all. Null where it proves nothing. */
type Answer<Result> = {
  result: (recipient: string, value: JsonObject) => Result | null;
  refusal: (recipient: string, error: unknown) => Result | null;
};

export type BotobServiceOptions = {
  readonly executable: string;
  readonly credentialFile: string;
  readonly service: string;
  readonly scope: string;
  readonly home: string;
  readonly botobHome: string;
};

function privateCredential(file: string): string | null {
  if (process.geteuid === undefined || !path.isAbsolute(file)) return null;
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.uid !== process.geteuid() || (stat.mode & 0o077) !== 0 || stat.size > 33) return null;

    const bytes = Buffer.alloc(34);
    let length = 0;
    while (length < bytes.length) {
      const count = readSync(fd, bytes, length, bytes.length - length, null);
      if (count === 0) break;
      length += count;
    }
    if (length !== 32 && (length !== 33 || bytes[32] !== 0x0a)) return null;
    const credential = bytes.toString("utf8", 0, 32);
    return REFERENCE.test(credential) ? credential : null;
  } finally {
    closeSync(fd);
  }
}

export function botobCredentialAvailable(file: string): boolean {
  try {
    return privateCredential(file) !== null;
  } catch {
    return false;
  }
}

/** Whether BoToB can give a chat or a service this name. native/botob-enrollment/main.m has the same rule in `botobName`, so a change to one needs the same change to the other. */
export function isBotobName(name: unknown): name is string {
  return typeof name === "string" && NAME.test(name) && name.toLowerCase() !== "btb";
}

function record(value: unknown): JsonObject | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : null;
}

function deliveryState(value: unknown): value is BotobServiceDelivery {
  return typeof value === "string" && DELIVERY.has(value);
}

function enqueueResult(recipient: string, value: JsonObject): BotobEnqueueResult | null {
  const { enqueue: status, delivery } = value;
  if (status === "target_changed" || status === "not_enrolled") return delivery === undefined ? { recipient, status } : null;
  if ((status !== "queued" && status !== "duplicate") || !deliveryState(delivery)) return null;
  return { recipient, status, delivery };
}

function receiptResult(recipient: string, value: JsonObject): BotobReceiptResult | null {
  if (value.status === "unknown" && value.delivery === undefined) return { recipient, status: "unknown" };
  return value.status === "recorded" && deliveryState(value.delivery)
    ? { recipient, status: "recorded", delivery: value.delivery }
    : null;
}

const ENQUEUE_ANSWER: Answer<BotobEnqueueResult> = {
  result: enqueueResult,
  refusal: (recipient, error) => error === "unauthorized" || error === "not_submitted" ? { recipient, status: error } : null,
};
const RECEIPT_ANSWER: Answer<BotobReceiptResult> = {
  result: receiptResult,
  refusal: (recipient, error) => error === "unauthorized" ? { recipient, status: error } : null,
};

function unavailable(names: readonly string[], status: BotobServiceUnavailable["status"]): BotobServiceUnavailable[] {
  return names.map(recipient => ({ recipient, status }));
}

function serviceBatch<Result>(
  executable: string, scope: string, env: NodeJS.ProcessEnv, timeout: number, operation: Operation,
  names: readonly string[], version: number, input: string,
  answer: Answer<Result>,
): (Result | BotobServiceUnavailable)[] {
  try {
    const args = operation === "service-notify" ? [operation, "--no-migrate"] : [operation];
    const ended = spawnSync(executable, args, {
      cwd: scope, env, input, encoding: "utf8", stdio: ["pipe", "pipe", "ignore"],
      maxBuffer: OUTPUT_BYTES, timeout, killSignal: "SIGKILL",
    });
    if (ended.status !== 0 || ended.error !== undefined) {
      return unavailable(names, ended.error && !ended.pid ? "not_sent" : "unknown");
    }
    const envelope = record(JSON.parse(ended.stdout));
    if (!envelope || envelope.version !== version) return unavailable(names, "unknown");
    if (envelope.error !== undefined) {
      const isBare = envelope.results === undefined && envelope.server_ready === undefined;
      return names.map(recipient => (isBare ? answer.refusal(recipient, envelope.error) : null) ?? { recipient, status: "unknown" });
    }
    if (!Array.isArray(envelope.results) || envelope.results.length !== names.length
        || (envelope.server_ready !== undefined && (operation !== "service-notify" || typeof envelope.server_ready !== "boolean"))) {
      return unavailable(names, "unknown");
    }
    const results: Result[] = [];
    for (const [index, recipient] of names.entries()) {
      const value = record(envelope.results[index]);
      const result = value?.recipient === recipient ? answer.result(recipient, value) : null;
      if (result === null) return unavailable(names, "unknown");
      results.push(result);
    }
    return results;
  } catch {
    return unavailable(names, "unknown");
  }
}

const clientEnv = ({ home, botobHome }: BotobServiceOptions) => ({ PATH: "/usr/bin:/bin", HOME: home, BTB_HOME: botobHome });

function botobServiceRunner(options: BotobServiceOptions, timeout: number) {
  const { scope, executable, credentialFile, home, botobHome, service } = options;
  const env = clientEnv(options);
  const absolutePaths = [scope, executable, credentialFile, home, botobHome].every(path.isAbsolute);

  function run<Result>(
    operation: Operation, version: number, eventKey: string, targets: readonly RequestRecipient[],
    answer: Answer<Result>,
  ): readonly (Result | BotobServiceUnavailable)[] {
    const names = targets.map(target => typeof target === "string" ? target : target.name);
    if (names.length === 0) return [];
    if (!absolutePaths || !isBotobName(service) || !BOTOB_EVENT_KEY.test(eventKey)
        || new Set(names).size !== names.length || !names.every(isBotobName)
        || targets.some(target => typeof target !== "string" && !REFERENCE.test(target.expected_binding_ref))) {
      return unavailable(names, "not_sent");
    }

    let credential: string | null;
    try {
      if (realpathSync(scope) !== scope || !statSync(scope).isDirectory()) return unavailable(names, "not_sent");
      credential = privateCredential(credentialFile);
    } catch {
      return unavailable(names, "not_sent");
    }
    if (credential === null) return unavailable(names, "not_sent");

    const encode = (recipients: readonly RequestRecipient[]): string =>
      JSON.stringify({ version, service, credential, event_key: eventKey, recipients });
    const results: (Result | BotobServiceUnavailable)[] = [];
    for (let start = 0; start < names.length;) {
      let end = Math.min(start + MAX_RECIPIENTS, names.length);
      let input = encode(targets.slice(start, end));
      while (Buffer.byteLength(input) > REQUEST_BYTES && end > start) {
        end -= 1;
        input = encode(targets.slice(start, end));
      }
      if (end === start) return [...results, ...unavailable(names.slice(start), "not_sent")];
      results.push(...serviceBatch(executable, scope, env, timeout, operation, names.slice(start, end), version, input, answer));
      start = end;
    }
    return results;
  }

  return run;
}

export function botobReceiptLookup(options: BotobServiceOptions, timeout = RECEIPT_TIMEOUT_MS): Pick<BotobService, "receipt"> {
  const run = botobServiceRunner(options, timeout);
  return { receipt: (eventKey, names) => run("service-receipt", 1, eventKey, names, RECEIPT_ANSWER) };
}

/**
 * Asks BoToB to start its server again when wakes wait for it. The answer is not read, as only a receipt tells what became of a wake.
 * The caller supplies a verified executable that can resume delivery, and holds the writer lock.
 */
export function botobResumeDelivery(options: BotobServiceOptions, timeout = RESUME_TIMEOUT_MS): void {
  spawnSync(options.executable, ["resume-delivery", "--json", "--no-migrate"], {
    cwd: options.scope, env: clientEnv(options), stdio: "ignore", timeout, killSignal: "SIGKILL",
  });
}

/** The caller supplies a verified executable, compatible runtime and an owner-approved grant for this scope. */
export function botobService(options: BotobServiceOptions, sendTimeout = SEND_TIMEOUT_MS, receiptTimeout = RECEIPT_TIMEOUT_MS): BotobService {
  const run = botobServiceRunner(options, sendTimeout);
  return {
    notify: (eventKey, targets) =>
      run("service-notify", 2, eventKey, targets.map(({ name, bindingRef }) => ({ name, expected_binding_ref: bindingRef })), ENQUEUE_ANSWER),
    ...botobReceiptLookup(options, receiptTimeout),
  };
}
