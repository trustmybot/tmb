// Schema version 51: a session's updated event may set its `role`, once, when a main session claims a
// worker's or a reviewer's run (trustmybot/tmb#802). No table or row changes. The step only raises the
// version, so an older tmb, whose fold refuses an updated event that sets nothing but `role`, does not
// open the record.
import type { Database } from "bun:sqlite";

export function upgradeSessionRole(_db: Database): void {}
