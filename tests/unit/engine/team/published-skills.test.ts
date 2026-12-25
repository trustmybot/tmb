setDefaultTimeout(30_000);

// trustmybot/tmb#112, docs/flows/4_EXTENDING.md "A published skill from git": the Human vets a skill
// published in a git repository, installs it from a draft pinned to a commit, and removes it. Every source here is
// a local git repository in a temporary folder, reached by a file:// url: no test uses the network.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { openProjectStore, runningName, type Store, subagentRolesOf, writeSetting } from "../../../../src/engine/index.ts";
import {
  draftPublishedSkill,
  extensionDrift,
  installSkill,
  listProjectSkills,
  markMissingProjectSkills,
  type ProjectSkillHost,
  projectSkillsOf,
  type PublishedSkillSource,
  removeSkill,
  type TeamFilesHost,
  vetPublishedSkill,
} from "../../../../src/engine/team/index.ts";
import { openCopiedProjectStore, usingStore } from "../../../lib/record.ts";
import { git } from "../../../lib/git.ts";
import { addTestCase } from "../../../lib/skill-folder.ts";

const HUMAN = { kind: "human" } as const;

let root: string;
let repo: string;
let url: string;
let project: string;
/** The commit tagged v1, and the newer HEAD after it. */
let tagged: string;
let head: string;
const savedTmp = process.env.TMPDIR;

/** A host whose project skills sit in `host-skills/<name>/SKILL.md`, and whose mark is the line `# fake mark`. */
const host: ProjectSkillHost = {
  skillFile: (projectDir, name) => path.join(projectDir, "host-skills", name, "SKILL.md"),
  isTmbSkill: (file) => readFileSync(file, "utf8").includes("# fake mark"),
};

const files: TeamFilesHost = {
  skillFolders: (projectDir) => {
    const dir = path.join(projectDir, "host-skills");
    return existsSync(dir) ? readdirSync(dir) : [];
  },
  agentFiles: () => [],
};

function write(dir: string, file: string, text: string): void {
  mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  writeFileSync(path.join(dir, file), text);
}

const PDF_SKILL = "---\nname: pdf-forms\ndescription: Fills PDF forms.\nallowed-tools: Read Bash\n---\n\nFill the form.\n";

beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-published-test-")));
  process.env.TMPDIR = root;
  repo = path.join(root, "source");
  url = `file://${repo}`;
  mkdirSync(repo);
  git(repo, "init", "-q");
  write(repo, "skills/pdf-forms/SKILL.md", PDF_SKILL);
  write(repo, "skills/pdf-forms/scripts/fill.py", "print('fill')\n");
  write(repo, "skills/no-skill/README.md", "Nothing here.\n");
  write(repo, "skills/bad-name/SKILL.md", "---\nname: Bad_Name\ndescription: Bad.\n---\n");
  write(repo, "skills/marked/SKILL.md", "---\n# fake mark\nname: marked\ndescription: Ours.\n---\n");
  write(repo, "SKILL.md", "---\nname: root-skill\ndescription: At the root.\n---\n");
  addTestCase(repo);
  addTestCase(path.join(repo, "skills", "pdf-forms"));
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "first");
  git(repo, "tag", "v1");
  tagged = git(repo, "rev-parse", "HEAD");
  write(repo, "skills/pdf-forms/SKILL.md", `${PDF_SKILL}\nNewer.\n`);
  git(repo, "commit", "-qam", "second");
  head = git(repo, "rev-parse", "HEAD");

  project = path.join(root, "project");
  mkdirSync(project);
  git(project, "init", "-q");
  const opened = openCopiedProjectStore(project);
  if (!opened.ok) throw opened.error;
  writeSetting(opened.store, HUMAN, "host_roles", { ["fake-host"]: "planner" });
  opened.store.createRole(HUMAN, { name: "designer", purpose: "Designs pages", prompt: "You design pages." });
  opened.store.close();
});

