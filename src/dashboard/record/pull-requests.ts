// The features page shows each feature's pull request as the record has it: before a read, what the
// record can settle without GitHub moves, as the Human (refreshPullRequestStates). tmb's syncer is
// the one reader of a pull request's state on GitHub (trustmybot/tmb#458).
import { type Actor, refreshPullRequestStates, type Store } from "../../engine/index.ts";

export class PullRequestRefresher {
  constructor(
    private readonly store: Store,
    private readonly actor: Actor,
    private readonly projectDir: string,
  ) {}

  refresh(): void {
    refreshPullRequestStates(this.store, this.actor, this.projectDir);
  }
}
