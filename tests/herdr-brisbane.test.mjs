import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const mod = (f) => import(new URL(`../dot_config/herdr-app/mods/j-brisbane/${f}.js`, import.meta.url));
const { sunTimes, moon } = await mod("astro");
const { drawBank, drawCity, drawSky } = await mod("art");
const { Life } = await mod("life");
const { png } = await mod("png");
const { CLEAR, PREVIEWS, compass, fromOpenMeteo, scene } = await mod("scene");

const NOON = Date.parse("2026-12-22T02:00:00Z");
const near = (a, b, d) => assert.ok(Math.abs(a - b) <= d, `${a} is not within ${d} of ${b}`);

test("sun and moon match the published Brisbane tables", () => {
  const { rise, set } = sunTimes(NOON); // 04:49:48 and 18:42:42
  near(rise, 290, 2);
  near(set, 1123, 2);
  near(moon(Date.parse("2026-12-24T01:28:00Z")).phase, 0.5, 0.01); // full moon
  near(moon(Date.parse("2026-12-17T05:42:00Z")).phase, 0.25, 0.01); // first quarter
});

test("weather parsing handles full payloads, legacy current blocks, and broken values", () => {
  const full = fromOpenMeteo({
    current: {
      temperature_2m: 28.4,
      apparent_temperature: 30.2,
      relative_humidity_2m: 62,
      weather_code: 80,
      cloud_cover: 65,
      precipitation: 0.5,
      wind_speed_10m: 14,
      wind_gusts_10m: 24,
      wind_direction_10m: 45,
    },
    daily: {
      temperature_2m_max: [30.1],
      temperature_2m_min: [20.4],
      precipitation_probability_max: [55],
    },
  });
  assert.equal(full.temp, 28.4);
  assert.equal(full.feelsLike, 30.2);
  assert.equal(full.humidity, 62);
  assert.equal(full.high, 30.1);
  assert.equal(full.low, 20.4);
  assert.equal(full.rainChance, 55);
  assert.equal(compass(full.windDir), "NE");
  assert.equal(compass(0), "N");
  assert.equal(compass(225), "SW");
  assert.equal(compass(null), "");

  const legacy = fromOpenMeteo({ weather_code: 95 });
  assert.ok(legacy.rain > 0.5);
  assert.equal(legacy.high, null);

  const broken = fromOpenMeteo({ weather_code: null, wind_speed_10m: "x" });
  for (const k of ["code", "cloud", "rain", "wind", "windDir"]) assert.ok(Number.isFinite(broken[k]), k);
});

test("every painterly scene renders cleanly across sizes, months, and previews", () => {
  const sizes = [[312, 168], [272, 110], [420, 180]];
  let month = 0;
  for (const [W, H] of sizes) {
    for (const force of [undefined, ...Object.values(PREVIEWS)]) {
      const s = scene(NOON, CLEAR, W, H, { ...force, scale: 1, month: (month++ % 12) + 1 });
      const sky = drawSky(s);
      const { cv, windows } = drawCity(s, sky);
      const bank = drawBank(s);
      assert.equal(sky.px.length, W * H);
      assert.equal(cv.px.length, W * H);
      assert.equal(bank.px.length, W * H);
      for (let i = 0; i < W * H; i++) {
        assert.ok((sky.px[i] >>> 24) > 0 || (cv.px[i] >>> 24) > 0, `transparent hole at ${i % W},${Math.floor(i / W)}`);
      }
      const life = new Life(s, cv);
      for (const t of [0, 21.3, 5000.7]) {
        const passes = life.draw(t, windows);
        for (const pass of [passes.sky, passes.river, passes.atmos]) {
          for (const [c, ops] of pass.fills) {
            assert.match(c, /^#[0-9a-f]{6}([0-9a-f]{2})?$/);
            for (const op of ops) {
              for (const v of Object.values(op)) {
                if (typeof v === "number") assert.ok(Number.isFinite(v), `NaN/Inf in fill op: ${JSON.stringify(op)}`);
              }
            }
          }
          for (const [wk, byCol] of pass.strokes) {
            assert.ok(Number(wk) > 0);
            for (const [c, ops] of byCol) {
              assert.match(c, /^#[0-9a-f]{6}([0-9a-f]{2})?$/);
              for (const op of ops) {
                for (const v of Object.values(op)) {
                  if (typeof v === "number") assert.ok(Number.isFinite(v), `NaN/Inf in stroke op: ${JSON.stringify(op)}`);
                }
              }
            }
          }
        }
      }
    }
  }
  const encoded = png(drawSky(scene(NOON, CLEAR, 64, 32, { scale: 1 })).px, 64, 32, 1);
  assert.deepEqual(Array.from(encoded.slice(0, 8)), [137, 80, 78, 71, 13, 10, 26, 10]);
});

const hasSwiftc = (() => {
  if (process.platform !== "darwin") return false;
  try {
    execFileSync("swiftc", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

test("native Swift renderer builds and writes 2x Retina PNGs with valid window JSON", { skip: !hasSwiftc }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "brisbane-swift-test-"));
  try {
    const src = fileURLToPath(new URL("../dot_local/share/herdr-brisbane/render.swift", import.meta.url));
    const bin = path.join(dir, "herdr-brisbane-render");
    execFileSync("swiftc", ["-O", src, "-o", bin], { stdio: "pipe" });
    for (const name of ["day", "night"]) {
      const s = scene(NOON, CLEAR, 312, 168, { ...PREVIEWS[name], scale: 2 });
      const prefix = path.join(dir, name);
      const out = execFileSync(
        bin,
        [
          "--w", String(s.W), "--h", String(s.H), "--scale", "2",
          "--alt", String(s.alt), "--sun-x", String(s.sunX), "--sun-y", String(s.sunY),
          "--moon-alt", String(s.moonAlt), "--moon-x", String(s.moonX), "--moon-y", String(s.moonY),
          "--moon-phase", String(s.moon.phase), "--moon-illum", String(s.moon.illum),
          "--min", String(s.min), "--month", String(s.month),
          "--cloud", String(s.cloud), "--rain", String(s.rain),
          "--storm", s.storm ? "1" : "0", "--fog", String(s.fog),
          "--wind", String(s.wind), "--out-prefix", prefix,
        ],
        { encoding: "utf8" },
      );
      const parsed = JSON.parse(out);
      assert.ok(Array.isArray(parsed.windows), `${name}: windows must be an array`);
      for (const layer of ["sky", "city", "bank"]) {
        const file = `${prefix}-${layer}.png`;
        const buf = fs.readFileSync(file);
        assert.deepEqual(Array.from(buf.slice(0, 8)), [137, 80, 78, 71, 13, 10, 26, 10], `${name}-${layer} PNG signature`);
        assert.equal(buf.readUInt32BE(16), 624, `${name}-${layer} width`);
        assert.equal(buf.readUInt32BE(20), 336, `${name}-${layer} height`);
      }
      if (name === "night") assert.ok(parsed.windows.length > 0, "night scene should emit twinkling windows");
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
