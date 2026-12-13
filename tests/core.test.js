'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../core.js');
const grid = require('./fixture_grid.json');
const hours = require('./fixture_hours.json');

const unpackPx = (v) => [v & 255, (v >>> 8) & 255, (v >>> 16) & 255, v >>> 24];
const hexOf = (c) => '#' + c.slice(0, 3).map((x) => x.toString(16).padStart(2, '0')).join('');

test('snowfall LUT: nothing under 0.1 in, one color per class, last class from 36 in up', () => {
  const lut = C.makeLut('snow');
  assert.equal(lut.length, 3601);
  assert.equal(lut[0], 0);
  assert.equal(lut[9], 0);
  for (let k = 0; k < C.SNOW_BREAKS.length; k++) {
    const lo = Math.round(C.SNOW_BREAKS[k] * 100);
    assert.equal(hexOf(unpackPx(lut[lo])), C.SNOW_RAMP[k], 'class starting at ' + C.SNOW_BREAKS[k]);
    if (k > 0) assert.equal(hexOf(unpackPx(lut[lo - 1])), C.SNOW_RAMP[k - 1], 'value just under ' + C.SNOW_BREAKS[k]);
  }
  assert.equal(unpackPx(lut[10])[3], 255);
});

test('the ramp is the blender\'s: 12 classes on the NWS Boston/Taunton legend colors', () => {
  assert.deepEqual(C.SNOW_BREAKS, [0.1, 1, 2, 3, 4, 6, 8, 12, 18, 24, 30, 36]);
  assert.equal(C.SNOW_RAMP[0], '#bdd7e7');
  assert.equal(C.SNOW_RAMP[11], '#360000');
  const cls = C.legendClasses('snow');
  assert.equal(cls.length, 12);
  assert.deepEqual(cls.map((c) => c.color), C.SNOW_RAMP);
  assert.equal(cls[11].hi, null);
});

test('probability LUT: 10 classes from 5 %, interpolated along the BuPu ramp less its first color', () => {
  const lut = C.makeLut('prob');
  assert.equal(lut.length, 101);
  assert.equal(lut[4], 0);
  assert.notEqual(lut[5], 0);
  assert.equal(hexOf(unpackPx(lut[5])), C.PROB_RAMP[0]);
  assert.equal(hexOf(unpackPx(lut[100])), C.PROB_RAMP[C.PROB_RAMP.length - 1]);
  assert.equal(lut[10] === lut[19], true);
  assert.equal(lut[10] === lut[20], false);
});

test('grid: cell centers map back to the same cell and match the Python projection', () => {
  const G = C.makeGrid(grid.grid);
  for (const c of grid.cells) {
    const f = C.cellOf(G, c.lat, c.lon);
    assert.ok(Math.abs(f.fi - c.i) < 1e-6 && Math.abs(f.fj - c.j) < 1e-6, `cell ${c.i},${c.j} -> ${f.fi},${f.fj}`);
    const ll = C.latLon(G, c.i, c.j);
    assert.ok(Math.abs(ll.lat - c.lat) < 1e-7 && Math.abs(ll.lon - c.lon) < 1e-7);
  }
});

const ix = C.index(hours);
const P90 = { t: 'pct', p: 90 }, MEAN = { t: 'mean' }, X4 = { t: 'prob', thr: 4 };
const ends = (stat, win) => C.validHours(ix, stat, win);
const range = (a, b, st = 1) => Array.from({ length: Math.floor((b - a) / st) + 1 }, (_, i) => a + i * st);

test('1, 6, 24, 48 and 72 hour windows are published fields wherever NBM has them', () => {
  let p = C.plan(ix, P90, '1', 20);
  assert.deepEqual(p.parts.map((x) => [x.ds, x.h]), [['w1.p90', 20]]); assert.equal(p.native, true); assert.deepEqual([p.from, p.to], [19, 20]);
  p = C.plan(ix, P90, '6', 29);
  assert.deepEqual(p.parts.map((x) => [x.ds, x.h]), [['w6.p90', 29]]); assert.equal(p.native, true); assert.deepEqual([p.from, p.to], [23, 29]);
  p = C.plan(ix, P90, '24', 47);
  assert.deepEqual(p.parts.map((x) => [x.ds, x.h]), [['w24.p90', 47]]); assert.equal(p.native, true);
  p = C.plan(ix, P90, '48', 83);
  assert.deepEqual(p.parts.map((x) => [x.ds, x.h]), [['w48.p90', 83]]); assert.equal(p.native, true);
  p = C.plan(ix, P90, '72', 137);
  assert.deepEqual(p.parts.map((x) => [x.ds, x.h]), [['w72.p90', 137]]); assert.equal(p.native, true);
});