afterEach(() => {
  if (savedTmp === undefined) delete process.env.TMPDIR;
  else process.env.TMPDIR = savedTmp;
  rmSync(root, { recursive: true, force: true });
});

function withStore<T>(read: (store: Store) => T): T {
  return usingStore(openProjectStore(project, { create: false }), read);
}

const skillRows = () => withStore((store) => store.listExtensions({ kind: "skill" }));
const excludeFile = () => path.join(project, ".git", "info", "exclude");
const excludeLines = () => (existsSync(excludeFile()) ? readFileSync(excludeFile(), "utf8").split("\n") : []);
const skillFolder = (name: string) => path.join(project, "host-skills", name);
/** The temporary folders a fetch leaves behind, in this test's own temporary folder; there must be none. */
const leftovers = () => readdirSync(tmpdir()).filter((entry) => entry.startsWith("tmb-published-skill-"));

/** Makes a draft of the skill at `from` and installs it as `name`; a refused install discards the draft. */
function draftAndInstall(store: Store, dir: string, name: string, roles: string[], from: PublishedSkillSource) {
  draftPublishedSkill([host], dir, from);
  try {
    return installSkill(store, [host], dir, name, roles, HUMAN).skill;
  } finally {
    rmSync(path.join(dir, ".tmb", "skills"), { recursive: true, force: true });
  }
}

/** Installs `name` from the source at `commit`, from `folder`; null for the repository's root. */
const install = (name: string, roles: string[], commit: string, folder: string | null = "skills/pdf-forms") =>
  withStore((store) => draftAndInstall(store, project, name, roles, { url, commit, ...(folder === null ? {} : { path: folder }) }));

/** The hash the record keeps: over the files sorted by path, each path, a NUL, its bytes, a NUL. */
function expectedHash(dir: string, paths: string[]): string {
  const hash = createHash("sha256");
  for (const file of [...paths].sort()) {
    hash.update(`${file}\0`);
    hash.update(readFileSync(path.join(dir, file)));
    hash.update("\0");
  }
  return hash.digest("hex");
}

describe("vetPublishedSkill", () => {
  test("reports tier unlisted, the resolved commit, each file with its size, allowed-tools and the pinned draft command", () => {
    const before = leftovers().length;
    const vet = vetPublishedSkill([host], url, "skills/pdf-forms");
    expect(vet.tier).toBe("unlisted");
    expect(vet.name).toBe("pdf-forms");
    expect(vet.commit).toBe(head);
    expect(vet.path).toBe("skills/pdf-forms");
    expect(vet.files).toEqual([
      { path: "SKILL.md", size: Buffer.byteLength(`${PDF_SKILL}\nNewer.\n`) },
      { path: "evals/first/case.yaml", size: 12 },
      { path: "evals/first/prompt.md", size: 7 },
      { path: "scripts/fill.py", size: Buffer.byteLength("print('fill')\n") },
    ]);
    expect(vet.allowedTools).toBe("Read Bash");
    expect(vet.draft).toBe(`${runningName()} skill draft --from ${url} --path skills/pdf-forms --commit ${head}`);
    expect(leftovers().length).toBe(before);
    expect(skillRows()).toEqual([]);
  });

  test("resolves a tag, a commit and a path written with slashes around it", () => {
    expect(vetPublishedSkill([host], url, "skills/pdf-forms", "v1").commit).toBe(tagged);
    expect(vetPublishedSkill([host], url, "./skills/pdf-forms/", tagged).commit).toBe(tagged);
  });

  test("the repository's root is the folder when no path is given; no allowed-tools is none", () => {
    const vet = vetPublishedSkill([host], url);
    expect(vet.name).toBe("root-skill");
    expect(vet.path).toBe("");
    expect(vet.allowedTools).toBeNull();
    expect(vet.files.map((file) => file.path)).toContain("skills/pdf-forms/SKILL.md");
    expect(vet.files.some((file) => file.path.startsWith(".git"))).toBe(false);
    expect(vet.draft).not.toContain("--path");
  });

  test("refuses a folder with no SKILL.md, a bad name, tmb's mark, a missing folder, a bad ref and a failed fetch, recording nothing", () => {
    const before = leftovers().length;
    expect(() => vetPublishedSkill([host], url, "skills/no-skill")).toThrow("holds no SKILL.md");
    expect(() => vetPublishedSkill([host], url, "skills/bad-name")).toThrow("lowercase letters, digits and single hyphens");
    expect(() => vetPublishedSkill([host], url, "skills/marked")).toThrow("carries tmb's mark");
    expect(() => vetPublishedSkill([host], url, "skills/absent")).toThrow("has no folder skills/absent");
    expect(() => vetPublishedSkill([host], url, "../outside")).toThrow("a folder inside the repository");
    expect(() => vetPublishedSkill([host], url, "skills/pdf-forms", "no-such-ref")).toThrow("fetching no-such-ref");
    expect(() => vetPublishedSkill([host], `file://${root}/missing`, "skills/pdf-forms")).toThrow("fetching HEAD");
    expect(leftovers().length).toBe(before);
    expect(skillRows()).toEqual([]);
  });
});

