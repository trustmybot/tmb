// branching_strategy_scan: the operation scans the project's repo and returns the evidence, the
// preset, the built preset it maps to and the branching strategy that one stores.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { HandlerError, OPERATIONS, branchingStrategyScan } from "../../../../../src/engine/tools/handlers/index.ts";
import { openProjectStore, writeSetting } from "../../../../../src/engine/index.ts";
import type { Actor, Store } from "../../../../../src/engine/record/index.ts";
import { git } from "../../../../lib/git.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const PLANNER: Actor = { kind: "agent", role: "planner", host: "test" };

let project: string;
let store: Store;

beforeEach(() => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-branching-strategy-scan-tool-")));
  git(project, "init", "-q", "-b", "main");
  writeFileSync(path.join(project, "README.md"), "x");
  git(project, "add", "README.md");
  git(project, "commit", "-q", "-m", "first");
  git(project, "branch", "develop");
  const opened = openProjectStore(project, { create: true });
  if (!opened.ok) throw opened.error;
  store = opened.store;
});

afterEach(() => {
  store.close();
  rmSync(project, { recursive: true, force: true });
});

const context = () => ({ projectDir: project });

describe("branching_strategy_scan", () => {
  test("is in the catalog, read-only and open-world, with a closed schema", () => {
    const operation = OPERATIONS.branching_strategy_scan;
    expect(operation.inputSchema.additionalProperties).toBe(false);
    expect(operation.annotations).toEqual({ readOnlyHint: true, openWorldHint: true });
    expect("permission" in operation && operation.permission).toBe("record.read");
  });

  test("names the preset, the built preset it maps to, the branching strategy it stores and the axis that differs", () => {
    const result = branchingStrategyScan(store, PLANNER, {}, context());
    expect(result.repo).toBe(".");
    expect(result.evidence.localBranches).toEqual(["develop", "main"]);
    expect(result.preset.id).toBe("gitflow");
    expect(result.builtPreset.id).toBe("feature-branch");
    expect(result.branchingStrategy).toBe("feature-branch");
    expect(result.unbuiltAxes).toEqual(["releaseBranches"]);
    expect(result.matched[0]!.facts[0]).toMatch(/`develop` and `main` both exist/);
    expect(result.evidence.unread.map((source) => source.source)).toEqual(["github"]);
  });

  test("refuses a repo the project does not have, naming its one repo", () => {
    expect(() => branchingStrategyScan(store, PLANNER, { repo: "web" }, context())).toThrow(HandlerError);
    expect(() => branchingStrategyScan(store, PLANNER, { repo: "web" }, context())).toThrow(/its one repo is \./);
  });

  test("refuses a field the tool does not take", () => {
    expect(() => branchingStrategyScan(store, PLANNER, { branch: "main" }, context())).toThrow(HandlerError);
  });
});

