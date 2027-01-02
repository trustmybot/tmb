import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { Transport } from "@modelcontextprotocol/server";
import { adapter as antigravity } from "../../../src/adapters/antigravity/index.ts";
import { adapter as claude } from "../../../src/adapters/claude-code/index.ts";
import { adapter as codex } from "../../../src/adapters/codex/index.ts";
import { configFilePath, installSkill, readSkillInstall, SKILLS, subagentRolesOf } from "../../../src/engine/index.ts";
import { sessionRole, sessionStartContext } from "../../../src/engine/hooks/index.ts";
import { roleSkillsText, SUBAGENT_ROLES } from "../../../src/engine/team/index.ts";
import { toolServer, ToolSession } from "../../../src/engine/tools/server.ts";
import { openRecord, type TestRecord } from "../../lib/record.ts";

setDefaultTimeout(30_000);

const HUMAN = { kind: "human" } as const;
const HOSTS = [claude, codex, antigravity] as const;
const SKILL_BODY = "BODY_MUST_NOT_BE_RETURNED";
const REFERENCE_BODY = "REFERENCE_MUST_NOT_BE_RETURNED";
let project: TestRecord;
const clients: { client: Client; session: ToolSession }[] = [];

beforeEach(() => {
  project = openRecord();
});

afterEach(async () => {
  for (const { client, session } of clients.splice(0)) {
    await client.close();
    session.close();
  }
  project.close();
});

async function connect(host: string): Promise<Client> {
  const session = new ToolSession(project.dir, host);
  const [transport, served] = InMemoryTransport.createLinkedPair();
  await toolServer(session, "1.0.0").connect(served as unknown as Transport);
  const client = new Client({ name: "skill-search", version: "1.0.0" });
  await client.connect(transport);
  clients.push({ client, session });
  return client;
}

function put(file: string, content: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content);
}

function content(name: string, description: string): string {
  return ["---", "name: " + name, "description: " + JSON.stringify(description), "---", "", SKILL_BODY].join("\n");
}

async function search(client: Client, query: string, options: { role?: string; limit?: number } = {}) {
  const answer = await client.callTool({ name: "skill_search", arguments: { query, ...options } });
  expect(answer.isError).toBeUndefined();
  const [item] = answer.content as { text: string }[];
  expect(item!.text).not.toContain(SKILL_BODY);
  expect(item!.text).not.toContain(REFERENCE_BODY);
  return JSON.parse(item!.text) as { matches: { name: string; description: string; path: string }[] };
}

test.each(HOSTS)("lists compact discovery and finds shipped skills on $id", async (host) => {
  host.parts.skillFiles.setUp(project.dir, SKILLS);
  const client = await connect(host.id);
  const listed = (await client.listTools()).tools.find(({ name }) => name === "skill_search")!;
  expect(listed.annotations).toMatchObject({ readOnlyHint: true, openWorldHint: false });
  expect(JSON.stringify(listed).length).toBeLessThan(1000);
  for (const { name } of SKILLS) {
    const found = await search(client, name.toUpperCase(), { limit: 1 });
    expect(found.matches[0]).toMatchObject({ name, path: host.projectSkills.skillFile(project.dir, name) });
  }
  expect((await search(client, "paper review")).matches[0]?.name).toBe("tmb-paper-review");
  expect((await search(client, "code cleanup")).matches[0]?.name).toBe("tmb-code-cleanup");
  const mixed = (await search(client, "check a design and its documentation")).matches.map(({ name }) => name);
  expect(mixed).toContain("tmb-review");
  for (const former of ["tmb-code-review", "tmb-doc-review", "tmb-system-review"]) expect(mixed).not.toContain(former);
  expect(await search(client, "zyxwvuts")).toEqual({ matches: [] });
  expect(await search(client, "...")).toEqual({ matches: [] });
});

