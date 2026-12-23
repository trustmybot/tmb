// The aurora, day's starry sky and night's moving painting: tmb's own WebGL fragment shaders, drawn at 30 frames a
// second at most, paused while the tab is hidden, a still frame when asked, and onFail when WebGL is missing.
import { useEffect, useRef } from 'react';
import { isNight } from '../theme/index.ts';
import { bindPainting, paintingCrop, PAINTING, PAINTING_SLIDE_MS } from './painting.ts';

export type SkyScene = 'aurora' | 'stars' | 'painting';

const VERTEX = `
attribute vec2 a_corner;
void main() {
  gl_Position = vec4(a_corner, 0.0, 1.0);
}`;

const NOISE = `
precision highp float;
uniform vec2 u_res;
uniform float u_scale;
uniform float u_time;
uniform float u_day;

float hash(vec2 p) {
  return fract(sin(dot(p, vec2(41.31, 289.17))) * 51413.727);
}
vec2 hash2(vec2 p) {
  return fract(sin(vec2(dot(p, vec2(41.31, 289.17)), dot(p, vec2(173.89, 57.43)))) * vec2(51413.727, 38219.311));
}
vec3 hash3(vec2 p) {
  return fract(sin(vec3(dot(p, vec2(41.31, 289.17)), dot(p, vec2(173.89, 57.43)), dot(p, vec2(97.61, 211.07)))) * vec3(51413.727, 38219.311, 27183.913));
}
float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
}
vec2 noise2(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash2(i), hash2(i + vec2(1.0, 0.0)), u.x), mix(hash2(i + vec2(0.0, 1.0)), hash2(i + vec2(1.0, 1.0)), u.x), u.y);
}
mat2 turn(float a) {
  float c = cos(a);
  float s = sin(a);
  return mat2(c, -s, s, c);
}
vec4 star(vec2 sky, float cell, float density, float radius, float seed) {
  vec2 g = sky / cell;
  vec2 id = floor(g) + seed;
  vec3 h = hash3(id);
  vec2 k = hash2(id + 7.7);
  vec2 d = (fract(g) - (0.12 + 0.76 * h.xy)) * cell;
  float r = max(radius * (0.7 + 0.6 * k.x), 0.7 / u_scale);
  float mag = pow(k.y, 3.0);
  float twinkle = 0.62 + 0.38 * sin(u_time * (0.8 + 3.4 * h.x) + 6.2832 * h.y);
  float core = exp(-dot(d, d) / (r * r));
  float halo = mag * 0.16 * exp(-dot(d, d) / (r * r * 9.0));
  return vec4(mix(vec3(0.72, 0.82, 1.0), vec3(1.0, 0.86, 0.7), k.x * k.x), step(h.z, density) * (0.25 + 0.75 * mag) * twinkle * (core + halo));
}
`;

