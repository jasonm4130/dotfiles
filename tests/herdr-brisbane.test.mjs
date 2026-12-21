import assert from "node:assert/strict";
import { test } from "node:test";

const mod = (f) => import(new URL(`../dot_config/herdr-app/mods/j-brisbane/${f}.js`, import.meta.url));
const { sunTimes, moon } = await mod("astro");
const { drawCity, drawSky } = await mod("art");
const { Life } = await mod("life");
const { CLEAR, PREVIEWS, fromOpenMeteo, scene } = await mod("scene");

const NOON = Date.parse("2026-12-22T02:00:00Z");
const near = (a, b, d) => assert.ok(Math.abs(a - b) <= d, `${a} is not within ${d} of ${b}`);

test("sun and moon match the published Brisbane tables", () => {
  const { rise, set } = sunTimes(NOON); // 04:49:48 and 18:42:42
  near(rise, 290, 2);
  near(set, 1123, 2);
  near(moon(Date.parse("2026-12-24T01:28:00Z")).phase, 0.5, 0.01); // full moon
  near(moon(Date.parse("2026-12-17T05:42:00Z")).phase, 0.25, 0.01); // first quarter
});

test("a broken or partial weather report still gives a usable scene", () => {
  const w = fromOpenMeteo({ weather_code: null, wind_speed_10m: "x" });
  for (const k of ["code", "cloud", "rain", "wind", "windDir"]) assert.ok(Number.isFinite(w[k]), k);
  assert.ok(fromOpenMeteo({ weather_code: 95 }).rain > 0.5);
});

test("every scene paints whole, in bounds, in every size and month", () => {
  const sizes = [[208, 112], [181, 64], [288, 120]];
  let month = 0;
  for (const [W, H] of sizes) {
    for (const force of [undefined, ...Object.values(PREVIEWS)]) {
      const s = scene(NOON, CLEAR, W, H, { ...force, month: (month++ % 12) + 1 });
      const sky = drawSky(s);
      const { cv, windows } = drawCity(s, sky);
      for (let i = 0; i < W * H; i++) assert.ok(sky.px[i] || cv.px[i], `hole at ${i % W},${Math.floor(i / W)}`);
      const life = new Life(s, cv);
      for (const t of [0, 21.3, 5000.7, 8e5]) {
        const { back, front } = life.draw(t, windows);
        for (const [c, r] of [...back, ...front]) {
          assert.match(c, /^#[0-9a-f]{6}([0-9a-f]{2})?$/);
          for (let i = 0; i < r.length; i += 4) {
            const [x, y, w, h] = r.slice(i, i + 4);
            assert.ok([x, y, w, h].every(Number.isInteger) && x >= 0 && y >= 0 && w > 0 && h > 0 && x + w <= W && y + h <= H, `${c} ${[x, y, w, h]}`);
          }
        }
      }
    }
  }
});
