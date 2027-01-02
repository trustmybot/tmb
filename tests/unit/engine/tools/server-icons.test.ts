import { expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { SERVER_ICONS } from "../../../../src/engine/tools/server-icons.ts";
import { SRC } from "../../../lib/paths.ts";

setDefaultTimeout(30_000);

test("server icons embed the light and dark dashboard marks", () => {
  expect(SERVER_ICONS.map(({ theme }) => theme)).toEqual(["light", "dark"]);
  for (const { mimeType, src, theme } of SERVER_ICONS) {
    const filename = `trustmybot-mark-${theme}.svg`;
    const engineMark = readFileSync(path.join(SRC, "engine", "tools", "icons", filename));
    const dashboardMark = readFileSync(path.join(SRC, "dashboard", "web", "assets", filename));
    const prefix = "data:image/svg+xml;base64,";

    expect(mimeType).toBe("image/svg+xml");
    expect(src).toStartWith(prefix);
    expect(Buffer.from(src.slice(prefix.length), "base64")).toEqual(engineMark);
    expect(engineMark).toEqual(dashboardMark);
  }
});
