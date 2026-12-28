// Smooth vector animation layer emitted in logical card coordinates (0..W, 0..H).
// Returns three depth passes for hardware-accelerated GPUI path rendering:
//   sky    — between sky.png and city.png (volumetric clouds, birds/bats, plane, fireworks, lightning)
//   river  — between city.png and bank.png (window twinkle, wheel, bridge LEDs, traffic, glints, boats)
//   atmos  — over bank.png, below HUD (mist, falling blossoms, ibis/possum, rain streaks, splashes, flash)

import { BRIDGE, blossom, chord, clamp, css, hash, hex, lighting, mixOklab, originX, waterY } from "./art.js";

const rgba = (c, a = 1) => {
  const aa = clamp(a);
  if (aa >= 0.985) return c;
  const q = Math.round(Math.max(1, Math.round(aa * 16)) * 15.9375);
  return c + q.toString(16).padStart(2, "0");
};

class Pass {
  constructor() {
    this.fills = new Map(); // hex8 -> op[]
    this.strokes = new Map(); // widthKey -> Map<hex8, op[]>
  }

  _f(c, a) {
    if (a <= 0.015) return null;
    const key = rgba(c, a);
    let list = this.fills.get(key);
    if (!list) {
      list = [];
      this.fills.set(key, list);
    }
    return list;
  }

  _s(w, c, a) {
    if (a <= 0.015 || w <= 0) return null;
    const wk = w.toFixed(1);
    let byCol = this.strokes.get(wk);
    if (!byCol) {
      byCol = new Map();
      this.strokes.set(wk, byCol);
    }
    const key = rgba(c, a);
    let list = byCol.get(key);
    if (!list) {
      list = [];
      byCol.set(key, list);
    }
    return list;
  }

  rect(x, y, w, h, c, a = 1) {
    if (w <= 0 || h <= 0) return;
    const list = this._f(c, a);
    if (list) list.push({ t: "r", x, y, w, h });
  }

  ellipse(cx, cy, rx, ry, c, a = 1) {
    if (rx <= 0 || ry <= 0) return;
    const list = this._f(c, a);
    if (list) list.push({ t: "e", cx, cy, rx, ry });
  }

  circle(cx, cy, r, c, a = 1) {
    this.ellipse(cx, cy, r, r, c, a);
  }

  poly(pts, c, a = 1) {
    if (pts.length < 3) return;
    const list = this._f(c, a);
    if (list) list.push({ t: "p", pts });
  }

  cloud(cx, cy, w, h, lobes, c, a = 1) {
    const list = this._f(c, a);
    if (list) list.push({ t: "c", cx, cy, w, h, lobes });
  }

  line(x0, y0, x1, y1, w, c, a = 1) {
    const list = this._s(w, c, a);
    if (list) list.push({ t: "l", x0, y0, x1, y1 });
  }

  polyline(pts, w, c, a = 1) {
    if (pts.length < 2) return;
    const list = this._s(w, c, a);
    if (list) list.push({ t: "pl", pts });
  }

  strokeEllipse(cx, cy, rx, ry, w, c, a = 1) {
    if (rx <= 0 || ry <= 0) return;
    const list = this._s(w, c, a);
    if (list) list.push({ t: "e", cx, cy, rx, ry });
  }
}

export class Life {
  constructor(scene, city) {
    this.set(scene, city);
  }

  set(scene, city) {
    this.s = scene;
    this.city = city;
    this.L = lighting(scene);
    this.wy = waterY(scene.H);
    this.ox = originX(scene.W);
    const L = this.L;

    this.foam = css(mixOklab(L.stops[4], hex("#ffffff"), 0.52 * L.day + 0.14));
    this.petal = css(hex(blossom(scene.month)[1]).map((v, i) => v * Math.max(0.28, L.light[i])));
    this.tint = (c, floor = 0.26) => css(hex(c).map((v, i) => v * Math.max(floor, L.light[i])));

    this.glints = [];
    const n = Math.round((scene.W * (scene.H - this.wy)) / 240);
    for (let i = 0; i < n; i++) {
      const f = hash(i, 31) ** 1.15;
      const y = this.wy + 3 + f * (scene.H - this.wy - 5);
      const x = hash(i, 32) * scene.W;
      const w = 6 + hash(i, 33) * (8 + f * 18);
      const base = hash(i, 35) > 0.4 ? L.stops[4] : L.stops[2];
      this.glints.push({ x, y, w, h: 0.7 + f * 0.7, c: css(mixOklab(base, hex("#ffffff"), 0.22 * L.day)), p: hash(i, 34) * 6.28 });
    }
  }

