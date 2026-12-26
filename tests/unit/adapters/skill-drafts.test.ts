// A skill's draft in `.tmb/skills/<name>` (trustmybot/tmb#112): no host reads it and git does not show it.
import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { keepHostOutOfGit } from "../../../src/adapters/common/git.ts";
import { HOST_ADAPTERS } from "../../../src/adapters/index.ts";
import { git, statusLines } from "../../lib/git.ts";
import { writeSkillFolder } from "../../lib/skill-folder.ts";

setDefaultTimeout(30_000);

test("no host reads a draft, and git does not show it once a host is set up", () => {
  const project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-skill-drafts-")));
  try {
    git(project, "init", "-q");
    writeSkillFolder(path.join(project, ".tmb", "skills", "tidy-css"));
    expect(statusLines(project)).not.toEqual([]);
    for (const adapter of HOST_ADAPTERS) {
      const file = adapter.projectSkills?.skillFile(project, "tidy-css");
      if (file !== undefined) expect(path.relative(project, file).split(path.sep)[0]).not.toBe(".tmb");
      expect(adapter.teamFiles?.skillFolders(project) ?? []).not.toContain("tidy-css");
    }
    keepHostOutOfGit(project, "a host", { machine: [], files: [] });
    expect(statusLines(project)).toEqual([]);
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
});