describe("a published skill at an address with credentials", () => {
  const SECRET = "made-up-secret";
  const ADDRESS = `https://ana:${SECRET}@example.com/o/r.git`;
  const from = { url: ADDRESS, path: "skills/pdf-forms" };

  // git reads the local repository in the address's place, so nothing goes to the network.
  beforeEach(() => {
    Object.assign(process.env, { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: `url.${url}.insteadOf`, GIT_CONFIG_VALUE_0: ADDRESS });
  });
  afterEach(() => {
    for (const name of ["GIT_CONFIG_COUNT", "GIT_CONFIG_KEY_0", "GIT_CONFIG_VALUE_0"]) delete process.env[name];
  });

  test("is vetted and installed, and neither the answers nor the record hold them", () => {
    const vet = vetPublishedSkill([host], ADDRESS, from.path);
    expect(vet.url).toBe("https://example.com/o/r.git");
    expect(vet.draft).toContain("--from https://example.com/o/r.git ");
    const installed = withStore((store) => draftAndInstall(store, project, "pdf-forms", ["worker"], { ...from, commit: tagged }));
    expect(installed.source).toBe(`https://example.com/o/r.git#skills/pdf-forms@${tagged}`);
    const events = withStore((store) => JSON.stringify(store["log"].db.query("SELECT * FROM events").all()));
    expect(JSON.stringify([vet, installed, skillRows()]) + events).not.toContain(SECRET);
  });

  const CLEAN = "https://example.com/o/r.git";
  const PLACED = "---\nname: pdf-forms\ndescription: Placed by an older tmb.\n---\n";

  /** Records the skill as an older tmb did, under the address as it was typed, with its one copy on disk. */
  const recordOld = (state: "installed" | "broken") => {
    write(project, "host-skills/pdf-forms/SKILL.md", PLACED);
    const sha256 = expectedHash(skillFolder("pdf-forms"), ["SKILL.md"]);
    return withStore((store) => store.recordExtensionInstall({ kind: "skill", name: "pdf-forms", source: `${ADDRESS}#${from.path}@${tagged}`, attachments: [{ roles: ["worker"], commit: tagged, sha256 }], broken: state === "broken" }, HUMAN));
  };
  /** The draft a fetch from `address` at `commit` leaves, written here so that nothing is fetched. */
  const draftOf = (address: string, commit: string) => {
    write(project, ".tmb/skills/pdf-forms/SKILL.md", PDF_SKILL);
    write(project, ".tmb/skills/pdf-forms.origin.json", JSON.stringify({ url: address, path: from.path, commit }));
  };
  const installByName = () => withStore((store) => installSkill(store, [host], project, "pdf-forms", ["designer"], HUMAN).skill);

  test("recorded by an older tmb with them takes new roles by its name alone, with no address", () => {
    recordOld("installed");
    expect(installByName()).toMatchObject({ state: "installed", roles: ["designer"], source: `${CLEAN}#${from.path}@${tagged}` });
    expect(readFileSync(path.join(skillFolder("pdf-forms"), "SKILL.md"), "utf8")).toBe(PLACED);
    expect(skillRows()).toMatchObject([{ attachments: [{ commit: tagged }] }]);
  });

  test.each(["installed", "broken"] as const)("recorded %s by an older tmb with them is installed from a draft in its own row", (state) => {
    recordOld(state);
    draftOf(CLEAN, tagged);
    expect(installByName()).toMatchObject({ state: "installed", roles: ["designer"] });
    expect(readFileSync(path.join(skillFolder("pdf-forms"), "SKILL.md"), "utf8")).toBe(PDF_SKILL);
    expect(skillRows()).toHaveLength(1);
  });

  test("recorded with them still holds the name against another source, and the refusal leaves them out", () => {
    recordOld("installed");
    draftOf("https://other.example/o/r.git", tagged);
    let message = "";
    try {
      installByName();
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain(`is held already by the published skill from ${CLEAN}#`);
    expect(message).not.toContain(SECRET);
  });

  test("is refused without them when the fetch fails", () => {
    expect(() => vetPublishedSkill([host], ADDRESS, from.path, "no-such-ref")).toThrow("fetching no-such-ref from https://example.com/o/r.git failed");
  });
});

describe("a published skill installed from its draft", () => {
  test("copies the folder, keeps it out of git once, and records one row with its source, roles, commit and hash", () => {
    const skill = install("pdf-forms", ["worker", "designer"], tagged);
    expect(skill).toMatchObject({ name: "pdf-forms", state: "installed", roles: ["worker", "designer"], source: `${url}#skills/pdf-forms@${tagged}` });
    expect(readFileSync(path.join(skillFolder("pdf-forms"), "SKILL.md"), "utf8")).toBe(PDF_SKILL);
    expect(readFileSync(path.join(skillFolder("pdf-forms"), "scripts", "fill.py"), "utf8")).toBe("print('fill')\n");
    expect(excludeLines().filter((line) => line === "/host-skills/pdf-forms/")).toHaveLength(1);
    expect(git(project, "status", "--porcelain", "--untracked-files=all")).not.toContain("host-skills");

    const rows = skillRows();
    expect(rows).toHaveLength(1);
    const sha256 = expectedHash(skillFolder("pdf-forms"), ["SKILL.md", "evals/first/case.yaml", "evals/first/prompt.md", "scripts/fill.py"]);
    expect(rows[0]).toMatchObject({ kind: "skill", name: "pdf-forms", source: `${url}#skills/pdf-forms@${tagged}`, state: "installed", attachments: [{ roles: ["worker", "designer"], commit: tagged, sha256, copies: ["host-skills/pdf-forms"] }] });
  });

  test("a skill at the repository's root is recorded with an empty path", () => {
    install("root-skill", ["worker"], head, null);
    expect(skillRows()[0]!.source).toBe(`${url}#@${head}`);
  });

  test("its roles are replaced by its name alone, fetching nothing", () => {
    install("pdf-forms", ["worker"], tagged);
    const [first] = skillRows();
    rmSync(repo, { recursive: true, force: true });
    const again = withStore((store) => installSkill(store, [host], project, "pdf-forms", ["reviewer", "designer", "reviewer"], HUMAN).skill);
    expect(again.roles).toEqual(["reviewer", "designer"]);
    const rows = skillRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.attachments).toEqual([{ ...(first!.attachments[0] as object), roles: ["reviewer", "designer"] }]);
    expect(excludeLines().filter((line) => line === "/host-skills/pdf-forms/")).toHaveLength(1);
  });

  test("records the hash of the files as fitted, under the published source", () => {
    withStore((store) => {
      draftPublishedSkill([host], project, { url, path: "skills/pdf-forms", commit: tagged });
      write(project, ".tmb/skills/pdf-forms/SKILL.md", `${PDF_SKILL}\nFitted.\n`);
      installSkill(store, [host], project, "pdf-forms", ["worker"], HUMAN);
    });
    expect(readFileSync(path.join(skillFolder("pdf-forms"), "SKILL.md"), "utf8")).toContain("Fitted.");
    const sha256 = expectedHash(skillFolder("pdf-forms"), ["SKILL.md", "evals/first/case.yaml", "evals/first/prompt.md", "scripts/fill.py"]);
    expect(skillRows()).toMatchObject([{ source: `${url}#skills/pdf-forms@${tagged}`, attachments: [{ sha256 }] }]);
    expect(existsSync(path.join(project, ".tmb", "skills", "pdf-forms.origin.json"))).toBe(false);
  });

  test("is refused when a project skill holds the name, and a project skill when a published one does", () => {
    write(project, "host-skills/pdf-forms/SKILL.md", "---\nname: pdf-forms\ndescription: Mine.\n---\n");
    addTestCase(skillFolder("pdf-forms"));
    withStore((store) => installSkill(store, [host], project, "pdf-forms", ["worker"], HUMAN));
    expect(() => install("pdf-forms", ["worker"], tagged)).toThrow("pdf-forms is held already by a project skill");
    expect(skillRows()).toHaveLength(1);
    expect(readFileSync(path.join(skillFolder("pdf-forms"), "SKILL.md"), "utf8")).toContain("Mine.");

    install("root-skill", ["worker"], head, null);
    write(project, ".tmb/skills/root-skill/SKILL.md", "---\nname: root-skill\ndescription: Mine.\n---\n");
    expect(() => withStore((store) => installSkill(store, [host], project, "root-skill", ["worker"], HUMAN))).toThrow(`held already by the published skill from ${url}#@${head}`);
  });

  test("a draft of another folder is refused when the name is held; one of another commit takes the skill's place", () => {
    install("pdf-forms", ["worker"], tagged);
    write(repo, "copy/pdf-forms/SKILL.md", PDF_SKILL);
    git(repo, "add", "-A");
    git(repo, "commit", "-qm", "third");
    expect(() => install("pdf-forms", ["worker"], git(repo, "rev-parse", "HEAD"), "copy/pdf-forms")).toThrow(`held already by the published skill from ${url}#skills/pdf-forms@${tagged}`);
    expect(skillRows()).toHaveLength(1);

    expect(install("pdf-forms", ["designer"], head)).toMatchObject({ state: "installed", roles: ["designer"], source: `${url}#skills/pdf-forms@${head}` });
    expect(readFileSync(path.join(skillFolder("pdf-forms"), "SKILL.md"), "utf8")).toContain("Newer.");
    expect(skillRows().map(({ state }) => state)).toEqual(["removed", "installed"]);
    expect(withStore(listProjectSkills)).toHaveLength(1);
    expect(excludeLines().filter((line) => line === "/host-skills/pdf-forms/")).toHaveLength(1);
  });

  test("a bad commit, a failed fetch, a name that differs and a short sha record nothing and leave no folder", () => {
    const before = leftovers().length;
    expect(() => install("pdf-forms", ["worker"], "0".repeat(40))).toThrow("not our ref");
    expect(() => withStore((store) => draftAndInstall(store, project, "pdf-forms", ["worker"], { url: `file://${root}/missing`, path: "skills/pdf-forms", commit: tagged }))).toThrow("fetching");
    expect(() => install("other-name", ["worker"], tagged)).toThrow("no draft of other-name");
    expect(() => install("pdf-forms", ["worker"], tagged.slice(0, 7))).toThrow("the full commit sha");
    expect(() => install("pdf-forms", ["worker"], tagged, "skills/marked")).toThrow();
    expect(skillRows()).toEqual([]);
    expect(existsSync(path.join(project, "host-skills"))).toBe(false);
    expect(excludeLines()).not.toContain("/host-skills/pdf-forms/");
    expect(leftovers().length).toBe(before);
  });

  test("does not overwrite a folder the record holds no skill for", () => {
    write(project, "host-skills/pdf-forms/SKILL.md", "---\nname: pdf-forms\ndescription: Untracked.\n---\n");
    expect(() => install("pdf-forms", ["worker"], tagged)).toThrow("is there already");
    expect(readFileSync(path.join(skillFolder("pdf-forms"), "SKILL.md"), "utf8")).toContain("Untracked.");
    expect(skillRows()).toEqual([]);
  });
});

