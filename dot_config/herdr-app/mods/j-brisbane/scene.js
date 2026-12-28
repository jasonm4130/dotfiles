// Turns a moment and a weather report into a scene for the painterly renderer.
import { brisbane, moon, sun } from "./astro.js";
import { clamp, waterY } from "./art.js";

export const CLEAR = {
  code: 0,
  cloud: 0.18,
  rain: 0,
  wind: 11,
  gust: 16,
  windDir: 90,
  temp: null,
  feelsLike: null,
  humidity: null,
  high: null,
  low: null,
  rainChance: null,
};

const COMPASS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];

/** 8-point compass bearing for wind direction in degrees. */
export function compass(deg) {
  if (typeof deg !== "number" || !Number.isFinite(deg)) return "";
  return COMPASS[Math.round((((deg % 360) + 360) % 360) / 45) % 8];
}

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

/**
 * An Open-Meteo payload `{ current, daily }` (or a legacy flat `current`
 * object) normalized into our weather shape.
 */
export function fromOpenMeteo(data) {
  const c = data?.current ?? data ?? {};
  const d = data?.daily ?? {};
  const num = (v, fallback) => (typeof v === "number" && Number.isFinite(v) ? v : fallback);
  const code = num(c.weather_code, 0);
  // `precipitation` is a sum over 15 minutes; the code says how it falls.
  const mm = num(c.precipitation, 0) * 4;
  const wet = code >= 51;
  const floor =
    code >= 95 ? 0.75
      : [65, 67, 82].includes(code) ? 0.8
        : [63, 81].includes(code) ? 0.5
          : code >= 61 ? 0.28
            : wet ? 0.14 : 0;
  return {
    code,
    cloud: clamp(num(c.cloud_cover, 20) / 100),
    rain: wet || mm > 0.4 ? clamp(Math.max(floor, mm / 14)) : 0,
    wind: num(c.wind_speed_10m, 10),
    gust: num(c.wind_gusts_10m, 15),
    windDir: num(c.wind_direction_10m, 90),
    temp: num(c.temperature_2m, null),
    feelsLike: num(c.apparent_temperature, null),
    humidity: num(c.relative_humidity_2m, null),
    high: num(d.temperature_2m_max?.[0], null),
    low: num(d.temperature_2m_min?.[0], null),
    rainChance: num(d.precipitation_probability_max?.[0], null),
  };
}

const bodyX = (W, ha) => Math.round(W * clamp(0.5 + ha / 225, 0.05, 0.95));
const bodyY = (H, alt) => {
  const wy = waterY(H);
  // Keep low sun/moon tucked behind the skyline, high sun gracefully above the towers.
  const frac = alt < 0 ? -alt * 1.4 : clamp(alt / 58) * (wy - 34);
  return Math.round(wy - 22 - frac);
};

/** Bin the things that repaint the still layers, so they change every few minutes. */
export function scene(ms, weather, W = 312, H = 168, force = {}) {
  const b = brisbane(ms);
  const so = sun(ms);
  const mo = moon(ms);
  const alt = force.alt ?? Math.round(so.alt * 2) / 2;
  const sunHa = force.sunHa ?? so.ha;
  const w = { ...CLEAR, ...weather, ...force.weather };
  const min = force.min ?? b.min;
  const nye = (b.month === 12 && b.day === 31 && min >= 1230 && min < 1240) || (b.month === 1 && b.day === 1 && min < 14);
  const storm = w.code >= 95;
  return {
    W,
    H,
    scale: force.scale ?? 1.5,
    alt,
    sunX: bodyX(W, sunHa),
    sunY: bodyY(H, alt),
    moon: force.moon ?? { phase: Math.round(mo.phase * 60) / 60, illum: Math.round(mo.illum * 20) / 20 },
    moonAlt: force.moonAlt ?? mo.alt,
    moonX: bodyX(W, force.moonHa ?? mo.ha),
    moonY: bodyY(H, force.moonAlt ?? mo.alt),
    min,
    month: force.month ?? b.month,
    code: w.code,
    cloud: Math.round(w.cloud * 10) / 10,
    rain: Math.round(w.rain * 10) / 10,
    storm,
    fog: w.code === 45 || w.code === 48 ? 0.9 : w.rain > 0.5 ? 0.28 : 0,
    wind: w.wind,
    gust: w.gust,
    windDir: w.windDir,
    temp: w.temp,
    feelsLike: w.feelsLike,
    humidity: w.humidity,
    high: w.high,
    low: w.low,
    rainChance: w.rainChance,
    fireworks: force.fireworks ?? nye,
  };
}

/** Only what the still layers depend on. */
export const stillKey = (s) =>
  [
    s.W,
    s.H,
    s.scale,
    s.alt < -18 ? -18 : s.alt,
    s.sunX,
    s.moonAlt > -2 ? `${s.moonX},${s.moonY},${s.moon.phase}` : "",
    Math.floor(s.min / 60),
    s.month,
    s.cloud,
    s.rain,
    s.storm,
    Math.round(s.wind / 12),
  ].join("|");

/** Click-through previews. Each is a real scene with realistic Brisbane weather. */
export const PREVIEWS = {
  dawn: {
    alt: -1.5,
    sunHa: -92,
    min: 294,
    weather: { code: 45, cloud: 0.32, rain: 0, wind: 5, gust: 9, windDir: 200, temp: 20, feelsLike: 21, humidity: 86, high: 29, low: 19, rainChance: 15 },
  },
  day: {
    alt: 50,
    sunHa: -38,
    min: 640,
    weather: { code: 1, cloud: 0.36, rain: 0, wind: 15, gust: 22, windDir: 70, temp: 29, feelsLike: 31, humidity: 58, high: 30, low: 20, rainChance: 10 },
  },
  storm: {
    alt: 22,
    sunHa: 58,
    min: 970,
    weather: { code: 95, cloud: 1, rain: 0.9, wind: 46, gust: 72, windDir: 230, temp: 23, feelsLike: 24, humidity: 88, high: 31, low: 21, rainChance: 90 },
  },
  sunset: {
    alt: 2.2,
    sunHa: 76,
    min: 1114,
    weather: { code: 1, cloud: 0.42, rain: 0, wind: 10, gust: 16, windDir: 55, temp: 26, feelsLike: 27, humidity: 64, high: 30, low: 20, rainChance: 15 },
  },
  night: {
    alt: -32,
    min: 1230,
    moonAlt: 42,
    moonHa: -62,
    moon: { phase: 0.36, illum: 0.8 },
    weather: { code: 0, cloud: 0.14, rain: 0, wind: 9, gust: 14, windDir: 90, temp: 22, feelsLike: 23, humidity: 72, high: 29, low: 20, rainChance: 5 },
  },
  fireworks: {
    alt: -28,
    min: 1235,
    moonAlt: -20,
    fireworks: true,
    weather: { code: 0, cloud: 0.1, rain: 0, wind: 7, gust: 11, windDir: 90, temp: 23, feelsLike: 24, humidity: 70, high: 30, low: 21, rainChance: 5 },
  },
};