test('3 and 12 hour windows do not exist, and a window is never built by adding percentiles', () => {
  assert.equal(C.WIN_BY['3'], undefined); assert.equal(C.WIN_BY['12'], undefined);
  // in the 19Z run the 24-hour percentile windows end every 6 h to hour 89, then 101, 113, 125, 137: hour 95 has none, and nothing is built from 6-hour fields
  assert.equal(C.plan(ix, P90, '24', 95), null);
  assert.equal(C.plan(ix, MEAN, '24', 95).native, true);          // the mean is published at every 6 h
  assert.equal(C.plan(ix, P90, '48', 95), null);
});

test('valid hours', () => {
  assert.deepEqual(ends(P90, '1'), range(1, 48));
  assert.deepEqual(ends(P90, '6'), range(5, 137, 6));
  // the 19Z run publishes 24, 48 and 72 hour percentiles every 6 h to hour 89 (95 for 48/72 is not there), then every 12 h; nothing is filled in
  const late = [101, 113, 125, 137];
  assert.deepEqual(ends(P90, '24'), range(23, 89, 6).concat(late));
  assert.deepEqual(ends(P90, '48'), range(47, 89, 6).concat(late));
  assert.deepEqual(ends(P90, '72'), range(71, 89, 6).concat(late));
  assert.deepEqual(ends(MEAN, '72'), range(71, 137, 6));
  assert.deepEqual(ends(MEAN, 'run'), range(5, 137, 6));
  assert.equal(C.validHours(ix, P90, '1').length, 48);
});

test('the running total starts at hour -1 and is a published window where one starts there', () => {
  for (const [v, L] of [[5, 6], [23, 24], [47, 48], [71, 72]]) {
    const p = C.plan(ix, P90, 'run', v);
    assert.deepEqual(p.parts.map((x) => [x.ds, x.h]), [['w' + L + '.p90', v]], 'hour ' + v); assert.equal(p.native, true); assert.equal(p.from, -1);
  }
  // percentiles are not added up for a running total: only the four published hours exist, the mean runs on
  assert.deepEqual(C.validHours(ix, P90, 'run'), [5, 23, 47, 71]);
  assert.equal(C.plan(ix, P90, 'run', 29), null);
  const p = C.plan(ix, MEAN, 'run', 29);
  assert.equal(p.native, false); assert.deepEqual(p.parts.map((x) => x.L), [6, 6, 6, 6, 6]); assert.equal(p.parts.reduce((s, x) => s + x.L, 0), 30);
  // every hour adds to the one before: the pieces at hour h are the pieces at h-6 plus one more 6-hour window
  let prev = [];
  for (const v of C.validHours(ix, MEAN, 'run')) {
    const q = C.plan(ix, MEAN, 'run', v).parts.map((x) => x.ds + '@' + x.h);
    assert.deepEqual(q.slice(0, prev.length), prev, 'hour ' + v); assert.ok(q.length >= prev.length); prev = q;
  }
  assert.equal(C.plan(ix, P90, 'run', 6), null);          // no window ends at hour 6
});