const AURORA = `${NOISE}
const int LAYERS = 56;
const float FLOOR = 1.0;
const float SPAN = 1.5;

float fbm(vec2 p) {
  return 0.64 * noise(p) + 0.36 * noise(p * 2.13 + vec2(17.3, 5.1));
}

void main() {
  vec2 p = (gl_FragCoord.xy - 0.5 * u_res) / u_res.y;
  float t = u_time;
  vec3 ray = normalize(vec3(p.x, p.y + 0.66, 1.0));
  vec2 slope = ray.xz / ray.y;
  float jitter = fract(dot(gl_FragCoord.xy, vec2(0.7548777, 0.5698403)));

  vec3 pink = mix(vec3(1.0, 0.3, 0.72), vec3(0.86, 0.36, 0.7), u_day);
  vec3 green = mix(vec3(0.2, 1.0, 0.42), vec3(0.1, 0.7, 0.36), u_day);
  vec3 teal = mix(vec3(0.1, 0.86, 0.72), vec3(0.04, 0.62, 0.6), u_day);
  vec3 violet = mix(vec3(0.28, 0.3, 0.95), vec3(0.4, 0.42, 0.85), u_day);

  vec3 light = vec3(0.0);
  for (int i = 0; i < LAYERS; i++) {
    float h = FLOOR + (float(i) + jitter) / float(LAYERS) * SPAN;
    vec2 pos = slope * h;
    float dist = length(pos);
    vec2 wide = noise2(pos * 0.21 + vec2(3.1, -1.7) + t * vec2(0.006, -0.004));
    float f = h - FLOOR - 0.5 * wide.y;
    if (f < 0.0) continue;

    vec2 q = pos * 0.5 + t * vec2(0.011, 0.006);
    q += 1.1 * (noise2(q * 0.75 + vec2(11.3, 4.7) + t * 0.014) - 0.5);
    float level = fbm(q);
    float n = min(abs(level - 0.41), abs(level - 0.6));
    float sheet = max(0.0, 1.0 - n / 0.034);
    float haze = max(0.0, 1.0 - n / 0.2);
    float active = 0.4 + 0.6 * smoothstep(0.16, 0.46, wide.x);
    float amount = (sheet * sheet + 0.07 * haze * haze) * active;
    if (amount < 0.002) continue;

    vec2 fine = noise2(pos * 19.0 + vec2(t * 0.22, -t * 0.1));
    vec2 finer = noise2(pos * 41.0 + vec2(-t * 0.31, t * 0.17));
    float near = 1.0 - smoothstep(2.5, 10.0, dist);
    float streak = mix(0.5, 0.12 + 1.25 * fine.x * fine.x + 0.55 * finer.x * fine.y, near);
    float reach = mix(5.5, 1.7, clamp(fine.y * 0.6 + streak * 0.5, 0.0, 1.0));
    float profile = smoothstep(0.0, 0.06, f) * exp(-f * reach);

    vec3 tint = mix(pink, green, smoothstep(0.02, 0.13, f));
    tint = mix(tint, teal, smoothstep(0.22, 0.7, f));
    tint = mix(tint, violet, smoothstep(0.65, 1.3, f));
    light += tint * amount * streak * profile * exp(-dist * 0.17);
  }
  light *= 44.0 / float(LAYERS);

  float lift = smoothstep(-0.5, 0.45, p.y);
  light *= 0.3 + 0.7 * smoothstep(-0.3, 0.5, p.y);
  float energy = max(light.r, max(light.g, light.b));

  if (u_day > 0.5) {
    float alpha = 1.0 - exp(-energy * 1.7);
    gl_FragColor = vec4(light / max(energy, 0.0001) * alpha, alpha);
    return;
  }

  vec3 sky = mix(vec3(0.02, 0.085, 0.1), vec3(0.012, 0.035, 0.085), smoothstep(-0.5, 0.5, p.y));
  vec2 point = gl_FragCoord.xy / u_scale;
  vec4 small = star(turn(0.47) * point, 34.0, 0.55, 0.8, 3.0);
  vec4 large = star(point, 150.0, 0.7, 1.35, 61.0);
  sky += (small.rgb * small.a * 0.5 + large.rgb * large.a) * (0.55 + 0.45 * lift) / (1.0 + 9.0 * energy);
  sky += vec3(0.02, 0.1, 0.07) * energy;
  gl_FragColor = vec4(sky + 1.0 - exp(-light * 1.25), 1.0);
}`;

