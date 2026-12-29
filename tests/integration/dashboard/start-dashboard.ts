// The dashboard started in a test's own process, with what the registered adapters state of their hosts, as `tmb dashboard` starts it.
import { HOST_ADAPTERS, subscriptionVendorsOf } from "../../../src/adapters/index.ts";
import { type Dashboard, startDashboard as start } from "../../../src/dashboard/index.ts";

export const SUBSCRIPTION_VENDORS = subscriptionVendorsOf(HOST_ADAPTERS);

export const startDashboard = (options: Omit<Parameters<typeof start>[0], "subscriptionVendors">): Dashboard => start({ ...options, subscriptionVendors: SUBSCRIPTION_VENDORS });
