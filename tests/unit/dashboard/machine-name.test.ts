// The machine's name and the project's account as the dashboard's header shows them.
import { expect, setDefaultTimeout, test } from "bun:test";
import { accountLogins, machineName, selectedAccount, withSelectedAccount } from "../../../src/dashboard/routes/identity.ts";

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

test("the selected account alone joins the names that lack it, whatever its case, in the order of the letters", () => {
  expect(withSelectedAccount(["mona", "Zax"], null)).toEqual(["mona", "Zax"]);
  expect(withSelectedAccount(["mona", "Zax"], "zax")).toEqual(["mona", "Zax"]);
  expect(withSelectedAccount(["mona", "Zax"], selectedAccount(["octo-cat", "ann"], "ANN"))).toEqual(["ann", "mona", "Zax"]);
  expect(withSelectedAccount([], selectedAccount(["octo-cat", "ann"], null))).toEqual(["octo-cat"]);
});