  draw(t, windows = []) {
    const sky = new Pass();
    const river = new Pass();
    const atmos = new Pass();

    this.clouds(sky, t);
    this.flyers(sky, t);
    if (this.s.fireworks) this.fireworks(sky, river, t);
    const flash = this.s.storm ? this.lightning(sky, t) : 0;

    this.lights(river, t, windows);
    this.traffic(river, t);
    this.water(river, t);
    this.boats(river, t);

    this.bankLife(atmos, t);
    if (this.s.fog > 0.05) this.mist(atmos, t);
    if (this.s.rain > 0.02) this.rainfall(atmos, t);
    if (flash > 0.01) atmos.rect(0, 0, this.s.W, this.s.H, "#dce8ff", flash);

    return { sky, river, atmos };
  }

  clouds() {
    // Cloudscape is rendered smoothly with volumetric fBM lighting in art.js.
  }

  flyers(pass, t) {
    const { s, L } = this;
    if (s.storm || s.rain > 0.55) return;
    if (s.alt < 2 && s.alt > -10) {
      // Dusk/dawn flying foxes streaming across the sky.
      const c = css(mixOklab(L.stops[0], hex("#0c0a16"), 0.8));
      for (let i = 0; i < 16; i++) {
        const span = s.W + 120;
        const x = (hash(i, 61) * span + t * (9 + hash(i, 62) * 3.4)) % span - 40;
        const y = 30 + hash(i, 63) * 30 + Math.sin(t * 1.1 + i) * 2.2;
        const flap = Math.sin(t * 7.2 + i * 1.9) * 1.6;
        pass.polyline(
          [
            [x - 2.9, y + flap],
            [x - 1.2, y - 0.5 + flap * 0.2],
            [x, y],
            [x + 1.2, y - 0.5 + flap * 0.2],
            [x + 2.9, y + flap],
          ],
          0.65,
          c,
          0.68,
        );
      }
    } else if (s.alt >= 2) {
      // Graceful daytime bird formation.
      const span = 210;
      const lead = ((t * 10) % (s.W + span)) - 30;
      const y0 = 36 + 14 * hash(Math.floor((t * 10) / (s.W + span)), 3);
      const wing = this.tint("#3b434d", 0.35);
      for (let i = 0; i < 5; i++) {
        const x = lead - Math.abs(i - 2) * 7.5;
        const y = y0 + (i - 2) * 3.8 + Math.sin(t * 1.5 + i) * 1.1;
        const flap = Math.sin(t * 5.4 + i * 0.9) * 1.3;
        pass.polyline(
          [
            [x - 2.8, y + flap],
            [x, y - 0.2],
            [x + 2.8, y + flap],
          ],
          0.65,
          wing,
          0.62,
        );
      }
    }

    // Distant approach aircraft with soft contrail or night nav strobes.
    const u = (t + 40) % 130;
    if (u < 34 && s.cloud < 0.85) {
      const x = s.W + 12 - u * ((s.W + 30) / 34);
      const y = 20 + u * 0.36;
      if (L.day > 0.35) {
        pass.line(x + 6, y, x + 38, y, 1.0, "#ffffff", 0.28);
        pass.line(x, y, x + 6, y, 1.4, this.tint("#ffffff"), 0.9);
      } else {
        pass.circle(x, y, 0.9, "#ffffff", 0.9);
        const blink = Math.sin(t * 6.5) > 0.35;
        if (blink) pass.circle(x + 4, y, 1.0, "#ff4b4b", 0.9);
        else pass.circle(x + 5, y, 0.85, "#5dff9b", 0.7);
      }
    }
  }

  lightning(pass, t) {
    const every = 5.4;
    const k = Math.floor(t / every);
    const u = t - k * every - hash(k, 71) * 3.2;
    if (u < 0 || u > 0.62) return 0;
    if (u < 0.38) {
      let x = this.s.W * (0.18 + hash(k, 72) * 0.68);
      const pts = [[x, 0]];
      const steps = 14;
      for (let i = 1; i <= steps; i++) {
        x += (hash(k * 131 + i, 73) - 0.5) * 18;
        pts.push([x, (this.wy * i) / steps]);
        if (hash(k * 131 + i, 74) > 0.78) {
          const bDir = hash(k, i) > 0.5 ? 1 : -1;
          pass.polyline(
            [
              [x, (this.wy * i) / steps],
              [x + bDir * 10, (this.wy * i) / steps + 11],
              [x + bDir * 16, (this.wy * i) / steps + 20],
            ],
            1.1,
            "#e4dcff",
            0.65,
          );
        }
      }
      pass.polyline(pts, 4.6, "#a89cff", 0.25);
      pass.polyline(pts, 2.2, "#d8d0ff", 0.55);
      pass.polyline(pts, 1.0, "#ffffff", 0.95);
    }
    return u < 0.12 ? 0.28 : u > 0.24 && u < 0.36 ? 0.16 : 0.05;
  }

