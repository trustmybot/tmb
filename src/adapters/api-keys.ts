// The API keys the user gives tmb in its environment, each for one host, and the one for OpenRouter, for any. tmb's entry takes them out before anything
// else runs, so no program tmb starts inherits one: only the start a key pays for is given it (ADAPTERS.md, "A role on
// the user's own API key").
import { OPENROUTER, roleStartOf } from "../engine/index.ts";
import type { ApiKeyRule, HostAdapter } from "./host-adapter.ts";

/** The user's API keys by the id of the host each is for, and the one for OpenRouter by that provider's name; one the user gave none for is left out. */
export type ApiKeys = ReadonlyMap<string, string>;

/**
 * Takes the keys of `adapters`' hosts out of `env` and returns them. Inside a start that a key pays for, the host's own
 * variable holds tmb's key, so that goes too; elsewhere it is the user's and stays.
 */
export function takeApiKeys(env: NodeJS.ProcessEnv, adapters: readonly HostAdapter[]): ApiKeys {
  const inPaidStart = roleStartOf(env)?.billing !== undefined;
  const keys = new Map<string, string>();
  const take = (id: string, rule: ApiKeyRule | undefined): void => {
    if (rule === undefined) return;
    const key = env[rule.variable]?.trim();
    delete env[rule.variable];
    if (inPaidStart) delete env[rule.hostVariable];
    if (key) keys.set(id, key);
  };
  for (const { id, apiKey, openRouter } of adapters) {
    take(id, apiKey);
    take(OPENROUTER, openRouter);
  }
  return keys;
}

/** The variable tmb reads the user's OpenRouter key from, and the one OpenRouter's own examples use. */
export const OPENROUTER_KEY = { variable: "TMB_OPENROUTER_API_KEY", vendorVariable: "OPENROUTER_API_KEY", vendor: "OpenRouter" } as const;
/** The macOS Keychain item that holds the OpenRouter key for a start whose environment holds none. */
export const OPENROUTER_KEYCHAIN_ITEM = "tmb-adapter-openrouter";

/** Reads the secret of a Keychain item by its service name; null when it has none, or the user lets tmb read none. */
export type KeychainReader = (item: string) => string | null;

/** How long the Keychain may wait for the user to let tmb read the item. */
const KEYCHAIN_WAIT_MS = 60_000;

/** Reads the login Keychain through `security`, the macOS command. */
export const keychainReader = (security = "/usr/bin/security"): KeychainReader => (item) => {
  try {
    const { success, stdout } = Bun.spawnSync([security, "find-generic-password", "-s", item, "-w"], { stdin: "ignore", stdout: "pipe", stderr: "ignore", timeout: KEYCHAIN_WAIT_MS });
    return success ? stdout.toString().trim() || null : null;
  } catch {
    return null;
  }
};

/** The user's OpenRouter key: the one of the environment, else on macOS the Keychain's; null with neither. */
export function openRouterKeyOf(keys: ApiKeys | undefined, platform: NodeJS.Platform, readKeychain: KeychainReader): string | null {
  return keys?.get(OPENROUTER) ?? (platform === "darwin" ? readKeychain(OPENROUTER_KEYCHAIN_ITEM) : null);
}

/** What stands in a paid run's output for the key it was given, or a piece of it. */
const HIDDEN_KEY = "<API key>";
/** The kinds of OpenAI key that a key's prefix names. */
const OPENAI_KINDS = ["proj", "svcacct", "admin", "None"];
/** What a vendor's keys open with, the longest first: public, so it is no piece of a key by itself. */
const PUBLIC_PREFIXES = ["sk-or-v1-", "sk-ant-admin01-", "sk-ant-api03-", "sk-ant-oat01-", "sk-ant-", ...OPENAI_KINDS.map((kind) => `sk-${kind}-`), "sk-"];
/** The shortest piece of a key's secret part that is taken out where no mask stands beside it. */
const PIECE = 8;
/** The shortest piece that shows a mask beside it to be the key's. */
const MASKED_PIECE = 3;
const MASK = /(?:\*|•|…|\\u2026|\\u2022){3,}|…|\\u2026|\.{3,}/gu;
/** An OpenAI key, whole or masked, at the start of a word or after an escape such as \n, whose letter is no part of the key. A name such as sk-learn-utils has no digit and no capital. */
const KEY_SHAPE = new RegExp(String.raw`(?:(?<![\w-])|(?<=\\[bfnrt]))sk-(?:[\w-]{0,300}(?:\*{3,}|•+|…|\\u2026)[\w*•…-]*|(?:${OPENAI_KINDS.join("|")})-[\w-]{8,}|(?=[\w-]{0,300}[0-9A-Z])[\w-]{16,})`, "gu");

const publicPrefixOf = (key: string): string => PUBLIC_PREFIXES.find((prefix) => key.startsWith(prefix)) ?? "";

/** The length of the longest start of `key` that ends `before`. */
function startShown(before: string, key: string): number {
  for (let length = Math.min(before.length, key.length); length > 0; length -= 1) if (before.endsWith(key.slice(0, length))) return length;
  return 0;
}

/** The length of the longest end of `key` that starts `after`. */
function endShown(after: string, key: string): number {
  for (let length = Math.min(after.length, key.length); length > 0; length -= 1) if (after.startsWith(key.slice(-length))) return length;
  return 0;
}

/** The length of the longest end of `prefix` that ends `before`. */
function prefixShown(before: string, prefix: string): number {
  for (let length = prefix.length; length > 0; length -= 1) if (before.endsWith(prefix.slice(-length))) return length;
  return 0;
}

/** `text` with each masked form of `key`, its first or last characters beside a mask, hidden. */
function withoutMasked(text: string, key: string): string {
  const publicLength = publicPrefixOf(key).length;
  let out = "";
  let done = 0;
  for (const { index, 0: mask } of text.matchAll(MASK)) {
    const end = index + mask.length;
    const start = startShown(text.slice(Math.max(done, index - key.length), index), key);
    const rest = endShown(text.slice(end, end + key.length), key);
    if (Math.max(start - publicLength, rest) < MASKED_PIECE) continue;
    out += text.slice(done, index - start) + HIDDEN_KEY;
    done = end + rest;
  }
  return out + text.slice(done);
}

/** `text` with every piece of `key`'s secret part of PIECE characters or more hidden, and the public prefix where it stands before one. */
function withoutPieces(text: string, key: string): string {
  const prefix = publicPrefixOf(key);
  const secret = key.slice(prefix.length);
  const pieces = new Set<string>();
  for (let at = 0; at + PIECE <= secret.length; at += 1) pieces.add(secret.slice(at, at + PIECE));
  let out = "";
  let done = 0;
  for (let at = 0; at + PIECE <= text.length; at += 1) {
    if (!pieces.has(text.slice(at, at + PIECE))) continue;
    let end = at + PIECE;
    while (end < text.length && pieces.has(text.slice(end - PIECE + 1, end + 1))) end += 1;
    const shown = text.startsWith(secret.slice(0, PIECE), at) ? prefixShown(text.slice(done, at), prefix) : 0;
    out += text.slice(done, at - shown) + HIDDEN_KEY;
    done = end;
    at = end - 1;
  }
  return out + text.slice(done);
}

/** `text` without `key`, whole, masked or in part, and without anything shaped like an OpenAI key: a vendor's refusal quotes the key. */
export function withoutApiKey(text: string, key: string): string {
  return withoutPieces(withoutMasked(text.replaceAll(key, HIDDEN_KEY), key), key).replace(KEY_SHAPE, HIDDEN_KEY);
}