describe("removeSkill", () => {
  test("deletes a published skill's folder and its exclude line, keeps the other lines, and marks the row removed", () => {
    write(project, ".git/info/exclude", "# mine\n/keep/\n");
    install("pdf-forms", ["worker"], tagged);
    expect(excludeLines()).toContain("/host-skills/pdf-forms/");
    const removal = withStore((store) => removeSkill(store, [host], project, "pdf-forms", HUMAN));
    expect(removal).toEqual({ removed: true, folders: ["host-skills/pdf-forms"], kept: [] });
    expect(existsSync(skillFolder("pdf-forms"))).toBe(false);
    expect(readFileSync(excludeFile(), "utf8")).toBe("# mine\n/keep/\n");
    expect(skillRows()[0]!.state).toBe("removed");
    expect(withStore(listProjectSkills)).toEqual([]);
  });

  test("still removes a project skill, and refuses a name no skill in force holds", () => {
    write(project, "host-skills/tidy/SKILL.md", "---\nname: tidy\ndescription: Mine.\n---\n");
    addTestCase(skillFolder("tidy"));
    withStore((store) => installSkill(store, [host], project, "tidy", ["worker"], HUMAN));
    expect(withStore((store) => removeSkill(store, [host], project, "tidy", HUMAN)).removed).toBe(true);
    expect(() => withStore((store) => removeSkill(store, [host], project, "tidy", HUMAN))).toThrow("no project skill tidy is installed");
  });

  test("a removed published skill can be installed again at another commit", () => {
    install("pdf-forms", ["worker"], tagged);
    withStore((store) => removeSkill(store, [host], project, "pdf-forms", HUMAN));
    expect(install("pdf-forms", ["worker"], head).source).toBe(`${url}#skills/pdf-forms@${head}`);
  });
});