  fireworks(sky, river, t) {
    const cols = ["#ff6188", "#ffd866", "#78f0a4", "#78dce8", "#c29dff", "#fff7e0", "#ff9e5e"];
    for (let i = 0; i < 6; i++) {
      const every = 2.8 + hash(i, 81) * 0.9;
      const at = t + i * 0.85;
      const k = Math.floor(at / every);
      const u = (at % every) / every;
      const cx = this.ox + 42 + hash(k, 82 + i) * 230;
      const cy = 22 + hash(k, 92 + i) * 34;
      const col = cols[Math.floor(hash(k, 83 + i) * cols.length)];
      if (u < 0.26) {
        const y = this.wy - 16 - (this.wy - 16 - cy) * (u / 0.26);
        sky.line(cx, y + 6, cx, y, 1.1, "#ffeab0", 0.78);
        continue;
      }
      const v = (u - 0.26) / 0.74;
      const R = (15 + hash(k, 84) * 14) * (1 - (1 - v) ** 3);
      const fade = (1 - v * v) * 0.95;
      sky.circle(cx, cy, R * 0.55, col, fade * 0.16);
      for (let j = 0; j < 24; j++) {
        const a = (j / 24) * 6.283 + k;
        const inner = R * (j % 3 === 0 ? 0.42 : 0.74);
        const drop = v * v * 9;
        const x0 = cx + Math.cos(a) * inner;
        const y0 = cy + Math.sin(a) * inner * 0.88 + drop * 0.7;
        const x1 = cx + Math.cos(a) * R;
        const y1 = cy + Math.sin(a) * R * 0.88 + drop;
        sky.line(x0, y0, x1, y1, j % 3 === 0 ? 1.1 : 0.85, j % 4 === 0 ? "#ffffff" : col, fade);
        if (j % 4 === 0 && y1 < this.wy) {
          river.ellipse(x1, this.wy + 3 + (this.wy - y1) * 0.45, 3.2, 0.8, col, fade * 0.28);
        }
      }
    }
  }

  lights(pass, t, windows) {
    const { s, L, ox, wy } = this;
    for (let i = 0; i < windows.length; i++) {
      const [x, y, c] = windows[i];
      if (hash(i, Math.floor(t / (11 + hash(i, 5) * 38))) > 0.55) {
        pass.rect(x - 0.4, y - 0.4, 0.9, 1.0, c, L.lamps * 0.8);
      }
    }

    // Rotating Wheel of Brisbane lights.
    const cx = ox + 22;
    const cy = wy - 21;
    const spin = t * 0.1;
    for (let k = 0; k < 14; k++) {
      const a = spin + (k / 14) * Math.PI * 2;
      const x = cx + Math.cos(a) * 15.5;
      const y = cy + Math.sin(a) * 15.5;
      if (L.lamps > 0.18) {
        const c = ["#ffffff", "#78d4ff", "#c79bff"][(k + Math.floor(t * 0.75)) % 3];
        pass.circle(x, y, 1.15, c, 0.45 + L.lamps * 0.5);
        pass.circle(cx + Math.cos(a) * 10, cy + Math.sin(a) * 10, 0.75, c, L.lamps * 0.45);
      } else {
        pass.circle(x, y, 0.85, this.tint(k & 1 ? "#637988" : "#f6f8fa"), 0.9);
      }
    }

    if (L.lamps > 0.1) {
      const pulse = 0.28 + 0.72 * Math.max(0, Math.sin(t * 2.1));
      // Aviation beacons: exact tops of Mt Coot-tha masts, Skytower, Riparian Plaza.
      for (const [bx, bh] of [[226, 37], [235, 40], [244, 36]]) {
        pass.circle(ox + bx, wy - bh, 0.85, "#ff4040", pulse * L.lamps * 0.9);
      }
      pass.circle(ox + 114, wy - 63, 1.05, "#ff4040", (1.25 - pulse) * L.lamps);
      pass.circle(ox + 157.5, wy - 54.5, 0.95, "#ff4040", pulse * L.lamps);

      // Sky Deck edge glow.
      for (let i = 0; i < 31; i += 3.5) {
        pass.circle(ox + 40 + i, wy - 22.4, 0.7, "#ffd88a", L.lamps * (0.65 + 0.35 * Math.sin(t * 1.4 + i)));
      }

      // Story Bridge animated LEDs + shimmering water reflections.
      const pair = s.month === 12 ? ["#ff4558", "#30e380"] : ["#4592ff", "#ffd248"];
      const deck = wy - BRIDGE.deck;
      for (let x = BRIDGE.left; x <= BRIDGE.right; x += 5) {
        const c = pair[Math.floor((x + t * 7) / 18) & 1];
        const a = chord(x);
        const shimmer = 0.58 + 0.42 * Math.sin(x * 0.24 - t * 2.1);
        pass.circle(ox + x, deck - a, 1.15, c, L.lamps * shimmer);
        if ((x - BRIDGE.left) % 10 === 0) {
          pass.line(ox + x, deck - a + 1, ox + x, deck - 1, 0.65, c, L.lamps * 0.25);
        }
        const ry = wy + 3 + (BRIDGE.deck + a) * 0.78;
        if (ry < s.H - 2) {
          pass.ellipse(ox + x + Math.sin(t * 1.5 + ry * 0.25) * 1.8, ry, 2.8, 0.7, c, L.lamps * shimmer * 0.36);
        }
      }
    }
  }

