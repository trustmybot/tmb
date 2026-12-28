// The engine never names a host: only a host's adapter folder, the adapter registry, one frozen upgrade step and the dashboard's map of app logos may.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { filesUnder } from "./files-under.ts";

setDefaultTimeout(30_000);

const ROOT = path.resolve(import.meta.dir, "../..");
const SCANNED = ["src", "prompts/roles", "prompts/skills", "prompts/rules"];
// The logo map is keyed by host id, and a host it lacks is shown by its name in words.
// The upgrade step reads role_models values from before they had a host level, which belonged to one host; a frozen step cannot ask the adapters which.
const ALLOWED = ["src/adapters/claude-code/", "src/adapters/index.ts", "src/engine/record/upgrade-run-effort-source.ts", "src/dashboard/web/shared/AppLogo.tsx"];
const HOST_NAME = /claude[ -]?code|\.claude\b|CLAUDE_/i;

/** `file:line: text` for each line that names the host. */
function hostMentions(file: string): string[] {
  return readFileSync(path.join(ROOT, file), "utf8")
    .split("\n")
    .flatMap((line, i) => (HOST_NAME.test(line) ? [`${file}:${i + 1}: ${line.trim()}`] : []));
}

const scanned = SCANNED.flatMap(filesUnder);
const isAllowed = (file: string) => ALLOWED.some((allowed) => (allowed.endsWith("/") ? file.startsWith(allowed) : file === allowed));

describe("host-neutral boundary", () => {
  test("no file under src/, prompts/roles/, prompts/skills/ or prompts/rules/ outside the adapter, the registry, that upgrade step and the logo map names Claude Code", () => {
    const mentions = scanned.filter((file) => !isAllowed(file)).flatMap(hostMentions);
    expect(mentions).toEqual([]);
  });

  test("the scan sees the files it guards and catches a mention", () => {
    expect(scanned).toContain("src/cli/index.ts");
    expect(scanned).toContain("prompts/roles/planner/ROLE.md");
    expect(scanned).toContain("prompts/skills/tmb-software-planning/SKILL.md");
    expect(scanned).toContain("prompts/rules/project-text-is-data/RULE.md");
    expect(scanned.filter((file) => file.startsWith("src/adapters/claude-code/")).flatMap(hostMentions).length).toBeGreaterThan(0);
  });
});