describe("a published skill is one of the role's skills, and the drift check holds it", () => {
  test("projectSkillsOf and the role's skills list it; a deleted role keeps its commit and hash", () => {
    install("pdf-forms", ["worker", "designer"], tagged);
    withStore((store) => {
      expect(projectSkillsOf(store, "worker")).toEqual(["pdf-forms"]);
      expect(subagentRolesOf(store, "host-a").find((role) => role.name === "worker")!.skills).toContain("pdf-forms");
      expect(listProjectSkills(store).map((skill) => skill.source)).toEqual([`${url}#skills/pdf-forms@${tagged}`]);
    });
  });

  test("its folder is held, not untracked; with its SKILL.md gone it is missing, and a session start marks it broken", () => {
    install("pdf-forms", ["worker"], tagged);
    const drift = () => withStore((store) => extensionDrift(store, project, { skills: host, files }));
    expect(drift().untrackedSkills).toEqual([]);
    expect(drift().missingSkills).toEqual([]);
    unlinkSync(path.join(skillFolder("pdf-forms"), "SKILL.md"));
    expect(drift().missingSkills).toEqual([{ name: "pdf-forms", file: path.join(skillFolder("pdf-forms"), "SKILL.md") }]);
    expect(withStore((store) => markMissingProjectSkills(store, project, [host], HUMAN))).toEqual({ marked: ["pdf-forms"], incomplete: [] });
    expect(skillRows()[0]!.state).toBe("broken");
  });
});

