import type { BotobDeliveryState } from "../record/index.ts";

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
