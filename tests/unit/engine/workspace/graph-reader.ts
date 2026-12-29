// One of the processes one-graph-build.test.ts has read a project's outdated graph at once: it says it is ready, waits
// for the start file, reads, and prints what it read. Each build it runs is logged and slowed.
import { spyOn } from "bun:test";
import { appendFileSync, existsSync } from "node:fs";
import * as graph from "../../../../src/engine/graph/index.ts";
import { openView } from "../../../../src/engine/workspace/fresh.ts";
import { openProjectStore } from "../../../../src/engine/workspace/project.ts";

const [project, start, log] = process.argv.slice(2) as [string, string, string];
const build = graph.buildLayer;
spyOn(graph, "buildLayer").mockImplementation(async (...given) => {
  appendFileSync(log, `${process.pid}\n`);
  await Bun.sleep(1_000);
  return build(...given);
});
const opened = openProjectStore(project, { create: false });
if (!opened.ok) throw opened.error;
console.log("ready");
while (!existsSync(start)) await Bun.sleep(5);
const view = await openView(project, opened.store);
const { n: symbols } = view.db.query("SELECT count(*) AS n FROM symbols WHERE layer = 'base' AND name = 'other'").get() as { n: number };
console.log(JSON.stringify({ commit: view.freshness.commit, from: view.freshness.broughtForwardFrom, symbols }));
view.db.close();
opened.store.close();
