// Brisbane Sky & Sea: a calm, edge-to-edge ambient horizon synced to
// Brisbane's real solar altitude and moon phase. Uses GPU OKLab gradients,
// cubic-Bezier vector waves, and native .loop() animations (zero JS timers
// for motion). Click to cycle preview moods; live mode has zero chrome.

import { View, div, PathBuilder, Background } from "gpui-kit";
import { h_flex } from "gpui-base";
import { checking, window as appWindow, nextCommand } from "herdr";

const BRISBANE_LAT = -27.4698;
const BRISBANE_LON = 153.0251;
const SYNODIC_DAYS = 29.53058867;
const REF_NEW_MOON_MS = Date.parse("2000-01-06T18:14:00Z");

const MOODS = ["live", "dawn", "day", "dusk", "night"];
const MOOD_KEY = "j-horizon.mood";

// Sky keyframes keyed by solar altitude (degrees).
const PALETTES = [
  {
    alt: -14,
    zenith: "#13121c",
    horizon: "#272438",
    glow: "#ab9df21c",
    ridge: "#171624",
    waterTop: "#171c2b",
    waterBot: "#0e111a",
    wave1: "#1b2234",
    wave2: "#151b2b",
    wave3: "#101522",
    crest: "#78dce82b",
    cloud: "#ab9df214",
    shimmer: "#f2eee6",
    stars: 1.0,
  },
  {
    alt: -5,
    zenith: "#1c1a2e",
    horizon: "#6b3e57",
    glow: "#ff618838",
    ridge: "#21192a",
    waterTop: "#2b2135",
    waterBot: "#141522",
    wave1: "#31263d",
    wave2: "#231d30",
    wave3: "#171624",
    crest: "#fc986736",
    cloud: "#ff61881a",
    shimmer: "#fc9867",
    stars: 0.45,
  },
  {
    alt: 1,
    zenith: "#2a2640",
    horizon: "#d97c5b",
    glow: "#ffd86650",
    ridge: "#271d2c",
    waterTop: "#463143",
    waterBot: "#1c1a28",
    wave1: "#3c2b3d",
    wave2: "#2c2233",
    wave3: "#1f1928",
    crest: "#ffd86646",
    cloud: "#fc98672c",
    shimmer: "#ffd866",
    stars: 0.05,
  },
  {
    alt: 9,
    zenith: "#26384d",
    horizon: "#c99870",
    glow: "#ffd86630",
    ridge: "#242c38",
    waterTop: "#2c4252",
    waterBot: "#182430",
    wave1: "#263b4b",
    wave2: "#1e303f",
    wave3: "#162431",
    crest: "#ffd86630",
    cloud: "#fcfcfa1e",
    shimmer: "#fff0bf",
    stars: 0.0,
  },
  {
    alt: 28,
    zenith: "#1f3347",
    horizon: "#537685",
    glow: "#78dce826",
    ridge: "#20323f",
    waterTop: "#203a49",
    waterBot: "#142530",
    wave1: "#1d3645",
    wave2: "#182d3b",
    wave3: "#12232f",
    crest: "#78dce834",
    cloud: "#fcfcfa22",
    shimmer: "#dff8fc",
    stars: 0.0,
  },
];

