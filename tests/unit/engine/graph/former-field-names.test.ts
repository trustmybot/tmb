// A code-graph released before v0.1.0-dev.44.gh122 answers the former field names, and a machine may still
// hold one: tmb reads the same from it as from the release it is built on. The old one here is the real
// package with its answers put back to the former names, and its area write held to the former input.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import * as newest from "@trustmybot/code-graph";
import { readsInNewNames } from "../../../../src/engine/graph/former-field-names.ts";
import { gitRepo, OWN_IDENTITY } from "../../../lib/project.ts";

setDefaultTimeout(30_000);

const FORMER: Readonly<Record<string, string>> = { codeType: "lane", symbols: "placements", possibleCallers: "mayCallers", possibleCallees: "mayCallees" };

function inFormerNames(answer: unknown): unknown {
  if (Array.isArray(answer)) return answer.map(inFormerNames);
  if (answer === null || typeof answer !== "object") return answer;
  return Object.fromEntries(Object.entries(answer).map(([name, value]) => [FORMER[name] ?? name, inFormerNames(value)]));
}

const answersFormerNames = (read: (...given: never[]) => unknown) => (...given: never[]) => inFormerNames(read(...given));

const older = {
  ...newest,
  find: answersFormerNames(newest.find),
  listAreas: answersFormerNames(newest.listAreas),
  symbolCard: answersFormerNames(newest.symbolCard),
  lookupSymbol: answersFormerNames(newest.lookupSymbol),
  upsertArea: (...[db, actor, input, commit]: Parameters<typeof newest.upsertArea>) => {
    if ("symbols" in input) throw new Error("unknown field symbols");
    const result = newest.upsertArea(db, actor, input, commit);
    return "reason" in result ? { reason: result.reason.replace("these symbols are not in", "these placements name no symbol of") } : inFormerNames(result);
  },
} as unknown as typeof newest;

const ACTOR = { kind: "human" } as const;
const PLACED = { path: "src/cart.ts", qualifiedName: "cartTotal" };
let project: string;
let db: ReturnType<typeof newest.openGraphDb>;

beforeAll(async () => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-former-fields-")));
  gitRepo(project, { "src/cart.ts": "export function cartTotal() { return 1; }\n", "tests/cart.test.ts": 'import { cartTotal } from "../src/cart";\nexport function checkCart() { return cartTotal(); }\n' }, "main", OWN_IDENTITY);
  db = newest.openGraphDb(project);
  await newest.buildLayer(db, project, "HEAD", newest.BASE_LAYER);
});

afterAll(() => {
  db.close();
  rmSync(project, { recursive: true, force: true });
});

describe.each([
  ["the newest code-graph", newest],
  ["one that answers the former names", older],
])("%s", (_name, codeGraph) => {
  const reads = readsInNewNames(() => codeGraph);

  test("writes an area by its symbols and lists it with them", () => {
    const written = reads.upsertArea(db, ACTOR, { name: "billing", purpose: "Invoices.", include: [], exclude: [], symbols: [PLACED] }, "HEAD");
    expect(written).toMatchObject({ area: { name: "billing", symbols: [{ ...PLACED, present: true }] } });
    const billing = reads.listAreas(db).find(({ name }) => name === "billing")!;
    expect(billing.symbols).toMatchObject([{ ...PLACED, present: true }]);
    expect(billing).not.toHaveProperty("placements");
  });

  test("refuses a symbol that is not in the code with the same words", () => {
    const refused = reads.upsertArea(db, ACTOR, { name: "other", purpose: "x", include: [], exclude: [], symbols: [{ path: "src/cart.ts", qualifiedName: "gone" }] }, "HEAD");
    expect("reason" in refused && refused.reason).toStartWith("these symbols are not in ");
  });

  test("says of a hit and of a card whether it is test code, and lists a card's possible callers", () => {
    const hits = reads.find(db, newest.BASE_LAYER, "checkCart", 5);
    expect(hits).toContainEqual(expect.objectContaining({ kind: "symbol", name: "checkCart", codeType: "test" }));
    const card = reads.lookupSymbol(db, newest.BASE_LAYER, "cartTotal").cards[0]!;
    expect(card).toMatchObject({ codeType: "product", possibleCallers: [], possibleCallees: [], more: { possibleCallers: 0, possibleCallees: 0 } });
  });
});

// The shape of v0.1.0-dev.45.gh124: an area also lists its symbols under the former name, with a toJSON of its own.
test("an answer with both names reads as the new one alone, and an area written back gives one input", () => {
  const symbols = [{ ...PLACED, present: true }];
  const placements = Object.defineProperty([...symbols], "toJSON", { value: (key: string) => (key === "placements" ? undefined : [...symbols]) });
  const area = { name: "billing", purpose: "Invoices.", include: [], exclude: [], symbols, placements };
  const hit = Object.defineProperty({ kind: "symbol", name: "cartTotal", codeType: "product" }, "lane", { value: "product", enumerable: false });
  const inputs: object[] = [];
  const both = {
    listAreas: () => [area],
    find: () => [hit],
    upsertArea: (_db: unknown, _actor: unknown, input: object) => {
      inputs.push(input);
      return { area };
    },
  } as unknown as typeof newest;
  const reads = readsInNewNames(() => both);

  const [read] = reads.listAreas(db);
  expect<unknown>(read).toStrictEqual({ name: "billing", purpose: "Invoices.", include: [], exclude: [], symbols });
  expect(JSON.parse(JSON.stringify(read)).symbols).toEqual(symbols);
  expect<unknown>(reads.find(db, newest.BASE_LAYER, "cartTotal")).toStrictEqual([{ kind: "symbol", name: "cartTotal", codeType: "product" }]);

  // As tmb reads it, then as the package itself answers it.
  for (const given of [read!, area]) reads.upsertArea(db, ACTOR, { ...given, parent: undefined }, "HEAD");
  expect(inputs).toHaveLength(2);
  for (const input of inputs) {
    expect(input).not.toHaveProperty("symbols");
    expect(input).toMatchObject({ placements: symbols });
  }
});
