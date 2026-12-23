// A stand-in for the install step of the code graph's build, which downloads a language's missing
// tool: the build itself runs, with installs left out, so no test downloads anything.
import { spyOn } from "bun:test";
import * as graph from "../../src/engine/graph/index.ts";
import { spyOnBuildLayer } from "./spy-build.ts";

export type BuildStandIn = {
  /** What each build asked for: whether to install the tools its languages miss. */
  readonly installAsked: (boolean | undefined)[];
  restore(): void;
};

/**
 * `install` runs before each build, in the place of the download. With `offerWhy`, each missing tool
 * says that reason, as after a build whose install failed.
 */
export function standInForBuild(standIn: { install?: () => void; offerWhy?: string | null } = {}): BuildStandIn {
  const build = graph.buildLayer;
  const missing = graph.missingTools;
  const installAsked: (boolean | undefined)[] = [];
  const built = spyOnBuildLayer().mockImplementation((db, repoDir, commit, layer, options) => {
    installAsked.push(options?.installTools);
    standIn.install?.();
    return build(db, repoDir, commit, layer, { ...options, installTools: false });
  });
  const offered = spyOn(graph, "missingTools").mockImplementation((...args) => {
    const real = missing(...args);
    const why = standIn.offerWhy;
    return why === undefined || why === null ? real : { ...real, offers: real.offers.map((offer) => ({ ...offer, why })) };
  });
  return {
    installAsked,
    restore() {
      built.mockRestore();
      offered.mockRestore();
    },
  };
}
