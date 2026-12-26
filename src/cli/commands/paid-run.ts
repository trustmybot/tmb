// A run of `tmb role start` that the user's own API key pays for (ADAPTERS.md, "A role on the user's own API key"): the
// proof that the key pays, and, for a host that has no limit for money, the prices its limit needs and the watch that keeps it.
import type { ApiKeyRule, HostRunReader, PaidUse, SessionLook, SpendingWatch } from "../../adapters/index.ts";
import { type HostRunReading, openProjectStore, type PriceRow, pricesModel, runningName, spentOf } from "../../engine/index.ts";
import { copyPrices, type CopyPricesOptions } from "../../syncer/index.ts";

/** Why tmb ends a run, or takes it as stopped when it ended by itself. */
export type PaidStop = { readonly cause: "failed" | "max_budget"; readonly detail: string };

/** How often a run's spending is read while it goes on. */
export const WATCH_EVERY_MS = 1_000;
/** How long a run may go on while tmb can read no session of it that says who serves it: its limit then sees nothing. */
const UNSEEN_MAX_MS = 60_000;

const COPY_TRIES = 3;
const COPY_RETRY_MS = 3_000;

/** How a start copies the prices it needs; `retryMs` stands in for the wait between two tries. */
export type NeededPrices = { readonly copiesPrices: boolean; readonly copy?: CopyPricesOptions & { readonly retryMs?: number } };

const dollars = (usd: number): string => `$${Number(usd.toFixed(6))}`;

/** The project's prices of `models` as `provider` serves them. Throws when the record does not open. */
function heldPrices(projectDir: string, models: readonly string[], provider: string): PriceRow[] {
  const opened = openProjectStore(projectDir, { create: false });
  if (!opened.ok) throw opened.error;
  try {
    return opened.store.prices.pricesOf(models, provider);
  } finally {
    opened.store.close();
  }
}

/** Has the next copies look for the prices of `model`, `tmb sync prices` by the user's own hand included. */
function wantPrices(projectDir: string, model: string, provider: string): void {
  const opened = openProjectStore(projectDir, { create: false });
  if (!opened.ok) throw opened.error;
  try {
    opened.store.prices.want(provider, model);
  } finally {
    opened.store.close();
  }
}

/**
 * Why a run on `model` cannot start with a limit tmb keeps; null when the project holds its prices, copied now where this
 * build copies them. GitHub's first answer is sometimes a 503, so a file that could not be read is asked for again.
 */
export async function noPriceRefusal(projectDir: string, host: string, { provider, vendor }: SpendingWatch, model: string | undefined, prices?: NeededPrices): Promise<string | null> {
  if (model === undefined) return `the role names no model on ${host}, so nothing could price its run and keep its limit; name one with --model or in the role's pair in role_models`;
  const isPriced = () => pricesModel(model, heldPrices(projectDir, [model], provider), provider, new Date());
  if (isPriced()) return null;
  wantPrices(projectDir, model, provider);
  let failure = "";
  if (prices?.copiesPrices) {
    const { retryMs = COPY_RETRY_MS, ...copy } = prices.copy ?? {};
    for (let tries = 1; ; tries += 1) {
      const copied = await copyPrices(projectDir, copy);
      if (isPriced()) return null;
      failure = copied.ok ? "" : ` (${copied.why})`;
      if (copied.ok || tries === COPY_TRIES) break;
      await Bun.sleep(retryMs);
    }
  }
  return `this project holds no ${vendor} price for ${model}, so nothing could keep the run's limit and ${host} was not started${failure}; run \`${runningName()} sync prices\`, then start it again`;
}

type PaidRunParts = {
  readonly projectDir: string;
  /** The host's name. */
  readonly host: string;
  readonly rule: ApiKeyRule;
  readonly maxUsd: number;
  /** The provider the command set the host to, for a host whose session names it. */
  readonly paidProvider?: string;
  readonly reader: HostRunReader;
  /** When the run began, for one that goes on with an earlier one's session. */
  readonly since?: string;
  /** A clock in milliseconds that never goes back. */
  readonly now?: () => number;
};

/** One paid run while it goes on and at its end: each check answers why the run is to be ended, or undefined. */
export class PaidRun {
  private stop: PaidStop | undefined;
  private use: PaidUse = { provider: null, cost: null };
  private readUse: (() => SessionLook) | undefined;
  private prices: PriceRow[] = [];
  /** Whether the last look could read a session that names who serves it. */
  private isSeen = false;
  /** When it last could, or the run's first tick. */
  private seenAt: number | undefined;
  private readonly now: () => number;

  constructor(private readonly parts: PaidRunParts) {
    this.now = parts.now ?? (() => performance.now());
  }

  /** After each line of the host's output: the sign-in it named. */
  afterLine(): PaidStop | undefined {
    const { rule, host, reader } = this.parts;
    const source = reader.apiKeySource?.();
    if (rule.source === undefined || source === undefined || source === rule.source) return this.stop;
    return (this.stop ??= failed(`${host} signed in with ${source === null ? "a source it does not name" : JSON.stringify(source)} and not with the key in ${rule.variable}, so tmb ended it`));
  }