test("a connected session sees install, edits, attachment changes and removal", async () => {
  const name = "check-zoning";
  const file = claude.projectSkills.skillFile(project.dir, name);
  const reference = path.join(path.dirname(file), "references", "zoning.md");
  const first = "Inspect zoning maps.";
  const client = await connect(claude.id);
  const otherHost = await connect(codex.id);
  put(file, content(name, first));
  put(reference, REFERENCE_BODY);
  const evalCase = path.join(path.dirname(file), "evals", "check");
  put(path.join(evalCase, "prompt.md"), "Inspect a zoning map.");
  put(path.join(evalCase, "case.yaml"), "name: check");
  expect(await search(client, name, { role: "worker" })).toEqual({ matches: [] });
  const hosts = [claude.projectSkills];
  const roles = ["worker"];
  const shown = readSkillInstall(project.store, hosts, project.dir, name, roles);
  const { skill } = installSkill(project.store, hosts, project.dir, name, roles, shown, HUMAN);
  expect(await search(client, name, { role: "worker" })).toEqual({ matches: [{ name, description: first, path: file }] });
  expect(await search(client, name, { role: "reviewer" })).toEqual({ matches: [] });
  expect(await search(client, "REFERENCE_MUST_NOT_BE_RETURNED", { role: "worker" })).toEqual({ matches: [] });
  put(codex.projectSkills.skillFile(project.dir, name), content(name, "Unregistered copy."));
  expect(await search(otherHost, name, { role: "worker" })).toEqual({ matches: [] });
  put(file, content(name, "Compare parcel maps."));
  expect((await search(client, "parcel maps", { role: "worker" })).matches[0]?.description).toBe("Compare parcel maps.");
  const row = project.store.getExtension(skill.id)!;
  project.store.setExtensionAttachments(skill.id, [{ ...(row.attachments[0] as object), roles: ["reviewer"] }], HUMAN);
  expect(await search(client, name, { role: "worker" })).toEqual({ matches: [] });
  expect((await search(client, name, { role: "reviewer" })).matches[0]?.name).toBe(name);
  project.store.markExtensionRemoved(skill.id, HUMAN);
  expect(await search(client, name, { role: "reviewer" })).toEqual({ matches: [] });
});

test("finds an approved legacy copy despite a same-name directory on another host", async () => {
  project.set("host_roles", { codex: "planner", "claude-code": "planner" });
  const name = "check-levees";
  const description = "Inspect flood protection maps.";
  const file = codex.projectSkills.skillFile(project.dir, name);
  const otherFile = claude.projectSkills.skillFile(project.dir, name);
  const folder = path.dirname(file);
  put(file, content(name, description));
  put(path.join(folder, "evals", "check", "prompt.md"), "Inspect a levee map.");
  put(path.join(folder, "evals", "check", "case.yaml"), "name: check");
  const hosts = [codex.projectSkills];
  const roles = ["worker"];
  const shown = readSkillInstall(project.store, hosts, project.dir, name, roles);
  const { skill } = installSkill(project.store, hosts, project.dir, name, roles, shown, HUMAN);
  const approved = { roles, sha256: shown.hash };
  project.store.setExtensionAttachments(skill.id, [approved], HUMAN);

  const client = await connect(codex.id);
  const otherHost = await connect(claude.id);
  const expected = { matches: [{ name, description, path: file }] };
  const empty = { matches: [] };
  mkdirSync(path.dirname(otherFile), { recursive: true });
  expect(await search(client, name, { role: "worker" })).toEqual(expected);
  expect(await search(client, name, { role: "reviewer" })).toEqual(empty);
  expect(await search(otherHost, name, { role: "worker" })).toEqual(empty);

  put(otherFile, content(name, "Unrelated levee skill."));
  expect(await search(client, name, { role: "worker" })).toEqual(expected);
  expect(await search(otherHost, name, { role: "worker" })).toEqual(empty);

  rmSync(path.dirname(otherFile), { recursive: true });
  symlinkSync(folder, path.dirname(otherFile));
  expect(await search(client, name, { role: "worker" })).toEqual(expected);
  expect(await search(otherHost, name, { role: "worker" })).toEqual(empty);
  rmSync(path.dirname(otherFile));
  put(otherFile, content(name, "Unrelated levee skill."));

  put(file, content(name, "Edited levee skill."));
  expect(await search(client, name, { role: "worker" })).toEqual(empty);
  expect(await search(otherHost, name, { role: "worker" })).toEqual(empty);

  project.store.setExtensionAttachments(skill.id, [{ roles }], HUMAN);
  expect(await search(client, name, { role: "worker" })).toEqual(empty);
  expect(await search(otherHost, name, { role: "worker" })).toEqual(empty);
  rmSync(path.dirname(otherFile), { recursive: true });
  expect(await search(client, name, { role: "worker" })).toEqual({
    matches: [{ name, description: "Edited levee skill.", path: file }],
  });
});

