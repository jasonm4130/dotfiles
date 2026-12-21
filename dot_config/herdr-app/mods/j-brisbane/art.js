// The still layers, drawn pixel by pixel: the sky, and the city with its river
// and near bank. Pure functions of a scene, so they also run under node.
//
// A scene is { W, H, alt, sunX, sunY, moon, moonX, moonY, min, month, cloud,
// rain, storm, fog, wind }. Colours are [r, g, b], 0..255.

export const clamp = (v, lo = 0, hi = 1) => (v < lo ? lo : v > hi ? hi : v);
export const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
export const hex = (s) => [parseInt(s.slice(1, 3), 16), parseInt(s.slice(3, 5), 16), parseInt(s.slice(5, 7), 16)];
export const css = (c) => "#" + c.map((v) => Math.round(clamp(v, 0, 255)).toString(16).padStart(2, "0")).join("");
export function hash(a, b = 0) {
  let h = (Math.imul(a | 0, 374761393) + Math.imul(b | 0, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map((v) => (v + 0.5) / 16);
const dither = (x, y) => BAYER[(y & 3) * 4 + (x & 3)];

/** Height of the river strip, in art pixels, for a card H tall. */
export const waterY = (H) => H - Math.round(clamp(H * 0.31, 20, 40));
/** World x of the left edge: the composition is 208 wide, centred. */
export const originX = (W) => Math.round((W - 208) / 2);

// ---------------------------------------------------------------- light

const SKY = [
  [-18, "#060919", "#0a102b", "#101a40", "#182654", "#253566"],
  [-11, "#0b1030", "#17194a", "#2c2562", "#4b3274", "#74457c"],
  [-5, "#1a2158", "#3d317d", "#7d4088", "#cb5b7e", "#fb8f6c"],
  [-0.5, "#2b4186", "#6a549c", "#c36a98", "#fb8c70", "#ffc773"],
  [5, "#3a6db8", "#6d98d0", "#b3b8d2", "#f6cfa4", "#ffdd92"],
  [14, "#2f7bcf", "#4f9fe2", "#80c1ee", "#b4ddf1", "#e6eeda"],
  [40, "#1d66c6", "#318ce0", "#59b0ef", "#8ed1f7", "#c4ecfb"],
].map(([a, ...c]) => [a, c.map(hex)]);

// What daylight does to a surface: [multiplier r, g, b].
const LIGHT = [
  [-18, [0.2, 0.23, 0.42]],
  [-9, [0.27, 0.27, 0.48]],
  [-4, [0.47, 0.38, 0.58]],
  [0, [0.78, 0.58, 0.62]],
  [5, [1.0, 0.84, 0.72]],
  [14, [1.02, 0.98, 0.92]],
  [40, [1.03, 1.03, 1.02]],
];

function keyed(table, alt, join) {
  if (alt <= table[0][0]) return table[0][1];
  for (let i = 1; i < table.length; i++) {
    if (alt <= table[i][0]) return join(table[i - 1][1], table[i][1], (alt - table[i - 1][0]) / (table[i][0] - table[i - 1][0]));
  }
  return table[table.length - 1][1];
}

/** How bright it is outside: 0 at night, 1 in full day. */
export const daylight = (alt) => clamp((alt + 9) / 16);

/** Everything other layers need to know about today's light. */
export function lighting(s) {
  const day = daylight(s.alt);
  const gloom = clamp(Math.max((s.cloud - 0.4) * 1.5, s.rain * 0.9, s.storm ? 1 : 0));
  const grey = s.storm
    ? [hex("#1d2630"), hex("#2c3942"), hex("#40504f"), hex("#5c6b62"), hex("#8c9680")]
    : [hex("#6c7f92"), hex("#8093a3"), hex("#97a7b3"), hex("#afbbc2"), hex("#c9d0d0")];
  const lum = s.storm ? 0.3 + day * 0.7 : 0.13 + day * 0.87;
  const nightCast = [0.86, 0.92, 1.25];
  const stops = keyed(SKY, s.alt, (a, b, t) => a.map((c, i) => mix(c, b[i], t))).map((c, i) => {
    const g = grey[i].map((v, k) => v * lum * (day < 0.5 ? 1 + (nightCast[k] - 1) * (1 - day * 2) : 1));
    return mix(c, g, gloom * (s.storm ? 0.94 : 0.86));
  });
  let light = keyed(LIGHT, s.alt, mix);
  const flat = (light[0] + light[1] + light[2]) / 3;
  light = mix(light, [flat * 0.86, flat * 0.91, flat * 0.97], gloom * 0.8);
  if (s.storm) light = light.map((v) => v * 0.72);
  // Lamps come on at dusk, and early when a storm turns the day dark.
  const lamps = clamp(Math.max((3 - s.alt) / 7, s.storm ? 0.75 : 0, (gloom - 0.75) * 1.2 * (s.alt < 12 ? 1 : 0)));
  return { stops, light, day, gloom, lamps, haze: stops[4] };
}

const lit = (c, L) => [c[0] * L.light[0], c[1] * L.light[1], c[2] * L.light[2]];

// --------------------------------------------------------------- canvas

export class Canvas {
  constructor(W, H) {
    this.W = W;
    this.H = H;
    this.px = new Uint32Array(W * H); // 0xAABBGGRR
  }
  set(x, y, c) {
    if (x < 0 || y < 0 || x >= this.W || y >= this.H) return;
    const q = (v) => (v <= 0 ? 0 : v >= 255 ? 255 : v | 0);
    this.px[y * this.W + x] = (0xff000000 | (q(c[2]) << 16) | (q(c[1]) << 8) | q(c[0])) >>> 0;
  }
  get(x, y) {
    if (x < 0 || y < 0 || x >= this.W || y >= this.H) return null;
    const v = this.px[y * this.W + x];
    return v ? [v & 255, (v >> 8) & 255, (v >> 16) & 255] : null;
  }
  rect(x, y, w, h, c) {
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) this.set(x + i, y + j, c);
  }
  line(x0, y0, x1, y1, c) {
    const n = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1);
    for (let i = 0; i <= n; i++) this.set(Math.round(x0 + ((x1 - x0) * i) / n), Math.round(y0 + ((y1 - y0) * i) / n), c);
  }
}

// ------------------------------------------------------------------ sky

export function drawSky(s) {
  const L = lighting(s);
  const cv = new Canvas(s.W, s.H);
  const wy = waterY(s.H);
  const BANDS = 18;
  const ramp = [];
  for (let i = 0; i <= BANDS; i++) {
    const p = (i / BANDS) * 4;
    const k = Math.min(3, Math.floor(p));
    ramp.push(mix(L.stops[k], L.stops[k + 1], p - k));
  }
  const clear = 1 - L.gloom;
  const sunUp = s.alt > -4;
  const glowC = s.alt < 7 ? hex("#ffd08a") : hex("#fffbe0");
  const glowR = s.alt < 7 ? 46 : 26;
  const moonUp = s.moonAlt > -2 && s.moon.illum > 0.02;
  for (let y = 0; y <= wy + 2; y++) {
    const f = clamp(y / (wy - 4)) * BANDS;
    const lo = Math.floor(f);
    for (let x = 0; x < s.W; x++) {
      const d = dither(x, y);
      let c = ramp[Math.min(BANDS, lo + (f - lo > d ? 1 : 0))];
      if (sunUp && clear > 0.05) {
        const r = Math.hypot(x - s.sunX, (y - s.sunY) * (s.alt < 7 ? 1.35 : 1));
        const g = Math.floor(clamp(1 - r / glowR) * 5 + d * 0.95) / 5;
        if (g > 0) c = mix(c, glowC, g * 0.5 * clear);
      }
      if (moonUp && L.day < 0.6) {
        const g = Math.floor(clamp(1 - Math.hypot(x - s.moonX, y - s.moonY) / 20) * 4 + d * 0.95) / 4;
        if (g > 0) c = mix(c, [150, 170, 220], g * 0.26 * s.moon.illum * clear);
      }
      cv.set(x, y, c);
    }
  }
  if (moonUp) moonDisc(cv, s, L, clear);
  if (sunUp && clear > 0.12) sunDisc(cv, s, clear);
  return cv;
}

function sunDisc(cv, s, clear) {
  const low = clamp(1 - s.alt / 12);
  const R = 5.4 + low * 1.8;
  const core = mix(hex("#fffef0"), hex("#fff0b0"), low);
  const rim = mix(hex("#fff3a8"), hex("#ff9d52"), low);
  for (let y = -9; y <= 9; y++) {
    for (let x = -9; x <= 9; x++) {
      const r = Math.hypot(x, y);
      if (r > R) continue;
      const under = cv.get(s.sunX + x, s.sunY + y);
      if (!under) continue;
      // Low suns get the slatted look every pixel sunset deserves.
      if (low > 0.55 && y > 1 && (y & 1) === 0 && s.alt < 4) continue;
      cv.set(s.sunX + x, s.sunY + y, mix(under, r > R - 1.3 ? rim : core, 0.35 + 0.65 * clear));
    }
  }
}

function moonDisc(cv, s, L, clear) {
  const R = 5.3;
  const vis = clamp(clear * 1.3) * (L.day > 0.6 ? 0.42 : 1);
  if (vis < 0.08) return;
  const ph = s.moon.phase;
  const k = Math.cos(ph * 2 * Math.PI);
  for (let y = -6; y <= 6; y++) {
    const half = Math.sqrt(Math.max(0, R * R - y * y));
    for (let x = -6; x <= 6; x++) {
      if (Math.hypot(x, y) > R) continue;
      // Seen from the southern hemisphere the waxing moon is lit on the left.
      const u = ph < 0.5 ? -x : x;
      const on = u > half * k;
      const under = cv.get(s.moonX + x, s.moonY + y);
      if (!under) continue;
      const crater = (x === -2 && y === -1) || (x === -1 && y === -2) || (x === -2 && y === -2) || (x === 2 && y === 1) || (x === 1 && y === 3) || (x === 2 && y === 2);
      const c = on ? (crater ? hex("#c3c4d4") : Math.hypot(x, y) > R - 1 ? hex("#dcdce6") : hex("#fbf6e6")) : mix(under, [70, 80, 120], 0.35);
      cv.set(s.moonX + x, s.moonY + y, mix(under, c, on ? vis : vis * 0.5 * (1 - L.day)));
    }
  }
}

// ----------------------------------------------------------------- city

const WARM = ["#ffd98a", "#ffe9b8", "#ffc265", "#fff4d6", "#bfe3ff"].map(hex);

/**
 * One tower. `o.top(i)` cuts the roofline: pixels missing from column i.
 * Real windows: a grid, dark glass by day, some of them lit after dark.
 */
function tower(ctx, x, w, h, o) {
  const { cv, L, s, wy, ox, windows } = ctx;
  const face = mix(lit(hex(o.c), L), L.haze, o.far ?? 0.08);
  const side = mix(lit(hex(o.d), L), L.haze, o.far ?? 0.08);
  const glass = mix(mix(lit(hex(o.g ?? "#3d6a8c"), L), L.stops[2], 0.22 * L.day), L.haze, o.far ?? 0.08);
  const sunLeft = s.sunX < ox + x + w / 2;
  const seed = x * 31 + w;
  const late = clamp((s.min < 300 ? 0.12 : s.min < 420 ? 0.3 : s.min > 1320 ? 0.3 : 0.52) * (o.busy ?? 1));
  for (let i = 0; i < w; i++) {
    const cut = o.top ? o.top(i, w) : 0;
    for (let j = cut; j < h; j++) {
      const X = ox + x + i;
      const Y = wy - h + j;
      const shade = sunLeft ? i >= w - Math.ceil(w * 0.3) : i < Math.ceil(w * 0.3);
      let c = shade ? side : face;
      if (j === cut) c = mix(c, L.stops[3], 0.3);
      const p = o.win ?? "grid";
      const inside = i > 0 && i < w - 1 && j > cut + 1 && j < h - 1;
      let pane = false;
      if (inside) {
        if (p === "grid") pane = (i & 1) === 1 && (j & 1) === 0;
        else if (p === "bands") pane = j % 3 !== 0;
        else if (p === "stripes") pane = (i & 1) === 1 && j % 7 !== 0;
        else if (p === "wave") pane = (j + Math.round(Math.sin(j * 0.32 + (o.ph ?? 0)) * 1.4 + i)) % 3 !== 0;
      }
      if (pane) {
        c = shade ? mix(glass, side, 0.45) : glass;
        if (L.day > 0.5 && hash(seed + i, j) > 0.93) c = mix(c, L.stops[4], 0.5);
        const wide = p === "grid" || p === "stripes";
        const cell = wide ? hash(seed + i * 7, j) : hash(seed + (i >> 1) * 7, j);
        if (L.lamps > 0.05 && cell < late * L.lamps * (wide ? 1 : 0.62)) {
          const lamp = WARM[Math.floor(hash(j, seed + i) * WARM.length)];
          c = mix(c, lamp, (0.55 + 0.4 * hash(i, j + seed)) * (1 - (o.far ?? 0.08)));
          if (wide && hash(i + 9, j + seed) > 0.8) windows.push([X, Y, css(mix(glass, [0, 0, 0], 0.2))]);
        } else if (L.lamps > 0.4 && wide && cell > 0.985) windows.push([X, Y, css(mix(glass, WARM[1], 0.75))]);
      }
      cv.set(X, Y, c);
      const last = windows[windows.length - 1];
      if (last && last.length === 3) last.push(cv.px[Y * cv.W + X]);
    }
  }
}

/** The Story Bridge's top chord: y offset above the deck at world x. */
export const BRIDGE = { left: 84, t1: 110, t2: 188, right: 214, deck: 12, peak: 26, mid: 9 };
export function chord(x) {
  const { left, t1, t2, right, peak, mid } = BRIDGE;
  const curve = (u) => u * u * 0.55 + u * 0.45; // hollow sweep up to each peak
  if (x < t1) return Math.round(2 + (peak - 2) * curve(clamp((x - left) / (t1 - left))));
  if (x > t2) return Math.round(2 + (peak - 2) * curve(clamp((right - x) / (right - t2))));
  const d = Math.min(x - t1, t2 - x);
  const arm = 26;
  return d >= arm ? mid : Math.round(mid + (peak - mid) * curve(1 - d / arm));
}

function bridge(ctx) {
  const { cv, L, wy, ox } = ctx;
  const deck = wy - BRIDGE.deck;
  const steel = lit(hex("#93a1ab"), L);
  const dark = lit(hex("#56646f"), L);
  const hi = lit(hex("#c5d0d6"), L);
  const stone = lit(hex("#c9b796"), L);
  const stoneD = lit(hex("#8d7c63"), L);
  // Piers first, then the web, then the chord and the deck over them.
  for (const t of [BRIDGE.t1, BRIDGE.t2]) {
    cv.rect(ox + t - 3, deck + 3, 7, wy - deck - 2, stone);
    cv.rect(ox + t + 1, deck + 3, 3, wy - deck - 2, stoneD);
    cv.rect(ox + t - 1, deck + 6, 2, wy - deck - 7, stoneD);
    cv.rect(ox + t - 4, wy - 1, 9, 2, stoneD);
  }
  for (let x = BRIDGE.right + 8; x < 208 - ox + 20; x += 9) cv.rect(ox + x, deck + 2, 2, wy - deck, stoneD);
  for (let x = BRIDGE.left - 8; x > BRIDGE.left - 30; x -= 8) cv.rect(ox + x, deck + 2, 2, wy - deck, stoneD);
  const step = 6;
  let flip = false;
  for (let x = BRIDGE.left + 2; x <= BRIDGE.right - 2; x += step) {
    const a = chord(x);
    const b = chord(Math.min(x + step, BRIDGE.right));
    cv.line(ox + x, deck, ox + x, deck - a, dark);
    if (flip) cv.line(ox + x, deck, ox + x + step, deck - b, dark);
    else cv.line(ox + x, deck - a, ox + x + step, deck, dark);
    flip = !flip;
  }
  for (const t of [BRIDGE.t1, BRIDGE.t2]) {
    cv.rect(ox + t, deck - BRIDGE.peak - 1, 1, BRIDGE.peak + 3, hi);
    cv.rect(ox + t + 1, deck - BRIDGE.peak + 1, 1, BRIDGE.peak, dark);
  }
  let prev = chord(BRIDGE.left);
  for (let x = BRIDGE.left; x <= BRIDGE.right; x++) {
    const a = chord(x);
    const lo = Math.min(a, prev);
    for (let k = lo; k <= Math.max(a, prev); k++) cv.set(ox + x, deck - k, steel);
    cv.set(ox + x, deck - a, hi);
    prev = a;
  }
  // Haunches: the web dips below the deck at each pier.
  for (const t of [BRIDGE.t1, BRIDGE.t2]) {
    for (let d = 3; d < 16; d++) {
      const y = deck + 2 + Math.round((1 - d / 16) * 3);
      cv.set(ox + t - d, y, dark);
      cv.set(ox + t + d, y, dark);
    }
  }
  for (let X = Math.max(0, ox + BRIDGE.left - 34); X < cv.W; X++) {
    cv.set(X, deck, hi);
    cv.set(X, deck + 1, dark);
  }
}

function wheel(ctx) {
  const { cv, L, wy, ox } = ctx;
  const cx = ox + 13;
  const cy = wy - 14;
  const c = lit(hex("#f1f4f6"), L);
  const d = lit(hex("#9fb0bb"), L);
  cv.line(cx, cy, cx - 5, wy - 1, d);
  cv.line(cx, cy, cx + 5, wy - 1, d);
  for (let a = 0; a < 8; a++) cv.line(cx, cy, cx + Math.cos((a * Math.PI) / 4) * 9, cy + Math.sin((a * Math.PI) / 4) * 9, d);
  for (let a = 0; a < 90; a++) cv.set(Math.round(cx + Math.cos((a * Math.PI) / 45) * 10), Math.round(cy + Math.sin((a * Math.PI) / 45) * 10), c);
  cv.rect(cx - 1, cy - 1, 2, 2, c);
}

function skyline(ctx) {
  const { cv, L, s, wy, ox } = ctx;
  // Mt Coot-tha on the skyline, with its television masts.
  const hill = mix(lit(hex("#4a6a5c"), L), L.haze, 0.42);
  const hill2 = mix(lit(hex("#3d5f4c"), L), L.haze, 0.26);
  for (let X = 0; X < s.W; X++) {
    const x = X - ox;
    const h1 = 9 + 7 * Math.exp(-(((x - 156) / 26) ** 2)) + 3 * Math.exp(-(((x - 5) / 30) ** 2)) + Math.round(hash(x >> 2, 5));
    const h2 = 6 + 2.4 * Math.sin(x * 0.07) + 2 * hash(x >> 1, 9);
    for (let j = 0; j < h1; j++) cv.set(X, wy - j, hill);
    for (let j = 0; j < h2; j++) cv.set(X, wy - j, hill2);
  }
  for (const [x, h] of [[148, 9], [154, 11], [161, 8]]) cv.rect(ox + x, wy - 14 - h, 1, h + 1, hill);

  // Filler blocks behind, hazed out, across any width.
  for (let X = -8; X < s.W + 8; X += 7) {
    const x = X - ox;
    const core = Math.exp(-(((x - 76) / 46) ** 2));
    const h = Math.round(5 + core * 27 + hash(X + 400, 3) * (4 + core * 9));
    tower(ctx, x, 6 + Math.round(hash(X, 4) * 2), h, { c: ["#a9b7c4", "#b9b0ac", "#9fb0b8"][(X + 800) % 3], d: "#74879a", g: "#6d8aa0", far: 0.36, busy: 0.55 });
  }

  // Queen's Wharf: a pair of leaning curved towers and the Sky Deck between.
  tower(ctx, 27, 8, 47, { c: "#cdb994", d: "#94805f", g: "#5c7688", win: "bands", top: (i) => [6, 4, 2, 1, 0, 0, 1, 2][i] });
  tower(ctx, 38, 8, 43, { c: "#d6c39d", d: "#9b8765", g: "#5c7688", win: "bands", top: (i) => [2, 1, 0, 0, 1, 3, 5, 7][i] });
  cv.rect(ox + 25, wy - 21, 23, 2, lit(hex("#efe2c4"), L));
  cv.rect(ox + 26, wy - 19, 21, 1, lit(hex("#6f624c"), L));
  // 1 William Street: bronze, sharply chamfered.
  tower(ctx, 49, 10, 50, { c: "#b98f58", d: "#7a5a38", g: "#6b5a4c", win: "stripes", busy: 1.25, top: (i) => Math.max(0, 9 - i * 2) });
  // Infinity, all rippling balconies.
  tower(ctx, 62, 8, 49, { c: "#dfe8ec", d: "#97abb8", g: "#4a86a8", win: "wave", ph: 1, top: (i) => (i === 0 || i === 7 ? 2 : 0) });
  // Brisbane Skytower: the tallest, white, stepped.
  tower(ctx, 72, 10, 58, { c: "#eef2f4", d: "#a4b3bf", g: "#4f86ad", win: "grid", top: (i) => (i < 2 ? 5 : i < 4 ? 2 : i < 7 ? 0 : 3) });
  // The One and Soleil.
  tower(ctx, 85, 8, 54, { c: "#8fb4cc", d: "#547a96", g: "#2f6288", win: "stripes", top: (i) => (i > 5 ? 3 : 0) });
  tower(ctx, 95, 7, 50, { c: "#d3d8da", d: "#8c98a2", g: "#46718e", win: "grid", top: (i) => Math.abs(i - 3) });
  // Riparian Plaza with its striped mast.
  tower(ctx, 105, 9, 39, { c: "#c8d2d8", d: "#8496a4", g: "#5f8fae", win: "bands", top: (i) => (i < 2 || i > 6 ? 3 : 0) });
  for (let j = 0; j < 11; j++) cv.set(ox + 109, wy - 40 - j, lit(hex(j & 1 ? "#dfe6ea" : "#8898a4"), L));
  // Aurora, then pink-granite Waterfront Place with its stepped cap.
  tower(ctx, 117, 7, 41, { c: "#b9c9cf", d: "#76909e", g: "#3f7894", win: "wave", ph: 3, top: (i) => (i < 3 ? 2 : 0) });
  tower(ctx, 126, 11, 30, { c: "#d9a99a", d: "#a0766c", g: "#7a5f66", win: "grid", top: (i) => [6, 4, 4, 2, 2, 0, 2, 2, 4, 4, 6][i] });
  tower(ctx, 140, 8, 21, { c: "#d8d2c4", d: "#9c9486", g: "#5d7d92" });
  tower(ctx, 151, 9, 16, { c: "#c08a6a", d: "#86593f", g: "#5b5450" });
  tower(ctx, 163, 7, 19, { c: "#c9d3d6", d: "#8797a0", g: "#547f98", win: "bands" });
  tower(ctx, 173, 10, 13, { c: "#b77a5c", d: "#7d4d38", g: "#4d4644" });
  tower(ctx, 196, 9, 17, { c: "#d3cdbf", d: "#968e80", g: "#55788e" });

  // City Hall's clock tower, in sandstone, in front of it all.
  const sand = lit(hex("#e8cf9c"), L);
  const sandD = lit(hex("#b0935f"), L);
  cv.rect(ox + 60, wy - 20, 4, 20, sand);
  cv.rect(ox + 63, wy - 20, 1, 20, sandD);
  cv.rect(ox + 61, wy - 23, 2, 3, sand);
  cv.set(ox + 61, wy - 24, lit(hex("#6fa08c"), L));
  cv.set(ox + 62, wy - 24, lit(hex("#6fa08c"), L));
  cv.set(ox + 61, wy - 18, L.lamps > 0.2 ? hex("#fff3c4") : lit(hex("#ffffff"), L));
  cv.set(ox + 62, wy - 18, L.lamps > 0.2 ? hex("#ffe08a") : lit(hex("#ffffff"), L));
  cv.rect(ox + 53, wy - 7, 18, 7, sand);
  for (let i = 1; i < 18; i += 2) cv.rect(ox + 53 + i, wy - 5, 1, 4, L.lamps > 0.2 ? mix(sandD, hex("#ffcf7a"), 0.7) : sandD);
  cv.rect(ox + 53, wy - 7, 18, 1, lit(hex("#fbe9c2"), L));
}

/** River walls, fig trees and palms along the far bank. */
function shore(ctx) {
  const { cv, L, s, wy, ox } = ctx;
  const leaf = [lit(hex("#2f6a40"), L), lit(hex("#43874c"), L), lit(hex("#65a653"), L)];
  for (let X = 0; X < s.W; X++) {
    const x = X - ox;
    const bump = 1 + Math.round(hash(x >> 1, 21) * 2 + (x < 24 || x > 136 ? 1.6 * Math.abs(Math.sin(x * 0.33)) : 0));
    for (let j = 0; j < bump; j++) cv.set(X, wy - 1 - j, leaf[j === bump - 1 ? 2 : hash(x, j) > 0.5 ? 1 : 0]);
    cv.set(X, wy, lit(hex(hash(x, 2) > 0.8 ? "#a08a68" : "#7d6b52"), L));
  }
  const bark = lit(hex("#6b5138"), L);
  for (const [x, h] of [[24, 7], [47, 6], [51, 8], [138, 7], [149, 6]]) {
    cv.rect(ox + x, wy - h, 1, h, bark);
    for (const [i, j] of [[-2, 1], [-1, 0], [1, 0], [2, 1], [0, -1], [-2, 0], [2, 0]]) cv.set(ox + x + i, wy - h + j, leaf[j < 0 ? 2 : 1]);
  }
  if (L.lamps > 0.1) {
    for (let X = 3; X < s.W; X += 6) cv.set(X, wy - 1, mix(leaf[0], hex("#ffd58a"), L.lamps));
  }
}

/** The river: the city turned over, stretched, darkened and dithered. */
function river(ctx) {
  const { cv, L, s, wy, sky } = ctx;
  const deep = mix(lit(hex("#2f6467"), L), L.stops[0], 0.35);
  for (let y = wy + 1; y < s.H; y++) {
    const d = y - wy;
    const f = d / (s.H - wy);
    for (let x = 0; x < s.W; x++) {
      const sy = wy - Math.round(d * 1.7);
      const sx = clamp(x + (((d * 7) % 3) - 1) * (hash(y, x >> 3) > 0.5 ? 1 : 0), 0, s.W - 1);
      const src = cv.get(sx, sy) ?? sky.get(sx, Math.max(0, sy)) ?? L.stops[2];
      let c = mix(src, deep, clamp(0.3 + f * 0.45 + (dither(x, y) - 0.5) * 0.1));
      if (y === wy + 1) c = mix(c, [0, 0, 0], 0.25);
      cv.set(x, y, c);
    }
  }
}

/** What the near bank's tree is doing this month. */
export function blossom(month) {
  if (month === 10 || month === 11) return ["#6f4bb0", "#9068cf", "#b592ea"]; // jacaranda
  if (month === 12 || month === 1) return ["#a92a20", "#e0442c", "#ff7a48"]; // poinciana
  if (month >= 6 && month <= 8) return ["#8c7a1c", "#cfae28", "#f6dc58"]; // wattle
  return ["#28603a", "#3f8547", "#68ab52"];
}

function nearBank(ctx) {
  const { cv, L, s } = ctx;
  const R = s.W;
  const B = s.H;
  const g = [lit(hex("#1f4a30"), L), lit(hex("#2f6a3a"), L), lit(hex("#4f9145"), L)];
  for (let x = R - 74; x < R; x++) {
    const h = Math.round(9 * clamp((x - (R - 74)) / 40) ** 0.7 + hash(x, 77) * 1.4);
    for (let j = 0; j < h; j++) cv.set(x, B - 1 - j, j === h - 1 ? g[2] : hash(x, j) > 0.72 ? g[2] : hash(x, j + 9) > 0.45 ? g[1] : g[0]);
  }
  const bark = lit(hex("#5a4232"), L);
  const barkD = lit(hex("#3c2b22"), L);
  const tx = R - 12;
  const ty = B - 8;
  for (let j = 0; j < 13; j++) {
    cv.set(tx + (j > 7 ? 1 : 0), ty - j, bark);
    cv.set(tx + 1 + (j > 7 ? 1 : 0), ty - j, barkD);
  }
  cv.line(tx, ty - 7, tx - 8, ty - 13, barkD);
  cv.line(tx + 1, ty - 9, tx + 9, ty - 14, barkD);
  const f = blossom(s.month).map((c) => lit(hex(c), L));
  for (const [cx, cy, rx, ry] of [[-10, -16, 9, 4], [1, -19, 11, 5], [11, -16, 9, 5], [-3, -14, 7, 3]]) {
    for (let y = -ry; y <= ry; y++) {
      for (let x = -rx; x <= rx; x++) {
        const r = (x / rx) ** 2 + (y / ry) ** 2;
        const n = hash(tx + cx + x, cy + y + 60);
        if (r > 0.78 + n * 0.32) continue;
        const v = -y / ry + (n - 0.5) * 1.1;
        cv.set(tx + cx + x, ty + cy + y, n > 0.9 ? g[1] : f[v > 0.45 ? 2 : v > -0.35 ? 1 : 0]);
      }
    }
  }
}

export function drawCity(s, sky) {
  const L = lighting(s);
  const cv = new Canvas(s.W, s.H);
  const ctx = { cv, L, s, sky, wy: waterY(s.H), ox: originX(s.W), windows: [] };
  skyline(ctx);
  wheel(ctx);
  shore(ctx);
  bridge(ctx);
  // A window covered by something drawn later must not flicker through it.
  const kept = ctx.windows.filter((w) => w[0] >= 0 && w[0] < s.W && cv.px[w[1] * s.W + w[0]] === w[3]);
  river(ctx);
  // What the near bank covers, so the river's traffic passes behind it.
  const before = new Uint32Array(cv.px);
  nearBank(ctx);
  cv.near = cv.px.map((v, i) => (v === before[i] ? 0 : 1));
  return { cv, windows: kept };
}
