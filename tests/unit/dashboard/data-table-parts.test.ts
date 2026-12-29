// A long DataTable drawn a part at a time: its first rows, more with each press of Show more, and a search
// and a sort over every row, those not drawn included.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, afterEach, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";

setDefaultTimeout(30_000);

type El = {
  textContent: string | null;
  querySelector(selector: string): El | null;
  querySelectorAll(selector: string): ArrayLike<El>;
  appendChild(child: El): void;
  dispatchEvent(event: Event): boolean;
  focus(): void;
  click(): void;
};
type Dom = {
  IS_REACT_ACT_ENVIRONMENT: boolean;
  document: { body: El; activeElement: El | null; createElement(tag: string): El };
  location: { hash: string };
  dispatchEvent(event: Event): boolean;
};
const dom = globalThis as unknown as Dom;

// A non-literal path keeps the pages, which the dashboard's own tsconfig checks, out of the root typecheck.
const DATA_TABLE = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "shared", "DataTable.tsx");

let react: typeof import("react");
let createRoot: (root: El) => { render(node: unknown): void; unmount(): void };
let DataTable: never;
let drawn: { root: ReturnType<typeof createRoot>; box: El };

beforeAll(async () => {
  GlobalRegistrator.register({ url: "http://127.0.0.1/#/runs" });
  dom.IS_REACT_ACT_ENVIRONMENT = true;
  react = await import("react");
  ({ createRoot } = (await import("react-dom/client")) as never);
  ({ DataTable } = (await import(DATA_TABLE)) as { DataTable: never });
});
afterEach(async () => {
  await react.act(async () => drawn.root.unmount());
  dom.location.hash = "#/runs";
});
afterAll(async () => {
  await GlobalRegistrator.unregister();
});

/** Rows "row 1" to "row <count>". */
const rowsOf = (count: number) => Array.from({ length: count }, (_, at) => ({ name: `row ${at + 1}` }));
const names = (from: number, to: number) => rowsOf(to).slice(from - 1).map(({ name }) => name);

const show = (count: number) => react.act(async () => drawn.root.render(react.createElement(DataTable, { rows: rowsOf(count), columns: [{ key: "name", header: "Name" }] } as never)));
async function draw(count: number): Promise<void> {
  const box = dom.document.createElement("div");
  dom.document.body.appendChild(box);
  drawn = { root: createRoot(box), box };
  await show(count);
}

const shown = () => Array.from(drawn.box.querySelectorAll("tbody tr"), (tr) => tr.textContent);
const moreButton = () => drawn.box.querySelector("[data-show-more]");
async function press(selector: string): Promise<void> {
  const button = drawn.box.querySelector(selector);
  if (!button) throw new Error(`no ${selector} to press`);
  await react.act(async () => {
    button.focus();
    button.click();
  });
}
const showMore = () => press("[data-show-more]");
const sort = () => press("[data-sort-target]");
async function search(text: string): Promise<void> {
  if (!drawn.box.querySelector("input")) await press("button[aria-expanded]");
  const input = drawn.box.querySelector("input")!;
  await react.act(async () => {
    // React tracks the value it last set, so the native setter makes the change visible to onChange.
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")!.set!.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const fire = (type: string) => react.act(async () => void dom.dispatchEvent(new Event(type)));

describe("a DataTable of more than 50 rows", () => {
  test("draws 50 of 120 rows, then 50 more with each press of Show more, until every row shows and the button goes", async () => {
    await draw(120);
    expect(shown()).toEqual(names(1, 50));
    expect(moreButton()?.textContent).toBe("Show more");
    await showMore();
    expect(shown()).toEqual(names(1, 100));
    await showMore();
    expect(shown()).toEqual(names(1, 120));
    expect(moreButton()).toBeNull();
  });

  test("keeps the focus on the button, and moves it to the first new row when the button goes", async () => {
    await draw(120);
    await showMore();
    expect(dom.document.activeElement?.textContent).toBe("Show more");
    await showMore();
    expect(dom.document.activeElement?.textContent).toBe("row 101");
  });

  test("finds a row that is not drawn, and starts again at 50 when the search changes", async () => {
    await draw(120);
    await showMore();
    await search("row 117");
    expect(shown()).toEqual(["row 117"]);
    expect(moreButton()).toBeNull();
    await search("");
    expect(shown()).toEqual(names(1, 50));
  });

  test("sorts every row, not only those drawn, and starts again at 50", async () => {
    await draw(120);
    await showMore();
    await sort();
    expect(shown()).toEqual(names(1, 50));
    await sort();
    expect(shown()).toEqual(names(71, 120).reverse());
  });

  test("starts again at 50 when the page's filters change, and keeps what it shows when only its rows do", async () => {
    await draw(120);
    await showMore();
    await show(121);
    expect(shown()).toEqual(names(1, 100));
    await react.act(async () => {
      dom.location.hash = "#/runs?role=worker";
      dom.dispatchEvent(new Event("hashchange"));
    });
    expect(shown()).toEqual(names(1, 50));
  });

  test("prints every row, and goes back to its part after", async () => {
    await draw(120);
    await fire("beforeprint");
    expect(shown()).toEqual(names(1, 120));
    await fire("afterprint");
    expect(shown()).toEqual(names(1, 50));
  });
});

test("a DataTable of 50 rows draws them all and offers no more", async () => {
  await draw(50);
  expect(shown()).toEqual(names(1, 50));
  expect(moreButton()).toBeNull();
});