// Curated night stars in normalized sky coordinates (x in [0..1], y in [0..1] of sky above horizon).
// Includes Southern Cross (Crux) on the right-center and the two Pointers (Alpha & Beta Centauri).
const STARS = [
  // Crux (Southern Cross)
  { x: 0.67, y: 0.24, r: 2.2, lo: 0.72, hi: 1.0, p: 4300, c: "#fcfcfa" }, // Gacrux (top)
  { x: 0.665, y: 0.56, r: 2.5, lo: 0.78, hi: 1.0, p: 3700, c: "#dff6ff" }, // Acrux (bottom)
  { x: 0.715, y: 0.37, r: 2.4, lo: 0.76, hi: 1.0, p: 5100, c: "#dff6ff" }, // Mimosa (left/east)
  { x: 0.625, y: 0.39, r: 1.9, lo: 0.55, hi: 0.92, p: 6100, c: "#f6f2e8" }, // Imai (right/west)
  { x: 0.688, y: 0.45, r: 1.4, lo: 0.35, hi: 0.72, p: 4700, c: "#c9d1e0" }, // Ginan
  // Pointers (Centaurus)
  { x: 0.80, y: 0.51, r: 2.5, lo: 0.78, hi: 1.0, p: 5300, c: "#fff2c9" }, // Alpha Cen
  { x: 0.75, y: 0.49, r: 2.2, lo: 0.72, hi: 1.0, p: 4100, c: "#dff6ff" }, // Beta Cen
  // Quiet background field
  { x: 0.08, y: 0.22, r: 1.5, lo: 0.22, hi: 0.65, p: 3900 },
  { x: 0.14, y: 0.55, r: 1.3, lo: 0.18, hi: 0.52, p: 5900 },
  { x: 0.20, y: 0.16, r: 1.8, lo: 0.30, hi: 0.75, p: 6700 },
  { x: 0.29, y: 0.42, r: 1.3, lo: 0.20, hi: 0.58, p: 3100 },
  { x: 0.36, y: 0.21, r: 1.5, lo: 0.25, hi: 0.68, p: 5700 },
  { x: 0.43, y: 0.52, r: 1.3, lo: 0.18, hi: 0.48, p: 4900 },
  { x: 0.48, y: 0.26, r: 1.8, lo: 0.35, hi: 0.80, p: 7100 },
  { x: 0.54, y: 0.15, r: 1.4, lo: 0.20, hi: 0.60, p: 3300 },
  { x: 0.58, y: 0.62, r: 1.2, lo: 0.15, hi: 0.45, p: 6300 },
  { x: 0.76, y: 0.19, r: 1.6, lo: 0.28, hi: 0.72, p: 4500 },
  { x: 0.85, y: 0.30, r: 1.4, lo: 0.22, hi: 0.60, p: 5500 },
  { x: 0.90, y: 0.58, r: 1.3, lo: 0.18, hi: 0.50, p: 3500 },
  { x: 0.93, y: 0.18, r: 1.6, lo: 0.28, hi: 0.70, p: 6900 },
];

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function parseHex(hex) {
  const clean = hex.replace("#", "");
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  const a = clean.length >= 8 ? parseInt(clean.slice(6, 8), 16) : 255;
  return [r, g, b, a];
}

function toHex(r, g, b, a = 255) {
  const h = (n) => Math.round(clamp(n, 0, 255)).toString(16).padStart(2, "0");
  return a >= 255 ? `#${h(r)}${h(g)}${h(b)}` : `#${h(r)}${h(g)}${h(b)}${h(a)}`;
}

function lerpColor(a, b, t) {
  const ca = parseHex(a);
  const cb = parseHex(b);
  return toHex(
    ca[0] + (cb[0] - ca[0]) * t,
    ca[1] + (cb[1] - ca[1]) * t,
    ca[2] + (cb[2] - ca[2]) * t,
    ca[3] + (cb[3] - ca[3]) * t,
  );
}

function withAlpha(hex, alpha) {
  const [r, g, b] = parseHex(hex);
  return toHex(r, g, b, Math.round(clamp(alpha, 0, 1) * 255));
}

function samplePalette(alt) {
  if (alt <= PALETTES[0].alt) return PALETTES[0];
  const last = PALETTES[PALETTES.length - 1];
  if (alt >= last.alt) return last;
  for (let i = 0; i < PALETTES.length - 1; i++) {
    const a = PALETTES[i];
    const b = PALETTES[i + 1];
    if (alt >= a.alt && alt <= b.alt) {
      const t = (alt - a.alt) / (b.alt - a.alt);
      return {
        alt,
        zenith: lerpColor(a.zenith, b.zenith, t),
        horizon: lerpColor(a.horizon, b.horizon, t),
        glow: lerpColor(a.glow, b.glow, t),
        ridge: lerpColor(a.ridge, b.ridge, t),
        waterTop: lerpColor(a.waterTop, b.waterTop, t),
        waterBot: lerpColor(a.waterBot, b.waterBot, t),
        wave1: lerpColor(a.wave1, b.wave1, t),
        wave2: lerpColor(a.wave2, b.wave2, t),
        wave3: lerpColor(a.wave3, b.wave3, t),
        crest: lerpColor(a.crest, b.crest, t),
        cloud: lerpColor(a.cloud, b.cloud, t),
        shimmer: lerpColor(a.shimmer, b.shimmer, t),
        stars: a.stars + (b.stars - a.stars) * t,
      };
    }
  }
  return last;
}