  traffic(pass, t) {
    const { s, L, ox, wy } = this;
    const h = s.min / 60;
    const peak = Math.exp(-(((h - 8) / 1.4) ** 2)) + Math.exp(-(((h - 17) / 1.7) ** 2));
    const n = Math.round(4 + 12 * peak + (h > 6 && h < 22 ? 6 : 0));
    const x0 = Math.max(0, ox + BRIDGE.left - 50);
    const span = s.W - x0 + 18;
    const y = wy - BRIDGE.deck - 0.9;
    const paint = ["#eef2f4", "#d9453f", "#3070c4", "#f0c23a", "#30353d", "#bcc5cc"];
    for (let i = 0; i < n; i++) {
      const right = i & 1;
      const v = (8 + hash(i, 41) * 6) * (peak > 0.6 ? 0.58 : 1);
      const u = (hash(i, 42) * span + t * v) % span;
      const x = right ? x0 - 8 + u : x0 + span - 8 - u;
      if (x < x0) continue;
      if (L.lamps > 0.3) {
        pass.ellipse(x + (right ? 3.5 : -0.5), y, 2.6, 0.8, "#fff4c6", 0.32 * L.lamps);
        pass.circle(x, y, 0.75, right ? "#ff4e42" : "#fff7d8", 0.95);
        pass.circle(x + 2.6, y, 0.75, right ? "#fff7d8" : "#ff4e42", 0.95);
      } else {
        pass.rect(x, y - 0.5, i % 7 === 3 ? 6.5 : 3.2, 1.3, this.tint(paint[i % paint.length]), 0.9);
      }
    }
  }

  water(pass, t) {
    const { s, L, wy } = this;
    const chop = 1 + s.wind / 24;
    for (const g of this.glints) {
      const u = Math.sin(t * 0.95 * chop + g.p);
      if (u < -0.1) continue;
      const x = g.x + Math.sin(t * 0.55 + g.p * 2.5) * 3.5;
      pass.ellipse(x, g.y, g.w * (0.45 + 0.15 * u), g.h * 0.5, g.c, clamp((u + 0.15) * 0.22));
    }

    // Sun or moon glitter column: delicate, organically staggered river shimmer streaks.
    const sunny = s.alt > -3;
    const x0 = sunny ? s.sunX : s.moonX;
    const power = (1 - L.gloom) * (sunny ? clamp(1.05 - s.alt / 56, 0.24, 0.95) : s.moonAlt > 0 ? s.moon.illum * 0.78 : 0);
    if (power > 0.06) {
      const c = sunny ? css(mixOklab(hex("#fff8dc"), hex("#ffbc6b"), clamp(1 - s.alt / 12))) : "#dce6ff";
      const waterH = s.H - wy;
      for (let d = 2.5; d < waterH - 2; d += 2.1) {
        const f = d / waterH;
        for (let k = 0; k < 2; k++) {
          const r = hash(Math.round(d * 7) + k * 19, Math.floor(t * 1.4 + k * 3));
          if (r < 0.34) continue;
          const jitter = (hash(Math.round(d * 11) + k, Math.floor(t * 1.1)) - 0.5) * (6 + d * 0.42);
          const w = (3 + r * (5 + d * 0.38)) * (k === 0 ? 1 : 0.65);
          pass.ellipse(x0 + jitter, wy + d, w * 0.5, 0.38 + f * 0.28, c, power * (0.09 + 0.14 * r) * (1 - f * 0.35));
        }
      }
    }
  }

