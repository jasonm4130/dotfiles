// Brisbane, live, in painterly Retina layers. The city from Kangaroo Point
// under the real sun, moon and weather, with a quiet integrated weather readout.
// Click to preview other moments; it drifts back to live by itself.

import { View, div, image, PathBuilder, Background } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import * as fs from "fs/promises";
import { appHome, checking, exec, home, nextCommand, settings, theme, window as appWindow } from "herdr";
import { brisbane, moon, sunTimes } from "./astro.js";
import { css, drawBank, drawCity, drawSky, lighting } from "./art.js";
import { Life } from "./life.js";
import { png } from "./png.js";
import { CLEAR, PREVIEWS, compass, describe, fromOpenMeteo, scene, stillKey } from "./scene.js";

const TICK = 125;
const PREVIEW_MS = 60000;
const WEATHER_MS = 600000;
const STALE_MS = 3 * 3600000;
const DIR = "data/j-brisbane";
const STORE = "j-brisbane.weather";
const FEED =
  "https://api.open-meteo.com/v1/forecast?latitude=-27.47&longitude=153.03" +
  "&current=temperature_2m,apparent_temperature,relative_humidity_2m,precipitation,weather_code,cloud_cover,wind_speed_10m,wind_direction_10m,wind_gusts_10m" +
  "&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max" +
  "&timezone=Australia%2FBrisbane&forecast_days=1";
const MODES = ["live", ...Object.keys(PREVIEWS)];
const KAPPA = 0.55228475; // cubic Bezier circle approximation

const hhmm = (m) => `${String(Math.floor(m / 60) % 24).padStart(2, "0")}:${String(Math.floor(m % 60)).padStart(2, "0")}`;

function addEllipse(p, cx, cy, rx, ry) {
  const kx = rx * KAPPA;
  const ky = ry * KAPPA;
  p.move_to(cx, cy - ry)
    .cubic_bezier_to(cx + rx, cy, cx + kx, cy - ry, cx + rx, cy - ky)
    .cubic_bezier_to(cx, cy + ry, cx + rx, cy + ky, cx + kx, cy + ry)
    .cubic_bezier_to(cx - rx, cy, cx - kx, cy + ry, cx - rx, cy + ky)
    .cubic_bezier_to(cx, cy - ry, cx - rx, cy - ky, cx - kx, cy - ry)
    .close();
}

function buildOps(p, ops, closed) {
  for (const op of ops) {
    if (op.t === "r") {
      const X = op.x + op.w;
      const Y = op.y + op.h;
      p.move_to(op.x, op.y).line_to(X, op.y).line_to(X, Y).line_to(op.x, Y).close();
    } else if (op.t === "e") {
      addEllipse(p, op.cx, op.cy, op.rx, op.ry);
    } else if (op.t === "p" || op.t === "pl") {
      const pts = op.pts;
      p.move_to(pts[0][0], pts[0][1]);
      for (let i = 1; i < pts.length; i++) p.line_to(pts[i][0], pts[i][1]);
      if (closed && op.t === "p") p.close();
    } else if (op.t === "l") {
      p.move_to(op.x0, op.y0).line_to(op.x1, op.y1);
    }
  }
}

