// Session start, the hooks init wires: the role's text, then the project's state with the open
// issue and its decision an agent recorded through the tool server.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { callJson, connect, newGitProject, openScratch, removeScratch, run, scratch, tmb, writeBaseBranch } from "./entry-points-harness.ts";

setDefaultTimeout(30_000);

beforeAll(openScratch);
afterAll(removeScratch);

describe("session start", () => {
  test("lists an open issue and its decision", async () => {
    const project = newGitProject();
    tmb(["init"], project);
    writeBaseBranch(project);
    const client = await connect(project);
    let created: any;
    try {
      created = await callJson(client, "issue_create", { title: "Resume this next session" });
      await callJson(client, "issue_note", { issue_id: created.id, kind: "decision", body: "Start with the entry points" });
    } finally {
      await client.close();
    }

    // init wires two hooks to the session start, so the role and the project's state are two texts.
    const [role, work] = ["session-start-role", "session-start"].map((name) => {
      const result = run(["hook", name], scratch, JSON.stringify({ hook_event_name: "SessionStart", source: "startup", cwd: project }));
      expect(result.status).toBe(0);
      return JSON.parse(result.stdout).hookSpecificOutput.additionalContext as string;
    }) as [string, string];
    expect(role).toMatch(/^# You are bro\b/);
    // The host's own line opens the state, so a cut from the end never drops it; the
    // attribution lines come next, near the top for the same reason, and the open work right after them.
    const sections = work.split(/^(?=## )/m);
    expect(sections[0]).toStartWith("## On this host\n\n");
    expect(sections[1]).toStartWith("## Attribution lines\n\n");
    expect(sections[2]).toStartWith("## Open work in the record");
    expect(work).toContain(`${created.id} Resume this next session`);
    expect(work).toContain("Start with the entry points");
  });
});
