// The keys of the config file that tmb no longer takes: one warning names every retired key, and
// `tmb doctor --fix` removes them; a key tmb does not know at all is
// reported apart and never removed (CONFIG.md, "Retired keys"). A comment that holds an API key is named by its line.
import path from "node:path";
import { configFilePath, configFileText, type CreatedRoles, createdRoles, isKnownKey, keyCommentLines, openProjectStore, PROJECT_DIR_NAME, restoreConfigFile, type RetiredSetting, retiredSettings, withoutRetiredSettings } from "../../../engine/index.ts";
import { finding, oneLine } from "./record-check.ts";
import type { Finding } from "./types.ts";

const CHECK = "config keys";

/** The roles the project created; none without a record, and null when the record cannot be read. */
function rolesOf(projectDir: string): CreatedRoles {
  const opened = openProjectStore(projectDir, { create: false });
  if (!opened.ok) return opened.error.failure === "missing" ? new Set() : null;
  try {
    return createdRoles(opened.store);
  } finally {
    opened.store.close();
  }
}

/** The settings of the config file's `text` that need a look: the retired ones, and the names of those tmb does not know, each on one line with no API key in it. Throws when the text does not parse. */
function oldKeys(text: string, created: CreatedRoles): { retired: RetiredSetting[]; unknown: string[] } {
  const keys = Object.keys(Bun.TOML.parse(text) as Record<string, unknown>);
  return { retired: retiredSettings(text, created), unknown: keys.filter((key) => !isKnownKey(key)).map(oneLine) };
}

/**
 * What the planner's session start says of the retired and the unknown keys, from the file as it is
 * now: each by its path, never its value, with the command that fixes it. Null when there is none or the file cannot be read.
 */
export function configKeysLine(projectDir: string, program: string, created: CreatedRoles): string | null {
  const folder = path.join(projectDir, PROJECT_DIR_NAME);
  try {
    const { retired, unknown } = oldKeys(configFileText(folder) ?? "", created);
    const said = [
      ...(retired.length === 0 ? [] : [`sets ${retired.map(({ name }) => name).join(", ")}, which tmb no longer uses (\`${program} doctor --fix\`)`]),
      ...(unknown.length === 0 ? [] : [`sets ${unknown.join(", ")}, which tmb does not know (\`${program} doctor\`)`]),
    ];
    return said.length === 0 ? null : `${path.relative(projectDir, configFilePath(folder))} ${said.join(" and ")}`;
  } catch {
    return null;
  }
}

/** The warning on the retired keys `found` in the config file, with the fix that removes them all. */
function retiredFinding(projectDir: string, program: string, file: string, found: readonly RetiredSetting[]): Finding {
  const names = found.map(({ name }) => name);
  const kept = found.flatMap(({ name, retired }) => (retired.replacement === null ? [] : [`${found.length === 1 ? "its value" : `the value of ${name}`} in ${retired.replacement}`]));
  const what = `the retired ${found.length === 1 ? "key" : "keys"} ${names.join(", ")}`;
  const keeping = kept.length === 0 ? "" : ` and keep ${kept.join(", ")}`;
  return finding(CHECK, {
    status: "warn",
    saidAtStart: true,
    summary: `${file} still sets ${what}`,
    details: [...new Set(found.map(({ retired }) => retired))].map(({ key, replacement, why }) => `${key}: ${replacement === null ? "nothing replaces it" : `replaced by ${replacement}`}; ${why}`),
    fix: {
      say: `\`${program} doctor --fix\` removes what tmb no longer uses, and keeps the value of a replaced key under its new name`,
      confirm: false,
      about: "retired",
      label: "Retired keys",
      detail: `Remove ${what} from the config file${keeping}`,
      where: file,
      touches: [file, ...names],
      apply: () => {
        const folder = path.dirname(file);
        const current = configFileText(folder);
        if (current === null) return { kept: `${file} is gone: nothing to remove.` };
        restoreConfigFile(folder, withoutRetiredSettings(current, rolesOf(projectDir)));
        return `Removed ${names.join(", ")} from ${file}.`;
      },
    },
  });
}

/** The findings on the keys and the comments of the project's config file; none when there is no file or it does not parse, which the record check reports. */
export function retiredKeysCheck(projectDir: string, program: string): Finding[] {
  const folder = path.join(projectDir, PROJECT_DIR_NAME);
  const text = configFileText(folder);
  if (text === null) return [];
  let found: ReturnType<typeof oldKeys>;
  try {
    found = oldKeys(text, rolesOf(projectDir));
  } catch {
    return [];
  }
  const file = configFilePath(folder);
  const { retired, unknown } = found;
  const findings: Finding[] = retired.length === 0 ? [] : [retiredFinding(projectDir, program, file, retired)];
  if (unknown.length > 0) {
    findings.push(finding(CHECK, { status: "warn", saidAtStart: true, summary: `${file} sets ${unknown.length === 1 ? "a key" : "keys"} tmb does not know: ${unknown.join(", ")}`, fix: { say: "check the spelling against the keys the config file writes, or delete the line by hand: tmb never removes a key it does not know" } }));
  }
  for (const line of keyCommentLines(text)) {
    findings.push(finding(CHECK, { status: "warn", summary: `${file}:${line}: a comment has the shape of an API key or a private key`, fix: { say: "take it out of the file by hand, then revoke it with its vendor, as it stood in a plain file" } }));
  }
  if (findings.length === 0) findings.push(finding(CHECK, { status: "ok", summary: "the config file holds no retired or unknown key" }));
  return findings;
}