test.each([{ first: claude, second: codex }, { first: codex, second: claude }])(
  "chooses $first.id before $second.id for identical approved legacy copies",
  async ({ first, second }) => {
    put(configFilePath(project.store.folder), `[host_roles]\n${first.id} = "planner"\n${second.id} = "planner"\n`);
    const name = "check-culverts";
    const description = "Inspect culverts on drainage maps.";
    const file = first.projectSkills.skillFile(project.dir, name);
    const folder = path.dirname(file);
    put(file, content(name, description));
    put(path.join(folder, "evals", "check", "prompt.md"), "Inspect a culvert.");
    put(path.join(folder, "evals", "check", "case.yaml"), "name: check");
    const hosts = [first.projectSkills, second.projectSkills];
    const roles = ["worker"];
    const shown = readSkillInstall(project.store, hosts, project.dir, name, roles);
    const { skill } = installSkill(project.store, hosts, project.dir, name, roles, shown, HUMAN);
    project.store.setExtensionAttachments(skill.id, [{ roles, sha256: shown.hash }], HUMAN);

    expect(await search(await connect(first.id), name, { role: "worker" })).toEqual({
      matches: [{ name, description, path: file }],
    });
    expect(await search(await connect(second.id), name, { role: "worker" })).toEqual({ matches: [] });
  },
);

test("legacy discovery counts a shared folder once and ignores unconfigured folders", async () => {
  project.set("host_roles", { codex: "planner", antigravity: "planner" });
  const name = "check-floodplains";
  const description = "Inspect floodplain maps.";
  const file = codex.projectSkills.skillFile(project.dir, name);
  const folder = path.dirname(file);
  put(file, content(name, description));
  put(path.join(folder, "evals", "check", "prompt.md"), "Inspect the floodplain.");
  put(path.join(folder, "evals", "check", "case.yaml"), "name: check");
  const hosts = [codex.projectSkills, antigravity.projectSkills];
  const roles = ["worker"];
  const shown = readSkillInstall(project.store, hosts, project.dir, name, roles);
  const { skill } = installSkill(project.store, hosts, project.dir, name, roles, shown, HUMAN);
  project.store.setExtensionAttachments(skill.id, [{ roles, sha256: shown.hash }], HUMAN);

  const claudeFile = claude.projectSkills.skillFile(project.dir, name);
  put(claudeFile, content(name, "Unrelated floodplain skill."));
  const changed = "Compare floodplain maps.";
  put(file, content(name, changed));
  const codexClient = await connect(codex.id);
  const antigravityClient = await connect(antigravity.id);
  const claudeClient = await connect(claude.id);
  const expected = { matches: [{ name, description: changed, path: file }] };
  expect(await search(codexClient, name, { role: "worker" })).toEqual(expected);
  expect(await search(antigravityClient, name, { role: "worker" })).toEqual(expected);
  expect(await search(claudeClient, name, { role: "worker" })).toEqual({ matches: [] });

  project.set("host_roles", { codex: "planner" });
  expect(await search(antigravityClient, name, { role: "worker" })).toEqual(expected);

  rmSync(path.dirname(claudeFile), { recursive: true });
  project.set("host_roles", {});
  expect(await search(codexClient, name, { role: "worker" })).toEqual({ matches: [] });
  expect(await search(antigravityClient, name, { role: "worker" })).toEqual({ matches: [] });
});

test("finds an installed skill with a large YAML header", async () => {
  const name = "check-bathymetry";
  const file = codex.projectSkills.skillFile(project.dir, name);
  const description = "Inspect bathymetric charts.";
  const header = ["---", "name: " + name, "metadata:", "  notes: |", "    " + "é".repeat(5000), "description: " + description, "---   "].join("\r\n");
  expect(Buffer.byteLength(header)).toBeGreaterThan(9 * 1024);
  put(file, [header, SKILL_BODY].join("\r\n"));
  put(path.join(path.dirname(file), "evals", "check", "prompt.md"), "Inspect a bathymetric chart.");
  put(path.join(path.dirname(file), "evals", "check", "case.yaml"), "name: check");
  const hosts = [codex.projectSkills];
  const roles = ["planner"];
  const shown = readSkillInstall(project.store, hosts, project.dir, name, roles);
  installSkill(project.store, hosts, project.dir, name, roles, shown, HUMAN);

  const client = await connect(codex.id);
  expect(await search(client, "bathymetric charts")).toEqual({ matches: [{ name, description, path: file }] });
  expect(await search(client, SKILL_BODY)).toEqual({ matches: [] });
});

