// The container engine the Linux container runs use: the whole chain (tests/chain/container.ts)
// and the whole `bun test` suite (tests/container/suite.ts).
import { spawnSync } from "node:child_process";

/** The engine named by `override`, else docker or podman, the first on the PATH; undefined when neither is. */
export function findContainerEngine(override?: string): string | undefined {
  if (override) return override;
  return ["docker", "podman"].find((name) => Bun.which(name) !== null);
}

/** Whether the engine answers: `<engine> info` exits 0, so its daemon or machine is running. */
export function containerEngineAnswers(engine: string): boolean {
  const result = spawnSync(engine, ["info"], { stdio: "ignore", timeout: 30_000 });
  return result.status === 0;
}
