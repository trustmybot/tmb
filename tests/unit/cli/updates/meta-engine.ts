// A stand-in engine for tool-front-meta.test.ts: tmb's tool server for the project in argv[2],
// with a reader that takes the host session id from a call's `_meta.sessionId`, as a host that
// names its session there would, serving the build version in argv[3] (tool-front-modern.test.ts
// runs two builds). Names no host.
import { serveTools } from "../../../../src/engine/index.ts";

const projectDir = process.argv[2];
if (projectDir === undefined) throw new Error("usage: meta-engine.ts <project folder> [version]");

function readSessionId(meta: unknown): string | null {
  if (typeof meta !== "object" || meta === null) return null;
  const id = (meta as Record<string, unknown>).sessionId;
  return typeof id === "string" ? id : null;
}

await serveTools({ projectDir, host: "test-host", version: process.argv[3] ?? "0.0.0-meta", hostSessionOf: readSessionId });
