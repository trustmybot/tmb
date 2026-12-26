// The keys of the config file that tmb no longer takes: a retired key is warned about with the
// key that replaced it, and `tmb doctor --fix` removes it; a key tmb does not know at all is
// reported apart and never removed (CONFIG.md, "Retired keys"). A comment that holds an API key is named by its line.
import path from "node:path";
import { configFilePath, configFileText, isKnownKey, keyCommentLines, PROJECT_DIR_NAME, removeRetiredKey, restoreConfigFile, RETIRED_KEYS, withoutKeys } from "../../../engine/index.ts";
import { finding } from "./record-check.ts";
import type { Finding } from "./types.ts";

const CHECK = "config keys";

/** The findings on the top-level keys and the comments of the project's config file; none when there is no file or it does not parse, which the record check reports. */
export function retiredKeysCheck(projectDir: string): Finding[] {
  const folder = path.join(projectDir, PROJECT_DIR_NAME);
  const text = configFileText(folder);
  if (text === null) return [];
  let keys: string[];
  try {
    keys = Object.keys(Bun.TOML.parse(text) as Record<string, unknown>);
  } catch {
    return [];
  }
  const file = configFilePath(folder);
  const findings: Finding[] = [];
  for (const retired of RETIRED_KEYS.filter((candidate) => keys.includes(candidate.key))) {
    const replacement = retired.replacement === null ? "nothing replaces it" : `replaced by ${retired.replacement}`;
    findings.push(
      finding(CHECK, {
        status: "warn",
        summary: `${file} still sets the retired key ${retired.key}: ${replacement}; ${retired.why}`,
        fix: {
          say: `\`tmb doctor --fix\` removes ${retired.key} from the file${retired.replacement === null ? "" : ` and keeps its value in ${retired.replacement}`}, or delete the line by hand`,
          ask: `Remove the retired key ${retired.key} from ${file}${retired.replacement === null ? "" : `, keeping its value in ${retired.replacement}`}?`,
          ...(retired.replacement === null ? {} : { confirm: false }),
          about: retired.key,
          label: `Retired key ${retired.key}`,
          detail: `Remove the retired key ${retired.key} from the config file${retired.replacement === null ? "; nothing replaces it" : ` and keep its value in ${retired.replacement}`}`,
          where: file,
          touches: [file, retired.key],
          apply: () => {
            const current = configFileText(folder);
            if (current === null) return { kept: `${file} is gone: nothing to remove.` };
            restoreConfigFile(folder, removeRetiredKey(current, retired.key));
            return `Removed ${retired.key} from ${file}.`;
          },
        },
      }),
    );
  }
  const unknown = keys.filter((key) => !isKnownKey(key));
  if (unknown.length > 0) {
    findings.push(finding(CHECK, { status: "warn", summary: `${file} sets ${unknown.length === 1 ? "a key" : "keys"} tmb does not know: ${unknown.map(withoutKeys).join(", ")}`, fix: { say: "check the spelling against the keys the config file writes, or delete the line by hand: tmb never removes a key it does not know" } }));
  }
  for (const line of keyCommentLines(text)) {
    findings.push(finding(CHECK, { status: "warn", summary: `${file}:${line}: a comment has the shape of an API key or a private key`, fix: { say: "take it out of the file by hand, then revoke it with its vendor, as it stood in a plain file" } }));
  }
  if (findings.length === 0) findings.push(finding(CHECK, { status: "ok", summary: "the config file holds no retired or unknown key" }));
  return findings;
}