test('chance-of-at-least fields: only the published windows, thresholds per window length', () => {
  assert.deepEqual(ix.thr['6'], [0.1, 1, 2, 4, 6, 8, 10, 12]); assert.deepEqual(ix.thr['72'], [1, 4, 6, 8, 12, 18, 24, 30, 36, 48]);
  let p = C.plan(ix, X4, '6', 11); assert.deepEqual(p.parts.map((x) => x.ds), ['w6.x3']);                   // 4 in is the 4th threshold of the 6-hour list
  p = C.plan(ix, X4, '72', 71); assert.deepEqual(p.parts.map((x) => x.ds), ['w72.x1']);                       // and the 2nd of the 72-hour list
  assert.equal(C.plan(ix, { t: 'prob', thr: 0.1 }, '48', 47), null);                                          // 48-hour thresholds start at 1 in
  assert.equal(C.plan(ix, { t: 'prob', thr: 0.1 }, '1', 10).parts[0].ds, 'w1.x0');
  assert.equal(C.plan(ix, X4, 'run', 29), null);
  assert.equal(C.plan(ix, X4, '24', 95), null);          // never added up: no published 24-hour field ends at 95
});

test('a missing frame breaks only the windows that need it', () => {
  const h2 = JSON.parse(JSON.stringify(hours)); h2.datasets['w6.p90'].hours = h2.datasets['w6.p90'].hours.filter((h) => h !== 17);
  const i2 = C.index(h2);
  assert.equal(C.plan(i2, P90, '6', 17), null);
  assert.equal(C.plan(i2, MEAN, 'run', 29).parts.length, 5);                        // the percentile frame is not part of a mean total
  const h3 = JSON.parse(JSON.stringify(hours)); h3.datasets['w6.mean'].hours = h3.datasets['w6.mean'].hours.filter((h) => h !== 17);
  assert.equal(C.plan(C.index(h3), MEAN, 'run', 29), null);                            // a running total needs every 6-hour mean before it
  assert.ok(C.plan(C.index(h3), MEAN, 'run', 11));
  assert.ok(C.plan(i2, P90, '24', 23).native);         // published 24-hour field does not need the 6-hour one
  assert.ok(C.plan(i2, P90, '1', 17));
});

test('labels and parsing', () => {
  assert.equal(C.ordinal(1), '1st'); assert.equal(C.ordinal(25), '25th'); assert.equal(C.ordinal(99), '99th'); assert.equal(C.ordinal(75), '75th');
  assert.deepEqual(C.parseStat('p05'), { t: 'pct', p: 5 }); assert.deepEqual(C.parseStat('mean'), { t: 'mean' }); assert.equal(C.parseStat('p07'), null);
  assert.deepEqual(C.parseStat('x15'), { t: 'prob', thr: 1.5 }); assert.equal(C.statKey({ t: 'prob', thr: 0.1 }), 'x1'); assert.equal(C.statKey({ t: 'prob', thr: 48 }), 'x480');
  assert.equal(C.statLabel(P90), '90th Percentile');
  assert.equal(C.statLabel({ t: 'prob', thr: 2 }), 'Chance Of At Least 2 In');
  assert.equal(C.statLabel({ t: 'prob', thr: 0.5 }), 'Chance Of At Least 0.5 In');
  assert.equal(C.nearest([6, 12, 18], 14), 12);
});

test('past hour 137 only the 6-hour mean and the running-total mean continue', () => {
  const h2 = JSON.parse(JSON.stringify(hours)); h2.datasets['w6.mean'].hours = h2.datasets['w6.mean'].hours.concat(range(143, 263, 6));
  const i2 = C.index(h2);
  assert.deepEqual(C.validHours(i2, MEAN, '6').slice(-3), [251, 257, 263]);
  assert.deepEqual(C.validHours(i2, MEAN, 'run').slice(-2), [257, 263]);
  assert.equal(C.plan(i2, MEAN, 'run', 263).parts.reduce((s, x) => s + x.L, 0), 264);
  assert.equal(C.validHours(i2, P90, '6').slice(-1)[0], 137);
  assert.equal(C.validHours(i2, MEAN, '24').slice(-1)[0], 137);       // windows of 24 h and longer are not built from 6-hour fields
});

// ------------------------------------------------------------------ QPF, wind, gust and the gust swath
const hq = JSON.parse(JSON.stringify(hours));
const addDs = (name, hs) => { hq.datasets[name] = { file: name + '.bin', dtype: 'u16', hours: hs, offsets: [0] }; };
addDs('q1.mean', range(1, 140)); addDs('q6.mean', range(11, 137, 6).concat(range(143, 263, 6)));
addDs('wind.inst', range(1, 48).concat(range(50, 140, 3))); addDs('gust.inst', range(1, 48).concat(range(50, 140, 3))); addDs('gswath.inst', range(1, 48).concat(range(50, 140, 3)));
const iq = C.index(hq);

