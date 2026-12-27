// Integration: the push gate in a repo whose pre-push hook is another tool's (trustmybot/tmb#184):
// tmb leaves the hook alone and says the gate is off until the Human says yes to adding its line
// first in it, and remove takes the line out again.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { writeSettings } from "../../lib/config.ts";
import { signedOutGh } from "../../lib/fake-gh.ts";
import { initLog } from "../../lib/init-log.ts";
import { BASE_BRANCH, callJson, CLI } from "../../lib/tmb-processes.ts";
import { pushGateProcesses } from "./push-gate-harness.ts";

setDefaultTimeout(30_000);

const { scratch, env, git, run, tmb, human, commitFile, sessionStart, connect, cleanup, hookFile } = pushGateProcesses("tmb-push-gate-foreign-");
afterAll(cleanup);

describe("a repo whose pre-push hook is another tool's (trustmybot/tmb#184)", () => {
  // The line tmb adds calls the program by name, as a committed hook file must: a tmb on PATH runs this source.
  const bin = path.join(scratch, "tmb-on-path");
  mkdirSync(bin, { recursive: true });
  writeFileSync(path.join(bin, "tmb"), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(CLI)} "$@"\n`, { mode: 0o755 });
  // doctor asks gh.
  env.PATH = `${signedOutGh(scratch).bin}${path.delimiter}${env.PATH}`;
  const withTmb = { ...env, PATH: `${bin}${path.delimiter}${env.PATH}` };
  const pushWith = (project: string, pathEnv: Record<string, string>, ...args: string[]) => {
    const result = spawnSync("git", ["push", ...args], { cwd: project, env: pathEnv, encoding: "utf8", timeout: 60_000 });
    return { status: result.status, stderr: result.stderr };
  };
  // A folder that holds a tmb may hold git or the shell too, so a copy of it, all but tmb, stands in for it.
  const withoutTmb = (searchPath: string) =>
    searchPath
      .split(path.delimiter)
      .map((dir) => {
        if (!existsSync(path.join(dir, "tmb"))) return dir;
        const copy = mkdtempSync(path.join(scratch, "no-tmb-"));
        for (const name of readdirSync(dir)) if (name !== "tmb") symlinkSync(path.resolve(dir, name), path.join(copy, name));
        return copy;
      })
      .join(path.delimiter);
  // The other tool reads git's ref lines too, as lefthook and husky's scripts can.
  const FOREIGN = '#!/bin/sh\ncat > "$(git rev-parse --git-dir)/other-tool-saw"\n';
  const otherToolSaw = (project: string) => readFileSync(path.join(project, ".git", "other-tool-saw"), "utf8");

  function setUpWithForeignHook(): string {
    const project = mkdtempSync(path.join(scratch, "husky-"));
    git(project, "init", "-q", "-b", BASE_BRANCH);
    git(project, "config", "user.name", "t");
    git(project, "config", "user.email", "t@example.com");
    writeFileSync(path.join(project, "README.md"), "hello\n");
    git(project, "add", ".");
    git(project, "commit", "-q", "-m", "first");
    const origin = `${project}-origin.git`;
    git(scratch, "init", "-q", "--bare", origin);
    git(project, "remote", "add", "origin", origin);
    git(project, "push", "-q", "-u", "origin", BASE_BRANCH);
    writeFileSync(hookFile(project), FOREIGN, { mode: 0o755 });
    return project;
  }

  test("a hook in another language is left alone: the gate stays off, and tmb says how to call it by hand (trustmybot/tmb#218)", () => {
    const project = setUpWithForeignHook();
    const node = "#!/usr/bin/env node\nprocess.stdin.resume();\n";
    writeFileSync(hookFile(project), node, { mode: 0o755 });
    tmb(["init"], project);
    writeSettings(project, { base_branch: BASE_BRANCH, checks: ["true"] });
    tmb(["init", "--add-push-gate"], project);
    const gated = initLog(project);
    expect(gated).toContain(`git's pre-push hook ${hookFile(project)} is a node script, not a shell one, so tmb does not change it`);
    expect(gated).toContain("'tmb' 'pre-push' '--project' '.'");
    expect(readFileSync(hookFile(project), "utf8")).toBe(node);
    expect(sessionStart(project)).toContain(`The push gate is off in ${project}`);
    const doctor = run(["doctor"], project).stdout;
    expect(doctor).toContain("is a node script, not a shell one");
    expect(doctor).not.toContain("--add-push-gate");
  });

  test("init, every session start and doctor say the gate is off; with the yes an unreviewed push is refused; remove takes the line out", () => {
    const project = setUpWithForeignHook();
    tmb(["init"], project);
    const initialised = initLog(project);
    expect(initialised).toContain(`The push gate is off in ${project}`);
    expect(initialised).toContain("`tmb init --add-push-gate`");
    expect(initialised).not.toContain("tmb onboard");
    // Settings written without the Human's --add-push-gate leave another tool's hook alone.
    writeSettings(project, { base_branch: BASE_BRANCH, checks: ["true"] });
    expect(readFileSync(hookFile(project), "utf8")).toBe(FOREIGN);
    for (let start = 0; start < 2; start++) expect(sessionStart(project)).toContain(`The push gate is off in ${project}`);
    const doctor = run(["doctor"], project).stdout;
    expect(doctor).toContain("the push gate is off where git's pre-push hook is another tool's");
    expect(doctor).toContain("`tmb init --add-push-gate`");

    tmb(["init", "--add-push-gate"], project);
    const gated = initLog(project);
    expect(gated).toContain("Added tmb's line first in git's pre-push hook");
    expect(gated).not.toContain("The push gate is off");
    const text = readFileSync(hookFile(project), "utf8");
    // First, after the shebang, so nothing before it reads git's ref lines; the rest is the other tool's.
    const [shebang, line, ...rest] = text.split("\n");
    expect(shebang).toBe("#!/bin/sh");
    expect(line).toContain("tmb: added for the push gate");
    expect([shebang, ...rest].join("\n")).toBe(FOREIGN);
    // Safe to commit: no machine's path in it.
    expect(text).toContain("'tmb' 'pre-push' '--project' '.'");
    expect(text).not.toContain(scratch);
    expect(sessionStart(project)).not.toContain("The push gate is off");

    const unreviewed = commitFile(project, "hotfix.txt", "fix\n", "a hotfix straight on main");
    const refused = pushWith(project, withTmb, "origin", BASE_BRANCH);
    expect(refused.status).not.toBe(0);
    expect(refused.stderr).toContain("tmb refused the push to origin");
    expect(refused.stderr).toContain(unreviewed.slice(0, 7));
    // A push that sends nothing gives the hook no ref lines; it still passes.
    git(project, "reset", "-q", "--hard", "HEAD~1");
    expect(pushWith(project, withTmb, "-q", "origin", BASE_BRANCH).status).toBe(0);
    // A push the gate lets through hands the rest of the hook the same ref lines.
    const reviewedElsewhere = git(project, "rev-parse", "HEAD").trim();
    expect(pushWith(project, withTmb, "-q", "origin", "HEAD:refs/heads/elsewhere").status).toBe(0);
    expect(otherToolSaw(project)).toContain(`refs/heads/elsewhere`);
    expect(otherToolSaw(project)).toContain(reviewedElsewhere);
    // Where tmb is not installed, the line does nothing and the other tool's hook goes on.
    expect(pushWith(project, { ...env, PATH: withoutTmb(env.PATH!) }, "-q", "origin", "HEAD:refs/heads/other").status).toBe(0);
    expect(otherToolSaw(project)).toContain("refs/heads/other");

    expect(human(["remove", path.basename(project)], project)).toContain("Took tmb's line out of git's pre-push hook");
    expect(readFileSync(hookFile(project), "utf8")).toBe(FOREIGN);
  });

  test("in a session, the user's yes to setup's question puts the gate on, and an unreviewed push is refused (trustmybot/tmb#1318)", async () => {
    const project = setUpWithForeignHook();
    tmb(["init"], project);
    writeSettings(project, { base_branch: BASE_BRANCH, checks: ["true"] });
    const client = await connect(project);
    try {
      const { ask } = await callJson(client, "settings_questions", { role: "planner", ask: ["push_gate"] });
      expect(ask[0].show.text).toContain(`${hookFile(project)} is another tool's`);
      expect(readFileSync(hookFile(project), "utf8")).toBe(FOREIGN);
      expect(await callJson(client, "settings_answer", { role: "planner", answers: { push_gate: "1" } })).toMatchObject({ push_gate: [{ dir: project, on: true }] });
    } finally {
      await client.close();
    }
    commitFile(project, "hotfix.txt", "fix\n", "a hotfix straight on main");
    const refused = pushWith(project, withTmb, "origin", BASE_BRANCH);
    expect(refused.status).not.toBe(0);
    expect(refused.stderr).toContain("tmb refused the push to origin");
  });
});
