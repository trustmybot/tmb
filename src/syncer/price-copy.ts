// The price copy (docs/architecture/TRAJECTORY.md "Prices are copied once a day"): what is new in the
// published price file goes into the record, in a process of its own that no session waits for.
import path from "node:path";
import { newModels, openProjectStore, type PriceCopyState, type PricesAdded, PROJECT_DIR_NAME, type SplitReader, type Store, withLookedFor } from "../engine/index.ts";
import { type SpawnListener, spawnDetached } from "./listener.ts";
import { readPriceFile, type ReadPriceFileOptions } from "./price-file.ts";

/** How old the last good read is before a copy is due though no model is new. */
const COPY_EVERY_MS = 24 * 60 * 60_000;
/** How long after a try the next one waits; a model used since a good one does not wait for it. */
const RETRY_AFTER_MS = 60 * 60_000;
/** The copy's log, in the project's .tmb folder: its stdout and stderr, so the hook or command that starts it holds neither. */
const PRICE_COPY_LOG = "price-copy.log";

/** How many searched runs and sessions one transaction writes, so no other writer waits long. */
const SPLITS_PER_WRITE = 50;

export type CopyPricesOptions = ReadPriceFileOptions & {
  now?: () => Date;
  /** Finds the split of usage stored as totals only; without it none is searched for, and each run and session still waits. */
  splitsOf?: SplitReader;
};
/** `split` is how many runs and sessions stored as totals only got their parts; `splitFailure` is why that search ended early, though the prices were copied. */
export type PriceCopy = { ok: true; added: PricesAdded; split: number; splitFailure?: string } | { ok: false; why: string };

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error)).replace(/\s+/g, " ");

/**
 * Gives the runs and sessions stored as totals only the split their host still shows; returns how many
 * got one, and why it ended early when it did, since the prices are copied all the same. Each is searched
 * for once per number of the search. No transaction is open while the transcripts are read.
 */
function fillSplits(store: Store, splitsOf: SplitReader): { split: number; splitFailure?: string } {
  let split = 0;
  try {
    const waiting = store.prices.unsplitUsages();
    const found = waiting.length === 0 ? new Map() : splitsOf(waiting, store.prices.splitUsages());
    for (let at = 0; at < waiting.length; at += SPLITS_PER_WRITE) split += store.prices.settleSplits(waiting.slice(at, at + SPLITS_PER_WRITE), found);
    // Last, so a search cut short is made again.
    store.prices.noteSplitSearch();
    return { split };
  } catch (error) {
    return { split, splitFailure: `could not split the older usage: ${messageOf(error)}` };
  }
}

/** Fills in the missing splits, reads the file, then stores what is new with the time in one transaction, along with why the search failed if it did; a failed read notes only its own reason. */
async function copyInto(store: Store, { now = () => new Date(), splitsOf, ...read }: CopyPricesOptions): Promise<PriceCopy> {
  const at = now().toISOString();
  // First, since only the prices of models used with parts are copied.
  const splits = splitsOf === undefined ? { split: 0 } : fillSplits(store, splitsOf);
  // No transaction is open here, so the record is free for other writers while the network answers.
  const answer = await readPriceFile(read);
  if (!answer.ok) {
    noteFailure(store, at, answer.why);
    return answer;
  }
  try {
    return store.transaction((): PriceCopy => {
      // Read once for both, so a model used while the file was read is noted only with its rows looked up.
      // The models that made the copy due are looked for too, as a host's report may have changed them in the record since.
      const { lookedFor: held, dueFor, wanted = [] } = store.prices.copyState();
      const read = [...store.prices.modelsByProvider(), ...dueFor, ...wanted];
      const added = store.prices.addPrices(answer.file, read);
      const lookedFor = withLookedFor(held, read);
      const stillWanted = store.prices.stillWanted(wanted);
      store.prices.setCopyState({ readAt: at, triedAt: at, failure: splits.splitFailure ?? null, lookedFor, dueFor: [], ...(stillWanted.length === 0 ? {} : { wanted: stillWanted }) });
      return { ok: true, added, ...splits };
    });
  } catch (error) {
    const why = `could not store the prices: ${messageOf(error)}`;
    noteFailure(store, at, why);
    return { ok: false, why };
  }
}

