// Schema version 36: a feature branch names the code graph area it belongs to in `area`, the area's
// name as the repo's graph lists it (decision 01M8ZM09EFGR7EFPDXQRCV1MXR). The column is nullable and
// stays NULL on older feature branches: none named an area before, and one made up now would be a false
// one. No row changes, so no event is written, and a rebuild from events gives the same rows. Nothing
// here reads today's projection code, so a later change to a table never changes this step.
import type { Database } from "bun:sqlite";

/** Adds `features.area` of v36; older feature branches keep NULL in it. */
export function upgradeFeatureArea(db: Database): void {
  db.run("ALTER TABLE features ADD COLUMN area TEXT");
}
