// What agy still needs from the user once the planner can read its prompt: the rule that lets it call tmb's tools.
// agy reads permissions only from the user's settings or a run's `--settings`, so tmb's code looks there and never writes.
import { readFileSync } from "node:fs";
import path from "node:path";
import { homeFolder, isObject } from "../common/index.ts";
import type { Leftover } from "../host-adapter.ts";
import { ALLOW_KEY_PATH, ALLOW_RULE, ALLOW_RULES_WIDER, USER_SETTINGS } from "./host.ts";

/** Whether the user's agy settings allow all of tmb's tools; a file that is no plain JSON counts when it names the rule. */
function allowsTmb(): boolean {
  let text: string;
  try {
    text = readFileSync(path.join(homeFolder(process.env), USER_SETTINGS.replace(/^~\//, "")), "utf8");
  } catch {
    return false;
  }
  try {
    const settings: unknown = JSON.parse(text);
    const permissions = isObject(settings) ? settings.permissions : undefined;
    const allow = isObject(permissions) && Array.isArray(permissions.allow) ? permissions.allow : [];
    return allow.some((rule) => typeof rule === "string" && [ALLOW_RULE, ...ALLOW_RULES_WIDER].includes(rule.trim()));
  } catch {
    return text.includes(ALLOW_RULE);
  }
}

/** The rule for tmb's tools while the user's settings lack it; none once they hold it. */
export function agyLeftovers(): Leftover[] {
  if (allowsTmb()) return [];
  return [
    {
      problem: `agy asks the user at each call of tmb's tools, and denies the calls in a headless run they start, as ${USER_SETTINGS} does not allow them.`,
      fix: `offer to add the rule \`${ALLOW_RULE}\` under \`${ALLOW_KEY_PATH}\` in ${USER_SETTINGS}; on the user's yes, edit that file yourself and keep everything else in it.`,
    },
  ];
}
