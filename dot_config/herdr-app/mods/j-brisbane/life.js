// Everything that moves. `Life.draw(t)` returns two lists of rectangles by
// colour: `back` goes between the sky and the city, `front` over the city.
// Motion is a function of time wherever it can be, so skipped ticks (a hidden
// window) cost nothing and nothing piles up.

import { BRIDGE, blossom, chord, clamp, css, hash, hex, lighting, mix, originX, waterY } from "./art.js";

class Ink {
  constructor(W, H) {
    this.W = W;
    this.H = H;
    this.by = new Map();
  }
  rect(x, y, w, h, c, a = 1) {
    x = Math.round(x);
    y = Math.round(y);
    if (x < 0) (w += x), (x = 0);
    if (y < 0) (h += y), (y = 0);
    w = Math.min(w, this.W - x);
    h = Math.min(h, this.H - y);
    if (w <= 0 || h <= 0 || a <= 0.02) return;
    if (this.mask) {
      // Behind the near bank: keep only the runs it does not cover.
      const mask = this.mask;
      this.mask = null;
      for (let j = y; j < y + h; j++) {
        for (let i = x; i < x + w; i++) {
          const from = i;
          while (i < x + w && !mask[j * this.W + i]) i++;
          if (i > from) this.rect(from, j, i - from, 1, c, a);
        }
      }
      this.mask = mask;
      return;
    }
    // Eight levels of alpha keep the number of colours, so of paths, small.
    const key = a >= 0.97 ? c : c + Math.round(Math.max(1, Math.round(a * 8)) * 31.8).toString(16).padStart(2, "0");
    const list = this.by.get(key);
    if (list) list.push(x, y, w, h);
    else this.by.set(key, [x, y, w, h]);
  }
  dot(x, y, c, a = 1) {
    this.rect(x, y, 1, 1, c, a);
  }
}

const SPRITES = {
  citycat: [
    ".....WWWWWWWWWWWWW......",
    "....WgWgWgWgWgWgWgW.....",
    "..BBBBBBBBBBBBBBBBBBB...",
    ".WgWgWgWgWgWgWgWgWggWW..",
    "YYYYYYYYYYYYYYYYYYYYYYYW",
    ".WWWWWWWWWWWWWWWWWWWWWW.",
    "...kkkkkkk....kkkkkkk...",
  ],
  queen: [
    ".........k..k.................",
    ".........k..k.................",
    "......lWlWlWlWlWlWlWl.........",
    "......WgWgWgWgWgWgWgW.........",
    ".RRR.lWlWlWlWlWlWlWlWlWl......",
    "RrRrRWgWgWgWgWgWgWgWgWgWg.....",
    "RRrRRWWWWWWWWWWWWWWWWWWWWWWW..",
    "RrRrRRRRRRRRRRRRRRRRRRRRRRRRRR",
    ".RRR.WWWWWWWWWWWWWWWWWWWWWWWW.",
  ],
  ferry: ["...RRRRRRRR...", "..WgWgWgWgWg..", ".WWWWWWWWWWWW.", "RRRRRRRRRRRRRR", ".kkkkkkkkkkkk."],
  sail: ["....W...", "....WW..", "...WWW..", "..WWWWW.", ".WWWWWW.", "....k...", "BBBBBBBB", ".WWWWWW."],
  kayak: ["...O...O..", "..kOk.kOk.", "YYYYYYYYYY"],
  ibis: ["..kk.....", ".k.k.....", "k..kk....", "k...wwww.", "....wwwwk", ".....ww..", ".....k.k.", ".....k.k."],
  ibisPeck: [".........", ".........", "....wwww.", "..kkwwwwk", ".kk..ww..", ".k...k.k.", "k....k.k.", "k....k.k."],
  possum: [".s......", "sss...s.", "seesss.s", "psssssss", ".s.s.s.."],
};
const INK = { W: "#f7fafb", g: "#4d7f9c", B: "#1f6fd0", Y: "#ffd23f", k: "#26282e", R: "#c23a35", r: "#7d211f", O: "#ff8f3a", w: "#f4f1ea", l: "#fff1c0", s: "#8d8890", e: "#fff6b0", p: "#e89aa6" };

