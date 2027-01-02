// One of the processes test-places.test.ts has run a suite in a project of its own: it waits for a place on the machine,
// runs the command it was given in its folder, and lets the place go.
import { runTestSuite, takeTestPlace } from "../../../../src/engine/gates/index.ts";

const [folder, project, command, limitMs] = process.argv.slice(2);
const place = await takeTestPlace({ folder: folder!, count: 1 }, { project: project!, branch: "feat/x", feature: project!, limitMs: Number(limitMs) });
await runTestSuite({ command: command!, report: "out.xml" }, process.cwd(), Number(limitMs), [], place.holds);
place.release();
