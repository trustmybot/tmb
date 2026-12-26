// The build of a repo's base layer by the process that holds the project's claim, as every build a
// command makes is: it marks the repo as being built and keeps why a first build failed.
import { cleanMessageOf } from "../platform/index.ts";
import { indexProject, LeftToNewerReader } from "./fresh.ts";
import { type Claim, recordFirstBuild } from "./graph-tools-state.ts";
import { GraphUnusable } from "./graph-unusable.ts";
import { lacksBaseGraph } from "./missing-graph.ts";
import type { Repo } from "./repos.ts";

type IndexOptions = Parameters<typeof indexProject>[2];

/** Indexes `repo` as indexProject does, under the claim `claimed`; throws what the build throws. */
export async function buildClaimed(projectDir: string, store: Parameters<typeof indexProject>[1], repo: Repo, claimed: Claim, options: Omit<IndexOptions, "repo">): ReturnType<typeof indexProject> {
  claimed.building(repo);
  try {
    const stats = await indexProject(projectDir, store, { ...options, repo });
    keep(projectDir, repo, null);
    return stats;
  } catch (error) {
    if (!(error instanceof LeftToNewerReader) && lacksBaseGraph(projectDir, repo.name)) keep(projectDir, repo, error instanceof GraphUnusable ? error.reason : cleanMessageOf(error));
    throw error;
  } finally {
    claimed.building(null);
  }
}

function keep(projectDir: string, repo: Repo, reason: string | null): void {
  try {
    recordFirstBuild(projectDir, repo.name, reason);
  } catch {
    // A full disk fails the build and this write alike; the build's own outcome is what counts.
  }
}
