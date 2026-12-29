// The one rule of how a run or a planner's session was billed, and the one of who served it: each line of their order, and the words that name each answer.
import { expect, setDefaultTimeout, test } from "bun:test";
import { BILLED_AS, billedName, billedOf, type BillingSource } from "../../../src/dashboard/record/index.ts";
import { servedBy, type VendorSource } from "../../../src/dashboard/record/ran-on.ts";

setDefaultTimeout(30_000);

const BILLINGS = ["subscription", "api", null] as const;
const of = (billing: BillingSource["billing"], provider: string | null) => billedOf({ billing, provider });

test("a local provider is local, whatever billing says", () => {
  for (const billing of BILLINGS) expect(of(billing, "local")).toEqual({ billed_as: "local", api: null });
});

test("a custom endpoint is an API of that name, whatever billing says", () => {
  for (const billing of BILLINGS) expect(of(billing, "customEndpoint")).toEqual({ billed_as: "api", api: "Custom endpoint" });
});

test("OpenRouter is its API, whatever billing says", () => {
  for (const billing of BILLINGS) expect(of(billing, "openrouter")).toEqual({ billed_as: "api", api: "OpenRouter API" });
});

test("a run billed by the API is its vendor's, or the API alone with no vendor known", () => {
  expect(of("api", "firstParty")).toEqual({ billed_as: "api", api: "Anthropic API" });
  for (const provider of [null, "some-cloud"]) expect(of("api", provider)).toEqual({ billed_as: "api", api: "API" });
});

test("a subscription is one, and any other billing is not recorded", () => {
  for (const provider of [null, "firstParty", "some-cloud"]) {
    expect(of("subscription", provider)).toEqual({ billed_as: "subscription", api: null });
    expect(of(null, provider)).toEqual({ billed_as: "not_recorded", api: null });
  }
});

test("each kind has a name of its own", () => {
  expect(BILLED_AS.map((billed_as) => billedName({ billed_as }))).toEqual(["Subscription", "API", "Local", "Not recorded"]);
});

test("every API has the one name, a custom endpoint and an API with no vendor known included", () => {
  for (const provider of ["firstParty", "openrouter", "customEndpoint", null]) expect(billedName(of("api", provider))).toBe("API");
});

const HOSTS = ["one-host", "another-host", null] as const;
const SUBSCRIPTION_VENDORS = new Map([["one-host", "anthropic"], ["another-host", "openai"]]);
const vendorOf = (source: VendorSource) => servedBy(source, SUBSCRIPTION_VENDORS);
const eachVendor = (provider: string | null, billings: readonly BillingSource["billing"][] = BILLINGS) => new Set(billings.flatMap((billing) => HOSTS.map((host) => vendorOf({ provider, billing, host }))));

test("a provider alone says who served the run, whatever its billing and its host", () => {
  const SERVED = { local: "Local", customEndpoint: "Custom endpoint", openrouter: "OpenRouter", firstParty: "Anthropic", gemini: "Google", "some-cloud": "some-cloud" };
  for (const [provider, vendor] of Object.entries(SERVED)) expect(eachVendor(provider)).toEqual(new Set([vendor]));
});

test("a subscription with no provider recorded was served by the vendor its host signs in with", () => {
  expect(HOSTS.map((host) => vendorOf({ provider: null, billing: "subscription", host }))).toEqual(["Anthropic", "OpenAI", null]);
  expect(vendorOf({ provider: null, billing: "subscription", host: "a-host-that-states-none" })).toBeNull();
});

test("any other run with no provider has no vendor recorded", () => {
  expect(eachVendor(null, ["api", null])).toEqual(new Set([null]));
});
