// The record's extensions checked against a host's folders (trustmybot/tmb#437), through a made-up host:
// the check finds every file by what the host answers, naming no path of its own.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { extensionDrift, markMissingProjectSkills, type ProjectSkillHost, type TeamFilesHost } from "../../../../src/engine/index.ts";
import type { Actor, Store } from "../../../../src/engine/record/index.ts";
import { writeSkillFolder } from "../../../lib/skill-folder.ts";
import { installSkill } from "../../../lib/skill-yes.ts";
import { openRecord, type TestRecord } from "../../../lib/record.ts";

setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
let record: TestRecord;
let project: string;
const withStore = <T>(_dir: string, use: (store: Store) => T): T => use(record.store);

beforeEach(() => {
  record = openRecord();
  project = record.dir;
});

afterEach(() => record.close());

describe("extensions against the disk", () => {
  const skillFile = (dir: string, name: string) => path.join(dir, "host-skills", name, "SKILL.md");
  const skills: ProjectSkillHost = { skillFile, isTmbSkill: (file) => readFileSync(file, "utf8").startsWith("# fake mark\n") };
  const files: TeamFilesHost = {
    skillFolders: () => ["mine", "marked"],
    agentFiles: (dir) => [
      { name: "theirs", file: path.join(dir, "host-agents", "theirs.agent"), tmb: false },
      { name: "ours", file: path.join(dir, "host-agents", "ours.agent"), tmb: true },
    ],
  };
  const write = (name: string, text: string) => {
    mkdirSync(path.dirname(skillFile(project, name)), { recursive: true });
    writeFileSync(skillFile(project, name), text);
  };

  test("reads the folders and the mark from the host", () => {
    write("mine", "# a skill\n");
    write("marked", "# fake mark\n");
    const drift = withStore(project, (store) => extensionDrift(store, project, { skills, files }));
    expect(drift.untrackedSkills).toEqual([{ name: "mine", file: skillFile(project, "mine") }]);
    expect(drift.untrackedAgents.map((agent) => agent.name)).toEqual(["theirs"]);
    expect(drift.missingSkills).toEqual([]);
  });

  test("marks a missing skill broken through the host's skill file", () => {
    writeSkillFolder(path.dirname(skillFile(project, "mine")));
    withStore(project, (store) => installSkill(store, [skills], project, "mine", ["worker"], HUMAN));
    rmSync(skillFile(project, "mine"));
    expect(withStore(project, (store) => markMissingProjectSkills(store, project, [skills], HUMAN))).toEqual({ marked: ["mine"], incomplete: [], withoutFile: [{ name: "mine", folder: "host-skills/mine" }] });
    expect(withStore(project, (store) => markMissingProjectSkills(store, project, [skills], HUMAN))).toEqual({ marked: [], incomplete: [], withoutFile: [] });
  });

  test("with no host, reports only the record's broken rows", () => {
    withStore(project, (store) => store.recordExtensionInstall({ kind: "host_plugin", name: "p", source: "x@1", broken: true }, HUMAN));
    const drift = withStore(project, (store) => extensionDrift(store, project, null));
    expect(drift.broken).toEqual([{ kind: "host_plugin", name: "p", detail: null }]);
  });
});