test("skips unrelated collisions, missing and broken copies, and symlink targets", async () => {
  const name = "tmb-paper-review";
  const file = codex.projectSkills.skillFile(project.dir, name);
  const client = await connect(codex.id);
  const shipped = SKILLS.find((skill) => skill.name === name)!;
  codex.parts.skillFiles.setUp(project.dir, [shipped]);
  put(file, readFileSync(file, "utf8").replace(/^description: .*$/m, 'description: "Review annotated preprints."'));
  expect((await search(client, "annotated preprints")).matches[0]?.description).toBe("Review annotated preprints.");
  put(file, content(name, "An unrelated skill conflicts with a shipped name."));
  expect(await search(client, name)).toEqual({ matches: [] });
  const row = project.store.recordExtensionInstall({ kind: "skill", name, source: "project", attachments: [{ roles: ["worker"], copies: [path.relative(project.dir, path.dirname(file))] }] }, HUMAN);
  expect(await search(client, name)).toEqual({ matches: [] });
  expect((await search(client, name, { role: "worker" })).matches[0]?.description).toStartWith("An unrelated skill");
  put(file, "---\nname: malformed\n---\n");
  expect(await search(client, name, { role: "worker" })).toEqual({ matches: [] });
  rmSync(file);
  expect(await search(client, name, { role: "worker" })).toEqual({ matches: [] });
  const other = path.join(project.dir, "unregistered.md");
  put(other, content(name, "A symlink target."));
  symlinkSync(other, file);
  expect(await search(client, name, { role: "worker" })).toEqual({ matches: [] });
  rmSync(file);
  put(file, content(name, "Files left after a broken removal."));
  project.store.markExtensionBroken(row.id, "Could not remove", HUMAN);
  expect(await search(client, name, { role: "worker" })).toEqual({ matches: [] });
});

test("ranks exact and overlapping words and bounds a large catalog", async () => {
  for (let index = 300; index > 0; index--) {
    const name = "catalog-" + String(index).padStart(3, "0");
    const file = claude.projectSkills.skillFile(project.dir, name);
    const description = "Glaze pottery " + "catalog description ".repeat(45) + (index % 2 === 0 ? "ceramics" : "kiln");
    put(file, content(name, description));
    project.store.recordExtensionInstall({ kind: "skill", name, source: "project", attachments: [{ roles: ["planner"], copies: [path.relative(project.dir, path.dirname(file))] }] }, HUMAN);
  }
  const client = await connect(claude.id);
  const bounded = (await search(client, "glaze pottery ceramics", { limit: 10 })).matches;
  expect(bounded.map(({ name }) => name)).toEqual(Array.from({ length: 10 }, (_, index) => "catalog-" + String((index + 1) * 2).padStart(3, "0")));
  expect(bounded.every(({ description }) => description.length <= 240 && description.endsWith("…"))).toBe(true);
  expect((await search(client, "catalog")).matches).toHaveLength(5);
  expect((await search(client, "catalog-298")).matches[0]?.name).toBe("catalog-298");
  for (const args of [{ query: "   " }, { query: "a".repeat(257) }, { query: "glaze", limit: 11 }]) {
    expect((await client.callTool({ name: "skill_search", arguments: args })).isError).toBe(true);
  }
});

const formerReviews = ["tmb-code-review", "tmb-doc-review", "tmb-system-review"].map((name) => ({
  name, description: "Former review", prompt: "Review.",
  references: name === "tmb-doc-review" ? [
    { path: "references/audit.md", text: "Old reference." },
    { path: "references/toolchain.md", text: readFileSync(path.join(import.meta.dir, "../../../prompts/skills/tmb-review/references/toolchain.md"), "utf8") },
  ] : [],
}));