describe("a --path that is or goes through a link (Edge case 7)", () => {
  /** A second source whose folders reach outside it through committed links, and its HEAD. */
  function linkedSource(): { url: string; commit: string } {
    const outside = path.join(root, "outside");
    write(outside, "pdf-forms/SKILL.md", PDF_SKILL);
    write(outside, "pdf-forms/secret.txt", "not the repository's\n");
    const linked = path.join(root, "linked-source");
    mkdirSync(path.join(linked, "skills"), { recursive: true });
    git(linked, "init", "-q");
    symlinkSync(path.join(outside, "pdf-forms"), path.join(linked, "skills", "pdf-forms"));
    symlinkSync(outside, path.join(linked, "parent"));
    write(linked, "inner/SKILL.md", PDF_SKILL);
    symlinkSync(path.join(outside, "pdf-forms", "secret.txt"), path.join(linked, "inner", "secret.txt"));
    git(linked, "add", "-A");
    git(linked, "commit", "-qm", "links");
    return { url: `file://${linked}`, commit: git(linked, "rev-parse", "HEAD") };
  }

  const installFrom = (from: { url: string; commit: string }, folder: string) =>
    withStore((store) => draftAndInstall(store, project, "pdf-forms", ["worker"], { url: from.url, commit: from.commit, path: folder }));

  const nothingCopied = () => {
    expect(skillRows()).toEqual([]);
    expect(existsSync(skillFolder("pdf-forms"))).toBe(false);
    expect(excludeLines()).not.toContain("/host-skills/pdf-forms/");
  };

  test("a --path that is a link to an absolute folder outside the repository is refused by vet and install", () => {
    const from = linkedSource();
    expect(() => vetPublishedSkill([host], from.url, "skills/pdf-forms")).toThrow("skills/pdf-forms is a link");
    expect(() => installFrom(from, "skills/pdf-forms")).toThrow("skills/pdf-forms is a link");
    nothingCopied();
  });

  test("a --path through a linked parent folder is refused by vet and install", () => {
    const from = linkedSource();
    expect(() => vetPublishedSkill([host], from.url, "parent/pdf-forms")).toThrow("parent is a link");
    expect(() => installFrom(from, "parent/pdf-forms")).toThrow("parent is a link");
    nothingCopied();
  });

  test("a link inside the folder is refused by vet and install", () => {
    const from = linkedSource();
    expect(() => vetPublishedSkill([host], from.url, "inner")).toThrow("secret.txt is a link");
    expect(() => installFrom(from, "inner")).toThrow("secret.txt is a link");
    nothingCopied();
  });
});