function solarState(date) {
  const start = new Date(date.getFullYear(), 0, 0);
  const doy = Math.floor((date - start) / 86400000);
  const tzHours = -date.getTimezoneOffset() / 60;
  const gamma = ((2 * Math.PI) / 365) * (doy - 1);
  const eqtime = 229.18 * (
    0.000075 +
    0.001868 * Math.cos(gamma) -
    0.032077 * Math.sin(gamma) -
    0.014615 * Math.cos(2 * gamma) -
    0.040849 * Math.sin(2 * gamma)
  );
  const decl =
    0.006918 -
    0.399912 * Math.cos(gamma) +
    0.070257 * Math.sin(gamma) -
    0.006758 * Math.cos(2 * gamma) +
    0.000907 * Math.sin(2 * gamma) -
    0.002697 * Math.cos(3 * gamma) +
    0.00148 * Math.sin(3 * gamma);

  const latRad = (BRISBANE_LAT * Math.PI) / 180;
  const nowMin = date.getHours() * 60 + date.getMinutes() + date.getSeconds() / 60;
  const trueSolarMin = (nowMin + eqtime + 4 * BRISBANE_LON - 60 * tzHours + 1440) % 1440;
  const haDeg = trueSolarMin / 4 - 180;
  const haRad = (haDeg * Math.PI) / 180;

  const sinAlt = clamp(
    Math.sin(latRad) * Math.sin(decl) + Math.cos(latRad) * Math.cos(decl) * Math.cos(haRad),
    -1,
    1,
  );
  const altDeg = (Math.asin(sinAlt) * 180) / Math.PI;

  const zenith = (90.833 * Math.PI) / 180;
  const cosHa = clamp(
    Math.cos(zenith) / (Math.cos(latRad) * Math.cos(decl)) - Math.tan(latRad) * Math.tan(decl),
    -1,
    1,
  );
  const srHaDeg = (Math.acos(cosHa) * 180) / Math.PI;
  const solarNoon = 720 - 4 * BRISBANE_LON - eqtime + tzHours * 60;
  const sunrise = Math.round(clamp(solarNoon - srHaDeg * 4, 0, 1440));
  const sunset = Math.round(clamp(solarNoon + srHaDeg * 4, 0, 1440));
  const dayProgress = clamp((nowMin - sunrise) / Math.max(1, sunset - sunrise), 0, 1);

  return {
    altDeg,
    sunrise,
    sunset,
    nowMin: Math.round(nowMin),
    bodyX: 0.14 + dayProgress * 0.72,
  };
}

function moonPhase(date) {
  const days = (date.getTime() - REF_NEW_MOON_MS) / 86400000;
  const phase = ((days % SYNODIC_DAYS) + SYNODIC_DAYS) % SYNODIC_DAYS / SYNODIC_DAYS;
  const illum = Math.round(((1 - Math.cos(phase * 2 * Math.PI)) / 2) * 100);
  let label = "New moon";
  if (phase >= 0.06 && phase < 0.19) label = "Waxing crescent";
  else if (phase >= 0.19 && phase < 0.31) label = "First quarter";
  else if (phase >= 0.31 && phase < 0.44) label = "Waxing gibbous";
  else if (phase >= 0.44 && phase < 0.56) label = "Full moon";
  else if (phase >= 0.56 && phase < 0.69) label = "Waning gibbous";
  else if (phase >= 0.69 && phase < 0.81) label = "Last quarter";
  else if (phase >= 0.81 && phase < 0.94) label = "Waning crescent";
  return { phase, illum, label };
}