test('legends: QPF 15 NWS Boston/Taunton classes, wind 11 classes, gust and swath 17 NWS Portland/Gray classes', () => {
  assert.deepEqual(C.QPF_BREAKS, [0.01, 0.1, 0.25, 0.5, 1, 1.5, 2, 3, 4, 6, 8, 10, 15, 20, 30]);
  assert.equal(C.QPF_RAMP.length, 15); assert.equal(C.WIND_RAMP.length, 11); assert.equal(C.GUST_RAMP.length, 17);
  assert.deepEqual(C.GUST_BREAKS, [0, 6, 11, 16, 21, 26, 31, 36, 41, 46, 51, 61, 71, 81, 101, 121, 141]);
  const w = C.makeLut('wind'), g = C.makeLut('gust'), q = C.makeLut('qpf');
  assert.equal(w[4], 0); assert.equal(hexOf(unpackPx(w[5])), C.WIND_RAMP[0]);             // under 5 mph nothing is drawn
  assert.equal(hexOf(unpackPx(g[0])), C.GUST_RAMP[0]); assert.equal(hexOf(unpackPx(g[150])), C.GUST_RAMP[16]);     // 0 mph is drawn on the gust legend
  assert.equal(q[0], 0); assert.equal(hexOf(unpackPx(q[1])), C.QPF_RAMP[0]);               // 0.01 in is the first class
  assert.equal(hexOf(unpackPx(q[3000])), C.QPF_RAMP[14]);
  assert.deepEqual(C.legendClasses('gust').map((c) => c.color), C.GUST_RAMP);
});

test('QPF: 1 and 6-hour windows are published, longer ones and the running total are sums of 6-hour windows', () => {
  let p = C.plan(iq, MEAN, '6', 47, 'qpf');
  assert.deepEqual(p.parts.map((x) => [x.ds, x.h]), [['q6.mean', 47]]); assert.equal(p.native, true);
  p = C.plan(iq, MEAN, '24', 53, 'qpf');
  assert.deepEqual(p.parts.map((x) => [x.ds, x.h]), [['q6.mean', 35], ['q6.mean', 41], ['q6.mean', 47], ['q6.mean', 53]]); assert.equal(p.native, false);
  assert.equal(C.plan(iq, MEAN, '24', 23, 'qpf'), null);                                    // no window of 24 hours ends before hour 29
  p = C.plan(iq, MEAN, 'run', 77, 'qpf');
  assert.equal(p.parts.length, 17); assert.deepEqual([p.from, p.to], [0, 77]);              // hours 1 to 5 in hourly pieces, then 12 six-hour windows
  assert.deepEqual(C.validHours(iq, MEAN, 'run', 263, 'qpf').slice(0, 7), [1, 2, 3, 4, 5, 11, 17]);
  const run = C.validHours(iq, MEAN, 'run', 263, 'qpf');
  assert.equal(run.slice(-1)[0], 263);
});

test('wind, gust and the gust swath are one field per valid hour, never a sum', () => {
  for (const [v, win] of [['wind', 'inst'], ['gust', 'inst'], ['gswath', 'max']]) {
    const p = C.plan(iq, MEAN, win, 53, v);
    assert.deepEqual(p.parts.map((x) => [x.ds, x.h]), [[v + '.inst', 53]]); assert.equal(p.native, true);
    assert.equal(C.plan(iq, MEAN, win, 54, v), null);                                        // 3-hourly after hour 48: 54 is not a valid hour
    assert.deepEqual(C.validHours(iq, MEAN, win, 263, v).slice(46, 50), [47, 48, 50, 53]);
  }
  assert.deepEqual(C.span('gswath', 'max', 59), { from: 1, len: 58 });
  assert.deepEqual(C.span('gust', 'inst', 59), { from: 59, len: 0 });
  assert.equal(C.plan(iq, MEAN, 'inst', 53, 'gswath'), null);
  assert.equal(C.VARS.gswath.kind, 'gust'); assert.equal(C.VARS.wind.kind, 'wind');
});