  /** Every WATCH_EVERY_MS: who serves the session, and what the run has used of its limit. */
  onTick(): PaidStop | undefined {
    const { rule, maxUsd } = this.parts;
    if (rule.spending === undefined || this.stop !== undefined) return this.stop;
    const isNew = this.readSession();
    const now = this.now();
    this.seenAt ??= now;
    if (!this.isSeen) return now - this.seenAt < UNSEEN_MAX_MS ? undefined : (this.stop = failed(`${this.whyUnseen()}, so nothing could keep its limit and tmb ended it`));
    this.seenAt = now;
    if (!isNew) return undefined;
    this.stop = this.otherProvider();
    if (this.stop !== undefined) return this.stop;
    const spent = this.spent(rule.spending);
    if ("unpriced" in spent) return (this.stop = failed(`the run used the model ${spent.unpriced}, whose use the ${rule.spending.vendor} prices this project holds do not cover, so nothing could keep its limit and tmb ended it`));
    return spent.usd < maxUsd ? undefined : (this.stop = this.overLimit(spent.usd));
  }

  /** Once the host ended with `exitCode`. A run that ended well before tmb could end it at its limit did its work, so it is not stopped. */
  atEnd(exitCode: number, { report }: HostRunReading): PaidStop | undefined {
    const { rule, host, reader } = this.parts;
    if (this.stop?.cause === "failed") return this.stop;
    if (rule.spending !== undefined) this.readSession();
    if (exitCode !== 0 && this.stop !== undefined) return this.atLimit(this.stop);
    const other = this.otherProvider();
    if (other !== undefined) return other;
    if (rule.spending !== undefined && !this.isSeen) {
      const unproven = this.use.provider === null ? `, and nothing shows that it used the key in ${rule.variable}` : "";
      return failed(`${this.whyUnseen()}, so tmb could not see what it used${unproven}${report.error === null ? "" : `; ${host} reported: ${report.error}`}`);
    }
    if (report.error !== null && rule.refusesKey?.(report.error)) return failed(`${rule.spending?.vendor ?? host} refused the key in ${rule.variable}, so the run ended, and no other sign-in paid for it; set a key that works and start again`);
    if (exitCode === 0 && rule.source !== undefined && reader.apiKeySource?.() === undefined) return failed(`${host} did not say how it signed in, so nothing shows that it used the key in ${rule.variable}`);
    return undefined;
  }

  /** Why the run was ended at its limit, `stop`, with what it had used by its end where the session still shows it. */
  private atLimit(stop: PaidStop): PaidStop {
    const { spending } = this.parts.rule;
    if (spending === undefined || !this.isSeen) return stop;
    const spent = this.spent(spending);
    return "usd" in spent ? this.overLimit(spent.usd) : stop;
  }

  /** Why tmb cannot see the run's use, to go before what follows from it. */
  private whyUnseen(): string {
    const { host } = this.parts;
    if (this.readUse === undefined) return `${host} named no session of the run`;
    if (this.use.provider === null) return `${host} left no session file that names who served the run`;
    return `the session file ${host} kept of the run is gone or cannot be read`;
  }

  /** Looks at the session; false when it is as the last look left it, cannot be read, or the host named none yet. */
  private readSession(): boolean {
    const { rule, reader, since } = this.parts;
    const id = reader.hostSessionId?.() ?? null;
    if (this.readUse === undefined && id !== null) this.readUse = rule.spending?.watch(id, since);
    const look = this.readUse?.() ?? null;
    const isNew = look !== null && look !== "unchanged";
    if (isNew) this.use = look;
    this.isSeen = look !== null && this.use.provider !== null;
    return isNew;
  }

  private otherProvider(): PaidStop | undefined {
    const { rule, host, paidProvider } = this.parts;
    const { provider } = this.use;
    if (rule.spending === undefined || provider === null || provider === paidProvider) return undefined;
    return failed(`${host} ran on the provider ${JSON.stringify(provider)} and not on the one that takes the key in ${rule.variable}, so the run is stopped`);
  }

  /** The run's use at the prices held; they are read again when they do not cover it, as a model may be new to the run. */
  private spent({ provider }: SpendingWatch): ReturnType<typeof spentOf> {
    const { cost } = this.use;
    const spent = spentOf(cost, this.prices, provider);
    if ("usd" in spent) return spent;
    try {
      this.prices = heldPrices(this.parts.projectDir, (cost ?? []).map(({ model }) => model), provider);
    } catch {
      return spent;
    }
    return spentOf(cost, this.prices, provider);
  }

  private overLimit(usd: number): PaidStop {
    return { cause: "max_budget", detail: `the run reached its limit of $${this.parts.maxUsd}: it had used ${dollars(usd)} at list prices when tmb ended it` };
  }
}

const failed = (detail: string): PaidStop => ({ cause: "failed", detail });
