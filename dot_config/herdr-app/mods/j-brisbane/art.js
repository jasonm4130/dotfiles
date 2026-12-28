// Painterly atmospheric Brisbane renderer (Retina 2x software canvas).
// Optimized for QuickJS: OKLab is used for palette stops and sky ramps, while
// all per-pixel loops run pure allocation-free scalar RGB math.
//
// Produces three still layers in straight RGBA:
//   drawSky(s)        — opaque sky: OKLab gradients, clouds, stars/Crux, sun/moon
//   drawCity(s, sky)  — transparent above skyline, opaque shore + rippled river
//   drawBank(s)       — transparent foreground Kangaroo Point bank + seasonal tree
//
// All public coordinates (waterY, originX, BRIDGE, chord, windows) are in
// logical card units (0..s.W, 0..s.H) so GPU vector overlays align exactly.

export const clamp = (v, lo = 0, hi = 1) => (v < lo ? lo : v > hi ? hi : v);
export const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
export const hex = (s) => [parseInt(s.slice(1, 3), 16), parseInt(s.slice(3, 5), 16), parseInt(s.slice(5, 7), 16)];
export const css = (c) => "#" + c.map((v) => Math.round(clamp(v, 0, 255)).toString(16).padStart(2, "0")).join("");

const clamp255 = (v) => (v <= 0 ? 0 : v >= 255 ? 255 : (v + 0.5) | 0);
const packRGBA = (r, g, b, a) => ((clamp255(a) << 24) | (clamp255(b) << 16) | (clamp255(g) << 8) | clamp255(r)) >>> 0;