function hhmm(totalMin) {
  const h = Math.floor(totalMin / 60) % 24;
  const m = totalMin % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

function phaseLabel(alt) {
  if (alt >= 12) return "Day";
  if (alt >= 3) return "Golden hour";
  if (alt >= -2) return "Sunrise / sunset";
  if (alt >= -10) return "Twilight";
  return "Night";
}

function paint(path, background) {
  const w = globalThis.window;
  if (!w || typeof w.paint_path !== "function") return div();
  return w.paint_path(path, background);
}

// Smooth cubic-Bezier filled wave strip with matching 1px crest highlight.
function waveLayer(w, stripH, amp, cycles, phaseOff, fillCol, crestCol) {
  const step = w / (cycles * 2);
  const midY = amp + 2;
  const fill = PathBuilder.fill();
  const stroke = PathBuilder.stroke(1);

  const startY = midY + Math.sin(phaseOff) * amp;
  fill.move_to(0, stripH);
  fill.line_to(0, startY);
  stroke.move_to(0, startY);

  let x0 = 0;
  let y0 = startY;
  for (let i = 1; i <= cycles * 2; i++) {
    const x1 = i * step;
    const y1 = midY + Math.sin(phaseOff + i * Math.PI) * amp;
    const cx1 = x0 + step * 0.42;
    const cx2 = x1 - step * 0.42;
    fill.cubic_bezier_to(x1, y1, cx1, y0, cx2, y1);
    stroke.cubic_bezier_to(x1, y1, cx1, y0, cx2, y1);
    x0 = x1;
    y0 = y1;
  }

  fill.line_to(w, stripH);
  fill.close();

  return div().relative().w(w).h(stripH)
    .child(div().absolute().inset_0().child(paint(fill.build(), fillCol)))
    .child(div().absolute().inset_0().child(paint(stroke.build(), crestCol)));
}

// Distant Moreton Bay island headland silhouette resting on the horizon.
function ridgePath(w, h) {
  const p = PathBuilder.fill();
  p.move_to(0, h);
  p.line_to(0, h - 4);
  p.cubic_bezier_to(w * 0.16, h - 6, w * 0.06, h - 5, w * 0.11, h - 7);
  p.cubic_bezier_to(w * 0.34, h - 13, w * 0.22, h - 15, w * 0.28, h - 14);
  p.cubic_bezier_to(w * 0.50, h - 4, w * 0.41, h - 11, w * 0.46, h - 5);
  p.cubic_bezier_to(w * 0.68, h - 5, w * 0.56, h - 3, w * 0.63, h - 4);
  p.cubic_bezier_to(w * 0.86, h - 12, w * 0.74, h - 11, w * 0.81, h - 13);
  p.cubic_bezier_to(w, h - 3, w * 0.92, h - 9, w * 0.96, h - 4);
  p.line_to(w, h);
  p.close();
  return p.build();
}

export default class Horizon extends View {
  init(_props, cx) {
    this.width = 312;
    this.height = 128;
    const saved = localStorage.getItem(MOOD_KEY);
    this.mood = MOODS.includes(saved) ? saved : "live";

    if (checking()) return;

    cx.spawn(async (cx) => {
      for (;;) {
        const cmd = await nextCommand();
        if (cmd === "cycle") {
          const i = MOODS.indexOf(this.mood);
          this.setMood(MOODS[(i + 1) % MOODS.length], cx);
        } else if (MOODS.includes(cmd)) {
          this.setMood(cmd, cx);
        }
      }
    });

    // Advance the live sky softly every minute while the window is visible.
    cx.timer.every(60000, (cx) => {
      if (appWindow()?.visible === false) return;
      if (this.mood === "live") cx.notify();
    });
  }

  setMood(mood, cx) {
    this.mood = mood;
    try { localStorage.setItem(MOOD_KEY, mood); } catch { /* ignore */ }
    cx.notify();
  }

  currentScene(now) {
    const solar = solarState(now);
    const moon = moonPhase(now);
    if (this.mood === "dawn") return { alt: 1.2, bodyX: 0.24, solar, moon };
    if (this.mood === "day") return { alt: 40, bodyX: 0.56, solar, moon };
    if (this.mood === "dusk") return { alt: -0.4, bodyX: 0.72, solar, moon };
    if (this.mood === "night") return { alt: -34, bodyX: 0.28, solar, moon };
    return { alt: solar.altDeg, bodyX: solar.altDeg > -3 ? solar.bodyX : 0.28, solar, moon };
  }

  renderBody(isSun, cx, cy, pal, moon) {
    if (isSun) {
      return div().absolute().left(Math.round(cx - 23)).top(Math.round(cy - 23)).w(46).h(46)
        .loop("opacity", { from: 0.86, to: 1, period: 5600 })
        .child(div().absolute().inset_0().rounded(23).bg(withAlpha(pal.shimmer, 0.14)))
        .child(div().absolute().left(11).top(11).w(24).h(24).rounded(12).bg(withAlpha(pal.shimmer, 0.30)))
        .child(div().absolute().left(17).top(17).w(12).h(12).rounded(6).bg("#fff6d6"));
    }
    // Southern Hemisphere moon: waxing illuminated on the left, waning on the right.
    const d = 12;
    const p = moon.phase;
    const isWaxing = p <= 0.5;
    const dist = Math.abs(Math.cos(p * Math.PI * 2));
    // Shift shadow disc opposite the illuminated limb.
    const offset = isWaxing
      ? (p < 0.25 ? (1 - dist) * 5.5 : 5.5 + (p - 0.25) * 28)
      : (p < 0.75 ? -5.5 - (0.75 - p) * 28 : -(1 - dist) * 5.5);
    const showShadow = moon.illum < 96;
    const shadowCol = lerpColor(pal.zenith, pal.horizon, 0.25);

    return div().absolute().left(Math.round(cx - 20)).top(Math.round(cy - 20)).w(40).h(40)
      .loop("opacity", { from: 0.88, to: 1, period: 6800 })
      .child(div().absolute().inset_0().rounded(20).bg(withAlpha("#f2eee6", 0.08)))
      .child(div().absolute().left(10).top(10).w(20).h(20).rounded(10).bg(withAlpha("#f2eee6", 0.16)))
      .child(div().relative().left(14).top(14).w(d).h(d).rounded(d / 2).bg("#f6f2e8").overflow_hidden()
        .when(showShadow, (el) =>
          el.child(div().absolute().top(0).left(Math.round(offset)).w(d).h(d).rounded(d / 2).bg(shadowCol))
        ));
  }

  render(_cx) {
    const W = Math.max(180, this.width);
    const H = Math.max(88, this.height);
    const horizonY = Math.round(H * 0.62);
    const waterH = H - horizonY;

    const now = new Date();
    const { alt, bodyX, solar, moon } = this.currentScene(now);
    const pal = samplePalette(alt);
    const isSun = alt > -3;

    const bx = Math.round(W * bodyX);
    const normAlt = isSun ? clamp((alt + 3) / 48, 0, 1) : 0.62;
    const by = Math.round(horizonY - 8 - normAlt * (horizonY - 26));

    // Full-bleed sky & ocean OKLab gradients.
    const skyRect = PathBuilder.fill()
      .move_to(0, 0).line_to(W, 0).line_to(W, H).line_to(0, H).close().build();
    const skyBg = Background.linear_gradient(180, pal.zenith, pal.horizon).color_space("oklab");

    const glowH = Math.round(H * 0.44);
    const glowRect = PathBuilder.fill()
      .move_to(0, 0).line_to(W, 0).line_to(W, glowH).line_to(0, glowH).close().build();
    const glowBg = Background.linear_gradient(180, "#00000000", pal.glow).color_space("oklab");

    const waterRect = PathBuilder.fill()
      .move_to(0, 0).line_to(W, 0).line_to(W, waterH).line_to(0, waterH).close().build();
    const waterBg = Background.linear_gradient(180, pal.waterTop, pal.waterBot).color_space("oklab");

    const ridgeH = 18;
    const waveSpan = W + 88;
    const shimmerAlpha = isSun ? (alt < 10 ? 0.42 : 0.24) : 0.22;

    const shimmerRows = [
      { dy: 4, w: 38, h: 2, p: 2900, lo: 0.45 },
      { dy: 10, w: 28, h: 2, p: 3700, lo: 0.35 },
      { dy: 17, w: 46, h: 2, p: 4300, lo: 0.30 },
      { dy: 25, w: 24, h: 1.5, p: 3300, lo: 0.25 },
      { dy: 34, w: 34, h: 1.5, p: 4900, lo: 0.20 },
    ];

    const clouds = [
      { y: Math.round(horizonY * 0.30), w: 58, h: 10, from: -20, to: 18, p: 29000 },
      { y: Math.round(horizonY * 0.56), w: 76, h: 9, from: W - 92, to: W - 52, p: 38000 },
      { y: Math.round(horizonY * 0.42), w: 44, h: 7, from: Math.round(W * 0.36), to: Math.round(W * 0.46), p: 33000 },
    ];

    const modeWord = this.mood === "live" ? "Live" : `Preview: ${this.mood}`;
    const tip = `Brisbane · ${hhmm(solar.nowMin)} · ${phaseLabel(alt)} (${Math.round(alt)}°)\n${moon.label} (${moon.illum}%) · ☀ ${hhmm(solar.sunrise)}–${hhmm(solar.sunset)}\n${modeWord} — click to cycle moods`;

    return div().id("root").relative().size_full().rounded(11).overflow_hidden().cursor_pointer()
      .tooltip(tip)
      .on_size_change((size, cx) => {
        if (Math.abs(size.width - this.width) > 3 || Math.abs(size.height - this.height) > 3) {
          this.width = size.width;
          this.height = size.height;
          cx.notify();
        }
      })
      .on_click((_e, cx) => {
        const idx = MOODS.indexOf(this.mood);
        this.setMood(MOODS[(idx + 1) % MOODS.length], cx);
      })
      // 1. Sky OKLab gradient
      .child(div().absolute().inset_0().child(paint(skyRect, skyBg)))
      // 2. Horizon atmospheric glow
      .child(div().absolute().left(0).top(horizonY - glowH + 2).w(W).h(glowH)
        .child(paint(glowRect, glowBg)))
      // 3. Stars (Southern Cross + Pointers + quiet background field)
      .when(pal.stars > 0.04, (el) =>
        el.child(div().absolute().inset_0().opacity(pal.stars)
          .children(STARS.map((s, i) =>
            div().id(`st-${i}`).absolute()
              .left(Math.round(s.x * W))
              .top(Math.round(s.y * horizonY))
              .w(s.r).h(s.r).rounded(s.r / 2)
              .bg(s.c || "#e8ecf6")
              .loop("opacity", { from: s.lo, to: s.hi, period: s.p })
          )))
      )
      // 4. Sun or Moon
      .child(this.renderBody(isSun, bx, by, pal, moon))
      // 5. Soft drifting clouds
      .children(clouds.map((c, i) =>
        div().id(`cl-${i}`).absolute().top(c.y).left(c.from).w(c.w).h(c.h)
          .rounded(c.h / 2).bg(pal.cloud)
          .loop("left", { from: c.from, to: c.to, period: c.p })
      ))
      // 6. Moreton Bay coastal ridge silhouette
      .child(div().absolute().left(0).top(horizonY - ridgeH + 2).w(W).h(ridgeH)
        .child(paint(ridgePath(W, ridgeH), pal.ridge)))
      // 7. Ocean base OKLab gradient
      .child(div().absolute().left(0).top(horizonY).w(W).h(waterH)
        .child(paint(waterRect, waterBg)))
      // 8. Three parallax vector ocean swells
      .child(div().id("wv-1").absolute().left(-44).top(horizonY + 1).w(waveSpan).h(waterH)
        .loop("left", { from: -44, to: 0, period: 23000 })
        .child(waveLayer(waveSpan, waterH, 3.2, 4, 0.2, pal.wave1, pal.crest)))
      .child(div().id("wv-2").absolute().left(0).top(horizonY + 12).w(waveSpan).h(Math.max(12, waterH - 12))
        .loop("left", { from: 0, to: -44, period: 16500 })
        .child(waveLayer(waveSpan, Math.max(12, waterH - 12), 3.8, 3, 1.8, pal.wave2, pal.crest)))
      .child(div().id("wv-3").absolute().left(-36).top(horizonY + 24).w(waveSpan).h(Math.max(12, waterH - 24))
        .loop("left", { from: -36, to: 0, period: 11500 })
        .child(waveLayer(waveSpan, Math.max(12, waterH - 24), 4.2, 3, 3.4, pal.wave3, pal.crest)))
      // 9. Shimmering sun/moon reflection floating on the water swells
      .children(shimmerRows.map((sr, i) =>
        div().id(`sh-${i}`).absolute()
          .left(Math.round(bx - sr.w / 2))
          .top(horizonY + sr.dy)
          .w(sr.w).h(sr.h).rounded(1)
          .bg(withAlpha(pal.shimmer, shimmerAlpha))
          .loop("opacity", { from: sr.lo, to: 1, period: sr.p })
      ))
      // 10. Whisper-quiet preview pill (hidden in live mode for pure calm)
      .when(this.mood !== "live", (el) =>
        el.child(h_flex().absolute().left(10).top(8).px(7).py(2).rounded(6)
          .bg("#1e1b2288")
          .child(div().text_size(9.5).text_color("#fcfcfacc").child(this.mood)))
      );
  }
}