  boats(pass, t) {
    const { s, L, wy } = this;
    const h = s.min / 60;
    const rough = s.storm || s.rain > 0.6;
    const lanes = [
      { y: 4, v: 4.8, gap: 1.4, kind: () => (h > 5.3 || h < 0.3 ? "ferry" : null), dir: 1, from: 0.28 },
      { y: 15, v: 9.8, gap: 1.75, kind: () => (h > 5.2 || h < 0.4 ? "citycat" : null), dir: -1, from: 0.6 },
      {
        y: 30,
        v: 11,
        gap: 2.5,
        kind: (k) => {
          if (h > 17.5 && h < 22.5 && k % 2 === 0) return "queen";
          if (rough) return "citycat";
          if (h > 5 && h < 8.5) return "kayak";
          if (h > 9 && h < 17 && k % 2 === 1) return "sail";
          return h > 5.2 || h < 0.4 ? "citycat" : null;
        },
        dir: 1,
        from: 0.14,
      },
    ];

    for (const l of lanes) {
      if (wy + l.y + 8 > s.H) continue;
      const span = (s.W + 64) * l.gap;
      const at = l.from * span + t * l.v;
      const k = Math.floor(at / span);
      const kind = l.kind(k);
      if (!kind) continue;
      const slow = kind === "kayak" || kind === "sail" ? 0.48 : kind === "queen" ? 0.62 : 1;
      const w = kind === "queen" ? 26 : kind === "citycat" ? 21 : kind === "ferry" ? 13 : kind === "sail" ? 9 : 8;
      const u = ((at % span) * slow) % span;
      const x = l.dir > 0 ? u - w - 6 : s.W + 6 - u;
      if (x > s.W + 4 || x < -w - 50) continue;
      const y = wy + l.y + Math.sin(t * 1.4 + l.y) * 0.5;
      const stern = l.dir > 0 ? x : x + w;

      // Tapered V-wake ripples.
      const wakeLen = slow === 1 ? 42 : 14;
      pass.line(stern, y + 0.5, stern - l.dir * wakeLen, y - 2.2, 0.7, this.foam, 0.24);
      pass.line(stern, y + 1.0, stern - l.dir * wakeLen, y + 3.4, 0.85, this.foam, 0.34);

      // Reflection beneath hull.
      pass.ellipse(x + w * 0.5, y + 2.6, w * 0.48, 1.4, L.lamps > 0.3 ? "#ffd88a" : css(L.stops[0]), L.lamps > 0.3 ? 0.26 : 0.24);

      const white = this.tint("#f4f7f9");
      const blue = this.tint("#1f6fd0");
      const yellow = this.tint("#ffd23f");
      const red = this.tint("#c23a35");
      const winCol = L.lamps > 0.25 ? "#ffe9a8" : this.tint("#467594");

      if (kind === "citycat") {
        pass.poly(
          l.dir > 0
            ? [[x, y], [x + w - 2, y], [x + w, y - 2.4], [x + 1, y - 2.4]]
            : [[x + 2, y], [x + w, y], [x + w - 1, y - 2.4], [x, y - 2.4]],
          white,
        );
        pass.rect(x + 1, y - 2.0, w - 2, 0.9, yellow, 0.95);
        pass.rect(x + 2, y - 4.0, w - 4, 1.9, blue, 0.95);
        pass.rect(x + 3.5, y - 5.4, w - 7, 1.5, white, 0.95);
        for (let i = 3.5; i < w - 3.5; i += 2.6) pass.rect(x + i, y - 3.6, 1.6, 0.9, winCol, 0.9);
      } else if (kind === "ferry") {
        pass.rect(x, y - 1.6, w, 1.6, red);
        pass.rect(x + 1, y - 3.4, w - 2, 1.8, white);
        pass.rect(x + 2, y - 4.4, w - 4, 1.0, red);
        for (let i = 2; i < w - 2.5; i += 2.2) pass.rect(x + i, y - 3.0, 1.2, 0.9, winCol, 0.9);
      } else if (kind === "queen") {
        pass.rect(x, y - 2.0, w, 2.0, white);
        pass.rect(x + 2, y - 4.8, w - 4, 2.8, white);
        pass.rect(x + 4, y - 6.8, w - 8, 2.0, red);
        pass.circle(l.dir > 0 ? x - 0.5 : x + w + 0.5, y - 1.8, 2.2, red, 0.95);
        for (let i = 3; i < w - 4; i += 2.6) pass.rect(x + i, y - 4.2, 1.5, 1.0, winCol, 0.95);
      } else if (kind === "sail") {
        pass.poly([[x, y], [x + w, y], [x + w - 1.5, y + 1.2], [x + 1.5, y + 1.2]], blue);
        pass.poly([[x + w * 0.45, y - 0.8], [x + w * 0.45, y - 10.5], [x + w * 0.92, y - 0.8]], white, 0.95);
      } else {
        pass.ellipse(x + w * 0.5, y - 0.3, w * 0.55, 0.9, yellow);
        pass.circle(x + w * 0.45, y - 1.6, 0.95, this.tint("#ff8f3a"));
      }
    }
  }