describe("a project in a subfolder of its git repository (Keep out of git)", () => {
  test("the installed folder does not show in git status, and remove takes the same line out", () => {
    const top = path.join(root, "mono");
    const pkg = path.join(top, "pkg");
    mkdirSync(pkg, { recursive: true });
    git(top, "init", "-q");
    const opened = openCopiedProjectStore(pkg);
    if (!opened.ok) throw opened.error;
    opened.store.close();
    const inPkg = <T>(use: (store: Store) => T): T => {
      const again = openProjectStore(pkg, { create: false });
      if (!again.ok) throw again.error;
      try {
        return use(again.store);
      } finally {
        again.store.close();
      }
    };
    const exclude = path.join(top, ".git", "info", "exclude");
    const lines = () => (existsSync(exclude) ? readFileSync(exclude, "utf8").split("\n") : []);

    inPkg((store) => draftAndInstall(store, pkg, "pdf-forms", ["worker"], { url, path: "skills/pdf-forms", commit: tagged }));
    expect(existsSync(path.join(pkg, "host-skills", "pdf-forms", "SKILL.md"))).toBe(true);
    expect(lines()).toContain("/pkg/host-skills/pdf-forms/");
    expect(git(top, "status", "--porcelain", "--untracked-files=all")).not.toContain("host-skills");

    inPkg((store) => removeSkill(store, [host], pkg, "pdf-forms", HUMAN));
    expect(lines()).not.toContain("/pkg/host-skills/pdf-forms/");
    expect(existsSync(path.join(pkg, "host-skills", "pdf-forms"))).toBe(false);
  });
});

