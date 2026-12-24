// The machine's name and the project's account as the dashboard's header shows them.
import { expect, setDefaultTimeout, test } from "bun:test";
import { accountLogins, machineName, withAccountLogins } from "../../../src/dashboard/routes/identity.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

test.each([
  ["Anns-MacBook-Pro.local", "Anns-MacBook-Pro"],
  ["build-box", "build-box"],
  ["ci.local.example.com", "ci.local.example.com"],
])("%s reads as %s", (hostname, shown) => {
  expect(machineName(hostname)).toBe(shown);
});

test("an account of one login or several names each login, and none when it is not set", () => {
  expect([accountLogins(null), accountLogins("octo-cat"), accountLogins(["octo-cat", "Mona"])]).toEqual([[], ["octo-cat"], ["octo-cat", "Mona"]]);
});

test("the account's logins join the names that lack them, whatever their case, in the order of the letters", () => {
  expect(withAccountLogins(["mona", "Zax"], null)).toEqual(["mona", "Zax"]);
  expect(withAccountLogins(["mona", "Zax"], "zax")).toEqual(["mona", "Zax"]);
  expect(withAccountLogins(["mona", "Zax"], ["ZAX", "ann", "octo-cat"])).toEqual(["ann", "mona", "octo-cat", "Zax"]);
  expect(withAccountLogins([], ["octo-cat", "ann"])).toEqual(["ann", "octo-cat"]);
});