  bankLife(pass, t) {
    const { s } = this;
    // Wind-driven falling petals from the overhanging Kangaroo Point tree.
    const n = 4 + Math.round(s.wind / 7);
    const dir = Math.sin((s.windDir * Math.PI) / 180) >= 0 ? 0.3 : -1;
    for (let i = 0; i < n; i++) {
      const life = 7.5 + hash(i, 15) * 5;
      const u = ((t + hash(i, 16) * 40) % life) / life;
      const x = s.W - 34 + hash(i, 17) * 32 + dir * u * (14 + s.wind * 1.1) + Math.sin(u * 14 + i) * 2.5;
      const y = s.H - 36 + u * 35;
      pass.ellipse(x, y, 1.1, 0.7, this.petal, 0.88 * (1 - u * 0.45));
    }
  }

  mist(pass, t) {
    const { s, L, wy } = this;
    const c = css(mixOklab(L.stops[4], hex("#edf2f5"), 0.42 * L.day + 0.1));
    for (let i = 0; i < 8; i++) {
      const w = 68 + hash(i, 91) * 86;
      const span = s.W + 140;
      const x = ((hash(i, 92) * span + t * (1.2 + hash(i, 93) * 1.8)) % span) - 90;
      const y = wy + 6 - hash(i, 94) ** 1.4 * 26;
      pass.ellipse(x + w * 0.5, y, w * 0.5, 4.5 + hash(i, 95) * 4.5, c, s.fog * 0.18);
    }
  }

  rainfall(pass, t) {
    const { s, L } = this;
    const n = Math.round((26 + s.rain * 105) * (s.W / 312));
    const dir = Math.sin((s.windDir * Math.PI) / 180) >= 0 ? 1 : -1;
    const slant = clamp(s.wind / 48, 0, 0.75) * dir;
    const c = css(mixOklab(L.stops[4], hex("#e0eeff"), 0.6).map((v) => v * (0.58 + 0.42 * L.day)));
    for (let i = 0; i < n; i++) {
      const near = hash(i, 23);
      const len = 5 + near * 7 + s.rain * 5;
      const v = 100 + near * 85;
      const fall = s.H + 22;
      const run = hash(i, 22) * fall + t * v;
      const y = (run % fall) - 12;
      const x = (((hash(i, 21) * 1123 + Math.floor(run / fall) * 73 + y * slant) % s.W) + s.W) % s.W;
      pass.line(x, y, x + slant * len, y + len, 0.4 + near * 0.35, c, 0.14 + near * 0.2);
    }
    // Delicate expanding splash rings on the river.
    const splashes = Math.round(n / 6);
    for (let i = 0; i < splashes; i++) {
      const phase = ((t * 1.9 + hash(i, 24) * 5) % 1);
      const sx = hash(i, Math.floor(t * 1.9 + hash(i, 24) * 5) + 17) * s.W;
      const sy = this.wy + 3 + hash(i + 50, Math.floor(t * 1.9 + hash(i, 24) * 5)) * (s.H - this.wy - 5);
      pass.strokeEllipse(sx, sy, 1.2 + phase * 4.5, 0.4 + phase * 1.2, 0.6, c, (1 - phase) * 0.34);
    }
  }
}