const STARS = `${NOISE}
uniform vec4 u_meteor;
uniform vec2 u_meteor_shape;

float fbm(vec2 p) {
  float sum = 0.0;
  float gain = 0.5;
  for (int i = 0; i < 5; i++) {
    sum += gain * noise(p);
    p = p * 2.07 + vec2(13.7, 8.3);
    gain *= 0.5;
  }
  return sum;
}

void main() {
  vec2 point = gl_FragCoord.xy / u_scale;
  vec2 size = u_res / u_scale;
  vec2 sky = turn(0.32 * sin(u_time * 0.0045)) * (point - size * vec2(0.5, 0.56));
  vec2 band = turn(-0.62) * sky / max(size.y, 0.6 * size.x);
  float along = band.x;
  float across = band.y + 0.05 * sin(along * 2.3 + 0.7) + 0.07 * (noise(vec2(along * 1.7, 4.2)) - 0.5);

  float bulge = exp(-pow((along + 0.22) / 0.42, 2.0));
  float width = 0.105 + 0.03 * noise(vec2(along * 1.4, 9.1)) + 0.075 * bulge;
  float body = exp(-pow(across / width, 2.0));
  float glow = exp(-pow(across / (width * 2.6), 2.0));
  vec2 grain = vec2(along * 3.2, across * 7.5);
  float clouds = fbm(grain + 2.0 * fbm(grain * 0.6 + 4.0));
  float lane = exp(-pow((across - 0.018 - 0.03 * sin(along * 4.1)) / (0.42 * width), 2.0));
  float filaments = fbm(vec2(along * 4.6, across * 15.0) + 3.0 * fbm(grain * 0.9 + 21.0));
  float dust = clamp(smoothstep(0.36, 0.7, filaments) * (0.3 * body + 0.85 * lane) + 0.2 * lane * smoothstep(0.3, 0.7, clouds), 0.0, 1.0);
  float milk = (body * (0.25 + 1.3 * clouds * clouds) + 0.16 * glow) * (1.0 - 0.8 * dust);
  float core = bulge * body;

  vec4 tiny = star(turn(0.47) * sky, 8.0, 0.3 + 0.55 * milk, 0.55, 0.0);
  vec4 small = star(turn(1.13) * sky, 21.0, 0.42 + 0.4 * milk, 0.75, 19.0);
  vec4 medium = star(turn(2.31) * sky, 58.0, 0.55, 1.0, 43.0);
  vec4 large = star(sky, 170.0, 0.6, 1.5, 71.0);
  vec3 points = tiny.rgb * tiny.a * 0.42 + small.rgb * small.a * 0.75 + medium.rgb * medium.a * 1.3 + large.rgb * large.a * 1.9;
  points *= 1.0 - 0.6 * dust;

  float streak = 0.0;
  if (u_meteor_shape.y >= 0.0) {
    float life = u_meteor_shape.y;
    vec2 head = u_meteor.xy + u_meteor.zw * u_meteor_shape.x * life * (2.0 - life);
    vec2 rel = point - head;
    float back = -dot(rel, u_meteor.zw);
    float side = dot(rel, vec2(-u_meteor.w, u_meteor.z));
    float tail = u_meteor_shape.x * 0.42 * sin(3.1416 * life) + 1.0;
    float taper = step(0.0, back) * pow(max(0.0, 1.0 - back / tail), 1.6);
    streak = (taper * exp(-side * side / 1.6) + 0.8 * exp(-dot(rel, rel) / 7.0)) * pow(sin(3.1416 * life), 0.7);
  }

  float ink = clamp(max(points.r, max(points.g, points.b)) * 0.5 + streak * 0.5, 0.0, 0.62);
  float veil = clamp(milk * 0.32, 0.0, 0.34);
  vec3 veilTint = mix(vec3(0.42, 0.44, 0.86), vec3(0.86, 0.6, 0.5), core);
  float alpha = ink + veil * (1.0 - ink);
  gl_FragColor = vec4(vec3(0.16, 0.24, 0.42) * ink + veilTint * veil * (1.0 - ink), alpha);
}`;

const FRAGMENTS: Record<SkyScene, string> = { aurora: AURORA, stars: STARS, painting: PAINTING };
const FRAME_MS = 1000 / 30;
const STILL_AT = 37;
const UNIFORMS = ['u_res', 'u_scale', 'u_time', 'u_day', 'u_meteor', 'u_meteor_shape', 'u_crop', 'u_phase'] as const;
const METEOR_FIRST_MS = [4000, 6000] as const;
const METEOR_EVERY_MS = [6000, 9000] as const;

function link(gl: WebGLRenderingContext, fragment: string): WebGLProgram | null {
  const program = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, fragment]] as const) {
    const shader = gl.createShader(type);
    if (!shader) return null;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      if (!gl.isContextLost()) console.error(gl.getShaderInfoLog(shader));
      return null;
    }
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const corner = gl.getAttribLocation(program, 'a_corner');
  gl.enableVertexAttribArray(corner);
  gl.vertexAttribPointer(corner, 2, gl.FLOAT, false, 0, 0);
  return program;
}

type SkyCanvasProps = { still: boolean; onFail: () => void } & ({ scene: 'aurora' | 'stars'; image?: undefined } | { scene: 'painting'; image: HTMLImageElement });