/** Cloud silhouettes: a few overlapping puffs on a flat base, cut into runs. */
function puff(seed) {
  const w = 20 + Math.floor(hash(seed, 1) * 34);
  const n = 3 + Math.floor(hash(seed, 2) * 3);
  const top = new Array(w).fill(0);
  for (let k = 0; k < n; k++) {
    const edge = Math.abs((k + 0.5) / n - 0.5) * 2;
    const r = Math.min(w / 3, 3.5 + (1 - edge * 0.6) * (3 + hash(seed, 10 + k) * 6));
    const c = r + (w - 2 * r) * ((k + 0.3 + hash(seed, 20 + k) * 0.4) / n);
    for (let x = 0; x < w; x++) {
      const d = (x - c) / (r * 1.25);
      if (d * d < 1) top[x] = Math.max(top[x], Math.round(r * Math.sqrt(1 - d * d)));
    }
  }
  const runs = []; // x, y (up from the base), length, tone
  const peak = Math.max(...top);
  for (let y = 0; y < peak; y++) {
    let start = 0;
    let tone = -1;
    for (let x = 0; x <= w; x++) {
      let here = -1;
      if (x < w && top[x] > y) {
        const depth = top[x] - y;
        const f = y / peak + (hash(seed + (x >> 1), y >> 1) - 0.5) * 0.18;
        here = depth <= 1 || f > 0.62 ? 0 : f < 0.24 ? 2 : 1;
      }
      if (here !== tone) {
        if (tone >= 0) runs.push([start, y, x - start, tone]);
        start = x;
        tone = here;
      }
    }
  }
  return { w, runs };
}
const PUFFS = Array.from({ length: 12 }, (_, i) => puff(i * 17 + 3));

const STARS = Array.from({ length: 74 }, (_, i) => ({ x: hash(i, 101), y: hash(i, 102) ** 1.3, m: hash(i, 103), p: hash(i, 104) * 7 }));
// Crux and the Pointers, as offsets in art pixels.
const CRUX = [[0, 0, 1], [1, 9, 1], [-4, 4, 1], [4, 3, 0.8], [2, 6, 0.45], [-13, 9, 1], [-9, 8, 0.9]];

