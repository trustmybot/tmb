// The machine's name as the dashboard's header shows it.
import { expect, setDefaultTimeout, test } from "bun:test";
import { machineName } from "../../../src/dashboard/routes/identity.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

test.each([
  ["Anns-MacBook-Pro.local", "Anns-MacBook-Pro"],
  ["build-box", "build-box"],
  ["ci.local.example.com", "ci.local.example.com"],
])("%s reads as %s", (hostname, shown) => {
  expect(machineName(hostname)).toBe(shown);
});
