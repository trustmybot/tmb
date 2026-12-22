// Schema version 44 (trustmybot/tmb#840): the vendors' published prices and the days' exchange rates,
// copied from the public price file into `prices` and `exchange_rates`, and an `amount` on runs and
// sessions for what their tokens cost. The two tables are not folded from events, so a rebuild leaves
// them alone; like `events`, triggers refuse to change or remove a row, so an old run keeps the price of
// its day. `amount` is nullable and stays NULL on every older row: nothing was priced before. No row
// changes, so no event is written. Nothing here reads today's projection code, so a later change to a
// table never changes this step.
import type { Database } from "bun:sqlite";

const PRICES_SQL = `
CREATE TABLE prices (
  id               INTEGER PRIMARY KEY,
  vendor           TEXT NOT NULL,
  model            TEXT NOT NULL,
  kind             TEXT NOT NULL,
  cache_ttl        TEXT,
  tier             TEXT NOT NULL,
  prompt_over      INTEGER,
  prompt_up_to     INTEGER,
  region           TEXT,
  amount           REAL,
  currency         TEXT NOT NULL,
  valid_from       TEXT NOT NULL,
  valid_from_basis TEXT NOT NULL,
  fetched_at       TEXT NOT NULL,
  source           TEXT NOT NULL
);
CREATE INDEX idx_prices_model ON prices(model, id);
CREATE TRIGGER prices_no_update BEFORE UPDATE ON prices
BEGIN SELECT RAISE(ABORT, 'prices are append-only: UPDATE is refused'); END;
CREATE TRIGGER prices_no_delete BEFORE DELETE ON prices
BEGIN SELECT RAISE(ABORT, 'prices are append-only: DELETE is refused'); END;

CREATE TABLE exchange_rates (
  date       TEXT PRIMARY KEY,
  base       TEXT NOT NULL,
  rates      TEXT NOT NULL CHECK (json_valid(rates) AND json_type(rates) = 'object'),
  fetched_at TEXT NOT NULL
);
CREATE TRIGGER exchange_rates_no_update BEFORE UPDATE ON exchange_rates
BEGIN SELECT RAISE(ABORT, 'exchange rates are append-only: UPDATE is refused'); END;
CREATE TRIGGER exchange_rates_no_delete BEFORE DELETE ON exchange_rates
BEGIN SELECT RAISE(ABORT, 'exchange rates are append-only: DELETE is refused'); END;

ALTER TABLE runs ADD COLUMN amount TEXT CHECK (amount IS NULL OR json_valid(amount));
ALTER TABLE sessions ADD COLUMN amount TEXT CHECK (amount IS NULL OR json_valid(amount));
`;

/** Adds the `prices` and `exchange_rates` tables and the `amount` of runs and sessions of v44; older rows keep NULL in it. */
export function upgradePrices(db: Database): void {
  db.run(PRICES_SQL);
}