test.each(HOSTS)("upgrades review files on $id without deleting edits", (host) => {
  const files = host.parts.skillFiles;
  const main = (name: string) => files.filePath(project.dir, name);
  files.write(project.dir, formerReviews);
  const edited = main("tmb-system-review");
  const custom = readFileSync(edited, "utf8") + "My own procedure.";
  put(edited, custom);
  project.store.createRole(HUMAN, { name: "custom", purpose: "Reviews.", prompt: "Use tmb-system-review and tmb-code-review." });
  const audit = path.join(path.dirname(main("tmb-doc-review")), "references/audit.md");
  put(audit, "My audit.");
  const plain = "[audit](tmb-doc-review/references/audit.md#mine) and [tools](tmb-doc-review/references/toolchain.md)";
  const links = plain + "\n" + plain.replaceAll(".md", "\\.md");
  project.store.createRole(HUMAN, { name: "judge", purpose: "Reviews.", prompt: links });
  const judge = () => subagentRolesOf(project.store, host.id).find(({ name }) => name === "judge")!;
  const expected = links.replaceAll("tmb-doc-review/references/toolchain", "tmb-review/references/toolchain");
  expect(judge().prompt).toStartWith(expected);
  for (let pass = 0; pass < 2; pass++) {
    files.setUp(project.dir, SKILLS);
    expect(existsSync(main("tmb-code-review"))).toBe(false);
    expect(existsSync(main("tmb-doc-review"))).toBe(false);
    expect(existsSync(path.join(path.dirname(audit), "toolchain.md"))).toBe(false);
    expect(readFileSync(edited, "utf8")).toBe(custom);
    expect(readFileSync(audit, "utf8")).toBe("My audit.");
    const roles = subagentRolesOf(project.store, host.id);
    expect(judge().prompt).toStartWith(expected);
    expect(roles.find(({ name }) => name === "custom")!.prompt).toStartWith("Use tmb-system-review and tmb-review (references/code-review.md).");
    const role = roles.find(({ name }) => name === "reviewer")!;
    expect(role.skills).toEqual(["tmb-review"]);
    for (const kind of ["code", "doc", "system"]) {
      const route = `references/${kind}-review.md`;
      expect(readFileSync(main("tmb-review"), "utf8")).toContain(route);
      expect(existsSync(path.join(path.dirname(main("tmb-review")), route))).toBe(true);
    }
  }
});

test.each(HOSTS)("retains role targets through a review name collision on $id", (host) => {
  const files = host.parts.skillFiles;
  files.write(project.dir, formerReviews);
  const replacement = files.filePath(project.dir, "tmb-review");
  put(replacement, "Personal review.");
  const prompt = "Read [guide](tmb-doc-review/SKILL.md) and use tmb-system-review.";
  project.store.createRole(HUMAN, { name: "judge", purpose: "Reviews.", prompt });
  const judge = () => subagentRolesOf(project.store, host.id).find(({ name }) => name === "judge")!;
  for (let pass = 0; pass < 2; pass++) {
    files.setUp(project.dir, SKILLS);
    expect(judge().prompt).toStartWith(prompt);
    const roles = subagentRolesOf(project.store, host.id);
    const reviewer = roles.find(({ name }) => name === "reviewer")!;
    expect(reviewer.skills).toEqual(["tmb-code-review", "tmb-doc-review"]);
    host.parts.roleFiles.setUp(project.dir, roles);
    const rendered = readFileSync(host.parts.roleFiles.filePath(project.dir, "reviewer"), "utf8");
    expect(rendered).toContain("Start with tmb-code-review");
    expect(rendered).toContain("tmb-doc-review");
    expect(rendered).not.toContain("tmb-review");
    const load = roleSkillsText(project.dir, host.id, SUBAGENT_ROLES.find(({ name }) => name === "reviewer")!);
    expect(load).toContain("Load the skills tmb-code-review, tmb-doc-review");
    expect(load).not.toContain(replacement);
    expect(readFileSync(replacement, "utf8")).toBe("Personal review.");
    for (const { name } of formerReviews) expect(existsSync(files.filePath(project.dir, name))).toBe(true);
  }
  rmSync(replacement);
  files.setUp(project.dir, SKILLS);
  expect(judge().prompt).toStartWith("Read [guide](tmb-review/references/doc-review.md) and use tmb-review (references/system-review.md).");
});

test.each(HOSTS)("reports a review collision with no shipped fallback on $id", (host) => {
  const file = host.parts.skillFiles.filePath(project.dir, "tmb-review");
  put(file, "Personal review.");
  const roles = subagentRolesOf(project.store, host.id);
  host.parts.roleFiles.setUp(project.dir, roles);
  const rendered = readFileSync(host.parts.roleFiles.filePath(project.dir, "reviewer"), "utf8");
  expect(rendered).toContain("Review skill conflict");
  expect(rendered).not.toContain("Start with tmb-review");
  expect(roles.find(({ name }) => name === "reviewer")!.skills ?? []).not.toContain("tmb-review");
  expect(readFileSync(file, "utf8")).toBe("Personal review.");
});

