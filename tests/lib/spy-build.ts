// A spy on the engine's build of a code graph, for a test of a module above the engine that checks
// what a command asks of the build, so the test imports no engine source. The real build still runs.
import { spyOn } from "bun:test";
import * as graph from "../../src/engine/graph/index.ts";

export const spyOnBuildLayer = () => spyOn(graph, "buildLayer");