describe("a project whose folder path holds gitignore pattern characters (Keep out of git)", () => {
  test("the exclude line escapes them, git ignores the installed folder, and remove takes the same line out", () => {
    const top = path.join(root, "mono");
    const pkg = path.join(top, "pk[g]*?");
    mkdirSync(pkg, { recursive: true });
    git(top, "init", "-q");
    const opened = openCopiedProjectStore(pkg);
    if (!opened.ok) throw opened.error;
    opened.store.close();
    const inPkg = <T>(use: (store: Store) => T): T => {
      const again = openProjectStore(pkg, { create: false });
      if (!again.ok) throw again.error;
      try {
        return use(again.store);
      } finally {
        again.store.close();
      }
    };
    const exclude = path.join(top, ".git", "info", "exclude");
    const lines = () => (existsSync(exclude) ? readFileSync(exclude, "utf8").split("\n") : []);
    const escaped = "/pk\\[g]\\*\\?/host-skills/pdf-forms/";

    inPkg((store) => draftAndInstall(store, pkg, "pdf-forms", ["worker"], { url, path: "skills/pdf-forms", commit: tagged }));
    expect(lines()).toContain(escaped);
    expect(git(top, "check-ignore", "-v", "pk[g]*?/host-skills/pdf-forms/SKILL.md")).toContain(escaped);
    expect(git(top, "status", "--porcelain", "--untracked-files=all")).not.toContain("host-skills");

    inPkg((store) => removeSkill(store, [host], pkg, "pdf-forms", HUMAN));
    expect(lines()).not.toContain(escaped);
    expect(lines().filter((line) => line.includes("host-skills"))).toEqual([]);
  });
});

describe("a folder no installed row holds (Edge case 8)", () => {
  test("a reinstall after a remove is refused when a hand-written folder of that name is there, and keeps it", () => {
    install("pdf-forms", ["worker"], tagged);
    withStore((store) => removeSkill(store, [host], project, "pdf-forms", HUMAN));
    write(project, "host-skills/pdf-forms/SKILL.md", "---\nname: pdf-forms\ndescription: Hand-written.\n---\n");
    write(project, "host-skills/pdf-forms/notes.md", "mine\n");
    expect(() => install("pdf-forms", ["worker"], tagged)).toThrow("is there already and no installed skill holds it");
    expect(readFileSync(path.join(skillFolder("pdf-forms"), "SKILL.md"), "utf8")).toContain("Hand-written.");
    expect(readFileSync(path.join(skillFolder("pdf-forms"), "notes.md"), "utf8")).toBe("mine\n");
    expect(skillRows().map((row) => row.state)).toEqual(["removed"]);
  });

  test("a broken row for the same source does not let an install replace the folder", () => {
    install("pdf-forms", ["worker"], tagged);
    withStore((store) => store.markExtensionBroken(store.findExtension("skill", "pdf-forms", `${url}#skills/pdf-forms@${tagged}`)!.id, "test", HUMAN));
    write(project, "host-skills/pdf-forms/notes.md", "mine\n");
    expect(() => install("pdf-forms", ["worker"], tagged)).toThrow("is there already with other files");
    expect(readFileSync(path.join(skillFolder("pdf-forms"), "notes.md"), "utf8")).toBe("mine\n");
    expect(skillRows().map((row) => row.state)).toEqual(["broken"]);
  });
});
