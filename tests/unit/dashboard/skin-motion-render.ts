// Drives the dashboard's expanding search box in a DOM of its own process, as theme-menu-render.ts
// does, and prints what a user would see after each step as JSON.
//
// Usage: bun skin-motion-render.ts
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import path from "node:path";

export type SearchStep = {
  step: string;
  open: boolean;
  button: string | null;
  field: string | null;
  value: string | null;
  focus: string;
};
export type SkinMotionReport = { steps: SearchStep[] };

type El = {
  tagName: string;
  value?: string;
  getAttribute(name: string): string | null;
  querySelector(selector: string): El | null;
  dispatchEvent(event: unknown): boolean;
  appendChild(child: El): void;
  click(): void;
};
type EventInit = { bubbles: boolean; key?: string };
type Dom = {
  document: {
    body: El;
    activeElement: El | null;
    createElement(tag: string): El;
  };
  PointerEvent: new (type: string, init: EventInit) => unknown;
  KeyboardEvent: new (type: string, init: EventInit) => unknown;
  Event: new (type: string, init: EventInit) => unknown;
  IS_REACT_ACT_ENVIRONMENT?: boolean;
};

const settle = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));

async function main(): Promise<void> {
  GlobalRegistrator.register({ url: "http://127.0.0.1/" });
  const { MotionGlobalConfig } = await import("motion/react");
  MotionGlobalConfig.skipAnimations = true;
  const web = path.join(
    import.meta.dir,
    "..",
    "..",
    "..",
    "src",
    "dashboard",
    "web",
  );
  const [{ ExpandingSearch }, { createRoot }, react] = await Promise.all([
    import(path.join(web, "ui", "ExpandingSearch.tsx")),
    import("react-dom/client"),
    import("react"),
  ]);
  const { act, createElement, useState } = react;
  const dom = globalThis as unknown as Dom;
  dom.IS_REACT_ACT_ENVIRONMENT = true;
  const { document, PointerEvent, KeyboardEvent, Event } = dom;

  function Harness({ initial }: { initial: string }) {
    const [value, setValue] = useState(initial);
    return createElement(ExpandingSearch, {
      label: "Search issues",
      placeholder: "Search…",
      value,
      onValueChange: setValue,
    });
  }

  const steps: SearchStep[] = [];
  const mount = async (initial: string) => {
    const root = document.createElement("div");
    document.body.appendChild(root);
    await act(async () =>
      createRoot(root).render(createElement(Harness, { initial })),
    );
    await settle();
    return root;
  };
  const record = (root: El, step: string) => {
    const button = root.querySelector("button[aria-expanded]");
    const field = root.querySelector("input");
    const active = document.activeElement;
    steps.push({
      step,
      open:
        root.querySelector("[data-open]")?.getAttribute("data-open") === "true",
      button: button?.getAttribute("aria-label") ?? null,
      field: field?.getAttribute("aria-label") ?? null,
      value: field?.value ?? null,
      focus:
        active === field && field
          ? "field"
          : active === button && button
            ? "button"
            : `elsewhere:${(active?.tagName ?? "none").toLowerCase()}`,
    });
  };
  const act0 = async (fn: () => void) => {
    await act(async () => fn());
    await settle();
  };
  const type = (root: El, text: string) => {
    const input = root.querySelector("input")!;
    Object.getOwnPropertyDescriptor(
      Object.getPrototypeOf(input),
      "value",
    )?.set?.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const outside = () =>
    document.body.dispatchEvent(
      new PointerEvent("pointerdown", { bubbles: true }),
    );
  const escape = (root: El) =>
    root
      .querySelector("input")!
      .dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, key: "Escape" }),
      );

  const root = await mount("");
  record(root, "closed");
  await act0(() => root.querySelector("button[aria-expanded]")!.click());
  record(root, "expanded");
  await act0(() => type(root, "badge"));
  await act0(outside);
  record(root, "outside click with a query");
  await act0(() => escape(root));
  record(root, "escape");
  await act0(() => root.querySelector("button[aria-expanded]")!.click());
  await act0(outside);
  record(root, "outside click when empty");
  await act0(() => root.querySelector("button[aria-expanded]")!.click());
  await act0(() =>
    root.querySelector("button[aria-label='Close search']")!.click(),
  );
  record(root, "close button");

  const restored = await mount("restored query");
  record(restored, "restored");
  await act0(outside);
  record(restored, "restored after outside click");

  process.stdout.write(JSON.stringify({ steps } satisfies SkinMotionReport));
  process.exit(0);
}

main().catch((e: unknown) => {
  process.stderr.write(
    `${e instanceof Error ? (e.stack ?? e.message) : String(e)}\n`,
  );
  process.exit(1);
});