export function SkyCanvas({ scene, still, onFail, image }: SkyCanvasProps) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl', { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false, powerPreference: 'low-power' });
    if (!gl) return onFail();
    let uniform: Partial<Record<(typeof UNIFORMS)[number], WebGLUniformLocation | null>> = {};
    const build = () => {
      const program = link(gl, FRAGMENTS[scene]);
      if (!program) return false;
      if (image) bindPainting(gl, program, image);
      uniform = Object.fromEntries(UNIFORMS.map((name) => [name, gl.getUniformLocation(program, name)]));
      return true;
    };
    if (!build()) return onFail();
    host.current!.append(canvas);

    const started = performance.now();
    let scale = 1;
    let raf = 0;
    let last = 0;
    let meteor = { x: 0, y: 0, dx: 1, dy: 0, length: 0, from: 0, ms: 0 };
    let nextMeteor = started + METEOR_FIRST_MS[0] + Math.random() * METEOR_FIRST_MS[1];
    const launch = (now: number) => {
      const width = canvas.width / scale;
      const height = canvas.height / scale;
      const angle = (0.3 + Math.random() * 0.55) * (Math.random() < 0.5 ? 1 : -1);
      const heading = angle > 0 ? -angle : Math.PI - angle;
      meteor = {
        x: width * (0.12 + Math.random() * 0.76),
        y: height * (0.5 + Math.random() * 0.42),
        dx: Math.cos(heading),
        dy: Math.sin(heading),
        length: (220 + Math.random() * 260) * Math.min(1.6, Math.max(0.6, height / 900)),
        from: now,
        ms: 650 + Math.random() * 500,
      };
      nextMeteor = now + METEOR_EVERY_MS[0] + Math.random() * METEOR_EVERY_MS[1];
    };
    const draw = (now: number) => {
      if (gl.isContextLost()) return;
      gl.uniform2f(uniform.u_res ?? null, canvas.width, canvas.height);
      gl.uniform1f(uniform.u_scale ?? null, scale);
      gl.uniform1f(uniform.u_time ?? null, still ? STILL_AT : STILL_AT + (now - started) / 1000);
      gl.uniform1f(uniform.u_day ?? null, isNight() ? 0 : 1);
      if (scene === 'stars') {
        const life = meteor.ms ? (now - meteor.from) / meteor.ms : 2;
        gl.uniform4f(uniform.u_meteor ?? null, meteor.x, meteor.y, meteor.dx, meteor.dy);
        gl.uniform2f(uniform.u_meteor_shape ?? null, meteor.length, still || life > 1 ? -1 : life);
      }
      if (image) {
        const crop = paintingCrop(canvas.width / canvas.height);
        gl.uniform4f(uniform.u_crop ?? null, crop.left, crop.top, crop.width, crop.height);
        gl.uniform1f(uniform.u_phase ?? null, ((now - started) / PAINTING_SLIDE_MS) % 1);
      }
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };
    const tick = (now: number) => {
      raf = requestAnimationFrame(tick);
      if (now - last < FRAME_MS - 2) return;
      last = now;
      if (now >= nextMeteor) launch(now);
      draw(now);
    };
    const sync = () => {
      cancelAnimationFrame(raf);
      if (document.hidden || gl.isContextLost()) return;
      if (still) draw(performance.now());
      else raf = requestAnimationFrame(tick);
    };
    const resize = () => {
      scale = image
        ? Math.min(window.devicePixelRatio || 1, (image.naturalWidth * paintingCrop(window.innerWidth / window.innerHeight).width) / window.innerWidth)
        : Math.min(window.devicePixelRatio || 1, 1) * (window.innerWidth > 2000 ? 0.75 : 1);
      canvas.width = Math.max(1, Math.round(window.innerWidth * scale));
      canvas.height = Math.max(1, Math.round(window.innerHeight * scale));
      gl.viewport(0, 0, canvas.width, canvas.height);
      draw(performance.now());
    };
    const lost = (e: Event) => {
      e.preventDefault();
      cancelAnimationFrame(raf);
    };
    const restored = () => {
      if (!build()) return onFail();
      resize();
      sync();
    };
    const mode = new MutationObserver(() => draw(performance.now()));

    resize();
    sync();
    window.addEventListener('resize', resize);
    document.addEventListener('visibilitychange', sync);
    canvas.addEventListener('webglcontextlost', lost);
    canvas.addEventListener('webglcontextrestored', restored);
    mode.observe(document.documentElement, { attributes: true, attributeFilter: ['data-color-mode'] });
    return () => {
      cancelAnimationFrame(raf);
      mode.disconnect();
      window.removeEventListener('resize', resize);
      document.removeEventListener('visibilitychange', sync);
      canvas.removeEventListener('webglcontextlost', lost);
      canvas.removeEventListener('webglcontextrestored', restored);
      canvas.remove();
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    };
  }, [scene, still, onFail, image]);
  return <div ref={host} className="tmb-sky" data-scene={scene} aria-hidden="true" />;
}