export default class Brisbane extends View {
  init(_props, cx) {
    this.w = 312;
    this.h = 168;
    this.mode = "live";
    this.until = 0;
    this.weather = null;
    this.seen = 0;
    this.tried = 0;
    this.still = null;
    this.old = null;
    this.err = null;
    this.renderer = "native";
    this.busy = false;
    this.beat = 0;
    this.start = Date.now();
    this.id = Math.random().toString(36).slice(2, 8);
    try {
      const kept = JSON.parse(localStorage.getItem(STORE) ?? "null");
      if (kept && Date.now() - kept.at < STALE_MS) {
        this.weather = kept.weather;
        this.seen = kept.at;
      }
    } catch { /* a fresh report is on its way */ }
    if (checking()) return;

    cx.spawn(async (cx) => {
      await this.sweep().catch((e) => console.warn(`j-brisbane: old pictures kept: ${e}`));
      this.refresh(cx);
      this.repaint(cx);
    });
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if (c === "next") this.go(MODES[(MODES.indexOf(this.mode) + 1) % MODES.length], cx);
        else if (MODES.includes(c)) this.go(c, cx);
      }
    });
    cx.timer.every(TICK, (cx) => this.tick(cx));
  }

  tick(cx) {
    const win = appWindow();
    if (win?.visible === false) return;
    this.beat++;
    if (win?.active === false && this.beat & 1) return;
    const now = Date.now();
    if (this.mode !== "live" && now > this.until) this.mode = "live";
    const missingDaily = this.weather && this.weather.high === null;
    const stale = now - this.seen > WEATHER_MS || missingDaily;
    if (stale && now - this.tried > WEATHER_MS / 5) this.refresh(cx);
    if (!this.busy && this.beat % 4 === 0) this.repaint(cx);
    cx.notify();
  }

  go(mode, cx) {
    this.mode = mode;
    this.until = Date.now() + PREVIEW_MS;
    this.repaint(cx);
    cx.notify();
  }

  now() {
    const fresh = this.weather && Date.now() - this.seen < STALE_MS;
    return scene(Date.now(), fresh ? this.weather : CLEAR, this.w, this.h, PREVIEWS[this.mode]);
  }

  refresh(cx) {
    this.tried = Date.now();
    cx.spawn(async (cx) => {
      try {
        const res = await fetch(FEED);
        const data = await res.json();
        if (!data?.current) return;
        this.weather = fromOpenMeteo(data);
        this.seen = Date.now();
        localStorage.setItem(STORE, JSON.stringify({ at: this.seen, weather: this.weather }));
        cx.notify();
      } catch (e) {
        console.warn(`j-brisbane: no weather: ${e}`);
      }
    });
  }

  /** Clears pictures left by an earlier run. Only this mod writes to DIR. */
  async sweep() {
    const dir = `${appHome()}/${DIR}`;
    await fs.mkdir(dir, { recursive: true });
    for (const f of await fs.readdir(dir)) {
      if (/^[a-z0-9]+-\d+-(sky|city|bank)\.png$/.test(f)) await fs.unlink(`${dir}/${f}`).catch(() => {});
    }
  }

  repaint(cx) {
    if (this.busy) return;
    const s = this.now();
    const key = stillKey(s);
    if (key === this.still?.key) return;
    this.busy = true;
    cx.spawn(async (cx) => {
      try {
        const n = `${DIR}/${this.id}-${Date.now()}`;
        const outPrefix = `${appHome()}/${n}`;
        let windows = [];
        let cv = null;
        let usedNative = false;
        const bin = `${home()}/.local/bin/herdr-brisbane-render`;
        try {
          const args = [
            "--w", String(s.W),
            "--h", String(s.H),
            "--scale", "2",
            "--alt", String(s.alt),
            "--sun-x", String(s.sunX),
            "--sun-y", String(s.sunY),
            "--moon-alt", String(s.moonAlt),
            "--moon-x", String(s.moonX),
            "--moon-y", String(s.moonY),
            "--moon-phase", String(s.moon.phase),
            "--moon-illum", String(s.moon.illum),
            "--min", String(s.min),
            "--month", String(s.month),
            "--cloud", String(s.cloud),
            "--rain", String(s.rain),
            "--storm", s.storm ? "1" : "0",
            "--fog", String(s.fog),
            "--wind", String(s.wind),
            "--out-prefix", outPrefix,
          ];
          const res = await exec(bin, args, { timeout: 6000 });
          if (res && res.code === 0) {
            try {
              const parsed = JSON.parse(res.stdout || "{}");
              if (Array.isArray(parsed.windows)) windows = parsed.windows;
            } catch { /* keep empty windows if stdout metadata failed to parse */ }
            usedNative = true;
          } else {
            console.warn(`j-brisbane: native renderer exited ${res?.code}: ${res?.stderr || ""}`);
          }
        } catch (e) {
          console.warn(`j-brisbane: native renderer unavailable, using JS fallback: ${e}`);
        }

        if (usedNative) {
          this.renderer = "native";
        } else {
          this.renderer = "js";
          const sky = drawSky(s);
          await fs.writeFile(`${outPrefix}-sky.png`, png(sky.px, sky.W, sky.H, 1));
          const city = drawCity(s, sky);
          cv = city.cv;
          windows = city.windows;
          await fs.writeFile(`${outPrefix}-city.png`, png(cv.px, cv.W, cv.H, 1));
          const bank = drawBank(s);
          await fs.writeFile(`${outPrefix}-bank.png`, png(bank.px, bank.W, bank.H, 1));
        }

        const gone = this.old;
        this.old = this.still;
        this.err = null;
        this.still = {
          key,
          sky: `${n}-sky.png`,
          city: `${n}-city.png`,
          bank: `${n}-bank.png`,
          W: s.W,
          H: s.H,
          windows,
          cv,
          life: null,
          lifeKey: "",
        };
        cx.notify();
        if (gone) for (const f of [gone.sky, gone.city, gone.bank]) await fs.unlink(`${appHome()}/${f}`).catch(() => {});
      } catch (e) {
        this.err = String(e);
        console.error(`j-brisbane: ${e}`);
      } finally {
        this.busy = false;
      }
    });
  }

  paintLayer(pass) {
    const win = globalThis.window;
    const box = div().absolute().inset_0();
    if (!pass || !win || typeof win.paint_path !== "function") return box;
    for (const [c, ops] of pass.fills) {
      if (!ops.length) continue;
      const p = PathBuilder.fill();
      buildOps(p, ops, true);
      box.child(div().absolute().inset_0().child(win.paint_path(p.build(), c)));
    }
    for (const [wk, byCol] of pass.strokes) {
      const width = Number(wk);
      for (const [c, ops] of byCol) {
        if (!ops.length) continue;
        const p = PathBuilder.stroke(width);
        buildOps(p, ops, false);
        box.child(div().absolute().inset_0().child(win.paint_path(p.build(), c)));
      }
    }
    return box;
  }

  picture(still, which) {
    return image(still[which]).absolute().left(0).top(0).w(still.W).h(still.H);
  }

  renderHud(s) {
    const L = lighting(s);
    const mono = settings().font_family ?? "JetBrains Mono";
    const scrimTop = L.day > 0.45 ? "#08122266" : L.day > 0.15 ? "#0d0f2056" : "#05071042";
    const scrimRect = PathBuilder.fill()
      .move_to(0, 0).line_to(s.W, 0).line_to(s.W, 48).line_to(0, 48).close().build();
    const scrimBg = Background.linear_gradient(180, scrimTop, "#00000000").color_space("oklab");

    const hasTemp = typeof s.temp === "number" && Number.isFinite(s.temp);
    const tempStr = hasTemp ? `${Math.round(s.temp)}°` : "—";
    const condStr = hasTemp ? describe(s) : "Brisbane";

    const parts = [];
    if (typeof s.high === "number" && typeof s.low === "number") {
      parts.push(`H ${Math.round(s.high)}° L ${Math.round(s.low)}°`);
    }
    const wet = s.rain > 0.05 || (typeof s.rainChance === "number" && s.rainChance >= 20);
    if (wet && typeof s.rainChance === "number") {
      parts.push(`${Math.round(s.rainChance)}% rain`);
    } else if (typeof s.wind === "number") {
      const dir = compass(s.windDir);
      parts.push(`${Math.round(s.wind)} km/h${dir ? ` ${dir}` : ""}`);
    }
    const meta = parts.join(" · ");
    const win = globalThis.window;

    return div().absolute().left(0).top(0).w(s.W).h(50)
      .when(Boolean(win && typeof win.paint_path === "function"), (el) =>
        el.child(div().absolute().left(0).top(0).w(s.W).h(48).child(win.paint_path(scrimRect, scrimBg)))
      )
      .child(
        h_flex().relative().w_full().px(12).pt(7).justify_between().items_center()
          .child(
            h_flex().gap(8).items_center()
              .child(div().text_size(24).font_medium().text_color("#fcfcfa").child(tempStr))
              .child(
                v_flex().gap(1)
                  .child(div().text_size(11).font_medium().text_color("#fcfcfaeb").child(condStr))
                  .when(meta.length > 0, (el) =>
                    el.child(div().font_family(mono).text_size(9.5).text_color("#fcfcfac2").child(meta))
                  )
              )
          )
          .child(
            this.mode === "live"
              ? v_flex().items_end().gap(1)
                  .child(div().text_size(9.5).text_color("#fcfcfab0").child("Brisbane"))
                  .child(div().font_family(mono).text_size(9.5).text_color("#fcfcfa99").child(hhmm(brisbane(Date.now()).min)))
              : h_flex().px(6).py(2).rounded(6).bg("#14121a94")
                  .child(div().text_size(9.5).font_medium().text_color("#fcfcfad8").child(this.mode))
          )
      );
  }

  tip() {
    const now = Date.now();
    const key = `${Math.floor(now / 60000)}|${this.mode}|${this.seen}`;
    if (this.tipKey === key) return this.tipText;
    this.tipKey = key;
    const s = this.now();
    const m = moon(now);
    const { rise, set } = sunTimes(now);
    const fresh = this.mode !== "live" || (this.weather && now - this.seen < STALE_MS);
    let report = "Weather unavailable";
    if (fresh) {
      const bits = [];
      if (typeof s.temp === "number") bits.push(`${Math.round(s.temp)}°`);
      if (typeof s.feelsLike === "number") bits.push(`feels ${Math.round(s.feelsLike)}°`);
      bits.push(describe(s));
      const detail = [];
      if (typeof s.high === "number" && typeof s.low === "number") detail.push(`H ${Math.round(s.high)}° / L ${Math.round(s.low)}°`);
      if (typeof s.humidity === "number") detail.push(`RH ${Math.round(s.humidity)}%`);
      if (typeof s.rainChance === "number") detail.push(`rain ${Math.round(s.rainChance)}%`);
      const dir = compass(s.windDir);
      const gust = typeof s.gust === "number" && s.gust > s.wind + 4 ? ` (gust ${Math.round(s.gust)})` : "";
      detail.push(`wind ${Math.round(s.wind)} km/h${dir ? ` ${dir}` : ""}${gust}`);
      report = `${bits.join(" · ")}\n${detail.join(" · ")}`;
    }
    const mode = this.mode === "live" ? "Live · click to preview" : `Preview: ${this.mode} · click for next`;
    const errLine = this.err ? `\nRender error: ${this.err}` : "";
    this.tipText = `Brisbane ${hhmm(brisbane(now).min)} · ${report}\nSun ${hhmm(rise)}–${hhmm(set)} · ${m.name} ${Math.round(m.illum * 100)}%\n${mode}${errLine}`;
    return this.tipText;
  }

  /** Smooth anti-aliased corner mask so images and paint_path layers clip cleanly to the card radius. */
  smoothCorners(w, h, r, color) {
    const win = globalThis.window;
    if (!win || typeof win.paint_path !== "function") return div();
    const k = r * KAPPA;
    const p = PathBuilder.fill();
    // Top-left
    p.move_to(0, 0).line_to(r, 0)
      .cubic_bezier_to(0, r, r - k, 0, 0, r - k)
      .close();
    // Top-right
    p.move_to(w, 0).line_to(w, r)
      .cubic_bezier_to(w - r, 0, w, r - k, w - r + k, 0)
      .close();
    // Bottom-right
    p.move_to(w, h).line_to(w - r, h)
      .cubic_bezier_to(w, h - r, w - r + k, h, w, h - r + k)
      .close();
    // Bottom-left
    p.move_to(0, h).line_to(0, h - r)
      .cubic_bezier_to(r, h, 0, h - r + k, r - k, h)
      .close();
    return div().absolute().inset_0().child(win.paint_path(p.build(), color));
  }

  render() {
    const s = this.now();
    const corner = theme().chrome ?? "#221f22";
    const root = div().id("root").relative().size_full().rounded(11).overflow_hidden().cursor_pointer()
      .bg(css(lighting(s).stops[2]))
      .tooltip(this.tip())
      .on_size_change((size, cx) => {
        const zoom = settings().zoom || 1;
        const w = Math.max(160, Math.min(480, Math.round(size.width / zoom)));
        const h = Math.max(96, Math.min(200, Math.round(size.height / zoom)));
        if (Math.abs(w - this.w) < 2 && Math.abs(h - this.h) < 2) return;
        this.w = w;
        this.h = h;
        cx.notify();
      })
      .on_click((_e, cx) => this.go(MODES[(MODES.indexOf(this.mode) + 1) % MODES.length], cx));
    const still = this.still;
    if (!still) return root.child(this.renderHud(s)).child(this.smoothCorners(s.W, s.H, 11, corner));

    if (still.W === s.W && still.H === s.H && (still.key === stillKey(s) || !still.life)) {
      const k = `${s.wind}|${s.windDir}|${s.fireworks}|${s.fog}`;
      if (!still.life || still.lifeKey !== k) {
        still.life = new Life(s, still.cv);
        still.lifeKey = k;
      }
    }
    const t = (Date.now() - this.start) / 1000 + 20;
    const moving = still.life?.draw(t, still.windows);
    const old = this.old;
    return root
      .when(old !== null, (el) => el.child(this.picture(old, "sky")))
      .child(this.picture(still, "sky"))
      .when(Boolean(moving), (el) => el.child(this.paintLayer(moving.sky)))
      .when(old !== null, (el) => el.child(this.picture(old, "city")))
      .child(this.picture(still, "city"))
      .when(Boolean(moving), (el) => el.child(this.paintLayer(moving.river)))
      .when(old !== null, (el) => el.child(this.picture(old, "bank")))
      .child(this.picture(still, "bank"))
      .when(Boolean(moving), (el) => el.child(this.paintLayer(moving.atmos)))
      .child(this.renderHud(s))
      .child(this.smoothCorners(s.W, s.H, 11, corner));
  }
}
