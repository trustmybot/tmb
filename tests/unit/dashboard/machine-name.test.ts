// The machine's name and the project's account as the dashboard's header shows them.
import { expect, setDefaultTimeout, test } from "bun:test";
import { ALL_ACCOUNTS } from "../../../src/account-choice.ts";
import { accountLogins, allAccountsChosen, chosenAccounts, machineName, selectedAccount, withAccounts } from "../../../src/dashboard/routes/identity.ts";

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

test("the selected account is the login the page names, in any case of letters and as the setting spells it, else the first, and none when no account is set", () => {
  expect(selectedAccount(null, "mona")).toBeNull();
  expect(selectedAccount("octo-cat", null)).toBe("octo-cat");
  expect(selectedAccount("octo-cat", "mona")).toBe("octo-cat");
  expect(selectedAccount(["octo-cat", "Mona"], null)).toBe("octo-cat");
  expect(selectedAccount(["octo-cat", "Mona"], "MONA")).toBe("Mona");
  expect(selectedAccount(["octo-cat", "Mona"], "ann")).toBe("octo-cat");
  expect(selectedAccount(["octo-cat", "Mona"], "")).toBe("octo-cat");
});

test("every account is chosen by the reserved value alone, and only where an account is set; then no login is selected", () => {
  expect(allAccountsChosen(["octo-cat", "Mona"], ALL_ACCOUNTS)).toBe(true);
  expect(allAccountsChosen("octo-cat", ALL_ACCOUNTS)).toBe(true);
  expect(allAccountsChosen(null, ALL_ACCOUNTS)).toBe(false);
  expect(allAccountsChosen(["octo-cat", "Mona"], "Mona")).toBe(false);
  expect(allAccountsChosen(["octo-cat", "Mona"], null)).toBe(false);
  expect(selectedAccount(["octo-cat", "Mona"], ALL_ACCOUNTS)).toBeNull();
  expect(selectedAccount("octo-cat", ALL_ACCOUNTS)).toBeNull();
  expect(selectedAccount(null, ALL_ACCOUNTS)).toBeNull();
});

test("the chosen accounts are the selected login, every login under the reserved value, and none when no account is set", () => {
  expect(chosenAccounts(null, null)).toEqual([]);
  expect(chosenAccounts(null, ALL_ACCOUNTS)).toEqual([]);
  expect(chosenAccounts(["octo-cat", "ann"], "ANN")).toEqual(["ann"]);
  expect(chosenAccounts(["octo-cat", "ann"], null)).toEqual(["octo-cat"]);
  expect(chosenAccounts(["octo-cat", "ann"], ALL_ACCOUNTS)).toEqual(["octo-cat", "ann"]);
});

test("the chosen accounts join the names that lack them, whatever their case, in the order of the letters", () => {
  expect(withAccounts(["mona", "Zax"], [])).toEqual(["mona", "Zax"]);
  expect(withAccounts(["mona", "Zax"], ["zax"])).toEqual(["mona", "Zax"]);
  expect(withAccounts(["mona", "Zax"], chosenAccounts(["octo-cat", "ann"], "ANN"))).toEqual(["ann", "mona", "Zax"]);
  expect(withAccounts([], chosenAccounts(["octo-cat", "ann"], null))).toEqual(["octo-cat"]);
  expect(withAccounts(["mona", "Ann"], chosenAccounts(["octo-cat", "ann"], ALL_ACCOUNTS))).toEqual(["Ann", "mona", "octo-cat"]);
});
