// Where the sun and moon are over Brisbane. Everything works from UTC plus a
// fixed +10h (Queensland has no daylight saving), so it stays right while the
// Mac is set to another time zone.

const LAT = (-27.4698 * Math.PI) / 180;
const LON = 153.0251;
const RAD = Math.PI / 180;
const SYNODIC = 29.53058867;
const NEW_MOON = Date.parse("2000-01-06T18:14:00Z");
const J2000 = Date.parse("2000-01-01T12:00:00Z");

/** Brisbane wall-clock parts for an instant (ms). */
export function brisbane(ms) {
  const d = new Date(ms + 36000000);
  return {
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
    min: d.getUTCHours() * 60 + d.getUTCMinutes() + d.getUTCSeconds() / 60,
  };
}

/** Altitude in degrees and hour angle in degrees (-180..180, 0 = due north). */
function place(lonEcl, latEcl, ms) {
  const eps = 23.4393 * RAD;
  const dec = Math.asin(Math.sin(latEcl) * Math.cos(eps) + Math.cos(latEcl) * Math.sin(eps) * Math.sin(lonEcl));
  const ra = Math.atan2(Math.sin(lonEcl) * Math.cos(eps) - Math.tan(latEcl) * Math.sin(eps), Math.cos(lonEcl));
  const days = (ms - J2000) / 86400000;
  const sidereal = 280.46061837 + 360.98564736629 * days + LON;
  const ha = ((((sidereal - ra / RAD) % 360) + 540) % 360) - 180;
  const alt = Math.asin(Math.sin(LAT) * Math.sin(dec) + Math.cos(LAT) * Math.cos(dec) * Math.cos(ha * RAD)) / RAD;
  return { alt, ha, dec };
}

function sunLongitude(ms) {
  const d = (ms - J2000) / 86400000;
  const g = (357.529 + 0.98560028 * d) * RAD;
  return (280.459 + 0.98564736 * d + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * RAD;
}

export function sun(ms) {
  return place(sunLongitude(ms), 0, ms);
}

export function moon(ms) {
  const d = (ms - J2000) / 86400000;
  const L = 218.316 + 13.176396 * d;
  const M = (134.963 + 13.064993 * d) * RAD;
  const F = (93.272 + 13.22935 * d) * RAD;
  const lon = (L + 6.289 * Math.sin(M)) * RAD;
  const p = place(lon, 5.128 * Math.sin(F) * RAD, ms);
  const elong = (((lon - sunLongitude(ms)) / RAD) % 360 + 360) % 360;
  const phase = elong / 360;
  return { ...p, phase, illum: (1 - Math.cos(phase * 2 * Math.PI)) / 2, name: moonName(phase) };
}

/** Mean-lunation phase, kept as an independent cross-check for the tests. */
export function meanPhase(ms) {
  const x = ((ms - NEW_MOON) / 86400000 / SYNODIC) % 1;
  return x < 0 ? x + 1 : x;
}

function moonName(p) {
  if (p < 0.03 || p > 0.97) return "New moon";
  if (p < 0.22) return "Waxing crescent";
  if (p < 0.28) return "First quarter";
  if (p < 0.47) return "Waxing gibbous";
  if (p < 0.53) return "Full moon";
  if (p < 0.72) return "Waning gibbous";
  if (p < 0.78) return "Last quarter";
  return "Waning crescent";
}

/** Minutes after midnight, Brisbane, of today's sunrise and sunset. */
export function sunTimes(ms) {
  const midnight = Math.floor((ms + 36000000) / 86400000) * 86400000 - 36000000;
  const cross = (a, b) => {
    const up = sun(a).alt > -0.833;
    for (let i = 0; i < 20; i++) {
      const m = (a + b) / 2;
      if (sun(m).alt > -0.833 === up) a = m;
      else b = m;
    }
    return Math.round((a - midnight) / 60000);
  };
  const noon = midnight + 11.8 * 3600000;
  return { rise: cross(midnight + 3 * 3600000, noon), set: cross(noon, midnight + 21 * 3600000) };
}
