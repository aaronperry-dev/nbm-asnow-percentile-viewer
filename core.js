/* NBM Snowfall Percentile Viewer: the parts that need no browser, so `node --test` can check them.
 * Colors and class edges, which windows can be built from which files, and the NBM Lambert grid.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.NBMCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
'use strict';

// ================================================================================== colors
// The snowfall ramp of the RRFS+HRRR Winter Weather Blender Tool: the NWS Boston/Taunton total snow forecast legend, 12 classes. Class edges (inches), first edge = nothing drawn below it.
const SNOW_BREAKS = [0.1, 1, 2, 3, 4, 6, 8, 12, 18, 24, 30, 36];
const SNOW_RAMP = ['#bdd7e7', '#6baed6', '#3182bd', '#08519c', '#082694', '#ffff96', '#ffc400', '#ff8700', '#db1400', '#9e0000', '#690000', '#360000'];
// exceedance probabilities: ColorBrewer BuPu less its near-white first class, as on the blender's snowfall probability maps
const BUPU = ['#f7fcfd', '#e0ecf4', '#bfd3e6', '#9ebcda', '#8c96c6', '#8c6bb1', '#88419d', '#810f7c', '#4d004b'];
const PROB_RAMP = BUPU.slice(1);
const PROB_BREAKS = [5, 10, 20, 30, 40, 50, 60, 70, 80, 90];
const CIN_MAX = 3600;          // 36 in, in hundredths: the last class starts here and has no upper edge

const hex = (c) => [parseInt(c.slice(1, 3), 16), parseInt(c.slice(3, 5), 16), parseInt(c.slice(5, 7), 16)];
function lerpList(list, u) {
  u = Math.min(1, Math.max(0, u));
  const x = u * (list.length - 1), i = Math.min(list.length - 2, Math.floor(x)), f = x - i, a = hex(list[i]), b = hex(list[i + 1]);
  return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
}
const pack = (r, g, b, a) => (((a << 24) | (Math.round(b) << 16) | (Math.round(g) << 8) | Math.round(r)) >>> 0);

/** Color of each class: class k of n takes the ramp at k/(n-1), the way the blender's map does (so 12 classes on a 12-color ramp are exactly its 12 colors). */
function classColors(ramp, n) {
  return Array.from({ length: n }, (_, k) => lerpList(ramp, n > 1 ? k / (n - 1) : 0));
}
/** Look-up table from a whole-number value (hundredths of an inch for snowfall, percent for probability) to a packed RGBA pixel; 0 = transparent. */
function makeLut(kind) {
  const snow = kind === 'snow', br = snow ? SNOW_BREAKS.map((b) => Math.round(b * 100)) : PROB_BREAKS, cols = snow ? classColors(SNOW_RAMP, br.length) : classColors(PROB_RAMP, br.length);
  const n = snow ? CIN_MAX + 1 : 101, lut = new Uint32Array(n);
  let k = -1;
  for (let v = 0; v < n; v++) {
    while (k + 1 < br.length && v >= br[k + 1]) k++;
    if (k >= 0) { const c = cols[k]; lut[v] = pack(c[0], c[1], c[2], 255); }
  }
  return lut;
}
/** Legend: [{lo, hi|null, color}] in display units. */
function legendClasses(kind) {
  const snow = kind === 'snow', br = snow ? SNOW_BREAKS : PROB_BREAKS, cols = classColors(snow ? SNOW_RAMP : PROB_RAMP, br.length);
  return br.map((lo, k) => ({ lo, hi: k + 1 < br.length ? br[k + 1] : null, color: '#' + cols[k].map((x) => Math.round(x).toString(16).padStart(2, '0')).join('') }));
}

// ================================================================================== statistics and windows
const PCTS = [1, 5, 10, 20, 25, 30, 40, 50, 60, 70, 75, 80, 90, 95, 99];
const WINDOWS = [
  { key: '1', label: '1 Hour', len: 1 }, { key: '3', label: '3 Hours', len: 3 }, { key: '6', label: '6 Hours', len: 6 }, { key: '12', label: '12 Hours', len: 12 },
  { key: '24', label: '24 Hours', len: 24 }, { key: '48', label: '48 Hours', len: 48 }, { key: '72', label: '72 Hours', len: 72 }, { key: 'run', label: 'Running Total', len: 0 },
];
const WIN_BY = Object.fromEntries(WINDOWS.map((w) => [w.key, w]));
const pad2 = (n) => String(n).padStart(2, '0');
function ordinal(n) {
  const t = n % 100;
  if (t >= 11 && t <= 13) return n + 'th';
  return n + (['th', 'st', 'nd', 'rd'][n % 10] || 'th');
}
/** stat = {t: 'pct', p} | {t: 'mean'} | {t: 'prob', k}   (k = index into the window's thresholds) */
function statKey(s) { return s.t === 'pct' ? 'p' + pad2(s.p) : s.t === 'mean' ? 'mean' : 'x' + s.k; }
function parseStat(str) {
  if (!str) return null;
  if (str === 'mean') return { t: 'mean' };
  let m = /^p(\d+)$/.exec(str); if (m && PCTS.includes(+m[1])) return { t: 'pct', p: +m[1] };
  m = /^x(\d)$/.exec(str); if (m) return { t: 'prob', k: +m[1] };
  return null;
}