const s0 = (L, s) => (s.storm ? L.stops[0].map((v) => v * 0.7) : L.stops[0].map((v) => v * 0.78));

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
    const tint = (c, floor = 0.2) => css(hex(c).map((v, i) => v * Math.max(floor, L.light[i])));
    this.tint = tint;
    const white = mix(L.stops[4], [255, 255, 255], 0.62 * L.day).map((v, i) => v * Math.min(1, L.light[i] + 0.12));
    const g = L.gloom;
    this.cloudInk = [
      css(mix(white, L.stops[3], g * 0.45)),
      css(mix(mix(white, L.stops[3], 0.4), L.stops[2], g * 0.4)),
      css(mix(mix(white, L.stops[2], 0.68), L.stops[1], 0.15 + g * 0.35)),
    ];
    this.lid = [0.62, 0.4, 0.2].map((k) => css(mix(L.stops[1], s0(L, scene), k)));
    this.sprite = {};
    for (const k of Object.keys(INK)) this.sprite[k] = tint(INK[k], 0.3);
    if (L.lamps > 0.2) {
      this.sprite.g = css(mix(hex(this.sprite.g), hex("#ffdf94"), L.lamps));
      this.sprite.l = "#ffe9a6";
    }
    this.sprite.e = "#fff6b0";
    this.petal = tint(blossom(scene.month)[1]);
    this.foam = css(mix(L.stops[4], [255, 255, 255], 0.45 * L.day + 0.1).map((v, i) => v * Math.min(1, L.light[i] + 0.25)));
    // The river's moving glints take their colour from the painted river.
    this.glints = [];
    const n = Math.round((scene.W * (scene.H - this.wy)) / 42);
    for (let i = 0; i < n; i++) {
      const y = this.wy + 2 + Math.floor(hash(i, 31) ** 1.15 * (scene.H - this.wy - 2));
      const x = Math.floor(hash(i, 32) * scene.W);
      const c = city?.get(x, y) ?? L.stops[2];
      const up = city?.get(x, Math.max(this.wy + 1, y - 3)) ?? c;
      const q = mix(up, hash(i, 35) > 0.45 ? L.stops[4] : L.stops[0], 0.16 + 0.12 * L.day).map((v) => Math.min(255, Math.round(v / 20) * 20));
      this.glints.push({ x, y, w: 2 + Math.floor(hash(i, 33) * (2 + ((y - this.wy) / 34) * 6)), c: css(q), p: hash(i, 34) * 6.28 });
    }
  }

  draw(t, windows = []) {
    const { s } = this;
    const back = new Ink(s.W, s.H);
    const front = new Ink(s.W, s.H);
    this.stars(back, t);
    this.clouds(back, t);
    this.flyers(back, t);
    if (s.fireworks) this.fireworks(back, front, t);
    const flash = s.storm ? this.lightning(back, t) : 0;
    this.traffic(front, t);
    front.mask = this.city?.near ?? null;
    this.lights(front, t, windows);
    this.water(front, t);
    this.boats(front, t);
    front.mask = null;
    this.bank(front, t);
    if (s.fog > 0.05) this.mist(front, t);
    if (s.rain > 0.02) this.rainfall(front, t);
    if (flash) front.rect(0, 0, s.W, s.H, "#dfe8ff", flash);
    return { back: back.by, front: front.by };
  }

  stars(ink, t) {
    const { s, L } = this;
    const v = clamp((-s.alt - 5) / 9) * clamp(1.05 - s.cloud * 1.1);
    if (v < 0.05) return;
    const h = this.wy - 12;
    for (const a of STARS) {
      const tw = 0.62 + 0.38 * Math.sin(t * (0.8 + a.m * 1.6) + a.p);
      ink.dot(a.x * s.W, a.y * h, a.m > 0.75 ? "#ffe9c9" : "#dfe8ff", v * tw * (0.35 + a.m * 0.65));
    }
    const cx = this.ox + 176;
    CRUX.forEach(([x, y, m], i) => ink.dot(cx + x, 14 + y, "#ffffff", v * m * (0.86 + 0.14 * Math.sin(t * 1.7 + i))));
    const every = 47;
    const k = Math.floor(t / every);
    const u = (t % every) / 0.9;
    if (u < 1 && L.day < 0.1) {
      const x = s.W * (0.15 + hash(k, 7) * 0.6);
      const y = 4 + hash(k, 8) * 14;
      for (let i = 0; i < 9; i++) ink.dot(x + u * 34 - i * 1.6, y + u * 13 - i * 0.6, "#ffffff", v * (1 - i / 9) * (1 - u * 0.5));
    }
  }

  clouds(ink, t) {
    const { s } = this;
    const n = Math.round(clamp(s.cloud * 1.05) * 10);
    if (s.cloud > 0.75) this.ceiling(ink, t);
    // Looking south-west over the river, an easterly pushes clouds to the right.
    const dir = Math.sin((s.windDir * Math.PI) / 180) >= 0 ? 1 : -1;
    for (let i = 0; i < n; i++) {
      const p = PUFFS[i % PUFFS.length];
      const far = hash(i, 51);
      const span = s.W + 70;
      const v = (0.25 + s.wind / 26) * (0.55 + far * 0.75) * dir;
      const x = ((((hash(i, 52) * span + v * t) % span) + span) % span) - 62;
      const y = 13 + far * (this.wy * 0.42);
      const a = s.alt < -6 ? 0.62 : 0.9;
      for (const [rx, ry, len, tone] of p.runs) ink.rect(x + rx, y - ry, len, 1, this.cloudInk[tone], a);
    }
  }

  /** Overcast: a low, lumpy lid of cloud rolling along the top of the card. */
  ceiling(ink, t) {
    const { s } = this;
    const dir = Math.sin((s.windDir * Math.PI) / 180) >= 0 ? 1 : -1;
    for (let k = 2; k >= 0; k--) {
      const off = Math.floor(t * dir * (0.5 + s.wind / 24) * (1 - k * 0.25));
      let x0 = 0;
      let was = -1;
      for (let x = 0; x <= s.W; x++) {
        const u = x - off + k * 57;
        const h = x === s.W ? -1 : Math.round(3 + k * 5 + 3.2 * Math.abs(Math.sin(u * 0.083)) + 2.4 * Math.abs(Math.sin(u * 0.19 + k)));
        if (h !== was) {
          if (was > 0) ink.rect(x0, 0, x - x0, was, this.lid[k]);
          x0 = x;
          was = h;
        }
      }
    }
  }

  flyers(ink, t) {
    const { s, L } = this;
    if (s.storm || s.rain > 0.5) return;
    if (s.alt < 1.5 && s.alt > -11) {
      // Dusk and dawn: the flying foxes leave (or come home) in a long stream.
      const c = css(mix(L.stops[0], [10, 8, 18], 0.75));
      for (let i = 0; i < 26; i++) {
        const span = s.W + 90;
        const x = (hash(i, 61) * span + t * (5 + hash(i, 62) * 2.2)) % span - 30;
        const y = 14 + hash(i, 63) * 26 + Math.sin(t * 0.9 + i) * 1.6;
        const up = Math.floor(t * 4 + i * 1.7) & 1;
        ink.dot(x, y, c);
        ink.dot(x - 1, y - up, c);
        ink.dot(x + 1, y - up, c);
        if (hash(i, 64) > 0.5) (ink.dot(x - 2, y - up + 1, c), ink.dot(x + 2, y - up + 1, c));
      }
    } else if (s.alt >= 1.5) {
      const span = 150;
      const lead = ((t * 6.5) % (s.W + span)) - 20;
      const c = this.tint("#f8f8f4");
      const wing = this.tint("#3b4048");
      const y0 = 20 + 9 * hash(Math.floor((t * 6.5) / (s.W + span)), 3);
      for (let i = 0; i < 5; i++) {
        const x = lead - Math.abs(i - 2) * 5;
        const y = y0 + (i - 2) * 3 + Math.sin(t * 1.3 + i) * 0.8;
        const f = Math.floor(t * 3.4 + i * 0.6) & 1;
        ink.rect(x, y, 2, 1, c);
        ink.dot(x - 1, y + (f ? -1 : 1), wing);
        ink.dot(x + 2, y + (f ? -1 : 1), wing);
      }
    }
    // A plane on approach every couple of minutes.
    const u = (t + 40) % 130;
    if (u < 34 && s.cloud < 0.85) {
      const x = s.W + 6 - u * ((s.W + 20) / 34);
      const y = 9 + u * 0.35;
      if (L.day > 0.35) {
        ink.rect(x, y, 6, 1, this.tint("#ffffff"));
        ink.dot(x + 5, y - 1, "#e0312f");
        ink.dot(x + 2, y + 1, this.tint("#b8c4cc"));
        for (let i = 0; i < 16; i++) ink.dot(x + 8 + i * 1.3, y, "#ffffff", 0.45 * (1 - i / 16));
      } else {
        ink.dot(x, y, "#ffffff");
        if (Math.floor(t * 2) & 1) ink.dot(x + 3, y, "#ff4a4a");
        else ink.dot(x + 4, y, "#5dff9b");
      }
    }
  }

  lightning(ink, t) {
    const every = 5.5;
    const k = Math.floor(t / every);
    const u = t - k * every - hash(k, 71) * 3.4;
    if (u < 0 || u > 0.62) return 0;
    if (u < 0.4) {
      let x = this.s.W * (0.1 + hash(k, 72) * 0.8);
      for (let y = 6; y < this.wy; y++) {
        const j = hash(k * 131 + y, 73);
        const step = j > 0.62 ? 1 : j < 0.38 ? -1 : 0;
        x += step * (j > 0.9 || j < 0.1 ? 2 : 1);
        ink.rect(x, y, 2, 1, "#f4f0ff");
        ink.rect(x - 1, y, 4, 1, "#a99bff", 0.3);
        if (j > 0.93) for (let b = 1; b < 9; b++) ink.dot(x + b * (j > 0.965 ? 1 : -1), y + b, "#d9d2ff", 0.8);
      }
    }
    return u < 0.13 ? 0.5 : u > 0.25 && u < 0.38 ? 0.28 : u < 0.62 ? 0.08 : 0;
  }

  fireworks(back, front, t) {
    const C = ["#ff5b7f", "#ffd866", "#7cf29a", "#78dce8", "#c79bff", "#ffffff", "#ff9a4d"];
    for (let i = 0; i < 6; i++) {
      const every = 2.6 + hash(i, 81);
      const at = t + i * 0.77;
      const k = Math.floor(at / every);
      const u = (at % every) / every;
      const x = this.ox + 24 + hash(k, 82 + i) * 160;
      const y = 10 + hash(k, 92 + i) * 24;
      const c = C[Math.floor(hash(k, 83 + i) * C.length)];
      if (u < 0.28) {
        const h = this.wy - 10 - (this.wy - 10 - y) * (u / 0.28);
        for (let j = 0; j < 4; j++) back.dot(x, h + j, "#ffe9b0", 1 - j / 4);
        continue;
      }
      const v = (u - 0.28) / 0.72;
      const R = (9 + hash(k, 84) * 8) * (1 - (1 - v) ** 3);
      const fade = 1 - v * v;
      for (let j = 0; j < 30; j++) {
        const a = (j / 30) * 6.283 + k;
        const r = R * (j % 3 === 0 ? 0.55 : 1);
        const px = x + Math.cos(a) * r;
        const py = y + Math.sin(a) * r * 0.92 + v * v * 6;
        back.dot(px, py, j % 3 === 0 ? "#ffffff" : c, fade * (hash(j, Math.floor(t * 8)) > 0.25 ? 1 : 0.4));
        if (j % 4 === 0 && py < this.wy) front.rect(px - 1, this.wy + 2 + (this.wy - py) / 1.9, 3, 1, c, fade * 0.4);
      }
    }
  }

  lights(ink, t, windows) {
    const { s, L, ox, wy } = this;
    for (let i = 0; i < windows.length; i++) {
      const [x, y, c] = windows[i];
      // Somebody flicks a switch now and then.
      if (hash(i, Math.floor(t / (9 + hash(i, 5) * 40))) > 0.6) ink.dot(x, y, c);
    }
    const cx = ox + 13;
    const cy = wy - 14;
    const spin = t * 0.09;
    for (let k = 0; k < 14; k++) {
      const a = spin + (k / 14) * 6.283;
      const x = cx + Math.cos(a) * 10;
      const y = cy + Math.sin(a) * 10;
      if (L.lamps > 0.15) {
        const c = ["#ffffff", "#7fd4ff", "#c59bff"][(k + Math.floor(t * 0.7)) % 3];
        ink.dot(x, y, c, 0.5 + L.lamps * 0.5);
        ink.dot(cx + Math.cos(a) * 6, cy + Math.sin(a) * 6, c, L.lamps * 0.6);
      } else ink.rect(x, y, 1, 2, this.tint(k & 1 ? "#5f7482" : "#ffffff"));
    }
    if (L.lamps > 0.1) {
      const on = 0.35 + 0.65 * Math.max(0, Math.sin(t * 2.1));
      for (const [x, h] of [[148, 23], [154, 25], [161, 22]]) ink.dot(ox + x, wy - h, "#ff3b3b", on);
      ink.dot(ox + 77, wy - 59, "#ff3b3b", 1.35 - on);
      ink.dot(ox + 109, wy - 51, "#ff3b3b", on);
      // The Sky Deck's edge.
      for (let i = 0; i < 23; i += 2) ink.dot(ox + 25 + i, wy - 22, "#ffd58a", L.lamps * (0.7 + 0.3 * Math.sin(t * 1.4 + i)));
      this.bridgeLights(ink, t);
    }
  }

  /** The bridge glows blue and gold, Brisbane's colours; red and green in December. */
  bridgeLights(ink, t) {
    const { s, L, ox, wy } = this;
    const pair = s.month === 12 ? ["#ff3d4d", "#2fe07a"] : ["#3f8cff", "#ffc93c"];
    const deck = wy - BRIDGE.deck;
    for (let x = BRIDGE.left; x <= BRIDGE.right; x++) {
      const c = pair[Math.floor((x + t * 5) / 13) & 1];
      const a = chord(x);
      const pulse = 0.72 + 0.28 * Math.sin(x * 0.35 - t * 2.2);
      ink.dot(ox + x, deck - a, c, L.lamps * pulse);
      if ((x - BRIDGE.left) % 6 === 2) for (let j = 2; j < a; j += 2) ink.dot(ox + x, deck - j, c, L.lamps * 0.5);
      if (x % 2 === 0) {
        const y = wy + 2 + (BRIDGE.deck + a) / 1.7 + (hash(x, Math.floor(t * 3)) > 0.6 ? 1 : 0);
        ink.rect(ox + x + Math.sin(t * 1.6 + y) * 1.3, y, 2, 1, c, L.lamps * 0.5);
        if (hash(x, Math.floor(t * 2)) > 0.5) ink.rect(ox + x, y + 3 + (x % 4), 1, 1, c, L.lamps * 0.3);
      }
    }
  }

  traffic(ink, t) {
    const { s, L, ox, wy } = this;
    const h = s.min / 60;
    const peak = Math.exp(-(((h - 8) / 1.3) ** 2)) + Math.exp(-(((h - 17) / 1.6) ** 2));
    const n = Math.round(3 + 11 * peak + (h > 6 && h < 22 ? 6 : 0));
    const x0 = Math.max(0, ox + BRIDGE.left - 34);
    const span = s.W - x0 + 12;
    const y = wy - BRIDGE.deck - 1;
    const paint = ["#e8edf0", "#d9423c", "#2f6fc2", "#f0c23a", "#30343b", "#b9c2c8"];
    for (let i = 0; i < n; i++) {
      const right = i & 1;
      const v = (5 + hash(i, 41) * 4) * (peak > 0.6 ? 0.55 : 1);
      const u = (hash(i, 42) * span + t * v) % span;
      const x = right ? x0 - 6 + u : x0 + span - 6 - u;
      if (x < x0) continue;
      if (L.lamps > 0.3) {
        ink.dot(x, y, right ? "#ff4b3e" : "#fff7d6");
        ink.dot(x + 2, y, right ? "#fff7d6" : "#ff4b3e");
        ink.dot(right ? x + 3 : x - 1, y, "#fff2b8", 0.4);
      } else ink.rect(x, y, i % 7 === 3 ? 5 : 2, 1, this.tint(paint[i % paint.length]));
    }
  }

  water(ink, t) {
    const { s, L, wy } = this;
    const chop = 1 + s.wind / 22;
    for (const g of this.glints) {
      const u = Math.sin(t * 0.9 * chop + g.p);
      if (u < -0.15) continue;
      ink.rect(g.x + Math.sin(t * 0.5 + g.p * 3) * 2.4, g.y, g.w + (u > 0.7 ? 1 : 0), 1, g.c, u > 0.3 ? 1 : 0.5);
    }
    // The sun's or the moon's road on the water.
    const sunny = s.alt > -3;
    const x0 = sunny ? s.sunX : s.moonX;
    const power = (1 - L.gloom) * (sunny ? clamp(1.1 - s.alt / 55, 0.3, 1) : s.moonAlt > 0 ? s.moon.illum * 0.8 : 0);
    if (power > 0.06) {
      const c = sunny ? css(mix(hex("#fff6cf"), hex("#ffb765"), clamp(1 - s.alt / 11))) : "#dfe6ff";
      for (let d = 2; d < s.H - wy; d++) {
        for (let k = 0; k < 2; k++) {
          const r = hash(d * 5 + k, Math.floor(t * 2.6 + hash(d, k) * 9));
          const w = 1 + Math.floor(r * (3 + d * 0.2));
          if (r > 0.3) ink.rect(x0 - w / 2 + (hash(d, Math.floor(t * 1.7) + k) - 0.5) * (5 + d * 0.42), wy + d, w, 1, c, power * (0.35 + 0.6 * r));
        }
      }
    }
  }

  put(ink, name, x, y, flip) {
    const rows = SPRITES[name];
    const w = rows[0].length;
    rows.forEach((row, j) => {
      let i = 0;
      while (i < w) {
        const ch = row[flip ? w - 1 - i : i];
        let n = 1;
        while (i + n < w && row[flip ? w - 1 - i - n : i + n] === ch) n++;
        if (ch !== ".") ink.rect(x + i, y + j, n, 1, this.sprite[ch]);
        i += n;
      }
    });
  }

  boats(ink, t) {
    const { s, L, wy } = this;
    const h = s.min / 60;
    const rough = s.storm || s.rain > 0.6;
    const lanes = [
      { y: 1, v: 3.1, gap: 1.35, kind: () => (h > 5.3 || h < 0.3 ? "ferry" : null), dir: 1, from: 0.3 },
      { y: 8, v: 6.4, gap: 1.7, kind: () => (h > 5.2 || h < 0.4 ? "citycat" : null), dir: -1, from: 0.62 },
      { y: 17, v: 7.4, gap: 2.6, kind: (k) => {
        if (h > 17.5 && h < 22.5 && k % 2 === 0) return "queen";
        if (rough) return "citycat";
        if (h > 5 && h < 8.5) return "kayak";
        if (h > 9 && h < 17 && k % 2 === 1) return "sail";
        return h > 5.2 || h < 0.4 ? "citycat" : null;
      }, dir: 1, from: 0.12 },
    ];
    for (const l of lanes) {
      if (wy + l.y + 8 > s.H + 3) continue;
      const span = (s.W + 40) * l.gap;
      const at = l.from * span + t * l.v;
      const k = Math.floor(at / span);
      const kind = l.kind(k);
      if (!kind) continue;
      const w = SPRITES[kind][0].length;
      const slow = kind === "kayak" || kind === "sail" ? 0.45 : kind === "queen" ? 0.6 : 1;
      const u = ((at % span) * slow) % span;
      const x = l.dir > 0 ? u - w - 4 : s.W + 4 - u;
      if (x > s.W || x < -w - 46) continue;
      const y = wy + l.y + (Math.sin(t * 1.3 + l.y) > 0.75 ? 1 : 0);
      const base = y + SPRITES[kind].length;
      const stern = l.dir > 0 ? x : x + w;
      const wake = slow === 1 ? 34 : 9;
      for (let i = 0; i < wake; i++) {
        const X = stern - l.dir * i;
        const a = (1 - i / wake) * 0.8;
        if (hash(i, Math.floor(t * 5)) > 0.32) ink.dot(X, base - 1 + Math.round(i * 0.09), this.foam, a);
        if (i > 4 && hash(i + 50, Math.floor(t * 4)) > 0.55) ink.dot(X, base - 1 - Math.round(i * 0.05), this.foam, a * 0.6);
      }
      // Its shadow, or after dark its lights, on the water beneath.
      for (let i = 1; i < w - 1; i += 1) {
        const r = hash(i, Math.floor(t * 3));
        if (r > 0.35) ink.dot(x + i, base + (r > 0.7 ? 1 : 0), L.lamps > 0.3 ? "#ffd98a" : css(L.stops[0].map((v) => v * 0.45)), L.lamps > 0.3 ? 0.55 : 0.4);
      }
      this.put(ink, kind, x, y, l.dir < 0);
      if (kind === "kayak") {
        const p = Math.floor(t * 2.5) & 1;
        for (const o of [3, 7]) ink.rect(x + o - (p ? 3 : -1), y + (p ? 2 : 1), 3, 1, this.sprite.W);
      }
      if (slow === 1) ink.rect(l.dir > 0 ? x + w - 1 : x - 1, base - 1, 2, 1, this.foam);
    }
  }

  bank(ink, t) {
    const { s } = this;
    const x = s.W - 46;
    const y = s.H - 14;
    if (s.alt > -7) {
      // The bin chicken. It pecks, it looks up, it judges you.
      const k = Math.floor(t / 6);
      const u = t % 6;
      const pecking = hash(k, 11) > 0.35 && u < 3 && (Math.floor(u * 2.5) & 1) === 0;
      this.put(ink, pecking ? "ibisPeck" : "ibis", x + Math.round(hash(k >> 2, 12) * 9), y, hash(k >> 1, 13) > 0.6);
    } else {
      const shut = t % 4.3 < 0.2;
      this.sprite.e = shut ? this.sprite.s : "#fff6b0";
      this.put(ink, "possum", x + Math.round(hash(Math.floor(t / 14), 14) * 10), y + 3, false);
    }
    // Blossom (or leaves) coming off the tree, faster when it blows.
    const n = 3 + Math.round(s.wind / 7);
    for (let i = 0; i < n; i++) {
      const life = 7 + hash(i, 15) * 5;
      const u = ((t + hash(i, 16) * 40) % life) / life;
      const dir = Math.sin((s.windDir * Math.PI) / 180) >= 0 ? 0.35 : -1;
      ink.dot(s.W - 24 + hash(i, 17) * 22 + dir * u * (8 + s.wind * 0.9) + Math.sin(u * 14 + i) * 1.6, s.H - 25 + u * 24, this.petal);
    }
  }

  mist(ink, t) {
    const { s, L, wy } = this;
    const c = css(mix(L.stops[4], [235, 238, 242], 0.35 * L.day));
    for (let i = 0; i < 26; i++) {
      const w = 26 + Math.floor(hash(i, 91) * 60);
      const span = s.W + 100;
      const x = ((hash(i, 92) * span + t * (0.6 + hash(i, 93) * 1.4)) % span) - 90;
      const y = wy + 9 - hash(i, 94) ** 1.6 * 42;
      // Tapered, with ragged ends, so a bank reads as mist and not a bar.
      for (let j = 0; j < 4; j++) {
        const cut = Math.abs(j - 1.5) * w * 0.17 + hash(i, j) * 7;
        ink.rect(x + cut, y + j, Math.round(w - cut * 2), 1, c, s.fog * 0.3);
      }
    }
  }

  rainfall(ink, t) {
    const { s, L } = this;
    const n = Math.round((22 + s.rain * 130) * (s.W / 208));
    const dir = Math.sin((s.windDir * Math.PI) / 180) >= 0 ? 1 : -1;
    const slant = clamp(s.wind / 50, 0, 0.8) * dir;
    const c = css(mix(L.stops[4], [225, 238, 255], 0.55).map((v) => v * (0.55 + 0.45 * L.day)));
    const len = 2 + Math.round(s.rain * 2.5);
    for (let i = 0; i < n; i++) {
      const near = hash(i, 23);
      const v = 58 + near * 50;
      const fall = s.H + 14;
      const run = hash(i, 22) * fall + t * v;
      const y = (run % fall) - 8;
      const x = (((hash(i, 21) * 977 + Math.floor(run / fall) * 61 + y * slant) % s.W) + s.W) % s.W;
      const half = Math.max(1, Math.round((len + near) / 2));
      ink.rect(x, y, 1, half, c, 0.32 + near * 0.35);
      ink.rect(x + slant * half, y + half, 1, half, c, 0.32 + near * 0.35);
    }
    for (let i = 0; i < n / 3; i++) {
      const k = Math.floor(t * 6 + hash(i, 24) * 9);
      ink.rect(hash(i, k) * s.W, this.wy + 2 + hash(k, i + 7) * (s.H - this.wy), 2, 1, c, 0.45);
    }
  }
}
