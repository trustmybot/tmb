// The starry night background: by night Van Gogh's painting, moving along its own brush strokes and
// still on request or without WebGL, by day the drawn sky; the scan within its size budget with its
// source and licence recorded; and the moon and the swirl in view on every screen.
import { beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import type { StarryNightReport } from "./starry-night-render.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const WEB = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web");
const ASSETS = path.join(WEB, "assets");
const IMAGE = path.join(ASSETS, "the-starry-night.avif");
/** The most the painting may weigh, since the browser fetches it whole. */
const IMAGE_BUDGET_BYTES = 600_000;

/** Places on the painting, in shares of its width and height. */
const MOON = { left: 0.79, right: 1, top: 0.02, bottom: 0.33 };
const SWIRL = { left: 0.36, right: 0.66, top: 0.14, bottom: 0.52 };

type Painting = {
  PAINTING_RATIO: number;
  paintingCrop(ratio: number): { left: number; top: number; width: number; height: number };
  flowAt(u: number, v: number): [number, number];
};
const { PAINTING_RATIO, paintingCrop, flowAt } = (await import(path.join(WEB, "ui", "painting.ts"))) as Painting;

describe("what the starry night background shows", () => {
  let report: StarryNightReport;
  beforeAll(async () => {
    const proc = Bun.spawn(["bun", path.join(import.meta.dir, "starry-night-render.ts")], { stdout: "pipe", stderr: "pipe" });
    const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    if (code !== 0) throw new Error(`starry-night-render.ts exited ${code}: ${err}`);
    report = JSON.parse(out) as StarryNightReport;
  });

  test("by night it is the painting, its sky moving", () => {
    expect(report.night).toMatchObject({ background: "stars", image: "the-starry-night.avif", scene: "painting" });
    expect(new Set(report.night.phases).size).toBeGreaterThan(1);
  });

  test("under reduced motion it is the painting itself, with nothing drawn over it", () => {
    expect(report.nightCalm).toMatchObject({ background: "stars", image: "the-starry-night.avif", scene: null, phases: [] });
  });

  test("without WebGL it is the still painting by night, and the static background by day as before", () => {
    expect(report.nightNoWebGl).toMatchObject({ background: "stars", image: "the-starry-night.avif", scene: null });
    expect(report.dayNoWebGl).toMatchObject({ background: "static", image: null, scene: null });
  });

  test("by day it is the drawn sky, also after a switch from night", () => {
    expect(report.day).toMatchObject({ background: "stars", image: null, scene: "stars" });
    expect(report.nightThenDay).toMatchObject({ background: "stars", image: null, scene: "stars" });
  });

  test("another background never asks for the painting", () => {
    expect(report.nightAurora).toMatchObject({ background: "aurora", image: null, scene: "aurora" });
  });
});

describe("the scan of the painting", () => {
  test("is within its size budget", () => {
    expect(statSync(IMAGE).size).toBeLessThanOrEqual(IMAGE_BUDGET_BYTES);
  });

  test("has its source, licence and download date recorded beside it", () => {
    const record = readFileSync(path.join(ASSETS, "the-starry-night.txt"), "utf8");
    expect(record).toContain("https://commons.wikimedia.org/wiki/File:Van_Gogh_-_Starry_Night_-_Google_Art_Project.jpg");
    expect(record).toContain('License "Public domain"');
    expect(record).toMatch(/on \d{4}-\d{2}-\d{2}/);
  });
});

describe("the part of the painting in view", () => {
  const screens = { "14-inch": 1512 / 982, "laptop window": 1440 / 900, "25-inch": 2560 / 1440, ultrawide: 3440 / 1440, square: 1, "half a screen": 1280 / 1440 };

  test.each(Object.entries(screens))("covers the window unstretched, with the moon and the swirl in it: %s", (_, ratio) => {
    const crop = paintingCrop(ratio);
    expect(Math.max(crop.width, crop.height)).toBe(1);
    expect((crop.width / crop.height) * PAINTING_RATIO).toBeCloseTo(ratio, 6);
    for (const place of [MOON, SWIRL]) {
      expect(place.left).toBeGreaterThanOrEqual(crop.left);
      expect(place.right).toBeLessThanOrEqual(crop.left + crop.width);
      expect(place.top).toBeGreaterThanOrEqual(crop.top);
      expect(place.bottom).toBeLessThanOrEqual(crop.top + crop.height);
    }
  });
});

describe("the flow of the sky", () => {
  const STEP = 1 / 80;
  const places = Array.from({ length: 81 }, (_, i) => i * STEP).flatMap((u) => Array.from({ length: 81 }, (_, i) => [u, i * STEP] as const));

  test("is never faster than its full speed, so no stroke strays further than the travel", () => {
    for (const [u, v] of places) expect(Math.hypot(...flowAt(u, v))).toBeLessThanOrEqual(1 + 1e-9);
  });

  test("leaves the cypress, the village, the hills and the picture's edges still", () => {
    for (const [u, v] of [[0.19, 0.6], [0.19, 0.2], [0.55, 0.85], [0.7, 0.7], [0.95, 0.6]] as const) expect(flowAt(u, v)).toEqual([0, 0]);
    for (const [u, v] of places.filter(([u, v]) => u === 0 || v === 0 || u === 1 || v === 1)) expect(flowAt(u, v)).toEqual([0, 0]);
  });

  test("turns the moon, the big star and the swirl about their middles", () => {
    for (const [x, y, r] of [[0.925, 0.173, 0.05], [0.352, 0.538, 0.05], [0.5125, 0.325, 0.09]] as const) {
      const turns = [0, 1, 2, 3].map((quarter) => {
        const [ax, ay] = [Math.cos((quarter * Math.PI) / 2), Math.sin((quarter * Math.PI) / 2)];
        const [dx, dy] = flowAt(x + r * ax, y + r * ay * PAINTING_RATIO);
        return ax * dy - ay * dx;
      });
      expect(Math.min(...turns.map(Math.abs))).toBeGreaterThan(0.3);
      expect(new Set(turns.map(Math.sign)).size).toBe(1);
    }
  });
});
