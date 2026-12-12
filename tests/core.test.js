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

test('3 and 12 hour windows are sums of published ones; the mean sum is exact, percentile sums are estimates', () => {
  let p = C.plan(ix, P90, '3', 20);
  assert.deepEqual(p.parts.map((x) => x.h), [18, 19, 20]); assert.equal(p.native, false); assert.equal(p.exact, false);
  p = C.plan(ix, P90, '12', 29);
  assert.deepEqual(p.parts.map((x) => [x.ds, x.h]), [['w6.p90', 23], ['w6.p90', 29]]);
  assert.equal(C.plan(ix, MEAN, '12', 29).exact, true);
  assert.equal(C.plan(ix, P90, '12', 5), null);          // 12 h would start before the run's first window
  assert.equal(C.plan(ix, P90, '3', 2), null);
});

test('24, 48 and 72 hour windows NBM does not publish at a given hour are tiled with the fewest published windows', () => {
  // in the 19Z run the 24-hour percentile windows end every 6 h to hour 89, then 101, 113, 125, 137: hour 95 has none
  let p = C.plan(ix, P90, '24', 95);
  assert.deepEqual(p.parts.map((x) => [x.ds, x.h]), [['w6.p90', 77], ['w6.p90', 83], ['w6.p90', 89], ['w6.p90', 95]]); assert.equal(p.native, false);
  // 48 h ending 95: a published 24 h window plus four 6-hour ones, found by search
  p = C.plan(ix, P90, '48', 95);
  assert.ok(p && p.parts.length <= 5); assert.equal(p.parts.reduce((s, x) => s + x.L, 0), 48);
  assert.equal(p.parts[0].h - p.parts[0].L, p.from);
  for (let k = 1; k < p.parts.length; k++) assert.equal(p.parts[k].h - p.parts[k].L, p.parts[k - 1].h);       // contiguous
});

test('valid hours', () => {
  assert.deepEqual(ends(P90, '1'), range(1, 48));
  assert.deepEqual(ends(P90, '3'), range(3, 48));
  assert.deepEqual(ends(P90, '6'), range(5, 137, 6));
  assert.deepEqual(ends(P90, '12'), range(11, 137, 6));
  assert.deepEqual(ends(P90, '24'), range(23, 137, 6));
  assert.deepEqual(ends(P90, '48'), range(47, 137, 6));
  assert.deepEqual(ends(P90, '72'), range(71, 137, 6));
  assert.deepEqual(ends(MEAN, 'run'), range(5, 137, 6));
  assert.equal(C.validHours(ix, P90, '1').length, 48);
});

test('the running total starts at hour -1 and is a published window where one starts there', () => {
  for (const [v, L] of [[5, 6], [23, 24], [47, 48], [71, 72]]) {
    const p = C.plan(ix, P90, 'run', v);
    assert.deepEqual(p.parts.map((x) => [x.ds, x.h]), [['w' + L + '.p90', v]], 'hour ' + v); assert.equal(p.native, true); assert.equal(p.from, -1);
  }
  const p = C.plan(ix, P90, 'run', 29);
  assert.equal(p.native, false); assert.equal(p.parts.reduce((s, x) => s + x.L, 0), 30);
  assert.equal(C.plan(ix, P90, 'run', 6), null);          // no window ends at hour 6
});

test('chance-of-at-least fields: only the published windows, thresholds per window length', () => {
  assert.deepEqual(ix.thr['6'], [0.1, 1, 2, 4, 6, 8, 10, 12]); assert.deepEqual(ix.thr['72'], [1, 4, 6, 8, 12, 18, 24, 30, 36, 48]);
  let p = C.plan(ix, X4, '6', 11); assert.deepEqual(p.parts.map((x) => x.ds), ['w6.x3']);                   // 4 in is the 4th threshold of the 6-hour list
  p = C.plan(ix, X4, '72', 71); assert.deepEqual(p.parts.map((x) => x.ds), ['w72.x1']);                       // and the 2nd of the 72-hour list
  assert.equal(C.plan(ix, { t: 'prob', thr: 0.1 }, '48', 47), null);                                          // 48-hour thresholds start at 1 in
  assert.equal(C.plan(ix, { t: 'prob', thr: 0.1 }, '1', 10).parts[0].ds, 'w1.x0');
  for (const w of ['3', '12', 'run']) assert.equal(C.plan(ix, X4, w, 29), null, w);
  assert.equal(C.plan(ix, X4, '24', 95), null);          // never added up: no published 24-hour field ends at 95
});

test('a missing frame breaks only the windows that need it', () => {
  const h2 = JSON.parse(JSON.stringify(hours)); h2.datasets['w6.p90'].hours = h2.datasets['w6.p90'].hours.filter((h) => h !== 17);
  const i2 = C.index(h2);
  assert.equal(C.plan(i2, P90, '6', 17), null);
  assert.equal(C.plan(i2, P90, '12', 23), null);       // needs 17 and 23
  assert.ok(C.plan(i2, P90, '12', 35));                // needs 29 and 35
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
