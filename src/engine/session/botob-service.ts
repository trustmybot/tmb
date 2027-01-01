import type { BotobDeliveryState, Session, Store } from "../record/index.ts";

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
  readonly status: "not_enrolled" | "target_changed";
} | {
  readonly recipient: string;
  readonly status: "queued" | "duplicate";
  readonly delivery: BotobServiceDelivery;
  readonly serverReady?: boolean;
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
  consumeEnrollment?: (store: Store, session: Session, scope: string) => void;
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