describe("review protection", () => {
  function onGithub(protection: string, rules: string, failure?: string, setBase = true) {
    git(project, "remote", "add", "origin", "https://github.com/acme/app.git");
    if (setBase) writeSetting(store, PLANNER, "base_branch", "release/stable");
    const bin = path.join(project, "bin");
    mkdirSync(bin);
    const script = `#!/bin/sh
case "$*" in
  *branches/release%2Fstable/protection*) ${failure ? `echo '${failure}' >&2; exit 1` : `echo '${protection}'` } ;;
  *rules/branches/release%2Fstable*) echo '${rules}' ;;
  *) echo 'offline workflow query' >&2; exit 1 ;;
esac
`;
    writeFileSync(path.join(bin, "gh"), script);
    chmodSync(path.join(bin, "gh"), 0o755);
    return bin;
  }
  function scanWith(bin: string, repo?: string) {
    const previous = process.env.PATH;
    process.env.PATH = `${bin}:${previous}`;
    try { return branchingStrategyScan(store, PLANNER, repo === undefined ? {} : { repo }, context()); }
    finally { process.env.PATH = previous; }
  }
  test("required from classic protection, using the configured base", () => {
    const result = scanWith(onGithub('{"required_status_checks":{"contexts":["tmb/review"]}}', '[]'));
    expect(result.reviewProtection).toEqual({ status: "required" });
    expect(result.preset.id).toBe("gitflow");
  });
  test("required from an applied ruleset", () => {
    expect(scanWith(onGithub('{}', '[{"type":"required_status_checks","parameters":{"required_status_checks":[{"context":"tmb/review"}]}}]')).reviewProtection).toEqual({ status: "required" });
  });
  test("not required when both sources are readable and omit the check", () => {
    expect(scanWith(onGithub('{}', '[]')).reviewProtection).toEqual({ status: "not required" });
  });
  for (const reason of ["gh: Not Found (HTTP 404)", "gh: authentication required", "gh: command not found"]) {
    test(`unknown with reason: ${reason}`, () => {
      const result = scanWith(onGithub('{}', '[]', reason));
      expect(result.reviewProtection.status).toBe("unknown");
      expect(JSON.stringify(result.reviewProtection)).toContain(reason);
      expect(result.preset.id).toBe("gitflow");
    });
  }
  test("malformed protection is unknown, without failing the scan", () => {
    expect(scanWith(onGithub('{"required_status_checks":{"contexts":4}}', '[]')).reviewProtection.status).toBe("unknown");
  });
  for (const protection of ['{"required_status_checks":4}', '{"required_status_checks":{"contexts":"tmb/review"}}', '{"required_status_checks":{"checks":[{}]}}']) {
    test(`malformed classic status checks stay unknown: ${protection}`, () => {
      expect(scanWith(onGithub(protection, '[]')).reviewProtection.status).toBe("unknown");
    });
  }
  test("requiring ruleset establishes required despite denied classic protection", () => {
    expect(scanWith(onGithub('{}', '[{"type":"required_status_checks","parameters":{"required_status_checks":[{"context":"tmb/review"}]}}]', 'HTTP 403')).reviewProtection).toEqual({ status: "required" });
  });
  test("unknown rulesets do not establish absence with readable negative classic protection", () => {
    const result = scanWith(onGithub('{}', 'not JSON'));
    expect(result.reviewProtection.status).toBe("unknown");
    expect(JSON.stringify(result.reviewProtection)).toContain("rulesets");
  });
  test("a requiring classic rule wins despite malformed rulesets", () => {
    expect(scanWith(onGithub('{"required_status_checks":{"contexts":["tmb/review"]}}', '[{"type":"required_status_checks","parameters":4}]')).reviewProtection).toEqual({ status: "required" });
  });
  test("no remote and no configured base each explain uncertainty", () => {
    expect(branchingStrategyScan(store, PLANNER, {}, context()).reviewProtection).toEqual({ status: "unknown", reason: "origin names no GitHub repository" });
    const bin = onGithub("{}", "[]", undefined, false);
    expect(scanWith(bin).reviewProtection).toEqual({ status: "unknown", reason: "no base branch is set" });
  });
});

test("a workspace scan reads the selected repos base and remote", () => {
    const bin = path.join(project, "bin");
    mkdirSync(bin);
    writeFileSync(path.join(bin, "gh"), `#!/bin/sh
case "$*" in
 *repos/acme/web/branches/web%2Fbase/protection*) echo '{"required_status_checks":{"contexts":["tmb/review"]}}' ;;
 *repos/acme/web/rules/branches/web%2Fbase*) echo '[]' ;;
 *) exit 1 ;;
esac
`);
    chmodSync(path.join(bin, "gh"), 0o755);
    const web = path.join(project, "web");
    mkdirSync(web);
    git(web, "init", "-q", "-b", "main");
    git(web, "commit", "--allow-empty", "-qm", "first");
    git(web, "remote", "add", "origin", "https://github.com/acme/web.git");
    writeSetting(store, PLANNER, "repos", { web: { base_branch: "web/base" } });
    const previous = process.env.PATH;
    process.env.PATH = `${bin}:${previous}`;
    try { expect(branchingStrategyScan(store, PLANNER, { repo: "web" }, context()).reviewProtection).toEqual({ status: "required" }); }
    finally { process.env.PATH = previous; }
});
