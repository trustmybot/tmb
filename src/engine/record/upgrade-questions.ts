// Schema version 70: a `questions` table, one row per question a role asked the planner in the middle of its run, with its
// answer (trustmybot/tmb#1167). It starts empty, as no older tmb kept one, so no event is written. Nothing here reads
// today's projection code or lists, so a later change to either never changes this step.
import type { Database } from "bun:sqlite";

const QUESTIONS_SQL = `
CREATE TABLE questions (
  id          TEXT PRIMARY KEY,
  run_id      TEXT NOT NULL REFERENCES runs(id),
  question    TEXT NOT NULL CHECK (trim(question) <> ''),
  options     TEXT CHECK (options IS NULL OR json_valid(options)),
  recommended TEXT,
  asked_at    TEXT NOT NULL,
  answer      TEXT CHECK (answer IS NULL OR trim(answer) <> ''),
  answered_by TEXT,
  answered_at TEXT,
  created_by  TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  CHECK ((answer IS NULL) = (answered_by IS NULL) AND (answer IS NULL) = (answered_at IS NULL))
);
CREATE INDEX idx_questions_run ON questions(run_id, id);
CREATE UNIQUE INDEX idx_questions_open ON questions(run_id) WHERE answered_at IS NULL;
`;

/** Adds the `questions` table, empty. */
export function upgradeQuestions(db: Database): void {
  db.run(QUESTIONS_SQL);
}
