import type { BotobDeliveryState, SessionFacts, Store } from "../record/index.ts";

export type BotobServiceTarget = {
  readonly name: string;
  readonly bindingRef: string;
};

export type BotobServiceDelivery = BotobDeliveryState;

export type BotobServiceUnavailable = {
  readonly recipient: string;
  readonly status: "unauthorized" | "unknown" | "not_sent";
};

export type BotobEnqueueResult = BotobServiceUnavailable | {
  readonly recipient: string;
  /** `not_submitted`: BoToB recorded nothing of the request and takes the same one again, with the same event key. */
  readonly status: "not_enrolled" | "target_changed" | "not_submitted";
} | {
  readonly recipient: string;
  readonly status: "queued" | "duplicate";
  readonly delivery: BotobServiceDelivery;
};

export type BotobReceiptResult = BotobServiceUnavailable | {
  readonly recipient: string;
  readonly status: "recorded";
  readonly delivery: BotobServiceDelivery;
};

export type BotobService = {
  notify(eventKey: string, recipients: readonly BotobServiceTarget[]): readonly BotobEnqueueResult[];
  receipt(eventKey: string, names: readonly string[]): readonly BotobReceiptResult[];
};

type ReservedWriter = { service: BotobService; release: () => void };

export type BotobServiceProvider = ((scope: string) => BotobService | undefined) & {
  reserveWriter?: (scope: string) => ReservedWriter | undefined;
  receiptLookup?: (scope: string) => Pick<BotobService, "receipt"> | undefined;
  /** Asks BoToB to start its server again for the wakes that wait. Never sends one; only a receipt tells what became of it. */
  resumeDelivery?: (scope: string) => void;
  consumeEnrollment?: (store: Store, session: SessionFacts, scope: string) => void;
};

export function serviceAt(provider: BotobServiceProvider, scope: string): BotobService | undefined {
  try {
    return provider(scope);
  } catch {
    return undefined;
  }
}

export function receiptsAt(provider: BotobServiceProvider, scope: string): Pick<BotobService, "receipt"> | undefined {
  try {
    return provider.receiptLookup === undefined ? provider(scope) : provider.receiptLookup(scope);
  } catch {
    return undefined;
  }
}

/** Runs `action` with a provider that reserves the writer at the first service asked for, and keeps it until `action` ends. */
export function withReservedWriter<T>(provider: BotobServiceProvider | undefined, action: (provider?: BotobServiceProvider) => T): T {
  const reserve = provider?.reserveWriter;
  if (reserve === undefined) return action(provider);
  let reservation: ReservedWriter | undefined;
  let reservedScope: string | undefined;
  const scoped: BotobServiceProvider = (scope) => {
    if (reservedScope === undefined) {
      reservedScope = scope;
      reservation = reserve(scope);
    }
    return scope === reservedScope ? reservation?.service : undefined;
  };
  scoped.consumeEnrollment = provider?.consumeEnrollment;
  scoped.receiptLookup = provider?.receiptLookup;
  scoped.resumeDelivery = provider?.resumeDelivery;
  try {
    return action(scoped);
  } finally {
    const held = reservation;
    reservation = undefined;
    try {
      held?.release();
    } catch {
      // The recorded outcome still holds if an interrupted lock needs operator recovery.
    }
  }
}
