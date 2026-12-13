/* NBM Snowfall Percentile Viewer: the parts that need no browser, so `node --test` can check them.
 * Colors and class edges, which windows can be built from which files (snowfall, QPF, wind, gust), and the NBM Lambert grid.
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
// Liquid precipitation (QPF), inches: the NWS Boston/Taunton total precipitation legend, 15 classes, as on the RRFS+HRRR Winter Weather Blender Tool (mesoscale-winter-wx-analysis).
const QPF_BREAKS = [0.01, 0.1, 0.25, 0.5, 1, 1.5, 2, 3, 4, 6, 8, 10, 15, 20, 30];
const QPF_RAMP = ['#c7e9c0', '#a1d99b', '#74c476', '#31a353', '#006d2c', '#ffff8a', '#ffcc4f', '#fe8d3c', '#fc4e2a', '#d61a1c', '#ad0026', '#700026', '#3b0030', '#4c0073', '#ffdbff'];
// Wind speed, mph: the 11-class legend ("5 to 10" ... "60 to 70") of the Ensemble Blender Tool's [wind_scale] (ensemble-mslp), hex values sampled from the legend image.  Below 5 mph nothing is drawn.
const WIND_BREAKS = [5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 60];
const WIND_RAMP = ['#225ea8', '#2193c1', '#41b6c4', '#7fcdbb', '#b4d79e', '#e0ffa2', '#ffffbb', '#ffe97b', '#ffc400', '#ffaa00', '#ff600a'];
// Wind gust, mph, and the running-max gust swath: the 17-class NWS Portland/Gray maximum wind gust legend (0-5, 6-10, 11-15 ... 141-150) of the Ensemble Blender Tool's [gust_scale] colors,
// with the legend's whole-mph class edges (the stored gusts are whole mph).  The 0-5 class is drawn.
const GUST_BREAKS = [0, 6, 11, 16, 21, 26, 31, 36, 41, 46, 51, 61, 71, 81, 101, 121, 141];
const GUST_RAMP = ['#1c4577', '#225ea8', '#258db8', '#41b6c4', '#7fcdbb', '#afd09b', '#dfff9e', '#f9f9a4', '#fae473', '#ffc400', '#feaa01', '#ff5900', '#ff0000', '#a80000', '#6e0000', '#ffbee8', '#ff73df'];
/** The color families.  scale = stored units per displayed unit (hundredths of an inch; whole mph; whole percent); max = the largest stored value the look-up table covers (larger values take the last class). */
const KINDS = {
  snow: { breaks: SNOW_BREAKS, ramp: SNOW_RAMP, scale: 100, max: CIN_MAX },
  qpf: { breaks: QPF_BREAKS, ramp: QPF_RAMP, scale: 100, max: 3000 },
  wind: { breaks: WIND_BREAKS, ramp: WIND_RAMP, scale: 1, max: 255 },
  gust: { breaks: GUST_BREAKS, ramp: GUST_RAMP, scale: 1, max: 255 },
  prob: { breaks: PROB_BREAKS, ramp: PROB_RAMP, scale: 1, max: 100 },
};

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
/** Look-up table from a whole-number value (hundredths of an inch for snowfall and QPF, whole mph, percent for probability) to a packed RGBA pixel; 0 = transparent. */
function makeLut(kind) {
  const K = KINDS[kind], br = K.breaks.map((b) => Math.round(b * K.scale)), cols = classColors(K.ramp, br.length);
  const n = K.max + 1, lut = new Uint32Array(n);
  let k = -1;
  for (let v = 0; v < n; v++) {
    while (k + 1 < br.length && v >= br[k + 1]) k++;
    if (k >= 0) { const c = cols[k]; lut[v] = pack(c[0], c[1], c[2], 255); }
  }
  return lut;
}
/** Legend: [{lo, hi|null, color}] in display units. */
function legendClasses(kind) {
  const K = KINDS[kind], br = K.breaks, cols = classColors(K.ramp, br.length);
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
  { key: 'inst', label: 'Valid Time', len: 0, lens: [], prob: false },          // wind and gust: the value at the valid hour, not an accumulation
  { key: 'max', label: 'Running Max', len: 0, lens: [], prob: false },           // the gust swath: the highest gust at any valid hour so far
];
// What can be drawn.  wins = the accumulation periods offered; kind = color family; unit = what the legend says.
const VARS = {
  snow: { key: 'snow', label: 'Snowfall', kind: 'snow', wins: ['1', '6', '24', '48', '72', 'run'], unit: 'Inches' },
  qpf: { key: 'qpf', label: 'Liquid Precipitation (QPF)', kind: 'qpf', wins: ['1', '6', '24', '48', '72', 'run'], unit: 'Inches' },
  wind: { key: 'wind', label: 'Wind Speed', kind: 'wind', wins: ['inst'], unit: 'Miles Per Hour' },
  gust: { key: 'gust', label: 'Wind Gust', kind: 'gust', wins: ['inst'], unit: 'Miles Per Hour' },
  gswath: { key: 'gswath', label: 'Running Max Wind Gust', kind: 'gust', wins: ['max'], unit: 'Miles Per Hour' },
};
const RUN_START = -1;          // windows of 6 h and longer start at forecast hour -1: the 13Z run's first 6-hour window is 12Z to 18Z.  (The QPF running total starts at the run time: see QPF_RUN_START.)
const QPF_RUN_START = 0;       // the 6-hour QPF windows begin at hour 5, so the QPF running total adds the 1-hour windows of hours 1-5 first and starts at the run time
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