test.each(HOSTS)("a directory in place of the review skill blocks review at startup on $id", (host) => {
  mkdirSync(host.parts.skillFiles.filePath(project.dir, "tmb-review"), { recursive: true });
  expect(sessionStartContext(project.dir, false, host.id)).toContain("Review skill conflict");
});

test.each(HOSTS)("routes normal Planner and Reviewer sessions around personal review skills on $id", (host) => {
  const files = host.parts.skillFiles;
  put(files.filePath(project.dir, "tmb-review"), "Personal review.");
  for (const shipped of [false, true]) {
    if (shipped) files.write(project.dir, formerReviews);
    for (const role of ["planner", "reviewer"]) {
      project.set("host_roles", { [host.id]: role });
      const split = sessionRole(project.dir, host.id);
      const combined = sessionStartContext(project.dir, false, host.id);
      expect(combined).toContain(split);
      expect(split).not.toContain("tmb-review");
      if (!shipped) expect(split).toContain("Review skill conflict");
      else {
        expect(split).toContain("tmb-doc-review");
        expect(split).toContain(role === "planner" ? "tmb-system-review" : "Start with tmb-code-review");
      }
    }
  }
});

test.each(HOSTS)("diagnoses a missing legacy route in a created role on $id", (host) => {
  const file = host.parts.skillFiles.filePath(project.dir, "tmb-review");
  put(file, "Personal review.");
  project.store.createRole(HUMAN, { name: "judge", purpose: "Reviews.", prompt: "Follow tmb-code-review." });
  const role = subagentRolesOf(project.store, host.id).find(({ name }) => name === "judge")!;
  expect(role.prompt).toContain("Review skill conflict");
  expect(role.prompt).not.toContain("tmb-review");
  expect(roleSkillsText(project.dir, host.id, role)).not.toContain(file);
});

const formerImprovement = "tmb-self-improving";
const improvement = "tmb-self-improvement";

test.each(HOSTS)("migrates self-improvement and retains custom references on $id", async (host) => {
  const files = host.parts.skillFiles;
  const old = files.filePath(project.dir, formerImprovement);
  files.write(project.dir, [{ name: formerImprovement, description: "Learn", prompt: "Learn.",
    references: [{ path: "references/tests.md", text: "Original" }] }]);
  const custom = path.join(path.dirname(old), "references/tests.md");
  put(custom, "My notes");
  const prompt = "Use tmb-self-improving. [tests](tmb-self-improving/references/tests.md#mine) and `tmb-self-improving/references/code-review.md`.";
  project.store.createRole(HUMAN, { name: "coach", purpose: "Learn.", prompt });
  const coach = () => subagentRolesOf(project.store, host.id).find(({ name }) => name === "coach")!;
  const expected = "Use tmb-self-improvement. [tests](tmb-self-improving/references/tests.md#mine) and `tmb-self-improvement/references/software-process-improvement.md`.";
  const client = await connect(host.id);
  expect(coach().prompt).toStartWith(prompt);
  expect(roleSkillsText(project.dir, host.id, coach())).toContain(old);
  expect((await search(client, formerImprovement)).matches[0]).toMatchObject({ name: formerImprovement, path: old });
  expect((await search(client, "Learn")).matches[0]?.name).toBe(formerImprovement);
  const roles = host.parts.roleFiles;
  roles.setUp(project.dir, subagentRolesOf(project.store, host.id));
  for (let pass = 0; pass < 2; pass++) {
    const messages = host.setup(project.dir, ["tmb"]);
    expect(messages.some((line) => line.includes("tmb-self-improving/references/tests.md") && line.includes("kept"))).toBe(pass === 0);
    const saved = readFileSync(roles.filePath(project.dir, "coach"), "utf8");
    expect(saved).toContain(expected);
    expect(roles.gaps(project.dir, subagentRolesOf(project.store, host.id))).toEqual([]);
    const current = files.filePath(project.dir, improvement);
    expect(existsSync(current)).toBe(true);
    expect(existsSync(path.join(path.dirname(current), "references/software-process-improvement.md"))).toBe(true);
    expect(existsSync(old)).toBe(false);
    expect(readFileSync(custom, "utf8")).toBe("My notes");
    expect(coach().prompt).toStartWith(expected);
  }
  for (const query of [formerImprovement.toUpperCase(), improvement, "retrospective", "recurring problems", "we hit this again", "failed remote checks", "the same delay keeps happening", "learn from failures", "the tests get slower every week"]) {
    const { matches } = await search(client, query);
    expect(matches[0]).toMatchObject({ name: improvement, path: files.filePath(project.dir, improvement) });
    expect(matches.filter(({ name }) => name.startsWith("tmb-self-"))).toHaveLength(1);
  }
});

