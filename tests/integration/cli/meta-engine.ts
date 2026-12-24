// An engine for hot-update-front.test.ts: tmb's tool server for the project in argv[2], with a reader
// that takes the host session id from a call's `_meta.sessionId`, as a host that names its session
// there would, serving the build version in argv[3], so one test runs two builds. With `new-input` as
// argv[4] its issue_create takes one more input, as a later build's could. Names no host.
import { serveTools } from "../../../src/engine/index.ts";
import { issueCreateSchema } from "../../../src/engine/tools/handlers/operations.ts";
import { readSessionId } from "../../lib/session-meta.ts";

const projectDir = process.argv[2];
if (projectDir === undefined) throw new Error("usage: meta-engine.ts <project folder> [version] [new-input]");
if (process.argv[4] === "new-input") Object.assign(issueCreateSchema.properties, { urgency: { type: "integer", description: "How soon it is needed, in days." } });

await serveTools({ projectDir, host: "test-host", version: process.argv[3] ?? "0.0.0-meta", hostSessionOf: readSessionId });
