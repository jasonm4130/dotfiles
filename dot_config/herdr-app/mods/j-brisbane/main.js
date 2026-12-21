// Brisbane, live, in pixels. The city from across the river, under the real
// sun, moon and weather. Click to preview other moments; it drifts back to
// live by itself.
//
// How it draws: the sky and the city are painted in JS and saved as two small
// PNGs, again only when the light or the weather has changed (every couple of
// minutes by day). Everything that moves is a handful of vector rectangles on
// the same pixel grid, redrawn 8 times a second, 4 when the window is not in
// front, and never while it is hidden.

import { View, div, image, PathBuilder } from "gpui-kit";
import * as fs from "fs/promises";
import { appHome, checking, nextCommand, settings, theme, window as appWindow } from "herdr";
import { brisbane, moon, sunTimes } from "./astro.js";
import { css, drawCity, drawSky, lighting } from "./art.js";
import { Life } from "./life.js";
import { png } from "./png.js";
import { CLEAR, PREVIEWS, describe, fromOpenMeteo, scene, stillKey } from "./scene.js";

const PX = 1.5; // one art pixel, in logical pixels: three on a Retina screen
const TICK = 125;
const PREVIEW_MS = 60000;
const WEATHER_MS = 600000;
const STALE_MS = 3 * 3600000;
const DIR = "data/j-brisbane";
const STORE = "j-brisbane.weather";
const FEED =
  "https://api.open-meteo.com/v1/forecast?latitude=-27.47&longitude=153.03" +
  "&current=temperature_2m,precipitation,weather_code,cloud_cover,wind_speed_10m,wind_direction_10m,wind_gusts_10m";
const MODES = ["live", ...Object.keys(PREVIEWS)];

const hhmm = (m) => `${String(Math.floor(m / 60) % 24).padStart(2, "0")}:${String(Math.floor(m % 60)).padStart(2, "0")}`;

export default class Brisbane extends View {
  init(_props, cx) {
    this.w = 208;
    this.h = 112;
    this.mode = "live";
    this.until = 0;
    this.weather = null;
    this.seen = 0; // when that weather was read
    this.tried = 0;
    this.still = null; // { key, sky, city, windows, life }
    this.old = null; // the last pair, kept beneath until the new one is decoded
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
      this.repaint(cx); // the first picture, even if the window is hidden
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
    if (now - this.seen > WEATHER_MS && now - this.tried > WEATHER_MS / 5) this.refresh(cx);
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
        this.weather = fromOpenMeteo(data.current);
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
      if (/^[a-z0-9]+-\d+-(sky|city)\.png$/.test(f)) await fs.unlink(`${dir}/${f}`).catch(() => {});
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
        // Each await hands the thread back, so no single stall is long.
        const n = `${DIR}/${this.id}-${Date.now()}`;
        const sky = drawSky(s);
        await fs.writeFile(`${appHome()}/${n}-sky.png`, png(sky.px, s.W, s.H, 3));
        const { cv, windows } = drawCity(s, sky);
        await fs.writeFile(`${appHome()}/${n}-city.png`, png(cv.px, s.W, s.H, 3));
        const gone = this.old;
        this.old = this.still;
        this.still = { key, sky: `${n}-sky.png`, city: `${n}-city.png`, W: s.W, H: s.H, windows, cv, life: null, lifeKey: "" };
        cx.notify();
        if (gone) for (const f of [gone.sky, gone.city]) await fs.unlink(`${appHome()}/${f}`).catch(() => {});
      } catch (e) {
        console.error(`j-brisbane: ${e}`);
      } finally {
        this.busy = false;
      }
    });
  }

  layer(rects) {
    const box = div().absolute().inset_0();
    for (const [c, r] of rects) {
      const p = PathBuilder.fill();
      for (let i = 0; i < r.length; i += 4) {
        const x = r[i] * PX;
        const y = r[i + 1] * PX;
        const X = x + r[i + 2] * PX;
        const Y = y + r[i + 3] * PX;
        p.move_to(x, y).line_to(X, y).line_to(X, Y).line_to(x, Y).close();
      }
      box.child(div().absolute().inset_0().child(globalThis.window.paint_path(p.build(), c)));
    }
    return box;
  }

  picture(still, which) {
    return image(still[which]).absolute().left(0).top(0).w(still.W * PX).h(still.H * PX);
  }

  tip() {
    const now = Date.now();
    const key = `${Math.floor(now / 60000)}|${this.mode}|${this.seen}`;
    if (this.tipKey === key) return this.tipText;
    this.tipKey = key;
    const m = moon(now);
    const { rise, set } = sunTimes(now);
    const w = this.weather;
    const fresh = w && now - this.seen < STALE_MS;
    const report = fresh ? `${w.temp === null ? "" : `${Math.round(w.temp)}° · `}${describe(w)} · wind ${Math.round(w.wind)} km/h` : "Weather unavailable";
    const mode = this.mode === "live" ? "Live. Click to preview" : `Preview: ${this.mode}. Click for the next`;
    this.tipText = `Brisbane ${hhmm(brisbane(now).min)} · ${report}\nSun ${hhmm(rise)} to ${hhmm(set)} · ${m.name} ${Math.round(m.illum * 100)}%\n${mode}`;
    return this.tipText;
  }

  render() {
    const s = this.now();
    const root = div().id("root").relative().size_full().overflow_hidden().cursor_pointer()
      .bg(css(lighting(s).stops[2]))
      .tooltip(this.tip())
      .on_size_change((size, cx) => {
        const zoom = settings().zoom || 1;
        const w = Math.max(80, Math.min(480, Math.ceil(size.width / zoom / PX - 0.01)));
        const h = Math.max(60, Math.min(160, Math.ceil(size.height / zoom / PX - 0.01)));
        if (w === this.w && h === this.h) return;
        this.w = w;
        this.h = h;
        cx.notify();
      })
      .on_click((_e, cx) => this.go(MODES[(MODES.indexOf(this.mode) + 1) % MODES.length], cx));
    const still = this.still;
    if (!still) return root;

    // The moving layer matches the picture on screen, not one still to come.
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
    const corner = theme().chrome ?? "#221f22";
    return root
      .when(old !== null, (el) => el.child(this.picture(old, "sky")))
      .child(this.picture(still, "sky"))
      .when(Boolean(moving), (el) => el.child(this.layer(moving.back)))
      .when(old !== null, (el) => el.child(this.picture(old, "city")))
      .child(this.picture(still, "city"))
      .when(Boolean(moving), (el) => el.child(this.layer(moving.front)))
      .child(this.corners(corner));
  }

  /** The card's rounded corners, in pixels like everything else. */
  corners(c) {
    const { w, h } = this;
    const r = [];
    [5, 3, 2, 1, 1].forEach((n, i) => {
      r.push(0, i, n, 1, w - n, i, n, 1, 0, h - 1 - i, n, 1, w - n, h - 1 - i, n, 1);
    });
    return this.layer([[c, r]]);
  }
}
