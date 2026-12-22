// How the sky of The Starry Night moves: a flow field along the painting's own brush strokes, and the
// fragment shader that slides the image along it and back to where it was, in a loop.

/** The painting's width over its height. */
export const PAINTING_RATIO = 2560 / 2034;
/** The corner of the painting that stays in view: the moon's, with the whole sky above the hills. */
export const PAINTING_ANCHOR = { x: 1, y: 0 };
/** How long one copy of the painting slides before it starts again; two copies take turns, so the picture repeats twice in it. */
export const PAINTING_SLIDE_MS = 12_000;
/** The furthest a stroke travels in one slide, as a share of the painting's width. */
export const PAINTING_TRAVEL = 0.02;

export type Crop = { left: number; top: number; width: number; height: number };

/** The part of the painting, in shares of its sides, that covers a window of `ratio` width over height. */
export function paintingCrop(ratio: number): Crop {
  const width = Math.min(1, ratio / PAINTING_RATIO);
  const height = Math.min(1, PAINTING_RATIO / ratio);
  return { left: (1 - width) * PAINTING_ANCHOR.x, top: (1 - height) * PAINTING_ANCHOR.y, width, height };
}

type Point = readonly [x: number, y: number];

// The places below are read off the painting on a grid this wide, y down.
const GRID_WIDTH = 1200;
const GRID_HEIGHT = GRID_WIDTH / PAINTING_RATIO;

/** Brush strokes of the open sky: where each is, and the way it runs in degrees clockwise from rightward. */
const STROKES: readonly (readonly [...Point, degrees: number])[] = [
  [30, 120, 45], [30, 220, 48], [30, 320, 46], [30, 520, 26], [30, 620, 16],
  [110, 240, 36], [110, 320, 13], [110, 520, 32], [110, 620, 41], [190, 70, 5],
  [190, 220, 5], [190, 270, -9], [270, 270, -34], [270, 370, -47], [350, 120, 0],
  [350, 230, -38], [350, 420, -42], [430, 220, -36], [430, 620, -33], [510, 120, 1],
  [510, 600, -24], [590, 40, -32], [590, 120, -7], [590, 520, 5], [590, 600, -24],
  [670, 20, -34], [670, 550, -35], [750, 520, -39], [750, 580, -33], [830, 20, 139],
  [910, 40, 133], [910, 120, 113], [910, 320, 22], [910, 560, -35], [990, 300, 42],
  [990, 420, -42], [990, 500, -46], [1070, 320, 22], [1070, 370, -2], [1070, 440, -42],
  [1150, 320, -12], [1150, 400, -36],
];

/** What turns in the sky, `spin` 1 for clockwise; `inward` degrees lean a swirl's strokes towards its middle. */
type Whirl = { at: Point; radius: number; spin: 1 | -1; inward: number };
const MOON: Whirl = { at: [1110, 165], radius: 160, spin: -1, inward: 0 };
const SWIRLS: readonly Whirl[] = [
  { at: [615, 310], radius: 190, spin: 1, inward: 12 },
  { at: [835, 455], radius: 105, spin: 1, inward: 12 },
];
const STARS = (
  [
    [117, 42, 60], [270, 30, 32], [410, 37, 50], [490, 62, 35], [738, 80, 65], [277, 165, 48],
    [853, 223, 60], [387, 314, 35], [40, 438, 30], [148, 462, 40], [422, 513, 90],
  ] as const
).map(([x, y, radius]): Whirl => ({ at: [x, y], radius, spin: 1, inward: 0 }));
const WHIRLS = [MOON, ...SWIRLS, ...STARS];

const HILLS: readonly Point[] = [
  [0, 695], [60, 705], [170, 715], [430, 705], [520, 662], [600, 690], [668, 655], [676, 600], [686, 650],
  [760, 602], [830, 604], [890, 640], [960, 590], [1060, 565], [1070, 535], [1115, 525], [1110, 500],
  [1160, 483], [1200, 490], [1200, 953], [0, 953],
];
const CYPRESS: readonly Point[] = [
  [135, 953], [130, 800], [170, 690], [160, 560], [175, 480], [165, 400], [165, 295], [195, 360], [205, 270],
  [205, 150], [222, 45], [238, 60], [232, 220], [258, 290], [262, 380], [280, 400], [290, 520], [310, 560],
  [325, 600], [348, 558], [362, 620], [440, 700], [560, 900], [560, 953],
];

/** How far from the land and from the picture's edge the sky reaches its full speed. */
const SHORE = 45;
/** The distance from a whirl's middle at which it moves at full speed, so its middle turns rather than tears. */
const FULL_TURN = 60;
const RADIANS = Math.PI / 180;

const smooth = (from: number, to: number, value: number): number => {
  const t = Math.min(1, Math.max(0, (value - from) / (to - from)));
  return t * t * (3 - 2 * t);
};