/** The span a window covers when it ends at hour v: { from, len } (a QPF running total starts at the run time, wind and gust have no span). */
function span(variable, win, v) {
  if (win === 'inst') return { from: v, len: 0 };
  if (win === 'max') return { from: 1, len: v - 1 };          // the gust swath covers the valid hours 1 to v
  const len = win === 'run' ? v - (variable === 'qpf' ? QPF_RUN_START : RUN_START) : WIN_BY[win].len;
  return { from: v - len, len };
}
/** QPF: NBM publishes the forecast only as 1-hour windows (every hour) and 6-hour windows, so 24, 48 and 72-hour QPF and the running total are 6-hour windows added up. */
function planQpf(ix, win, v) {
  const has = (ds, h) => !!(ix.sets[ds] && ix.sets[ds].has(h)), part = (ds, h, L) => ({ ds, h, L });
  const one = (ds, L) => (has(ds, v) ? { parts: [part(ds, v, L)], from: v - L, to: v, native: true, exact: false } : null);
  if (win === '1') return one('q1.mean', 1);
  if (win === '6') return one('q6.mean', 6);
  if (win === '24' || win === '48' || win === '72') {
    const len = +win, parts = [];
    for (let h = v; h > v - len; h -= 6) { if (!has('q6.mean', h)) return null; parts.unshift(part('q6.mean', h, 6)); }
    return { parts, from: v - len, to: v, native: false, exact: false };
  }
  if (win === 'run') {          // hours 1-5 from the 1-hour windows, then 6-hour windows: every hour's pieces contain the previous hour's, so the total never falls
    const parts = [];
    for (let h = 1; h <= Math.min(v, 5); h++) { if (!has('q1.mean', h)) return null; parts.push(part('q1.mean', h, 1)); }
    if (v > 5) {
      if ((v - 5) % 6 !== 0) return null;
      for (let h = 11; h <= v; h += 6) { if (!has('q6.mean', h)) return null; parts.push(part('q6.mean', h, 6)); }
    }
    return parts.length ? { parts, from: QPF_RUN_START, to: v, native: parts.length === 1, exact: false } : null;
  }
  return null;
}
/** Wind speed and gust: one field per valid hour (every hour to 48, every 3 hours after, every 6 hours past 192).  The gust swath (the build's running maximum of the gust, one field per hour) is read the same way. */
function planInst(ix, variable, win, v) {
  const ds = variable + '.inst';
  if (win !== (variable === 'gswath' ? 'max' : 'inst') || !ix.sets[ds] || !ix.sets[ds].has(v)) return null;
  return { parts: [{ ds, h: v, L: 0 }], from: variable === 'gswath' ? 1 : v, to: v, native: true, exact: false };
}

/**
 * What it takes to show `stat` over window `win` ending at forecast hour v (the window is v-len .. v, or RUN_START .. v for the running total).
 * Returns null when it cannot be built, else { parts: [{ds, h, L}], from, to, native, exact }.
 *   native: the window is one NBM field, as published.  Otherwise (the running-total mean) consecutive 6-hour means are added from the run start, so the total can never fall.
 *   exact: false for every sum.  NBM's own 24/48/72-hour means do not always equal the sum of its 6-hour means later in the run, so mixing window lengths made the total jump around.
 * Chance-of-at-least fields are never added: they exist only for the windows NBM publishes.
 */
function plan(ix, stat, win, v, variable = 'snow') {
  const spec = WIN_BY[win];
  if (!spec || !Number.isInteger(v)) return null;
  if (variable === 'qpf') return planQpf(ix, win, v);
  if (variable === 'wind' || variable === 'gust' || variable === 'gswath') return planInst(ix, variable, win, v);
  if (win === 'inst' || win === 'max') return null;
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
function validHours(ix, stat, win, maxHour = 270, variable = 'snow') {
  const out = [];
  for (let v = 1; v <= maxHour; v++) if (plan(ix, stat, win, v, variable)) out.push(v);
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

return { SNOW_BREAKS, SNOW_RAMP, PROB_RAMP, PROB_BREAKS, QPF_BREAKS, QPF_RAMP, WIND_BREAKS, WIND_RAMP, GUST_BREAKS, GUST_RAMP, KINDS, VARS, CIN_MAX, PCTS, WINDOWS, WIN_BY, span, QPF_RUN_START, ordinal, statKey, parseStat, statLabel, fmtIn, index, thrIndex, RUN_START, plan, validHours, nearest,
  makeLut, legendClasses, classColors, lerpList, makeGrid, cellOf, latLon };
});