function noteFailure(store: Store, at: string, why: string): void {
  store.transaction(() => store.prices.setCopyState({ ...store.prices.copyState(), triedAt: at, failure: why }));
}

/** Copies what is new in the published price file into the project's record, whatever the time of the last copy. Never makes a record, and never throws. */
export async function copyPrices(projectDir: string, options: CopyPricesOptions = {}): Promise<PriceCopy> {
  try {
    const opened = openProjectStore(projectDir, { create: false });
    if (!opened.ok) return { ok: false, why: opened.error.message };
    try {
      return await copyInto(opened.store, options);
    } finally {
      opened.store.close();
    }
  } catch (error) {
    return { ok: false, why: messageOf(error) };
  }
}

const olderThan = (at: string | null, ms: number, now: Date): boolean => at === null || now.getTime() - Date.parse(at) > ms;
const isDailyDue = (state: PriceCopyState, now: Date): boolean => olderThan(state.readAt, COPY_EVERY_MS, now) && olderThan(state.triedAt, RETRY_AFTER_MS, now);
/** Whether a model no good copy looked for may start one now: at once after a good copy, else, when the last try failed or still runs, an hour after it. */
const mayCopyEarly = (state: PriceCopyState, now: Date): boolean => state.triedAt === state.readAt || olderThan(state.triedAt, RETRY_AFTER_MS, now);

export type StartPriceCopyOptions = {
  /** The command of the build running the hook. */
  command: readonly string[];
  now?: () => Date;
  /** How the copy's process is started; detached, through the OS, unless a test stands in. */
  spawn?: SpawnListener;
};

/**
 * Starts `tmb sync prices` detached when a copy is due: once a day, when a model the record used can be
 * priced, or may be once its usage is split, and early for a model no good copy looked for at its vendor.
 * Returns whether it did. Never throws, and never waits for the copy.
 */
export function startPriceCopy(projectDir: string, { command, now = () => new Date(), spawn = spawnDetached }: StartPriceCopyOptions): boolean {
  try {
    const opened = openProjectStore(projectDir, { create: false });
    if (!opened.ok) return false;
    const { store } = opened;
    try {
      const at = now();
      // Read first without the write lock, which most hooks then never take, and the times before the used models, which cost a read of every run.
      const held = store.prices.copyState();
      if (!isDailyDue(held, at) && !mayCopyEarly(held, at)) return false;
      const used = store.prices.modelsByProvider();
      const hasDailyWork = isDailyDue(held, at) && (used.length > 0 || store.prices.unsplitUsages().length > 0);
      const isDue = (state: PriceCopyState): boolean => (hasDailyWork && isDailyDue(state, at)) || (mayCopyEarly(state, at) && newModels(state.lookedFor, used).length > 0);
      if (!isDue(held)) return false;
      // The try is noted under the write lock before the start, with the models it is due for, so hooks that run together start one copy.
      const claimed = store.transaction(() => {
        const state = store.prices.copyState();
        if (!isDue(state)) return false;
        store.prices.setCopyState({ ...state, triedAt: at.toISOString(), dueFor: newModels(state.lookedFor, used) });
        return true;
      });
      if (!claimed) return false;
      const why = spawnCopy(spawn, [...command, "sync", "prices"], projectDir);
      if (why !== null) noteFailure(store, at.toISOString(), why);
      return why === null;
    } finally {
      store.close();
    }
  } catch {
    return false;
  }
}

/** Starts the copy's process; returns why it did not start, or null when it did. */
function spawnCopy(spawn: SpawnListener, command: readonly string[], projectDir: string): string | null {
  let why = "it gave no pid";
  try {
    if (spawn(command, { cwd: projectDir, logFile: path.join(projectDir, PROJECT_DIR_NAME, PRICE_COPY_LOG) }) !== null) return null;
  } catch (error) {
    why = messageOf(error);
  }
  return `could not start ${command.join(" ")}: ${why}`;
}
