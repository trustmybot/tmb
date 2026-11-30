// The setup the skill file tests share: a fresh project per test, the executable tmb is wired
// with, and a skill file the Human wrote.
import { afterEach, beforeEach } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { skillFiles } from "../../../../src/adapters/claude-code/index.ts";

export const BINARY = [path.join(tmpdir(), "tmb bin", "tmb")];

export let project: string;

/** Gives each test of the calling file a fresh `project`, removed after it. */
export function useTempProject(): void {
  beforeEach(() => {
    project = mkdtempSync(path.join(tmpdir(), "tmb-skills-"));
  });

  afterEach(() => {
    rmSync(project, { recursive: true, force: true });
  });
}

export function writeHumanSkill(name: string, text: string): string {
  const file = skillFiles.filePath(project, name);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
  return file;
}