test.each(HOSTS)("protects edited and occupied self-improvement names on $id", async (host) => {
  const client = await connect(host.id);
  const files = host.parts.skillFiles;
  files.write(project.dir, [{ name: formerImprovement, description: "Learn", prompt: "Learn." }]);
  const old = files.filePath(project.dir, formerImprovement);
  const replacement = files.filePath(project.dir, improvement);
  const prompt = "Use tmb-self-improving and [guide](tmb-self-improving/SKILL.md).";
  project.store.createRole(HUMAN, { name: "coach", purpose: "Learn.", prompt });
  put(replacement, "Personal");
  for (const edited of [false, true]) {
    if (edited) {
      rmSync(replacement);
      put(old, readFileSync(old, "utf8") + "My edits");
    }
    const before = readFileSync(old, "utf8");
    files.setUp(project.dir, SKILLS);
    if (!edited) expect(readFileSync(replacement, "utf8")).toBe("Personal");
    expect(readFileSync(old, "utf8")).toBe(before);
    const role = subagentRolesOf(project.store, host.id).find(({ name }) => name === "coach")!;
    expect(role.prompt).toStartWith(prompt);
    expect(roleSkillsText(project.dir, host.id, role)).toContain(old);
    expect((await search(client, formerImprovement.toUpperCase())).matches[0]).toMatchObject({ name: formerImprovement, path: old });
    const ordinary = (await search(client, "self")).matches.filter(({ name }) => name.startsWith("tmb-self-"));
    expect(ordinary.map(({ name }) => name)).toEqual([edited ? improvement : formerImprovement]);
  }
});

test.each(HOSTS)("does not redirect a former role to a personal replacement on $id", (host) => {
  const files = host.parts.skillFiles;
  put(files.filePath(project.dir, improvement), "Personal");
  const prompt = "Use tmb-self-improving.";
  project.store.createRole(HUMAN, { name: "coach", purpose: "Learn.", prompt });
  files.setUp(project.dir, SKILLS);
  const role = subagentRolesOf(project.store, host.id).find(({ name }) => name === "coach")!;
  expect(role.prompt).toStartWith(prompt);
  expect(roleSkillsText(project.dir, host.id, role)).not.toContain(improvement);
});

test.each(HOSTS)("checks the former skill's header, ownership and role on $id", async (host) => {
  const files = host.parts.skillFiles;
  const client = await connect(host.id);
  files.write(project.dir, [{ name: formerImprovement, description: "Learn", prompt: "Learn." }]);
  const old = files.filePath(project.dir, formerImprovement);
  const marked = readFileSync(old, "utf8");
  const coach = { name: "coach", prompt: "Use tmb-self-improving." };
  for (const text of [content("wrong-name", "Personal"), content(formerImprovement, "Personal"), marked.replace(formerImprovement, "wrong-name")]) {
    put(old, text);
    expect((await search(client, formerImprovement)).matches).toEqual([]);
    expect(roleSkillsText(project.dir, host.id, coach)).not.toContain(old);
    expect(readFileSync(old, "utf8")).toBe(text);
  }
  put(old, content(formerImprovement, "Private lessons"));
  project.store.recordExtensionInstall({ kind: "skill", name: formerImprovement, source: "project",
    attachments: [{ roles: ["worker"], copies: [path.relative(project.dir, path.dirname(old))] }] }, HUMAN);
  expect((await search(client, formerImprovement)).matches).toEqual([]);
  expect((await search(client, formerImprovement, { role: "worker" })).matches[0]?.path).toBe(old);
  rmSync(old);
  const other = path.join(project.dir, "outside.md");
  put(other, marked);
  symlinkSync(other, old);
  expect((await search(client, formerImprovement)).matches).toEqual([]);
});