/** The distance from a point to a shape, 0 inside it. */
function distanceTo(shape: readonly Point[], x: number, y: number): number {
  let inside = false;
  let nearest = Infinity;
  shape.forEach(([ax, ay], i) => {
    const [bx, by] = shape[(i + 1) % shape.length]!;
    if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) inside = !inside;
    const along = Math.min(1, Math.max(0, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / ((bx - ax) ** 2 + (by - ay) ** 2)));
    nearest = Math.min(nearest, Math.hypot(x - ax - along * (bx - ax), y - ay - along * (by - ay)));
  });
  return inside ? 0 : nearest;
}

function openSky(x: number, y: number): [number, number] {
  let dx = 0;
  let dy = 0;
  for (const [sx, sy, degrees] of STROKES) {
    const weight = 1 / ((x - sx) ** 2 + (y - sy) ** 2 + 900) ** 2;
    dx += weight * Math.cos(degrees * RADIANS);
    dy += weight * Math.sin(degrees * RADIANS);
  }
  const length = Math.hypot(dx, dy) || 1;
  return [dx / length, dy / length];
}

/** The sky's velocity at a point of the painting, in shares of its sides: at most 1 long, y down, and 0 on the land and at the edges. */
export function flowAt(u: number, v: number): [number, number] {
  const x = u * GRID_WIDTH;
  const y = v * GRID_HEIGHT;
  const edge = Math.min(x, y, GRID_WIDTH - x, GRID_HEIGHT - y);
  const speed = smooth(0, SHORE, Math.min(edge, distanceTo(HILLS, x, y), distanceTo(CYPRESS, x, y)));
  if (speed === 0) return [0, 0];
  let [dx, dy] = openSky(x, y);
  for (const { at, radius, spin, inward } of WHIRLS) {
    const rx = x - at[0];
    const ry = y - at[1];
    const r = Math.hypot(rx, ry);
    const pull = 1 - smooth(0.8 * radius, 1.15 * radius, r);
    if (pull === 0) continue;
    const turn = Math.atan2(ry, rx) + spin * (90 + inward) * RADIANS;
    const pace = Math.min(1, r / FULL_TURN);
    dx += pull * (pace * Math.cos(turn) - dx);
    dy += pull * (pace * Math.sin(turn) - dy);
  }
  return [dx * speed, dy * speed];
}

const FLOW_WIDTH = 160;
const FLOW_HEIGHT = Math.round(FLOW_WIDTH / PAINTING_RATIO);

/** The flow as pixels: red and green hold the velocity, 128 for none, and blue how far into the slide that place starts. */
function flowPixels(): Uint8Array {
  const pixels = new Uint8Array(FLOW_WIDTH * FLOW_HEIGHT * 4);
  for (let row = 0; row < FLOW_HEIGHT; row++) {
    for (let column = 0; column < FLOW_WIDTH; column++) {
      const u = (column + 0.5) / FLOW_WIDTH;
      const v = (row + 0.5) / FLOW_HEIGHT;
      const [dx, dy] = flowAt(u, v);
      const start = 0.5 + 0.25 * Math.sin(u * 11 + v * 5) + 0.25 * Math.sin(v * 13 - u * 6);
      pixels.set([128 + 127 * dx, 128 + 127 * dy, 255 * start, 255].map(Math.round), (row * FLOW_WIDTH + column) * 4);
    }
  }
  return pixels;
}

/**
 * Two copies of the painting slide along the flow half a slide apart, each fading out before it jumps
 * back, so the motion shows no seam and no stroke strays from its place by more than half the travel.
 */
export const PAINTING = `
precision highp float;
uniform vec2 u_res;
uniform vec4 u_crop;
uniform float u_phase;
uniform sampler2D u_image;
uniform sampler2D u_flow;

void main() {
  vec2 window = vec2(gl_FragCoord.x, u_res.y - gl_FragCoord.y) / u_res;
  vec2 place = u_crop.xy + window * u_crop.zw;
  vec3 flow = texture2D(u_flow, place).xyz;
  vec2 slide = (flow.xy * 255.0 - 128.0) / 127.0 * vec2(1.0, ${PAINTING_RATIO.toFixed(5)}) * ${PAINTING_TRAVEL.toFixed(5)};
  float first = fract(u_phase + flow.z);
  float second = fract(first + 0.5);
  vec3 one = texture2D(u_image, place - slide * (first - 0.5)).rgb;
  vec3 two = texture2D(u_image, place - slide * (second - 0.5)).rgb;
  gl_FragColor = vec4(mix(one, two, abs(2.0 * first - 1.0)), 1.0);
}`;

/** Gives the program the painting and its flow as textures. */
export function bindPainting(gl: WebGLRenderingContext, program: WebGLProgram, image: HTMLImageElement): void {
  const texture = (unit: number, name: string) => {
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    for (const side of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, side, gl.CLAMP_TO_EDGE);
    for (const filter of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, filter, gl.LINEAR);
    gl.uniform1i(gl.getUniformLocation(program, name), unit);
  };
  texture(0, 'u_image');
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, image);
  texture(1, 'u_flow');
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, FLOW_WIDTH, FLOW_HEIGHT, 0, gl.RGBA, gl.UNSIGNED_BYTE, flowPixels());
}
