// An engine for hot-update-front.test.ts: tmb's tool server for the project in argv[2], with a reader
// that takes the host session id from a call's `_meta.sessionId`, as a host that names its session
// there would, serving the build version in argv[3], so one test runs two builds. Names no host.
import { serveTools } from "../../../src/engine/index.ts";
import { readSessionId } from "../../lib/session-meta.ts";

const projectDir = process.argv[2];
if (projectDir === undefined) throw new Error("usage: meta-engine.ts <project folder> [version]");

await serveTools({ projectDir, host: "test-host", version: process.argv[3] ?? "0.0.0-meta", hostSessionOf: readSessionId });
