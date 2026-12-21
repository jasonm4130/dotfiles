// Turns a moment and a weather report into a scene for the painters.
import { brisbane, moon, sun } from "./astro.js";
import { clamp, waterY } from "./art.js";

export const CLEAR = { code: 0, cloud: 0.18, rain: 0, wind: 11, gust: 16, windDir: 90, temp: null };

/** WMO weather codes, in the words a local would use. */
export function describe(w) {
  const c = w.code;
  if (c >= 95) return c > 95 ? "Hail storm" : "Thunderstorm";
  if (c >= 80) return c === 82 ? "Heavy showers" : "Showers";
  if (c >= 61) return c >= 65 ? "Heavy rain" : "Rain";
  if (c >= 51) return "Drizzle";
  if (c === 45 || c === 48) return "Fog";
  if (w.cloud > 0.85) return "Overcast";
  if (w.cloud > 0.45) return "Partly cloudy";
  return w.cloud > 0.2 ? "Mostly clear" : "Clear";
}

/** An Open-Meteo `current` block as our weather. */
export function fromOpenMeteo(c) {
  const num = (v, d) => (typeof v === "number" && Number.isFinite(v) ? v : d);
  const code = num(c.weather_code, 0);
  // `precipitation` is a sum over 15 minutes; the code says how it falls.
  const mm = num(c.precipitation, 0) * 4;
  const wet = code >= 51;
  const floor = code >= 95 ? 0.75 : [65, 67, 82].includes(code) ? 0.8 : [63, 81].includes(code) ? 0.5 : code >= 61 ? 0.28 : wet ? 0.14 : 0;
  return {
    code,
    cloud: clamp(num(c.cloud_cover, 20) / 100),
    rain: wet || mm > 0.4 ? clamp(Math.max(floor, mm / 14)) : 0,
    wind: num(c.wind_speed_10m, 10),
    gust: num(c.wind_gusts_10m, 15),
    windDir: num(c.wind_direction_10m, 90),
    temp: num(c.temperature_2m, null),
  };
}

const bodyX = (W, ha) => Math.round(W * clamp(0.5 + ha / 230, 0.03, 0.97));
const bodyY = (H, alt) => {
  const wy = waterY(H);
  return Math.round(wy - 15 - (alt < 0 ? alt * 2.6 : clamp(alt / 62) * (wy - 26)));
};

/** Bin the things that repaint the still layers, so they change every few minutes. */
export function scene(ms, weather, W, H, force = {}) {
  const b = brisbane(ms);
  const so = sun(ms);
  const mo = moon(ms);
  const alt = force.alt ?? Math.round(so.alt * 2) / 2;
  const sunHa = force.sunHa ?? so.ha;
  const w = { ...weather, ...force.weather };
  const min = force.min ?? b.min;
  const nye = (b.month === 12 && b.day === 31 && min >= 1230 && min < 1240) || (b.month === 1 && b.day === 1 && min < 14);
  const storm = w.code >= 95;
  return {
    W,
    H,
    alt,
    sunX: bodyX(W, sunHa),
    sunY: bodyY(H, alt),
    moon: force.moon ?? { phase: Math.round(mo.phase * 60) / 60, illum: Math.round(mo.illum * 20) / 20 },
    moonAlt: force.moonAlt ?? mo.alt,
    moonX: bodyX(W, force.moonHa ?? mo.ha),
    moonY: bodyY(H, force.moonAlt ?? mo.alt),
    min,
    month: force.month ?? b.month,
    cloud: Math.round(w.cloud * 10) / 10,
    rain: Math.round(w.rain * 10) / 10,
    storm,
    fog: w.code === 45 || w.code === 48 ? 0.9 : w.rain > 0.5 ? 0.25 : 0,
    wind: w.wind,
    windDir: w.windDir,
    fireworks: force.fireworks ?? nye,
  };
}

/** Only what the still layers depend on. */
export const stillKey = (s) =>
  [s.W, s.H, s.alt < -18 ? -18 : s.alt, s.sunX, s.moonAlt > -2 ? `${s.moonX},${s.moonY},${s.moon.phase}` : "", Math.floor(s.min / 60), s.month, s.cloud, s.rain, s.storm].join("|");

/** Click-through previews. Each is a real scene with a few things pinned. */
export const PREVIEWS = {
  dawn: { alt: -2, sunHa: -92, min: 290, weather: { code: 45, cloud: 0.3, rain: 0, wind: 4, windDir: 200 } },
  day: { alt: 52, sunHa: -34, min: 640, weather: { code: 1, cloud: 0.35, rain: 0, wind: 14, windDir: 80 } },
  storm: { alt: 24, sunHa: 60, min: 960, weather: { code: 95, cloud: 1, rain: 0.9, wind: 48, windDir: 230 } },
  sunset: { alt: 2.5, sunHa: 78, min: 1112, weather: { code: 1, cloud: 0.4, rain: 0, wind: 9, windDir: 60 } },
  night: { alt: -34, min: 1215, moonAlt: 40, moonHa: -62, moon: { phase: 0.36, illum: 0.8 }, weather: { code: 0, cloud: 0.12, rain: 0, wind: 8, windDir: 90 } },
  fireworks: { alt: -30, min: 1235, moonAlt: -20, fireworks: true, weather: { code: 0, cloud: 0.1, rain: 0, wind: 6, windDir: 90 } },
};
