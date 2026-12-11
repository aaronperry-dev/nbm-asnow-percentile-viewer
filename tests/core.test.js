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

const sets = C.hourSets(hours);
const P90 = { t: 'pct', p: 90 }, MEAN = { t: 'mean' }, X2 = { t: 'prob', k: 2 };

test('1 h and 6 h windows are published fields; the others are sums', () => {
  let p = C.plan(sets, P90, '1', 20);
  assert.deepEqual(p.parts, [{ ds: 'h1.p90', h: 20 }]); assert.equal(p.native, true);
  p = C.plan(sets, P90, '6', 24);
  assert.deepEqual(p.parts, [{ ds: 'h6.p90', h: 24 }]); assert.equal(p.native, true);
  p = C.plan(sets, P90, '3', 20);
  assert.deepEqual(p.parts.map((x) => x.h), [18, 19, 20]); assert.equal(p.native, false); assert.equal(p.exact, false);
  p = C.plan(sets, P90, '24', 48);
  assert.deepEqual(p.parts.map((x) => [x.ds, x.h]), [['h6.p90', 30], ['h6.p90', 36], ['h6.p90', 42], ['h6.p90', 48]]);
  p = C.plan(sets, P90, 'run', 30);
  assert.deepEqual(p.parts.map((x) => x.h), [6, 12, 18, 24, 30]);
});

test('percentiles stop at hour 54, so 72-hour percentiles do not exist but the 72-hour mean does', () => {
  assert.equal(C.plan(sets, P90, '72', 72), null);
  assert.equal(C.plan(sets, P90, '48', 54).parts.length, 8);
  assert.equal(C.plan(sets, P90, '48', 60), null);
  const m = C.plan(sets, MEAN, '72', 72);
  assert.equal(m.parts.length, 12); assert.equal(m.exact, true);
  assert.deepEqual(C.validHours(sets, P90, '72'), []);
  assert.equal(C.validHours(sets, MEAN, '72')[0], 72);
  assert.equal(C.validHours(sets, MEAN, 'run').pop(), 264);
  assert.equal(C.validHours(sets, P90, 'run').pop(), 54);
});

test('valid hours: hourly for 1 and 3 h, every 6 h for the rest; 12 h needs 12 h of frames', () => {
  assert.deepEqual(C.validHours(sets, P90, '1'), Array.from({ length: 48 }, (_, i) => i + 1));
  assert.deepEqual(C.validHours(sets, P90, '3'), Array.from({ length: 46 }, (_, i) => i + 3));
  assert.deepEqual(C.validHours(sets, P90, '6'), [6, 12, 18, 24, 30, 36, 42, 48, 54]);
  assert.deepEqual(C.validHours(sets, P90, '12'), [12, 18, 24, 30, 36, 42, 48, 54]);
  assert.deepEqual(C.validHours(sets, P90, '24'), [24, 30, 36, 42, 48, 54]);
  assert.equal(C.plan(sets, P90, '12', 6), null);
});

test('exceedance probabilities exist only for the published 1 h and 6 h windows', () => {
  assert.ok(C.plan(sets, X2, '1', 10)); assert.ok(C.plan(sets, X2, '6', 12));
  for (const w of ['3', '12', '24', '48', '72', 'run']) assert.equal(C.plan(sets, X2, w, 24), null, w);
});

test('a missing frame breaks only the windows that need it', () => {
  const h2 = JSON.parse(JSON.stringify(hours)); h2.datasets['h6.p90'].hours = h2.datasets['h6.p90'].hours.filter((h) => h !== 18);
  const s2 = C.hourSets(h2);
  assert.equal(C.plan(s2, P90, '6', 18), null);
  assert.equal(C.plan(s2, P90, '12', 24), null);       // needs 18 and 24
  assert.ok(C.plan(s2, P90, '12', 36));                // needs 30 and 36
  assert.ok(C.plan(s2, P90, '1', 18));
});

test('labels and parsing', () => {
  assert.equal(C.ordinal(1), '1st'); assert.equal(C.ordinal(25), '25th'); assert.equal(C.ordinal(99), '99th'); assert.equal(C.ordinal(75), '75th');
  assert.deepEqual(C.parseStat('p05'), { t: 'pct', p: 5 }); assert.deepEqual(C.parseStat('mean'), { t: 'mean' }); assert.equal(C.parseStat('p07'), null);
  assert.equal(C.statLabel(P90), '90th Percentile');
  assert.equal(C.statLabel({ t: 'prob', k: 2 }, hours, '6'), 'Chance Of At Least 2 In');
  assert.equal(C.statLabel({ t: 'prob', k: 1 }, hours, '1'), 'Chance Of At Least 0.5 In');
  assert.equal(C.nearest([6, 12, 18], 14), 12);
});