/** Hours (valid time, forecast hours after the run) at which each dataset has a frame, as Sets. */
function hourSets(man) {
  const o = {};
  for (const k of Object.keys(man.datasets)) o[k] = new Set(man.datasets[k].hours);
  return o;
}

/**
 * What it takes to show `stat` over `win` ending at forecast hour v.  Returns null when it cannot be built, else
 *   { parts: [{ds, h}], native, exact }   native: one NBM field, as published.
 *   Otherwise the frames are added up: for the mean that is how NBM defines its own 24/48/72-hour totals (sums of 6-hour forecasts), but percentiles do not add exactly, see README.
 * 1 h and 6 h windows are published; 3 h is built from 1-hour frames; 12, 24, 48, 72 h and the running total from 6-hour frames.
 */
function plan(sets, stat, win, v) {
  const nm = statKey(stat), has = (ds, h) => !!(sets[ds] && sets[ds].has(h));
  const ds1 = 'h1.' + nm, ds6 = stat.t === 'mean' ? 'm6.mean' : 'h6.' + nm, parts = [];
  if (!Number.isInteger(v) || v < 1) return null;
  if (stat.t === 'prob') {
    if (win === '1') parts.push({ ds: ds1, h: v });
    else if (win === '6') parts.push({ ds: ds6, h: v });
    else return null;
  } else if (win === '1') parts.push({ ds: ds1, h: v });
  else if (win === '3') { if (v < 3) return null; for (let k = 2; k >= 0; k--) parts.push({ ds: ds1, h: v - k }); }
  else if (win === '6') parts.push({ ds: ds6, h: v });
  else if (win === 'run') { if (v % 6) return null; for (let h = 6; h <= v; h += 6) parts.push({ ds: ds6, h }); }
  else {
    const len = WIN_BY[win] && WIN_BY[win].len;
    if (!len || v % 6 || v < len) return null;
    for (let h = v - len + 6; h <= v; h += 6) parts.push({ ds: ds6, h });
  }
  if (!parts.length || !parts.every((p) => has(p.ds, p.h))) return null;
  return { parts, native: parts.length === 1 && (win === '1' || win === '6'), exact: stat.t === 'mean' };
}
function validHours(sets, stat, win, maxHour = 264) {
  const out = [];
  for (let v = 1; v <= maxHour; v++) if (plan(sets, stat, win, v)) out.push(v);
  return out;
}
/** Nearest of `list` to h (the earlier one on a tie), or null. */
function nearest(list, h) {
  let best = null;
  for (const x of list) if (best === null || Math.abs(x - h) < Math.abs(best - h)) best = x;
  return best;
}

function statLabel(stat, man, win) {
  if (stat.t === 'mean') return 'Mean';
  if (stat.t === 'pct') return ordinal(stat.p) + ' Percentile';
  const w = man && man.windows[win === '6' ? 'h6' : 'h1'];
  const thr = w ? w.thr[stat.k] : null;
  return 'Chance Of At Least ' + (thr == null ? '?' : fmtIn(thr) + ' In');
}
const fmtIn = (x) => (Math.abs(x - Math.round(x)) < 1e-9 ? String(Math.round(x)) : x.toFixed(1));

// ================================================================================== the NBM grid (Lambert conformal, tangent at latin)
function makeGrid(g) {
  const lov = g.lov * Math.PI / 180, p1 = g.latin * Math.PI / 180, n = Math.sin(p1), F = Math.cos(p1) * Math.pow(Math.tan(Math.PI / 4 + p1 / 2), n) / n;
  const G = { nx: g.nx, ny: g.ny, dx: g.dx, x0: g.x0, y0: g.y0, lov, n, F, R: g.R, N: g.nx * g.ny };
  G.rho0 = G.R * G.F / Math.pow(Math.tan(Math.PI / 4 + p1 / 2), n);
  return G;
}
/** Fractional grid position of a point: {fi, fj}, cell centers at whole numbers. */
function cellOf(G, lat, lon) {
  const phi = lat * Math.PI / 180, rho = G.R * G.F / Math.pow(Math.tan(Math.PI / 4 + phi / 2), G.n);
  let d = lon * Math.PI / 180 - G.lov;
  d = ((d + Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) - Math.PI;
  const th = G.n * d, x = rho * Math.sin(th), y = G.rho0 - rho * Math.cos(th);
  return { fi: (x - G.x0) / G.dx, fj: (y - G.y0) / G.dx };
}
function latLon(G, i, j) {
  const x = G.x0 + i * G.dx, y = G.y0 + j * G.dx, rho = Math.hypot(x, G.rho0 - y), th = Math.atan2(x, G.rho0 - y);
  return { lat: (2 * Math.atan(Math.pow(G.R * G.F / rho, 1 / G.n)) - Math.PI / 2) * 180 / Math.PI, lon: (G.lov + th / G.n) * 180 / Math.PI };
}

return { SNOW_BREAKS, SNOW_RAMP, PROB_RAMP, PROB_BREAKS, CIN_MAX, PCTS, WINDOWS, WIN_BY, ordinal, statKey, parseStat, statLabel, fmtIn, hourSets, plan, validHours, nearest,
  makeLut, legendClasses, classColors, lerpList, makeGrid, cellOf, latLon };
});
