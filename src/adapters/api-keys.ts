// The API keys the user gives tmb in its environment, each for one host. tmb's entry takes them out before anything
// else runs, so no program tmb starts inherits one: only the start a key pays for is given it (ADAPTERS.md, "A role on
// the user's own API key").
import { roleStartOf } from "../engine/index.ts";
import type { HostAdapter } from "./host-adapter.ts";

/** The user's API keys by the id of the host each is for; a host with none is left out. */
export type ApiKeys = ReadonlyMap<string, string>;

/**
 * Takes the keys of `adapters`' hosts out of `env` and returns them. Inside a start that a key pays for, the host's own
 * variable holds tmb's key, so that goes too; elsewhere it is the user's and stays.
 */
export function takeApiKeys(env: NodeJS.ProcessEnv, adapters: readonly HostAdapter[]): ApiKeys {
  const inPaidStart = roleStartOf(env)?.billing !== undefined;
  const keys = new Map<string, string>();
  for (const { id, apiKey } of adapters) {
    if (apiKey === undefined) continue;
    const key = env[apiKey.variable]?.trim();
    delete env[apiKey.variable];
    if (inPaidStart) delete env[apiKey.hostVariable];
    if (key) keys.set(id, key);
  }
  return keys;
}
