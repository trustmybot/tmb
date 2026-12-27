// A session start with no network (trustmybot/tmb#71): a real `tmb hook session-start` process in a
// project whose origin is on GitHub, through the GitHub stand-in taken offline. The hook answers with
// the brief from the record, names the remote the last poll could not read, and changes no issue.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { openProjectStore, type Store } from "../../../src/engine/index.ts";
import { syncProject } from "../../../src/syncer/index.ts";
import { writeSettings } from "../../lib/config.ts";
import { githubStandIn, REMOTE, REMOTE_ACCOUNT } from "../../lib/github-stand-in.ts";
import { CLI, tmbProcesses } from "../../lib/tmb-processes.ts";
import { usingStore } from "../../lib/record.ts";

setDefaultTimeout(30_000);

const { scratch, env, git, setUpProject, cleanup } = tmbProcesses("tmb-syncer-offline-start-");
// The first sync runs in this process, so this process's PATH must find the stand-in's gh first.
const pathBefore = process.env.PATH;

afterAll(() => {
  process.env.PATH = pathBefore;
  cleanup();
});

function withStore<T>(project: string, work: (store: Store) => T): T {
  return usingStore(openProjectStore(project, { create: false }), work);
}

describe("a session start with no network", () => {
  test("exits 0 with the brief and its open work, names the remote it could not read, and changes no issue", async () => {
    const github = githubStandIn(scratch, env, git);
    process.env.PATH = env.PATH;
    const project = setUpProject("true", undefined, { origin: true });
    github.point(project);
    // The issue is by the project's own account: the brief withholds a stranger's title.
    writeSettings(project, { account: [REMOTE_ACCOUNT] });
    const number = github.openIssue("Mirrored before the network went");

    // A day ago, so the floor that sync leaves has passed by the next poll.
    const dayAgo = new Date(Date.now() - 24 * 60 * 60_000);
    const [synced] = await syncProject(project, { force: true, now: () => dayAgo });
    expect(synced).toMatchObject({ ok: true, remote: REMOTE });
    const issueId = withStore(project, (store) => String(store.mirror.findMirrored("issue", `I_${number}`)!.id));

    github.closeIssue(number);
    github.offline(true);
    // What followed an earlier session start could not reach it; its floor holds the poll that follows this one.
    expect(await syncProject(project)).toMatchObject([{ ok: false, cannot: "no_network" }]);
    const issuesBefore = withStore(project, (store) => store.listIssues().map((summary) => store.getIssue(summary.id)));
    const historyBefore = withStore(project, (store) => store.history(issueId));

    const event = JSON.stringify({ session_id: "offline", hook_event_name: "SessionStart", source: "startup", cwd: project });
    const result = spawnSync(process.execPath, [CLI, "hook", "session-start"], { cwd: project, env, input: event, encoding: "utf8", timeout: 30_000 });
    expect(result.status).toBe(0);
    const context = (JSON.parse(result.stdout) as { hookSpecificOutput: { additionalContext: string } }).hookSpecificOutput.additionalContext;

    expect(context).toContain("## Open work in the record");
    expect(context).toContain(`- ${issueId} Mirrored before the network went`);
    const unread = context.split("\n").filter((line) => line.startsWith("The remote could not be read"));
    expect(unread).toHaveLength(1);
    expect(unread[0]).toStartWith(`The remote could not be read at the last try, so this brief is from the record as it is: ${REMOTE} (no_network: error connecting to api.github.com`);
    expect(unread[0]).toContain("last synced ");

    withStore(project, (store) => {
      expect(store.listIssues().map((summary) => store.getIssue(summary.id))).toEqual(issuesBefore);
      expect(store.history(issueId)).toEqual(historyBefore);
      expect(store.getIssue(issueId)!.state).toBe("open");
    });
  });
});
