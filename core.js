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
// lens: the published window lengths that count as native for a window (the running total's percentiles exist where one of them starts at the run).  sumLens: the windows a running-total mean is added from.  prob: the window has NBM's own chance-of-at-least fields (published windows only, never added up).
const WINDOWS = [
  { key: '1', label: '1 Hour', len: 1, lens: [1], prob: true },
  { key: '6', label: '6 Hours', len: 6, lens: [6], prob: true },
  { key: '24', label: '24 Hours', len: 24, lens: [24], prob: true }, { key: '48', label: '48 Hours', len: 48, lens: [48], prob: true },
  { key: '72', label: '72 Hours', len: 72, lens: [72], prob: true }, { key: 'run', label: 'Running Total', len: 0, lens: [72, 48, 24, 6], sumLens: [6], prob: false },
];
const RUN_START = -1;          // windows of 6 h and longer start at forecast hour -1: the 13Z run's first 6-hour window is 12Z to 18Z
const WIN_BY = Object.fromEntries(WINDOWS.map((w) => [w.key, w]));
const pad2 = (n) => String(n).padStart(2, '0');
function ordinal(n) {
  const t = n % 100;
  if (t >= 11 && t <= 13) return n + 'th';
  return n + (['th', 'st', 'nd', 'rd'][n % 10] || 'th');
}
/** stat = {t: 'pct', p} | {t: 'mean'} | {t: 'prob', thr}   (thr = inches; each window length has its own list of thresholds) */
function statKey(s) { return s.t === 'pct' ? 'p' + pad2(s.p) : s.t === 'mean' ? 'mean' : 'x' + Math.round(s.thr * 10); }
function parseStat(str) {
  if (!str) return null;
  if (str === 'mean') return { t: 'mean' };
  let m = /^p(\d+)$/.exec(str); if (m && PCTS.includes(+m[1])) return { t: 'pct', p: +m[1] };
  m = /^x(\d+)$/.exec(str); if (m && +m[1] > 0) return { t: 'prob', thr: +m[1] / 10 };
  return null;
}

/** What a run holds: for each dataset the set of forecast hours (window END hours) it has a frame for, and each window length's exceedance thresholds in inches. */
function index(man) {
  const sets = {};
  for (const k of Object.keys(man.datasets)) sets[k] = new Set(man.datasets[k].hours);
  const thr = {};
  for (const L of Object.keys(man.windows)) thr[L] = man.windows[L].thr;
  return { sets, thr };
}
/** Index of the threshold `thr` (inches) in window length L's list, or -1. */
function thrIndex(ix, L, thr) { return (ix.thr[L] || []).findIndex((t) => Math.abs(t - thr) < 1e-6); }

/**
 * What it takes to show `stat` over window `win` ending at forecast hour v (the window is v-len .. v, or RUN_START .. v for the running total).
 * Returns null when it cannot be built, else { parts: [{ds, h, L}], from, to, native, exact }.
 *   native: the window is one NBM field, as published.  Otherwise (the running-total mean) consecutive 6-hour means are added from the run start, so the total can never fall.
 *   exact: false for every sum.  NBM's own 24/48/72-hour means do not always equal the sum of its 6-hour means later in the run, so mixing window lengths made the total jump around.
 * Chance-of-at-least fields are never added: they exist only for the windows NBM publishes.
 */
function plan(ix, stat, win, v) {
  const spec = WIN_BY[win];
  if (!spec || !Number.isInteger(v)) return null;
  const from = win === 'run' ? RUN_START : v - spec.len, to = v;
  if (to <= from) return null;
  const has = (ds, h) => !!(ix.sets[ds] && ix.sets[ds].has(h));
  const nameFor = (L) => {
    if (stat.t === 'pct') return 'w' + L + '.p' + pad2(stat.p);
    if (stat.t === 'mean') return 'w' + L + '.mean';
    const k = thrIndex(ix, L, stat.thr);
    return k < 0 ? null : 'w' + L + '.x' + k;
  };
  // Percentiles of a running total are published only where a window starts at the run's beginning (hours 5, 23, 47, 71).  Adding percentile fields from there on gives a
  // total that can fall as time goes on, so those hours are left out; the mean (a sum of 6-hour means) runs on.
  if (stat.t === 'pct' && win === 'run') {
    const L = to - from, ds = nameFor(L);
    return spec.lens.includes(L) && has(ds, v) ? { parts: [{ ds, h: v, L }], from, to, native: true, exact: false } : null;
  }
  if (stat.t === 'prob') {
    if (!spec.prob) return null;
    const ds = nameFor(spec.len);
    return ds && has(ds, v) ? { parts: [{ ds, h: v, L: spec.len }], from, to, native: true, exact: false } : null;
  }
  // best[t] = the windows that tile from..t.  A running total uses 6-hour means only (the same pieces at every hour, so each hour adds a nonnegative field to the one before).
  const best = new Map([[from, []]]);
  for (let t = from + 1; t <= to; t++) {
    let pick = null;
    for (const L of spec.sumLens || spec.lens) {
      const ds = nameFor(L), prev = best.get(t - L);
      if (!prev || !has(ds, t)) continue;
      if (!pick || prev.length + 1 < pick.length) pick = prev.concat([{ ds, h: t, L }]);
    }
    if (pick) best.set(t, pick);
  }
  const parts = best.get(to);
  if (!parts || !parts.length) return null;
  return { parts, from, to, native: parts.length === 1, exact: false };
}
function validHours(ix, stat, win, maxHour = 270) {
  const out = [];
  for (let v = 1; v <= maxHour; v++) if (plan(ix, stat, win, v)) out.push(v);
  return out;
}
/** Nearest of `list` to h (the earlier one on a tie), or null. */
function nearest(list, h) {
  let best = null;
  for (const x of list) if (best === null || Math.abs(x - h) < Math.abs(best - h)) best = x;
  return best;
}

function statLabel(stat) {
  if (stat.t === 'mean') return 'Mean';
  if (stat.t === 'pct') return ordinal(stat.p) + ' Percentile';
  return 'Chance Of At Least ' + fmtIn(stat.thr) + ' In';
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

return { SNOW_BREAKS, SNOW_RAMP, PROB_RAMP, PROB_BREAKS, CIN_MAX, PCTS, WINDOWS, WIN_BY, ordinal, statKey, parseStat, statLabel, fmtIn, index, thrIndex, RUN_START, plan, validHours, nearest,
  makeLut, legendClasses, classColors, lerpList, makeGrid, cellOf, latLon };
});