export function hash(a, b = 0) {
  let h = (Math.imul(a | 0, 374761393) + Math.imul(b | 0, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

// ------------------------------------------------------------ OKLab color

const srgbToLin = (v) => {
  const x = clamp(v / 255);
  return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
};
const linToSrgb = (x) => {
  const c = clamp(x);
  return 255 * (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055);
};

function rgbToOklab(rgb) {
  const r = srgbToLin(rgb[0]);
  const g = srgbToLin(rgb[1]);
  const b = srgbToLin(rgb[2]);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

function oklabToRgb(lab) {
  const l_ = lab[0] + 0.3963377774 * lab[1] + 0.2158037573 * lab[2];
  const m_ = lab[0] - 0.1055613458 * lab[1] - 0.0638541728 * lab[2];
  const s_ = lab[0] - 0.0894841775 * lab[1] - 1.291485548 * lab[2];
  const l = l_ * l_ * l_;
  const m = m_ * m_ * m_;
  const s = s_ * s_ * s_;
  return [
    linToSrgb(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    linToSrgb(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    linToSrgb(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
  ];
}

export function mixOklab(a, b, t) {
  const u = clamp(t);
  const la = rgbToOklab(a);
  const lb = rgbToOklab(b);
  return oklabToRgb([la[0] + (lb[0] - la[0]) * u, la[1] + (lb[1] - la[1]) * u, la[2] + (lb[2] - la[2]) * u]);
}

// ------------------------------------------------------------ smooth noise

function noise2(x, y) {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const fx = x - xi;
  const fy = y - yi;
  const xf = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
  const yf = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
  const a = hash(xi, yi);
  const b = hash(xi + 1, yi);
  const c = hash(xi, yi + 1);
  const d = hash(xi + 1, yi + 1);
  return a + (b - a) * xf + (c - a) * yf + (a - b - c + d) * xf * yf;
}

function fbm(x, y, oct = 3) {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let fx = x;
  let fy = y;
  for (let i = 0; i < oct; i++) {
    sum += amp * noise2(fx, fy);
    norm += amp;
    fx *= 2.03;
    fy *= 2.07;
    amp *= 0.5;
  }
  return sum / norm;
}

// --------------------------------------------------------------- geometry

/** River shoreline y in logical card units. Keeps sky generous for the HUD. */
export const waterY = (H) => Math.round(clamp(H * 0.68, 66, 178));

/** Logical x origin: the 312-wide Brisbane composition stays centered at any width. */
export const originX = (W) => Math.round((W - 312) / 2);

/** Story Bridge geometry in logical units relative to originX / waterY. */
export const BRIDGE = { left: 132, t1: 168, t2: 274, right: 312, deck: 16, peak: 42, mid: 14 };

export function chord(x) {
  const { left, t1, t2, right, peak, mid } = BRIDGE;
  const curve = (u) => u * u * 0.58 + u * 0.42;
  if (x < t1) return 3 + (peak - 3) * curve(clamp((x - left) / (t1 - left)));
  if (x > t2) return 3 + (peak - 3) * curve(clamp((right - x) / (right - t2)));
  const d = Math.min(x - t1, t2 - x);
  const arm = 38;
  return d >= arm ? mid : mid + (peak - mid) * curve(1 - d / arm);
}

// ------------------------------------------------------------------ light

const SKY = [
  [-18, "#050916", "#0b142c", "#142144", "#21325a", "#344670"],
  [-10, "#0b1128", "#1a2048", "#352e64", "#5c3f70", "#8e5578"],
  [-4.5, "#17204d", "#3c3474", "#81487a", "#cc6b76", "#f5a074"],
  [0, "#243d73", "#5c5a92", "#b8768c", "#f19b6f", "#ffd086"],
  [5, "#2d60a8", "#5b8ec4", "#9fb8d4", "#ecccaa", "#ffe2a6"],
  [14, "#2466ba", "#4490d9", "#7abae9", "#b7dcf2", "#e4f0e8"],
  [40, "#1c5eb5", "#3585da", "#64b0ed", "#9fd5f6", "#cfeefb"],
].map(([a, ...c]) => [a, c.map(hex)]);

const LIGHT = [
  [-18, [0.22, 0.25, 0.42]],
  [-9, [0.29, 0.29, 0.48]],
  [-4, [0.5, 0.41, 0.58]],
  [0, [0.8, 0.62, 0.63]],
  [5, [0.99, 0.86, 0.74]],
  [14, [1.02, 0.99, 0.94]],
  [40, [1.03, 1.03, 1.02]],
];

function keyed(table, alt, join) {
  if (alt <= table[0][0]) return table[0][1];
  for (let i = 1; i < table.length; i++) {
    if (alt <= table[i][0]) return join(table[i - 1][1], table[i][1], (alt - table[i - 1][0]) / (table[i][0] - table[i - 1][0]));
  }
  return table[table.length - 1][1];
}

/** 0 at night, 1 in full daylight. */
export const daylight = (alt) => clamp((alt + 9) / 16);

export function lighting(s) {
  const day = daylight(s.alt);
  const gloom = clamp(Math.max((s.cloud - 0.38) * 1.45, s.rain * 0.92, s.storm ? 1 : 0));
  const grey = s.storm
    ? [hex("#16202a"), hex("#22303c"), hex("#33444d"), hex("#4d5d61"), hex("#76847f")]
    : [hex("#586b7d"), hex("#6f8293"), hex("#899aa8"), hex("#a4b2bc"), hex("#c3cccf")];
  const lum = s.storm ? 0.28 + day * 0.72 : 0.14 + day * 0.86;
  const nightCast = [0.84, 0.92, 1.28];
  const rawStops = keyed(SKY, s.alt, (a, b, t) => a.map((c, i) => mixOklab(c, b[i], t)));
  const stops = rawStops.map((c, i) => {
    const g = grey[i].map((v, k) => v * lum * (day < 0.5 ? 1 + (nightCast[k] - 1) * (1 - day * 2) : 1));
    return mixOklab(c, g, gloom * (s.storm ? 0.92 : 0.84));
  });
  let light = keyed(LIGHT, s.alt, mix);
  const flat = (light[0] + light[1] + light[2]) / 3;
  light = mix(light, [flat * 0.86, flat * 0.91, flat * 0.98], gloom * 0.78);
  if (s.storm) light = light.map((v) => v * 0.72);
  const lamps = clamp(Math.max((3.5 - s.alt) / 7.5, s.storm ? 0.82 : 0, (gloom - 0.72) * 1.3 * (s.alt < 12 ? 1 : 0)));
  return { stops, light, day, gloom, lamps, haze: stops[4] };
}

const lit = (c, L) => [c[0] * L.light[0], c[1] * L.light[1], c[2] * L.light[2]];

// ------------------------------------------------------------ AA canvas

/** Straight-RGBA pixel buffer with fast scalar blending & AA vector primitives. */
export class Canvas {
  constructor(W, H) {
    this.W = W;
    this.H = H;
    this.px = new Uint32Array(W * H); // 0xAABBGGRR
    this._cov = null;
  }

  setRGB(x, y, r, g, b, a = 255) {
    const ix = x | 0;
    const iy = y | 0;
    if (ix < 0 || iy < 0 || ix >= this.W || iy >= this.H) return;
    this.px[iy * this.W + ix] = packRGBA(r, g, b, a);
  }

  set(x, y, c, a = 1) {
    this.setRGB(x, y, c[0], c[1], c[2], a * 255);
  }

  get(x, y) {
    const ix = x | 0;
    const iy = y | 0;
    if (ix < 0 || iy < 0 || ix >= this.W || iy >= this.H) return null;
    const v = this.px[iy * this.W + ix];
    const a = (v >>> 24) / 255;
    if (a <= 0) return null;
    return [v & 255, (v >> 8) & 255, (v >> 16) & 255, a];
  }

  blendRGB(x, y, r, g, b, a) {
    if (a <= 0.003) return;
    const ix = x | 0;
    const iy = y | 0;
    if (ix < 0 || iy < 0 || ix >= this.W || iy >= this.H) return;
    const sa = a > 1 ? 1 : a;
    const idx = iy * this.W + ix;
    const dst = this.px[idx];
    const da = (dst >>> 24) / 255;
    if (da <= 0.001) {
      this.px[idx] = packRGBA(r, g, b, sa * 255);
      return;
    }
    const isa = 1 - sa;
    const oa = sa + da * isa;
    const inv = 1 / oa;
    const dr = dst & 255;
    const dg = (dst >> 8) & 255;
    const db = (dst >> 16) & 255;
    const daIsa = da * isa;
    this.px[idx] = packRGBA(
      (r * sa + dr * daIsa) * inv,
      (g * sa + dg * daIsa) * inv,
      (b * sa + db * daIsa) * inv,
      oa * 255,
    );
  }

  blend(x, y, c, a) {
    this.blendRGB(x, y, c[0], c[1], c[2], a);
  }

  fillRectAA(x, y, w, h, c, a = 1) {
    if (w <= 0 || h <= 0 || a <= 0.003) return;
    const cr = c[0], cg = c[1], cb = c[2];
    const x0 = Math.max(0, Math.floor(x));
    const y0 = Math.max(0, Math.floor(y));
    const x1 = Math.min(this.W, Math.ceil(x + w));
    const y1 = Math.min(this.H, Math.ceil(y + h));
    for (let j = y0; j < y1; j++) {
      const cy = Math.min(j + 1, y + h) - Math.max(j, y);
      if (cy <= 0) continue;
      for (let i = x0; i < x1; i++) {
        const cx = Math.min(i + 1, x + w) - Math.max(i, x);
        if (cx > 0) this.blendRGB(i, j, cr, cg, cb, a * cx * cy);
      }
    }
  }

  fillCircleAA(cx, cy, r, c, a = 1) {
    if (r <= 0 || a <= 0.003) return;
    const cr = c[0], cg = c[1], cb = c[2];
    const x0 = Math.max(0, Math.floor(cx - r - 1));
    const y0 = Math.max(0, Math.floor(cy - r - 1));
    const x1 = Math.min(this.W - 1, Math.ceil(cx + r + 1));
    const y1 = Math.min(this.H - 1, Math.ceil(cy + r + 1));
    const rMax = r + 0.5;
    for (let y = y0; y <= y1; y++) {
      const dy = y + 0.5 - cy;
      const dy2 = dy * dy;
      for (let x = x0; x <= x1; x++) {
        const dx = x + 0.5 - cx;
        const d2 = dx * dx + dy2;
        if (d2 >= rMax * rMax) continue;
        const cov = rMax - Math.sqrt(d2);
        this.blendRGB(x, y, cr, cg, cb, a * (cov > 1 ? 1 : cov));
      }
    }
  }

  radialGlow(cx, cy, r, c, a = 1, ryScale = 1, pow = 2.0) {
    if (r <= 0 || a <= 0.003) return;
    const cr = c[0], cg = c[1], cb = c[2];
    const x0 = Math.max(0, Math.floor(cx - r));
    const y0 = Math.max(0, Math.floor(cy - r / ryScale));
    const x1 = Math.min(this.W - 1, Math.ceil(cx + r));
    const y1 = Math.min(this.H - 1, Math.ceil(cy + r / ryScale));
    const invR = 1 / r;
    const isSq = pow === 2.0;
    for (let y = y0; y <= y1; y++) {
      const dy = (y + 0.5 - cy) * ryScale;
      const dy2 = dy * dy;
      for (let x = x0; x <= x1; x++) {
        const dx = x + 0.5 - cx;
        const d = Math.sqrt(dx * dx + dy2) * invR;
        if (d >= 1) continue;
        const u = 1 - d;
        this.blendRGB(x, y, cr, cg, cb, a * (isSq ? u * u : u ** pow));
      }
    }
  }

  drawLineAA(x0, y0, x1, y1, width, c, a = 1) {
    if (a <= 0.003) return;
    const cr = c[0], cg = c[1], cb = c[2];
    const half = width * 0.5;
    const pad = half + 1;
    const bx0 = Math.max(0, Math.floor(Math.min(x0, x1) - pad));
    const by0 = Math.max(0, Math.floor(Math.min(y0, y1) - pad));
    const bx1 = Math.min(this.W - 1, Math.ceil(Math.max(x0, x1) + pad));
    const by1 = Math.min(this.H - 1, Math.ceil(Math.max(y0, y1) + pad));
    const dx = x1 - x0;
    const dy = y1 - y0;
    const lenSq = dx * dx + dy * dy;
    const invLenSq = lenSq > 0 ? 1 / lenSq : 0;
    const maxD = half + 0.5;
    const maxD2 = maxD * maxD;
    for (let y = by0; y <= by1; y++) {
      const py = y + 0.5 - y0;
      for (let x = bx0; x <= bx1; x++) {
        const px = x + 0.5 - x0;
        let t = (px * dx + py * dy) * invLenSq;
        if (t < 0) t = 0;
        else if (t > 1) t = 1;
        const ex = px - dx * t;
        const ey = py - dy * t;
        const d2 = ex * ex + ey * ey;
        if (d2 >= maxD2) continue;
        const cov = maxD - Math.sqrt(d2);
        this.blendRGB(x, y, cr, cg, cb, a * (cov > 1 ? 1 : cov));
      }
    }
  }

  /** Scanline polygon fill with 4x vertical supersampled coverage AA (reusable buffer). */
  fillPolyAA(pts, c, a = 1) {
    if (pts.length < 3 || a <= 0.003) return;
    if (!this._cov) this._cov = new Float32Array(this.W);
    const covBuf = this._cov;
    const cr = c[0], cg = c[1], cb = c[2];
    let minY = Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < pts.length; i++) {
      const py = pts[i][1];
      if (py < minY) minY = py;
      if (py > maxY) maxY = py;
    }
    const y0 = Math.max(0, Math.floor(minY));
    const y1 = Math.min(this.H - 1, Math.ceil(maxY));
    const n = pts.length;
    const W = this.W;
    const xs = [];
    for (let y = y0; y <= y1; y++) {
      let rowMin = W;
      let rowMax = -1;
      for (let s = 0; s < 4; s++) {
        const sy = y + (s + 0.5) * 0.25;
        xs.length = 0;
        for (let i = 0, j = n - 1; i < n; j = i++) {
          const yi = pts[i][1];
          const yj = pts[j][1];
          if ((yi <= sy && yj > sy) || (yj <= sy && yi > sy)) {
            xs.push(pts[i][0] + ((sy - yi) * (pts[j][0] - pts[i][0])) / (yj - yi));
          }
        }
        if (xs.length < 2) continue;
        if (xs.length > 2) xs.sort((u, v) => u - v);
        else if (xs[0] > xs[1]) {
          const tmp = xs[0];
          xs[0] = xs[1];
          xs[1] = tmp;
        }
        for (let k = 0; k + 1 < xs.length; k += 2) {
          const sx0 = xs[k] < 0 ? 0 : xs[k];
          const sx1 = xs[k + 1] > W ? W : xs[k + 1];
          if (sx1 <= sx0) continue;
          const ix0 = Math.floor(sx0);
          const ix1 = Math.ceil(sx1);
          if (ix0 < rowMin) rowMin = ix0;
          if (ix1 > rowMax) rowMax = ix1;
          for (let x = ix0; x < ix1; x++) {
            const lo = x > sx0 ? x : sx0;
            const hi = x + 1 < sx1 ? x + 1 : sx1;
            covBuf[x] += (hi - lo) * 0.25;
          }
        }
      }
      if (rowMax >= rowMin) {
        for (let x = rowMin; x < rowMax; x++) {
          const cov = covBuf[x];
          if (cov > 0) {
            covBuf[x] = 0;
            this.blendRGB(x, y, cr, cg, cb, a * cov);
          }
        }
      }
    }
  }
}

// ------------------------------------------------------------------- sky

// Southern Cross (Crux) + Alpha & Beta Centauri offsets in logical units.
const CRUX = [
  [0, 0, 1.3], // Acrux
  [0, 14, 1.15], // Gacrux
  [-6, 6, 1.1], // Mimosa
  [6, 5, 0.85], // Imai
  [3, 9, 0.5], // Ginan
  [-20, 13, 1.25], // Alpha Cen
  [-13, 11, 1.05], // Beta Cen
];

export function drawSky(s) {
  const sc = s.scale ?? 2;
  const PW = Math.round(s.W * sc);
  const PH = Math.round(s.H * sc);
  const L = lighting(s);
  const cv = new Canvas(PW, PH);
  const px = cv.px;
  const wy = Math.round(waterY(s.H) * sc);
  const clear = 1 - L.gloom;
  const sunUp = s.alt > -6 && clear > 0.04;
  const sunX = s.sunX * sc;
  const sunY = s.sunY * sc;
  const moonX = s.moonX * sc;
  const moonY = s.moonY * sc;
  const glowC = s.alt < 7 ? hex("#ffd28a") : hex("#fffbe6");
  const glowR = glowC[0], glowG = glowC[1], glowB = glowC[2];
  const cityGlow = hex("#e89a5c");
  const cityR = cityGlow[0], cityG = cityGlow[1], cityB = cityGlow[2];

  // Multi-stop OKLab sky ramp (240 entries computed once — zero banding).
  const RAMP_N = 240;
  const rampR = new Float32Array(RAMP_N + 1);
  const rampG = new Float32Array(RAMP_N + 1);
  const rampB = new Float32Array(RAMP_N + 1);
  for (let i = 0; i <= RAMP_N; i++) {
    const p = (i / RAMP_N) * 4;
    const k = Math.min(3, Math.floor(p));
    const c = mixOklab(L.stops[k], L.stops[k + 1], p - k);
    rampR[i] = c[0];
    rampG[i] = c[1];
    rampB[i] = c[2];
  }

  // Precompute horizontal exponential tables so the inner x-loop has zero Math.exp calls.
  const invSunW = 1 / (PW * 0.42);
  const invSunH = 1 / (Math.max(1, wy) * 0.65);
  const sunExpX = sunUp ? new Float32Array(PW) : null;
  const sunBandX = sunUp ? new Float32Array(PW) : null;
  const cityExpX = (1 - L.day) > 0.02 ? new Float32Array(PW) : null;
  const isWarmTwilight = s.alt > -10 && s.alt < 12;
  const maxCityAmt = (1 - L.day) * (s.storm ? 0.14 : 0.22);

  if (sunUp) {
    for (let x = 0; x < PW; x++) {
      const dx = (x - sunX) * invSunW;
      const dx2 = dx * dx;
      sunExpX[x] = Math.exp(-dx2 * 1.45);
      sunBandX[x] = isWarmTwilight ? Math.exp(-dx2 * 0.9) : 0;
    }
  }
  if (cityExpX) {
    for (let x = 0; x < PW; x++) {
      const dx = (x - PW * 0.4) * invSunW;
      cityExpX[x] = Math.exp(-dx * dx * 1.2);
    }
  }

  const scatterScale = (isWarmTwilight ? 0.46 : 0.24) * clear;
  const skyMaxY = Math.min(PH - 1, wy + Math.round(4 * sc));
  for (let y = 0; y <= skyMaxY; y++) {
    const fy = clamp(y / Math.max(1, wy));
    const ri = Math.round(fy * RAMP_N);
    const br = rampR[ri], bg = rampG[ri], bb = rampB[ri];
    const dy = (y - sunY) * invSunH;
    const sunExpY = sunUp ? Math.exp(-dy * dy * 1.45) * scatterScale : 0;
    const bandY = sunUp && isWarmTwilight ? fy * fy * fy * 0.34 * clear : 0;
    const cityY = cityExpX ? maxCityAmt * fy * fy * Math.sqrt(fy) : 0;
    const row = y * PW;

    for (let x = 0; x < PW; x++) {
      let r = br, g = bg, b = bb;
      if (sunUp) {
        const scA = sunExpX[x] * sunExpY;
        if (scA > 0.004) {
          r += (glowR - r) * scA;
          g += (glowG - g) * scA;
          b += (glowB - b) * scA;
        }
        if (bandY > 0.004) {
          const bA = sunBandX[x] * bandY;
          r += (glowR - r) * bA;
          g += (glowG - g) * bA;
          b += (glowB - b) * bA;
        }
      }
      if (cityY > 0.004) {
        const cA = cityExpX[x] * cityY;
        r += (cityR - r) * cA;
        g += (cityG - g) * cA;
        b += (cityB - b) * cA;
      }
      const d = ((((x * 13 + y * 29) & 15) / 15) - 0.5) * 1.2;
      px[row + x] = packRGBA(r + d, g + d, b + d, 255);
    }
  }

  // Soft volumetric clouds sampled on a coarse step=4 grid (~156x84) and bilinearly upsampled.
  const STEP = 4;
  const cirrusVis = clamp(s.cloud * 1.4) * (1 - clamp((s.cloud - 0.88) * 4)) * (s.storm ? 0.15 : 0.72);
  if (cirrusVis > 0.04) {
    const cLight = s.alt < 7 ? mixOklab(L.stops[4], hex("#ffdfb3"), 0.62) : mixOklab(L.stops[4], hex("#ffffff"), 0.82 * L.day + 0.12);
    const cShade = mixOklab(L.stops[2], cLight, 0.36);
    const sr = cShade[0], sg = cShade[1], sb = cShade[2];
    const dr = cLight[0] - sr, dg = cLight[1] - sg, db = cLight[2] - sb;
    const maxY = Math.round(wy * 0.68);
    const gw = Math.ceil(PW / STEP) + 1;
    const gh = Math.ceil(maxY / STEP) + 1;
    const gA = new Float32Array(gw * gh);
    const gT = new Float32Array(gw * gh);
    const invFX = 1 / (92 * sc);
    const invFY = 1 / (12 * sc);
    for (let gy = 0; gy < gh; gy++) {
      const y = gy * STEP;
      const band = Math.sin(clamp(y / Math.max(1, maxY)) * Math.PI);
      const off = gy * gw;
      for (let gx = 0; gx < gw; gx++) {
        const x = gx * STEP;
        const n1 = fbm(x * invFX + 2.3, y * invFY + 5.1, 3);
        const wisp = clamp((n1 - 0.54) * 3.5);
        if (wisp <= 0.015) continue;
        const nUp = fbm(x * invFX + 2.3, (y - 3 * sc) * invFY + 5.1, 2);
        gA[off + gx] = wisp * band * cirrusVis * 0.42;
        gT[off + gx] = clamp(0.45 + (n1 - nUp) * 2.5);
      }
    }
    const invS = 1 / STEP;
    for (let y = 0; y < maxY; y++) {
      const fy = y * invS;
      const y0 = fy | 0;
      const ty = fy - y0;
      const ity = 1 - ty;
      const row0 = y0 * gw;
      const row1 = row0 + gw;
      const pRow = y * PW;
      for (let x = 0; x < PW; x++) {
        const fx = x * invS;
        const x0 = fx | 0;
        const tx = fx - x0;
        const itx = 1 - tx;
        const a = (gA[row0 + x0] * itx + gA[row0 + x0 + 1] * tx) * ity + (gA[row1 + x0] * itx + gA[row1 + x0 + 1] * tx) * ty;
        if (a <= 0.008) continue;
        const t = (gT[row0 + x0] * itx + gT[row0 + x0 + 1] * tx) * ity + (gT[row1 + x0] * itx + gT[row1 + x0 + 1] * tx) * ty;
        const dst = px[pRow + x];
        const cr = sr + dr * t, cg = sg + dg * t, cb = sb + db * t;
        const ia = 1 - a;
        px[pRow + x] = packRGBA((dst & 255) * ia + cr * a, ((dst >> 8) & 255) * ia + cg * a, ((dst >> 16) & 255) * ia + cb * a, 255);
      }
    }
  }

  if (s.cloud > 0.16) {
    const heavy = clamp((s.cloud - 0.55) / 0.45);
    const isTwilight = s.alt > -8 && s.alt < 10;
    const cTop = s.storm
      ? mixOklab(hex("#5f7079"), hex("#8c9a9b"), L.day * 0.55)
      : isTwilight
        ? mixOklab(hex("#ffd4a8"), L.stops[4], 0.45)
        : mixOklab(hex("#ffffff"), L.stops[4], 0.18 + (1 - L.day) * 0.5);
    const cMid = mixOklab(cTop, s.storm ? hex("#384852") : L.stops[2], s.storm ? 0.55 : isTwilight ? 0.38 : 0.25 + heavy * 0.35);
    const cBot = mixOklab(cMid, s.storm ? hex("#18232c") : L.stops[1], s.storm ? 0.72 : 0.32 + heavy * 0.42);
    const rimCol = isTwilight ? hex("#ffdfa8") : hex("#ffffff");
    const alphaScale = s.storm ? 0.92 : L.day > 0.2 ? 0.82 : 0.44;
    const bandTop = s.storm ? 0 : Math.round(wy * 0.14);
    const bandBot = Math.round(wy * (s.storm ? 0.78 : 0.66));
    const seedX = s.storm ? 11.4 : 3.7;
    const seedY = s.storm ? 2.1 : 6.4;
    const gw = Math.ceil(PW / STEP) + 1;
    const gh = Math.ceil((bandBot - bandTop) / STEP) + 1;
    const gA = new Float32Array(gw * gh);
    const gR = new Float32Array(gw * gh);
    const gG = new Float32Array(gw * gh);
    const gB = new Float32Array(gw * gh);
    const invFX = 1 / ((s.storm ? 76 : 62) * sc);
    const invFY = 1 / ((s.storm ? 28 : 22) * sc);
    const thresh = s.storm ? 0.36 : 0.61 - heavy * 0.17;
    const contrast = s.storm ? 2.6 : 4.2;
    const bandSpan = Math.max(1, bandBot - bandTop);
    for (let gy = 0; gy < gh; gy++) {
      const y = bandTop + gy * STEP;
      const fy = clamp((y - bandTop) / bandSpan);
      const envelope = s.storm
        ? clamp(1.18 - fy * 0.45) * clamp(fy * 4.5 + 0.35)
        : Math.sin(fy * Math.PI) ** 0.75;
      const sunBias = clamp(1 - fy * 1.15);
      const off = gy * gw;
      for (let gx = 0; gx < gw; gx++) {
        const x = gx * STEP;
        const fx = x * invFX + seedX;
        const fyy = y * invFY + seedY;
        const d1 = fbm(fx, fyy, 4);
        const density = clamp((d1 - thresh) * contrast) * envelope;
        if (density <= 0.01) continue;
        const sdx = ((sunX - x) / PW) * 0.14;
        const dUp = fbm(fx + sdx, fyy - 0.18, 2);
        const litAmt = clamp(0.45 + (d1 - dUp) * 3.8 + sunBias * 0.35);
        const m1 = clamp(litAmt * 1.3);
        const m2 = clamp((litAmt - 0.38) * 1.65);
        let r = cBot[0] + (cMid[0] - cBot[0]) * m1;
        let g = cBot[1] + (cMid[1] - cBot[1]) * m1;
        let b = cBot[2] + (cMid[2] - cBot[2]) * m1;
        r += (cTop[0] - r) * m2;
        g += (cTop[1] - g) * m2;
        b += (cTop[2] - b) * m2;
        if (!s.storm && s.alt > -5 && density > 0.08 && density < 0.55 && litAmt > 0.55) {
          const rm = (0.55 - density) * 0.6;
          r += (rimCol[0] - r) * rm;
          g += (rimCol[1] - g) * rm;
          b += (rimCol[2] - b) * rm;
        }
        const a = density * alphaScale;
        const idx = off + gx;
        gA[idx] = a;
        gR[idx] = r * a;
        gG[idx] = g * a;
        gB[idx] = b * a;
      }
    }
    const invS = 1 / STEP;
    for (let y = bandTop; y < bandBot; y++) {
      const fy = (y - bandTop) * invS;
      const y0 = fy | 0;
      const ty = fy - y0;
      const ity = 1 - ty;
      const row0 = y0 * gw;
      const row1 = row0 + gw;
      const pRow = y * PW;
      for (let x = 0; x < PW; x++) {
        const fx = x * invS;
        const x0 = fx | 0;
        const tx = fx - x0;
        const itx = 1 - tx;
        const i00 = row0 + x0;
        const i10 = i00 + 1;
        const i01 = row1 + x0;
        const i11 = i01 + 1;
        const w00 = itx * ity, w10 = tx * ity, w01 = itx * ty, w11 = tx * ty;
        const a = gA[i00] * w00 + gA[i10] * w10 + gA[i01] * w01 + gA[i11] * w11;
        if (a <= 0.008) continue;
        const pr = gR[i00] * w00 + gR[i10] * w10 + gR[i01] * w01 + gR[i11] * w11;
        const pg = gG[i00] * w00 + gG[i10] * w10 + gG[i01] * w01 + gG[i11] * w11;
        const pb = gB[i00] * w00 + gB[i10] * w10 + gB[i01] * w01 + gB[i11] * w11;
        const dst = px[pRow + x];
        const ia = 1 - a;
        px[pRow + x] = packRGBA((dst & 255) * ia + pr, ((dst >> 8) & 255) * ia + pg, ((dst >> 16) & 255) * ia + pb, 255);
      }
    }
  }

  // Night & twilight stars.
  const starVis = clamp((-s.alt - 4.5) / 9) * clamp(1.05 - s.cloud * 1.15);
  if (starVis > 0.04) {
    const warmS = hex("#ffefd2"), midS = hex("#eef3ff"), coolS = hex("#c8d8ff"), whiteS = hex("#f8faff"), haloS = hex("#dce8ff");
    for (let i = 0; i < 92; i++) {
      const sx = hash(i, 211) * PW;
      const sy = hash(i, 212) ** 1.25 * (wy * 0.8);
      const m = hash(i, 213);
      const horizonFade = clamp(1 - sy / (wy * 0.82));
      const a = starVis * horizonFade * (0.28 + m * 0.62);
      const col = m > 0.78 ? warmS : m > 0.45 ? midS : coolS;
      cv.fillCircleAA(sx, sy, (0.35 + m * 0.55) * sc * 0.7, col, a);
    }
    const cx0 = (originX(s.W) + 266) * sc;
    const cy0 = 24 * sc;
    for (const [dx, dy, mag] of CRUX) {
      cv.radialGlow(cx0 + dx * sc, cy0 + dy * sc, 2.6 * sc, haloS, starVis * mag * 0.35);
      cv.fillCircleAA(cx0 + dx * sc, cy0 + dy * sc, (0.55 + mag * 0.4) * sc * 0.65, whiteS, starVis * Math.min(1, mag));
    }
  }

  // Moon glow & Southern Hemisphere disc (waxing lit on the LEFT).
  if (s.moonAlt > -2 && s.moon.illum > 0.02) {
    const vis = clamp(clear * 1.35) * (L.day > 0.6 ? 0.38 : 1);
    if (vis > 0.08) {
      cv.radialGlow(moonX, moonY, 34 * sc, hex("#adc4f2"), 0.24 * s.moon.illum * vis, 1, 2.2);
      cv.radialGlow(moonX, moonY, 14 * sc, hex("#eef3ff"), 0.22 * s.moon.illum * vis, 1, 2.0);
      const R = 7.4 * sc;
      const ph = s.moon.phase;
      const k = Math.cos(ph * 2 * Math.PI);
      const dCol = mixOklab(L.stops[1], hex("#404e72"), 0.25);
      const mLo = hex("#d8d9e2");
      const mHi = hex("#fbf7ea");
      const x0 = Math.max(0, Math.floor(moonX - R - 2));
      const y0 = Math.max(0, Math.floor(moonY - R - 2));
      const x1 = Math.min(PW - 1, Math.ceil(moonX + R + 2));
      const y1 = Math.min(PH - 1, Math.ceil(moonY + R + 2));
      const invTerm = 1 / (sc * 1.2);
      const invMaria = 1 / (R * 0.45);
      const darkVis = vis * 0.42 * (1 - L.day);
      for (let y = y0; y <= y1; y++) {
        const dy = y + 0.5 - moonY;
        const half = Math.sqrt(Math.max(0, R * R - dy * dy));
        for (let x = x0; x <= x1; x++) {
          const dx = x + 0.5 - moonX;
          const d = Math.hypot(dx, dy);
          const edge = clamp(R + 0.6 - d);
          if (edge <= 0) continue;
          const nz = Math.sqrt(Math.max(0, R * R - dx * dx - dy * dy)) / R;
          const u = ph < 0.5 ? -dx : dx;
          const term = clamp((u - half * k) * invTerm + 0.5);
          const maria = fbm(dx * invMaria + 4.1, dy * invMaria + 2.7, 2);
          const lm = clamp(0.45 + (maria - 0.35) * 1.2) * (0.72 + 0.28 * nz);
          const lr = mLo[0] + (mHi[0] - mLo[0]) * lm;
          const lg = mLo[1] + (mHi[1] - mLo[1]) * lm;
          const lb = mLo[2] + (mHi[2] - mLo[2]) * lm;
          cv.blendRGB(
            x,
            y,
            dCol[0] + (lr - dCol[0]) * term,
            dCol[1] + (lg - dCol[1]) * term,
            dCol[2] + (lb - dCol[2]) * term,
            edge * (term > 0.05 ? vis : darkVis),
          );
        }
      }
    }
  }

  // Sun corona & luminous disc.
  if (s.alt > -3 && clear > 0.1) {
    const low = clamp(1 - s.alt / 12);
    const core = mixOklab(hex("#ffffff"), hex("#fff4c4"), low * 0.8);
    const rim = mixOklab(hex("#fff0b5"), hex("#ffa055"), low);
    const R = (7.0 + low * 2.5) * sc;
    cv.radialGlow(sunX, sunY, R * 6.0, rim, 0.32 * clear * (0.5 + 0.5 * low), 1.1, 2.2);
    cv.radialGlow(sunX, sunY, R * 2.6, core, 0.72 * clear, 1.0, 1.9);
    const x0 = Math.max(0, Math.floor(sunX - R - 1));
    const y0 = Math.max(0, Math.floor(sunY - R - 1));
    const x1 = Math.min(PW - 1, Math.ceil(sunX + R + 1));
    const y1 = Math.min(PH - 1, Math.ceil(sunY + R + 1));
    const alpha = 0.65 + 0.35 * clear;
    for (let y = y0; y <= y1; y++) {
      const dy = y + 0.5 - sunY;
      for (let x = x0; x <= x1; x++) {
        const dx = x + 0.5 - sunX;
        const d = Math.hypot(dx, dy);
        const edge = clamp(R + 0.6 - d);
        if (edge <= 0) continue;
        const t = clamp((d / R) ** 2.6);
        cv.blendRGB(
          x,
          y,
          core[0] + (rim[0] - core[0]) * t,
          core[1] + (rim[1] - core[1]) * t,
          core[2] + (rim[2] - core[2]) * t,
          edge * alpha,
        );
      }
    }
  }

  return cv;
}

// ------------------------------------------------------------------ city

const WARM_LAMPS = ["#ffd98e", "#ffebb9", "#ffc66d", "#fff4da", "#c3e4ff"].map(hex);

function paintTower(ctx, x, w, h, o) {
  const { cv, L, s, wy, ox, sc, windows } = ctx;
  const pxBuf = cv.px;
  const cvW = cv.W;
  const far = o.far ?? 0.08;
  const face = mixOklab(lit(hex(o.c), L), L.haze, far);
  const side = mixOklab(lit(hex(o.d), L), L.haze, far);
  const glass = mixOklab(mixOklab(lit(hex(o.g ?? "#3c698a"), L), L.stops[2], 0.24 * L.day), L.haze, far);
  const hazeR = L.haze[0], hazeG = L.haze[1], hazeB = L.haze[2];
  const s0R = L.stops[0][0], s0G = L.stops[0][1], s0B = L.stops[0][2];
  const s3R = L.stops[3][0], s3G = L.stops[3][1], s3B = L.stops[3][2];
  const s4R = L.stops[4][0], s4G = L.stops[4][1], s4B = L.stops[4][2];
  const sunLeft = s.sunX < ox + x + w * 0.5;
  const split = sunLeft ? Math.round(w * 0.7) : Math.round(w * 0.3);
  const seed = Math.round(x * 31 + w * 7);
  const late = clamp((s.min < 300 ? 0.14 : s.min < 420 ? 0.34 : s.min > 1320 ? 0.32 : 0.54) * (o.busy ?? 1));
  const paneKind = o.win ?? "grid";
  const isBands = paneKind === "bands";
  const isStripes = paneKind === "stripes";
  const isWave = paneKind === "wave";
  const cellH = isBands ? 2.6 : 2.3;
  const cellW = isStripes ? 1.8 : 2.1;
  const invCellH = 1 / cellH;
  const invCellW = 1 / cellW;
  const ph = o.ph ?? 0;
  const litAmt = late * L.lamps * (paneKind === "grid" || isStripes ? 1.0 : 0.72);
  const lampsOn = L.lamps > 0.06;
  const dayGlass = L.day > 0.45;
  const parapetH = Math.max(1, Math.round(sc * 0.8));
  const edgeShade = 0.16 * (1 - far);
  const paraAmt = 0.34 * (1 - far * 0.6);
  const fadeFar = 1 - far * 0.8;
  const invSc = 1 / sc;

  const px0 = Math.max(0, Math.round((ox + x) * sc));
  const px1 = Math.min(cvW, Math.round((ox + x + w) * sc));
  if (px1 <= px0) return;
  const pyBot = Math.min(cv.H, Math.round(wy * sc));
  const roofAt = (u) => (o.top ? o.top(clamp(u, 0, 1)) : 0);

  for (let px = px0; px < px1; px++) {
    const lx = (px + 0.5) * invSc - ox - x;
    const u = lx / Math.max(0.01, w);
    const cut = roofAt(u);
    const pyTop = Math.max(0, Math.round((wy - h + cut) * sc));
    const isShade = sunLeft ? lx >= split : lx < split;
    const wr = isShade ? side[0] : face[0];
    const wg = isShade ? side[1] : face[1];
    const wb = isShade ? side[2] : face[2];
    const gradX = isShade ? 0 : (1 - Math.abs(u - (sunLeft ? 0.3 : 0.7))) * 0.02;
    const nearEdge = px === px0 || px === px1 - 1;
    const onSplit = !nearEdge && Math.abs(lx - split) < 0.35;
    const colIdx = Math.floor(lx * invCellW);
    const fx = lx * invCellW - colIdx;
    const glassCol = isStripes ? fx > 0.28 && fx < 0.78 : isBands ? true : fx > 0.22 && fx < 0.82;
    const shadeColOff = isShade ? 53 : 0;
    const topLim = wy - h + cut;
    const spanY = Math.max(1, pyBot - pyTop);
    const invSpanY = 1 / spanY;
    const botPad = pyBot - Math.round(2 * sc);

    for (let py = pyTop; py < pyBot; py++) {
      const ly = py * invSc;
      const fracH = (py - pyTop) * invSpanY;
      const hm = (1 - fracH) * 0.08 * (1 - L.day * 0.35) + gradX;
      let r = wr + (hazeR - wr) * hm;
      let g = wg + (hazeG - wg) * hm;
      let b = wb + (hazeB - wb) * hm;

      if (py < pyTop + parapetH) {
        r += (s3R - r) * paraAmt;
        g += (s3G - g) * paraAmt;
        b += (s3B - b) * paraAmt;
      }
      if (nearEdge) {
        r += (s0R - r) * edgeShade;
        g += (s0G - g) * edgeShade;
        b += (s0B - b) * edgeShade;
      } else if (onSplit) {
        const sa = isShade ? -0.08 : 0.12;
        r += (s3R - r) * sa;
        g += (s3G - g) * sa;
        b += (s3B - b) * sa;
      }

      if (!nearEdge && glassCol && ly - topLim > 1.8 && py < botPad) {
        const yf = (wy - ly) * invCellH;
        const floorIdx = Math.floor(yf);
        const fy = yf - floorIdx;
        let isGlass = false;
        if (isBands) isGlass = fy > 0.3 && fy < 0.82;
        else if (isStripes) isGlass = fy > 0.12 && fy < 0.92;
        else if (isWave) {
          const wv = Math.sin(floorIdx * 0.55 + ph) * 0.15;
          isGlass = fy + wv > 0.28 && fy + wv < 0.76;
        } else isGlass = fy > 0.28 && fy < 0.82;

        if (isGlass) {
          const stIdx = fracH < 0.25 ? 3 : fracH < 0.65 ? 2 : 1;
          const st = L.stops[stIdx];
          const sAmt = 0.35 * L.day;
          r = glass[0] + (st[0] - glass[0]) * sAmt;
          g = glass[1] + (st[1] - glass[1]) * sAmt;
          b = glass[2] + (st[2] - glass[2]) * sAmt;
          if (isShade) {
            r += (side[0] - r) * 0.35;
            g += (side[1] - g) * 0.35;
            b += (side[2] - b) * 0.35;
          }
          const cell = hash(seed + colIdx * 13 + shadeColOff, floorIdx * 17);
          if (lampsOn && cell < litAmt) {
            const lamp = WARM_LAMPS[(hash(floorIdx, seed + colIdx * 7) * WARM_LAMPS.length) | 0];
            const str = (0.55 + 0.4 * hash(colIdx, floorIdx + seed)) * fadeFar;
            r += (lamp[0] - r) * str;
            g += (lamp[1] - g) * str;
            b += (lamp[2] - b) * str;
          } else if (dayGlass && cell > 0.9) {
            r += (s4R - r) * 0.42;
            g += (s4G - g) * 0.42;
            b += (s4B - b) * 0.42;
          }
        }
      }
      pxBuf[py * cvW + px] = packRGBA(r, g, b, 255);
    }
  }

  if (L.lamps > 0.35 && far < 0.25 && !isBands) {
    for (let lx = 2; lx < w - 2.2; lx += 2.6) {
      const cut = roofAt(lx / w);
      for (let ly = cut + 4; ly < h - 5; ly += 3.2) {
        if (hash(seed + Math.round(lx * 10), Math.round(ly * 10)) > 0.92) {
          const lamp = WARM_LAMPS[(hash(Math.round(ly), seed + Math.round(lx)) * WARM_LAMPS.length) | 0];
          windows.push([ox + x + lx, wy - h + ly, css(lamp)]);
        }
      }
    }
  }
}

function drawWheel(ctx) {
  const { cv, L, wy, ox, sc } = ctx;
  const cx = (ox + 22) * sc;
  const cy = (wy - 21) * sc;
  const r = 15.5 * sc;
  const lightSteel = lit(hex("#eef2f5"), L);
  const darkSteel = lit(hex("#8ea0ad"), L);
  cv.drawLineAA(cx, cy, cx - 7 * sc, wy * sc, 1.3 * sc, darkSteel);
  cv.drawLineAA(cx, cy, cx + 7 * sc, wy * sc, 1.3 * sc, darkSteel);
  for (let a = 0; a < 10; a++) {
    const ang = (a / 10) * Math.PI * 2;
    cv.drawLineAA(cx, cy, cx + Math.cos(ang) * r, cy + Math.sin(ang) * r, 0.55 * sc, darkSteel, 0.72);
  }
  const segs = 40;
  for (let i = 0; i < segs; i++) {
    const a0 = (i / segs) * Math.PI * 2;
    const a1 = ((i + 1) / segs) * Math.PI * 2;
    cv.drawLineAA(cx + Math.cos(a0) * r, cy + Math.sin(a0) * r, cx + Math.cos(a1) * r, cy + Math.sin(a1) * r, 0.95 * sc, lightSteel);
    cv.drawLineAA(cx + Math.cos(a0) * r * 0.88, cy + Math.sin(a0) * r * 0.88, cx + Math.cos(a1) * r * 0.88, cy + Math.sin(a1) * r * 0.88, 0.45 * sc, darkSteel, 0.75);
  }
  cv.fillCircleAA(cx, cy, 1.5 * sc, lightSteel);
  if (L.lamps > 0.2) cv.radialGlow(cx, cy, r * 1.45, hex("#93c8ff"), 0.16 * L.lamps, 1, 2.2);
}

function drawSkyline(ctx) {
  const { cv, L, s, wy, ox, sc } = ctx;

  // Mt Coot-tha hills in layered atmospheric haze.
  const hillFar = mixOklab(lit(hex("#42625b"), L), L.haze, 0.52);
  const hillNear = mixOklab(lit(hex("#355644"), L), L.haze, 0.32);
  const farPts = [[0, wy * sc]];
  const nearPts = [[0, wy * sc]];
  for (let px = 0; px <= cv.W; px += 4) {
    const lx = px / sc - ox;
    const hFar = 14 + 13 * Math.exp(-(((lx - 235) / 42) ** 2)) + 6 * Math.exp(-(((lx - 14) / 50) ** 2)) + 2.8 * fbm(lx * 0.04, 1.2, 3);
    const hNear = 8.5 + 4.5 * Math.sin(lx * 0.055) + 3.2 * fbm(lx * 0.075, 4.7, 3);
    farPts.push([px, (wy - hFar) * sc]);
    nearPts.push([px, (wy - hNear) * sc]);
  }
  farPts.push([cv.W, wy * sc]);
  nearPts.push([cv.W, wy * sc]);
  cv.fillPolyAA(farPts, hillFar, 0.96);

  const mastCol = mixOklab(hillFar, L.stops[0], 0.25);
  for (const [mx, mh] of [[226, 12], [235, 15], [244, 11]]) {
    const x = (ox + mx) * sc;
    const top = (wy - 25 - mh) * sc;
    cv.drawLineAA(x, (wy - 18) * sc, x, top, 0.85 * sc, mastCol, 0.92);
  }
  cv.fillPolyAA(nearPts, hillNear, 0.98);

  // Distant background filler towers for CBD depth.
  for (let lx = -16; lx < s.W + 24; lx += 10.5) {
    const wx = lx - ox;
    const core = Math.exp(-(((wx - 115) / 68) ** 2));
    const h = 8 + core * 31 + hash(Math.round(lx) + 400, 3) * (5 + core * 11);
    const cols = ["#9aaab8", "#b2a8a4", "#8fa2b0"];
    paintTower(ctx, wx, 9 + hash(Math.round(lx), 4) * 3, h, {
      c: cols[Math.abs(Math.round(lx)) % 3],
      d: "#687a8c",
      g: "#658298",
      far: 0.44,
      busy: 0.5,
      win: "grid",
    });
  }

  // Hero Brisbane skyline.
  paintTower(ctx, 42, 11.5, 48, { c: "#cbb895", d: "#8e7b5c", g: "#587285", win: "bands", top: (u) => 5 * Math.abs(u - 0.62) ** 1.3 * 1.4 });
  paintTower(ctx, 57.5, 11.5, 44, { c: "#d4c29e", d: "#958262", g: "#587285", win: "bands", top: (u) => 5.5 * Math.abs(u - 0.35) ** 1.3 * 1.4 });
  cv.fillPolyAA(
    [
      [(ox + 39) * sc, (wy - 22) * sc],
      [(ox + 72.5) * sc, (wy - 22) * sc],
      [(ox + 71.5) * sc, (wy - 19.6) * sc],
      [(ox + 40) * sc, (wy - 19.6) * sc],
    ],
    lit(hex("#f0e3c6"), L),
  );
  cv.fillRectAA((ox + 40) * sc, (wy - 19.6) * sc, 31.5 * sc, 1.3 * sc, lit(hex("#695c46"), L));

  paintTower(ctx, 73, 14, 53, { c: "#b58b56", d: "#755534", g: "#665445", win: "stripes", busy: 1.25, top: (u) => Math.max(0, (1 - u) * 11.5) });
  paintTower(ctx, 91, 11.5, 52, { c: "#dde6ea", d: "#94a8b6", g: "#4881a4", win: "wave", ph: 1.2, top: (u) => (u < 0.14 || u > 0.86 ? 2.2 : 0) });
  paintTower(ctx, 105.5, 14, 62, {
    c: "#edf2f4",
    d: "#9eb0bd",
    g: "#4c84ab",
    win: "grid",
    top: (u) => (u < 0.2 ? 5.5 : u < 0.38 ? 2.4 : u < 0.7 ? 0 : 3.2),
  });
  paintTower(ctx, 123, 11.5, 56, { c: "#89afc9", d: "#50748f", g: "#2f6084", win: "stripes", top: (u) => (u > 0.72 ? 3.5 : 0) });
  paintTower(ctx, 137.5, 10, 50, { c: "#d0d6d9", d: "#8895a0", g: "#436e8a", win: "grid", top: (u) => Math.abs(u - 0.5) * 7 });
  paintTower(ctx, 151, 13, 41, { c: "#c6d0d6", d: "#8193a2", g: "#5a8baa", win: "bands", top: (u) => (u < 0.2 || u > 0.8 ? 3.2 : 0) });
  cv.drawLineAA((ox + 157.5) * sc, (wy - 41) * sc, (ox + 157.5) * sc, (wy - 54) * sc, 0.85 * sc, lit(hex("#cfd8de"), L));
  paintTower(ctx, 168, 10.5, 43, { c: "#b5c6cd", d: "#718b9a", g: "#3c7592", win: "wave", ph: 3.1, top: (u) => (u < 0.35 ? 2.4 : 0) });
  paintTower(ctx, 181.5, 15.5, 34, { c: "#d8a898", d: "#9b7267", g: "#745960", win: "grid", top: (u) => Math.abs(u - 0.5) * 14 });
  paintTower(ctx, 202, 12, 23, { c: "#d4cec0", d: "#978f80", g: "#5a798e" });
  paintTower(ctx, 218, 13, 18, { c: "#bd8666", d: "#82553c", g: "#58504d" });
  paintTower(ctx, 235, 11, 21, { c: "#c5cfd3", d: "#84949e", g: "#517c95", win: "bands" });
  paintTower(ctx, 250, 14, 15, { c: "#b4775a", d: "#794a36", g: "#4a4341" });
  paintTower(ctx, 286, 13, 19, { c: "#d0cabd", d: "#938b7d", g: "#53768b" });

  // City Hall's sandstone clock tower & colonnade.
  const sand = lit(hex("#e6cd99"), L);
  const sandD = lit(hex("#a88a55"), L);
  const copper = lit(hex("#699b88"), L);
  cv.fillRectAA((ox + 89.5) * sc, (wy - 22) * sc, 5.2 * sc, 22 * sc, sand);
  cv.fillRectAA((ox + 93.3) * sc, (wy - 22) * sc, 1.4 * sc, 22 * sc, sandD);
  cv.fillPolyAA(
    [
      [(ox + 90.2) * sc, (wy - 22) * sc],
      [(ox + 92.1) * sc, (wy - 27) * sc],
      [(ox + 94) * sc, (wy - 22) * sc],
    ],
    copper,
  );
  cv.fillCircleAA((ox + 92.1) * sc, (wy - 18.8) * sc, 1.45 * sc, L.lamps > 0.2 ? hex("#ffe9a3") : hex("#fcfaf0"));
  cv.fillRectAA((ox + 80) * sc, (wy - 8.5) * sc, 24 * sc, 8.5 * sc, sand);
  cv.fillRectAA((ox + 80) * sc, (wy - 8.5) * sc, 24 * sc, 1.1 * sc, lit(hex("#f7e5be"), L));
  const winCol = L.lamps > 0.2 ? mixOklab(sandD, hex("#ffcf7c"), 0.72) : sandD;
  for (let i = 1.6; i < 23; i += 2.6) {
    cv.fillRectAA((ox + 80 + i) * sc, (wy - 6.4) * sc, 1.1 * sc, 5.2 * sc, winCol);
  }
}

function drawShore(ctx) {
  const { cv, L, wy, ox, sc } = ctx;
  const leafDark = lit(hex("#234f31"), L);
  const leafMid = lit(hex("#356d3d"), L);
  const leafHi = lit(hex("#559247"), L);
  const pts = [[0, wy * sc]];
  for (let px = 0; px <= cv.W; px += 4) {
    const lx = px / sc - ox;
    const bump = 2.8 + 2.2 * fbm(lx * 0.14, 2.3, 2) + (lx < 40 || lx > 196 ? 1.8 * Math.abs(Math.sin(lx * 0.22)) : 0);
    pts.push([px, (wy - bump) * sc]);
  }
  pts.push([cv.W, wy * sc]);
  cv.fillPolyAA(pts, leafDark, 1);

  for (let px = 0; px < cv.W; px += 3.8 * sc) {
    const lx = px / sc - ox;
    const r = (1.8 + hash(Math.round(lx), 91) * 2.1) * sc;
    const cy = (wy - 1.6 - hash(Math.round(lx), 92) * 2.2) * sc;
    cv.fillCircleAA(px, cy, r, hash(Math.round(lx), 93) > 0.45 ? leafMid : leafHi, 0.9);
  }

  const bark = lit(hex("#694f37"), L);
  for (const [px, h] of [[37, 10], [71, 9], [77, 11.5], [204, 10], [220, 9.2]]) {
    const x = (ox + px) * sc;
    const tx = x + (px & 1 ? 1.2 : -1.0) * sc;
    const ty = (wy - h) * sc;
    cv.drawLineAA(x, wy * sc, tx, ty, 0.9 * sc, bark);
    for (let f = 0; f < 5; f++) {
      const ang = -Math.PI + (f / 4) * Math.PI + (f === 2 ? 0 : 0.08);
      cv.drawLineAA(tx, ty, tx + Math.cos(ang) * 4.5 * sc, ty + (Math.sin(ang) * 1.8 + 1.4) * sc, 0.85 * sc, f % 2 ? leafHi : leafMid, 0.95);
    }
  }

  cv.fillRectAA(0, (wy - 1.2) * sc, cv.W, 1.5 * sc, lit(hex("#867359"), L));
  cv.fillRectAA(0, (wy - 1.2) * sc, cv.W, 0.5 * sc, lit(hex("#ab9674"), L));

  if (L.lamps > 0.12) {
    const halo = hex("#ffd68c");
    const core = hex("#fff0c0");
    for (let x = 5; x < ctx.s.W; x += 9.5) {
      cv.radialGlow(x * sc, (wy - 1.1) * sc, 3.0 * sc, halo, L.lamps * 0.48, 1, 2.0);
      cv.fillCircleAA(x * sc, (wy - 1.1) * sc, 0.65 * sc, core, L.lamps);
    }
  }
}

function drawBridge(ctx) {
  const { cv, L, wy, ox, sc } = ctx;
  const deck = wy - BRIDGE.deck;
  const steel = lit(hex("#9aa7b0"), L);
  const dark = lit(hex("#4f5d68"), L);
  const hi = lit(hex("#cbd5db"), L);
  const stone = lit(hex("#cab89a"), L);
  const stoneD = lit(hex("#88775e"), L);

  for (const t of [BRIDGE.t1, BRIDGE.t2]) {
    const px = (ox + t) * sc;
    cv.fillRectAA(px - 4.5 * sc, (deck + 2.2) * sc, 9 * sc, (wy - deck - 1.2) * sc, stone);
    cv.fillRectAA(px + 0.8 * sc, (deck + 2.2) * sc, 3.7 * sc, (wy - deck - 1.2) * sc, stoneD);
    cv.fillRectAA(px - 1.4 * sc, (deck + 6.2) * sc, 2.8 * sc, (wy - deck - 6.8) * sc, stoneD, 0.72);
    cv.fillRectAA(px - 5.4 * sc, (wy - 1.5) * sc, 10.8 * sc, 2.2 * sc, stoneD);
  }
  for (let x = BRIDGE.left - 14; x >= BRIDGE.left - 44; x -= 13) {
    cv.fillRectAA((ox + x) * sc, (deck + 1.8) * sc, 2.4 * sc, (wy - deck - 1.5) * sc, stoneD);
  }

  const step = 9;
  let flip = false;
  for (let x = BRIDGE.left + 2; x <= BRIDGE.right - 2; x += step) {
    const xNext = Math.min(x + step, BRIDGE.right);
    const a = chord(x);
    const b = chord(xNext);
    cv.drawLineAA((ox + x) * sc, deck * sc, (ox + x) * sc, (deck - a) * sc, 0.75 * sc, dark, 0.94);
    if (flip) cv.drawLineAA((ox + x) * sc, deck * sc, (ox + xNext) * sc, (deck - b) * sc, 0.65 * sc, dark, 0.88);
    else cv.drawLineAA((ox + x) * sc, (deck - a) * sc, (ox + xNext) * sc, deck * sc, 0.65 * sc, dark, 0.88);
    flip = !flip;
  }

  for (const t of [BRIDGE.t1, BRIDGE.t2]) {
    cv.drawLineAA((ox + t) * sc, (deck - BRIDGE.peak - 1.8) * sc, (ox + t) * sc, (deck + 2.5) * sc, 1.3 * sc, hi);
    cv.drawLineAA((ox + t + 1.1) * sc, (deck - BRIDGE.peak + 0.5) * sc, (ox + t + 1.1) * sc, (deck + 2) * sc, 0.8 * sc, dark);
  }

  let prevX = BRIDGE.left;
  let prevY = deck - chord(BRIDGE.left);
  for (let x = BRIDGE.left + 2; x <= BRIDGE.right; x += 2) {
    const cy = deck - chord(x);
    cv.drawLineAA((ox + prevX) * sc, prevY * sc, (ox + x) * sc, cy * sc, 1.45 * sc, steel);
    cv.drawLineAA((ox + prevX) * sc, (prevY - 0.5) * sc, (ox + x) * sc, (cy - 0.5) * sc, 0.65 * sc, hi);
    prevX = x;
    prevY = cy;
  }
  for (const t of [BRIDGE.t1, BRIDGE.t2]) {
    for (let d = 4; d <= 24; d += 3) {
      const y1 = deck + 1.8 + (1 - d / 24) * 4.4;
      const y0 = deck + 1.8 + (1 - (d - 3) / 24) * 4.4;
      cv.drawLineAA((ox + t - d) * sc, y1 * sc, (ox + t - d + 3) * sc, y0 * sc, 0.9 * sc, dark);
      cv.drawLineAA((ox + t + d) * sc, y1 * sc, (ox + t + d - 3) * sc, y0 * sc, 0.9 * sc, dark);
    }
  }

  const deckLeft = Math.max(0, (ox + BRIDGE.left - 50) * sc);
  cv.fillRectAA(deckLeft, (deck - 0.3) * sc, cv.W - deckLeft, 2.0 * sc, hi);
  cv.fillRectAA(deckLeft, (deck + 1.2) * sc, cv.W - deckLeft, 1.3 * sc, dark);

  if (L.lamps > 0.14) {
    const pair = ctx.s.month === 12 ? [hex("#ff4b5c"), hex("#32e382")] : [hex("#4592ff"), hex("#ffd14a")];
    const litPair = pair.map((c) => mixOklab(c, hex("#ffffff"), 0.35));
    for (let x = BRIDGE.left; x <= BRIDGE.right; x += 2) {
      const idx = Math.floor(x / 18) & 1;
      const y = (deck - chord(x)) * sc;
      cv.radialGlow((ox + x) * sc, y, 4.0 * sc, pair[idx], L.lamps * 0.22, 1, 2.0);
      cv.fillCircleAA((ox + x) * sc, y, 0.85 * sc, litPair[idx], L.lamps * 0.85);
    }
  }
}

/** Smoothly rippled, Fresnel-blended reflection of sky + city + bridge. */
function drawRiver(ctx) {
  const { cv, L, s, wy, sky, sc } = ctx;
  const W = cv.W;
  const H = cv.H;
  const pxBuf = cv.px;
  const skyBuf = sky.px;
  const wyP = Math.min(H - 1, Math.round(wy * sc));
  const deep = mixOklab(lit(hex("#235059"), L), L.stops[0], 0.42);
  const deepR = deep[0], deepG = deep[1], deepB = deep[2];
  const waterH = Math.max(1, H - wyP);

  // Snapshot the composited sky+city above the shoreline as packed Uint8 RGB.
  const compR = new Float32Array(W * wyP);
  const compG = new Float32Array(W * wyP);
  const compB = new Float32Array(W * wyP);
  for (let i = 0, len = W * wyP; i < len; i++) {
    const city = pxBuf[i];
    const ca = (city >>> 24) / 255;
    const sk = skyBuf[i];
    const sr = sk & 255;
    const sg = (sk >> 8) & 255;
    const sb = (sk >> 16) & 255;
    if (ca >= 0.996) {
      compR[i] = city & 255;
      compG[i] = (city >> 8) & 255;
      compB[i] = (city >> 16) & 255;
    } else if (ca > 0.002) {
      const ica = 1 - ca;
      compR[i] = (city & 255) * ca + sr * ica;
      compG[i] = ((city >> 8) & 255) * ca + sg * ica;
      compB[i] = ((city >> 16) & 255) * ca + sb * ica;
    } else {
      compR[i] = sr;
      compG[i] = sg;
      compB[i] = sb;
    }
  }

  const chop = 0.75 + clamp(s.wind / 30, 0, 1.8);
  const invSc = 1 / sc;
  const freqY = 0.304 * invSc;
  const freqX = 0.032 * invSc;
  const invW26 = 1 / (26 * sc);
  const invW18 = 1 / (18 * sc);
  const invD38 = 1 / (3.8 * sc);
  const invD32 = 1 / (3.2 * sc);
  const shadowH = 3.5 * sc;
  const scI = Math.max(1, Math.round(sc));
  const maxX = W - 1;
  const maxSy = wyP - 1;
  const STEP = 4;

  for (let py = wyP; py < H; py++) {
    const d = py - wyP;
    const f = d / waterH;
    const amp = (0.8 + f * 3.8) * chop * sc * 0.55;
    const baseTint = clamp(0.28 + Math.sqrt(f) * f * 0.48);
    const bankShade = d < shadowH ? 0.62 + 0.38 * (d / shadowH) : 1;
    const syBase = Math.max(0, Math.min(maxSy, Math.round(maxSy - d * 1.15)));
    const row0 = Math.max(0, syBase - scI) * W;
    const rowB = syBase * W;
    const row1 = Math.min(maxSy, syBase + scI) * W;
    const outRow = py * W;
    const dF = d * invD38;
    const dL = d * invD32;
    const phaseY = d * freqY;
    const lightPhase = d * 0.45 * invSc;

    let nPrev = (fbm(0, dF, 2) - 0.5) * 1.5;
    let lPrev = fbm(0, dL, 2) * 5;
    for (let px0 = 0; px0 < W; px0 += STEP) {
      const pxEnd = Math.min(W, px0 + STEP);
      const nNext = (fbm(pxEnd * invW26, dF, 2) - 0.5) * 1.5;
      const lNext = fbm(pxEnd * invW18, dL, 2) * 5;
      const invSpan = 1 / (pxEnd - px0);
      const dn = (nNext - nPrev) * invSpan;
      const dl = (lNext - lPrev) * invSpan;
      let nf = nPrev;
      let lf = lPrev;
      for (let px = px0; px < pxEnd; px++) {
        const ripple = Math.sin(phaseY + px * freqX) * 0.55 + nf;
        let sx = Math.round(px + ripple * amp);
        if (sx < 0) sx = 0;
        else if (sx > maxX) sx = maxX;
        const r = (compR[row0 + sx] * 0.25 + compR[rowB + sx] * 0.5 + compR[row1 + sx] * 0.25) * bankShade;
        const g = (compG[row0 + sx] * 0.25 + compG[rowB + sx] * 0.5 + compG[row1 + sx] * 0.25) * bankShade;
        const b = (compB[row0 + sx] * 0.25 + compB[rowB + sx] * 0.5 + compB[row1 + sx] * 0.25) * bankShade;
        const t = clamp(baseTint - Math.sin(lightPhase + lf) * 0.04);
        pxBuf[outRow + px] = packRGBA(r + (deepR - r) * t, g + (deepG - g) * t, b + (deepB - b) * t, 255);
        nf += dn;
        lf += dl;
      }
      nPrev = nNext;
      lPrev = lNext;
    }
  }
}

export function drawCity(s, sky) {
  const sc = s.scale ?? 2;
  const PW = Math.round(s.W * sc);
  const PH = Math.round(s.H * sc);
  const L = lighting(s);
  const cv = new Canvas(PW, PH);
  const ctx = { cv, L, s, sky, wy: waterY(s.H), ox: originX(s.W), sc, windows: [] };
  drawSkyline(ctx);
  drawWheel(ctx);
  drawShore(ctx);
  drawBridge(ctx);
  drawRiver(ctx);
  return { cv, windows: ctx.windows };
}

// ------------------------------------------------------------- near bank

/** Seasonal foliage palette for the foreground Kangaroo Point tree. */
export function blossom(month) {
  if (month === 10 || month === 11) return ["#6845a8", "#8d68ce", "#bc9cf0"]; // jacaranda
  if (month === 12 || month === 1) return ["#a6281c", "#de4429", "#ff844d"]; // poinciana
  if (month >= 6 && month <= 8) return ["#8c771a", "#cfa928", "#f7dd5c"]; // wattle
  return ["#245834", "#3d8045", "#6aa852"];
}

/** Foreground Kangaroo Point embankment + sweeping seasonal tree. */
export function drawBank(s) {
  const sc = s.scale ?? 2;
  const PW = Math.round(s.W * sc);
  const PH = Math.round(s.H * sc);
  const L = lighting(s);
  const cv = new Canvas(PW, PH);
  const pxBuf = cv.px;

  const gDark = lit(hex("#183825"), L);
  const gMid = lit(hex("#2c5e35"), L);
  const gHi = lit(hex("#528e45"), L);
  const gdR = gDark[0], gdG = gDark[1], gdB = gDark[2];
  const gmR = gMid[0], gmG = gMid[1], gmB = gMid[2];
  const ghR = gHi[0], ghG = gHi[1], ghB = gHi[2];

  // Softly sloped embankment with textured organic ridge evaluated at 2x2 blocks.
  const bankW = Math.round(112 * sc);
  const bankStart = Math.max(0, PW - bankW);
  const inv14 = 1 / (14 * sc);
  const inv65 = 1 / (6.5 * sc);
  const inv45 = 1 / (4.5 * sc);
  for (let px = bankStart; px < PW; px += 2) {
    const u = clamp((px - bankStart) / bankW);
    const topH = (13.5 * u ** 0.72 + 2.4 * fbm(px * inv14, 3.1, 2)) * sc;
    const topY = Math.max(0, Math.round(PH - topH));
    const spanY = Math.max(1, PH - topY);
    for (let py = topY; py < PH; py += 2) {
      const d = (py - topY) / spanY;
      const n = fbm(px * inv65 + 1.2, py * inv45 + 2.7, 2);
      const t1 = clamp(d * 1.15 + (0.5 - n) * 0.55);
      const t2 = clamp((d - 0.18) * 1.1 + (0.45 - n) * 0.5);
      let r = ghR + (gmR - ghR) * t1;
      let g = ghG + (gmG - ghG) * t1;
      let b = ghB + (gmB - ghB) * t1;
      r += (gdR - r) * t2;
      g += (gdG - g) * t2;
      b += (gdB - b) * t2;
      const edgeA = py === topY ? clamp(0.65 + (0.5 - n) * 0.4) * 255 : 255;
      const col = packRGBA(r, g, b, edgeA);
      pxBuf[py * PW + px] = col;
      if (px + 1 < PW) pxBuf[py * PW + px + 1] = col;
      if (py + 1 < PH) {
        pxBuf[(py + 1) * PW + px] = col;
        if (px + 1 < PW) pxBuf[(py + 1) * PW + px + 1] = col;
      }
    }
  }

  // Sweeping umbrella trunk & delicate branches.
  const bark = lit(hex("#543d2d"), L);
  const barkD = lit(hex("#302118"), L);
  const tx = PW - 22 * sc;
  const ty = PH - 9 * sc;
  cv.drawLineAA(tx + 1 * sc, ty + 3 * sc, tx + 3.5 * sc, ty - 16 * sc, 3.8 * sc, barkD);
  cv.drawLineAA(tx + 0.2 * sc, ty + 3 * sc, tx + 2.6 * sc, ty - 16 * sc, 1.8 * sc, bark);
  cv.drawLineAA(tx + 2 * sc, ty - 10 * sc, tx - 17 * sc, ty - 20 * sc, 2.0 * sc, barkD);
  cv.drawLineAA(tx + 2.5 * sc, ty - 12 * sc, tx + 19 * sc, ty - 21 * sc, 1.8 * sc, barkD);
  cv.drawLineAA(tx + 2 * sc, ty - 13 * sc, tx - 6 * sc, ty - 24 * sc, 1.3 * sc, barkD);
  cv.drawLineAA(tx + 3 * sc, ty - 14 * sc, tx + 7 * sc, ty - 24 * sc, 1.2 * sc, barkD);

  // Soft painterly umbrella canopy (step=2 evaluation with smooth alpha blend).
  const [fDark, fMid, fHi] = blossom(s.month).map((c) => lit(hex(c), L));
  const fdR = fDark[0], fdG = fDark[1], fdB = fDark[2];
  const fmR = fMid[0], fmG = fMid[1], fmB = fMid[2];
  const fhR = fHi[0], fhG = fHi[1], fhB = fHi[2];
  const invN4 = 1 / (4.2 * sc);
  const invN3 = 1 / (3.4 * sc);
  const crown = [
    [-20, -23, 14, 5.8],
    [-4, -27, 20, 7.6],
    [17, -23, 16, 6.6],
    [-10, -21, 13, 4.8],
    [9, -20, 12, 4.6],
  ];
  for (let i = 0; i < crown.length; i++) {
    const [cx, cy, rx, ry] = crown[i];
    const px = tx + cx * sc;
    const py = ty + cy * sc;
    const rxs = rx * sc;
    const rys = ry * sc;
    const x0 = Math.max(0, Math.floor(px - rxs - 2));
    const y0 = Math.max(0, Math.floor(py - rys - 2));
    const x1 = Math.min(PW - 1, Math.ceil(px + rxs + 2));
    const y1 = Math.min(PH - 1, Math.ceil(py + rys + 2));
    const offI = i * 3.1;
    for (let y = y0; y <= y1; y += 2) {
      const ny = (y - py) / rys;
      const ny2 = ny * ny;
      for (let x = x0; x <= x1; x += 2) {
        const nx = (x - px) / rxs;
        const r2 = nx * nx + ny2;
        if (r2 > 1.35) continue;
        const n = fbm(x * invN4 + offI, y * invN3 + 5.7, 2);
        const edge = clamp((0.92 + (n - 0.5) * 0.65 - r2) * 4.5);
        if (edge <= 0.02) continue;
        const shade = clamp(-ny * 0.55 + (n - 0.45) * 1.15);
        const t1 = clamp(shade * 1.4);
        const t2 = clamp((shade - 0.42) * 1.7);
        let r = fdR + (fmR - fdR) * t1;
        let g = fdG + (fmG - fdG) * t1;
        let b = fdB + (fmB - fdB) * t1;
        r += (fhR - r) * t2;
        g += (fhG - g) * t2;
        b += (fhB - b) * t2;
        if (n < 0.28) {
          r += (gmR - r) * 0.55;
          g += (gmG - g) * 0.55;
          b += (gmB - b) * 0.55;
        }
        const a = edge * 0.94;
        cv.blendRGB(x, y, r, g, b, a);
        if (x + 1 <= x1) cv.blendRGB(x + 1, y, r, g, b, a);
        if (y + 1 <= y1) {
          cv.blendRGB(x, y + 1, r, g, b, a);
          if (x + 1 <= x1) cv.blendRGB(x + 1, y + 1, r, g, b, a);
        }
      }
    }
  }

  return cv;
}
