/* NBM Snowfall Percentile Viewer.
 * Reads data/manifest.json and the per-statistic files written by build.py, builds any window the NBM does not publish by adding frames (the snowfall running total, QPF past 6 hours), and paints the result on a Leaflet map
 * through a canvas that samples the NBM Lambert grid for every screen pixel (no resampling: a cell is drawn as the cell NBM computed).
 */
'use strict';
(function () {

const C = window.NBMCore;
const DATA = 'data/';
const $ = (s) => document.querySelector(s);
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const FAM = '"Segoe UI", system-ui, Arial, sans-serif';
const CREDIT = 'Data compiled and map created by Aaron Perry (aaronperry-dev.github.io)';
const SOURCE = 'Source: NOAA/NWS National Blend of Models v5, CONUS 2.5 km';
if (!window.BM) {          // basemap.js missing (stale cache): the snowfall must still draw, on a plain background
  console.warn('basemap.js did not load');
  window.BM = { opt: {}, init() {}, set() {}, load: async () => false, redraw() {}, ready: () => false };
}

const S = {
  man: null, ix: null, G: null, varKey: 'snow', snowStat: { t: 'pct', p: 50 }, snowWin: '24', stat: { t: 'pct', p: 50 }, win: '24', v: 24, valid: [], opacity: 0.85, smooth: false, theme: 'light',
  states: true, counties: false, labels: true, shore: true, scale: true, stations: true, stn: [], playing: false, cur: null, seq: 0, point: null, T0: null,
};
const LUTS = { snow: C.makeLut('snow'), qpf: C.makeLut('qpf'), wind: C.makeLut('wind'), gust: C.makeLut('gust'), prob: C.makeLut('prob') };
const VARS = C.VARS, isSnow = () => S.varKey === 'snow', isInst = () => S.win === 'inst', isMax = () => S.win === 'max', isWind = (k) => k === 'wind' || k === 'gust';
let map, wx, scaleCtl = null;

// ================================================================================== data store
const Store = {
  files: new Map(), frames: new Map(), bytes: 0, LIMIT: 420e6,
  url(ds) { const e = S.man.datasets[ds]; return `${DATA}${S.man.run.id}/${e.file}?g=${encodeURIComponent(S.man.generated)}`; },
  /** The whole compressed file of one statistic (every hour of it), fetched once. */
  file(ds) {
    if (!this.files.has(ds)) {
      const p = fetch(this.url(ds)).then((r) => { if (!r.ok) throw new Error(ds + ' ' + r.status); return r.arrayBuffer(); }).then((b) => new Uint8Array(b));
      p.catch(() => this.files.delete(ds));
      this.files.set(ds, p);
    }
    return this.files.get(ds);
  },
  /** One frame.  whole = fetch the statistic's whole file (the map does); otherwise only this frame's bytes (the point panel reads 15+ statistics at one hour). */
  async frame(ds, h, whole = true) {
    const key = ds + '|' + h;
    if (this.frames.has(key)) { const f = this.frames.get(key); this.frames.delete(key); this.frames.set(key, f); return f; }
    const e = S.man.datasets[ds], k = e.hours.indexOf(h);
    if (k < 0) throw new Error('no frame ' + key);
    const a = e.offsets[k], b = e.offsets[k + 1];
    let bytes;
    if (whole || this.files.has(ds)) bytes = (await this.file(ds)).subarray(a, b);
    else {
      const r = await fetch(this.url(ds), { headers: { Range: `bytes=${a}-${b - 1}` } });
      if (r.status === 206) bytes = new Uint8Array(await r.arrayBuffer());
      else if (r.ok) bytes = new Uint8Array(await r.arrayBuffer()).subarray(a, b);
      else throw new Error(ds + ' ' + r.status);
    }
    const raw = new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
    const n = S.G.N;
    let out;
    if (e.dtype === 'u8') out = raw;
    else { out = new Uint16Array(n); for (let i = 0; i < n; i++) out[i] = raw[i] | (raw[n + i] << 8); }
    this.frames.set(key, out); this.bytes += out.byteLength;
    while (this.bytes > this.LIMIT && this.frames.size > 12) {
      const first = this.frames.keys().next().value, f = this.frames.get(first);
      this.frames.delete(first); this.bytes -= f.byteLength;
    }
    return out;
  },
};

/** The field to draw: one published frame, or the sum of several as a Uint32Array of hundredths of an inch. */
async function compose(plan, whole = true) {
  const fr = await Promise.all(plan.parts.map((p) => Store.frame(p.ds, p.h, whole)));
  if (fr.length === 1) return fr[0];
  const n = S.G.N, out = new Uint32Array(n);
  for (const f of fr) for (let i = 0; i < n; i++) out[i] += f[i];
  return out;
}

// ================================================================================== wording
const WIN = C.WIN_BY;
const winLabel = (w) => WIN[w].label.replace(/s$/, '').replace(' Hour', '-Hour');          // "24-Hour", "Running Total"
/** "24-Hour" or "72-Hour Running Total": the accumulation period at the current time step. */
const period = () => (isInst() || isMax() ? '' : S.win === 'run' ? `${windowSpan(S.v).len}-Hour Running Total` : winLabel(S.win));
/** "24-Hour Snowfall: 90th Percentile", "24-Hour QPF", "Wind Gust".  QPF, wind and gust are a single NBM field each, so the title has no statistic. */
function productTitle() {
  if (S.varKey === 'qpf') return `${period()} QPF`;
  if (S.varKey !== 'snow') return VARS[S.varKey].label;
  return `${period()} Snowfall: ${C.statLabel(S.stat)}`;
}
function kindOf() { return isSnow() ? (S.stat.t === 'prob' ? 'prob' : 'snow') : VARS[S.varKey].kind; }
const tzFmt = (opts) => new Intl.DateTimeFormat(undefined, opts);
const fmtDay = tzFmt({ weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', timeZoneName: 'short' });
const fmtShort = tzFmt({ weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric' });
const at = (h) => new Date(S.T0.getTime() + h * 3600e3);
const z = (d) => String(d.getUTCHours()).padStart(2, '0') + 'Z';
function windowSpan(v) {
  const sp = C.span(S.varKey, S.win, v);
  return { from: sp.from, to: v, len: sp.len };
}
/** The valid time or accumulation span of the map on screen: "24-hour accumulation: Sat, Dec 12, 7 AM (12Z) to ...", or "Valid: Sat, Dec 12, 7 AM (12Z)" for wind and gust. */
function spanHtml(v) {
  const sp = windowSpan(v), a = at(sp.from), b = at(v);
  if (isInst()) return `<b>Valid</b>: ${fmtShort.format(b)} (${z(b)})`;
  if (isMax()) return `<b>Highest gust</b>: ${fmtShort.format(a)} (${z(a)}) to ${fmtShort.format(b)} (${z(b)})`;
  return `<b>${sp.len}-hour ${S.win === 'run' ? 'running total' : 'accumulation'}</b>: ${fmtShort.format(a)} (${z(a)}) to ${fmtShort.format(b)} (${z(b)})`;
}
/** "4 × 6-hour", "1 × 24-hour + 4 × 6-hour": the published windows a built window adds up. */
function pieces(plan) {
  const c = {};
  for (const p of plan.parts) c[p.L] = (c[p.L] || 0) + 1;
  return Object.keys(c).map(Number).sort((a, b) => b - a).map((L) => `${c[L]} × ${L}-hour`).join(' + ');
}
function derivation(plan) {
  if (!plan || plan.native || S.stat.t !== 'mean' || isInst() || isMax()) return null;
  const what = pieces(plan);
  if (S.varKey === 'qpf') return { badge: false, short: `Sum of NBM QPF: ${what}`, long: `NBM publishes QPF only for 1 and 6-hour windows, so this is built by adding them (${what}). ${S.win === 'run' ? 'The total starts at the run time and never decreases.' : ''}` };
  return { badge: false, short: `Sum of NBM means: ${what}`, long: `Built by adding NBM's 6-hour mean fields (${what}) from the run start, so the total never decreases. NBM's own 24, 48 and 72-hour means can differ from this sum later in the run.` };
}

// ================================================================================== legend
function legend(plan, vmax) {
  const kind = kindOf(), cls = C.legendClasses(kind), unit = kind === 'prob' ? 'Percent' : isSnow() ? 'Inches' : VARS[S.varKey].unit, d = derivation(plan);
  const lab = (c) => String(c.lo);
  const bar = cls.map((c, k) => `<div class="cell"><i style="background:${c.color}"></i><span>${lab(c)}${k === cls.length - 1 ? '+' : ''}</span></div>`).join('');
  const mx = vmax == null ? '' : kind === 'snow' ? (vmax < 10 ? ' · None At 0.1 In Or More' : ` · Domain Max: ${(vmax / 100).toFixed(1)} In`) : kind === 'qpf' ? (vmax < 1 ? ' · None At 0.01 In Or More' : ` · Domain Max: ${(vmax / 100).toFixed(2)} In`)
    : isWind(kind) ? ` · Domain Max: ${vmax} Mph` : (vmax < 5 ? ' · Under 5% Everywhere' : ` · Domain Max: ${vmax}%`);
  $('#legend').innerHTML = `<div class="lt">${productTitle()}</div><div class="ls">${unit}${mx}</div><div class="bar${cls.length > 14 ? ' dense' : ''}">${bar}</div>` +
    (d ? `<div class="note">${d.short}</div>` : '');
}

// ================================================================================== map layer
function createWxLayer() {
  const pane = map.getPane('wx'), raster = document.createElement('canvas');
  raster.className = 'wx-raster'; raster.style.position = 'absolute'; raster.style.pointerEvents = 'none'; pane.appendChild(raster);
  const L2 = { raster, geom: null };
  L2.reset = function () {
    const G = S.G, size = map.getSize(), pad = 0.2, px = Math.round(size.x * pad), py = Math.round(size.y * pad);
    const cssW = size.x + 2 * px, cssH = size.y + 2 * py;
    let res = 1;
    if (cssW * cssH > 1.5e6) res = Math.sqrt(1.5e6 / (cssW * cssH));
    res = Math.max(res, 0.4);
    const W = Math.ceil(cssW * res), H = Math.ceil(cssH * res), tl = map.containerPointToLayerPoint([-px, -py]);
    raster.width = W; raster.height = H; raster.style.width = cssW + 'px'; raster.style.height = cssH + 'px'; L.DomUtil.setPosition(raster, tl);
    const zm = map.getZoom(), Sx = 256 * Math.pow(2, zm), org = map.getPixelOrigin();
    const colSin = new Float64Array(W), colCos = new Float64Array(W), rowRho = new Float64Array(H);
    for (let cx = 0; cx < W; cx++) {
      const lon = (org.x + tl.x + (cx + 0.5) / res) / Sx * 2 * Math.PI - Math.PI;
      let d = lon - G.lov; d = ((d + Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) - Math.PI;
      colSin[cx] = Math.sin(G.n * d); colCos[cx] = Math.cos(G.n * d);
    }
    for (let cy = 0; cy < H; cy++) {
      const lat = Math.atan(Math.sinh(Math.PI * (1 - 2 * (org.y + tl.y + (cy + 0.5) / res) / Sx)));
      rowRho[cy] = G.R * G.F / Math.pow(Math.tan(Math.PI / 4 + lat / 2), G.n);
    }
    L2.geom = { W, H, colSin, colCos, rowRho };
  };
  L2.clear = () => raster.getContext('2d').clearRect(0, 0, raster.width, raster.height);
  L2.paint = function (vals, kind, smooth) {
    const G = S.G, g = L2.geom, lut = LUTS[kind], last = lut.length - 1, ctx = raster.getContext('2d'), img = ctx.createImageData(g.W, g.H), buf = new Uint32Array(img.data.buffer);
    const { nx, ny, dx, x0, y0, rho0 } = G;
    for (let cy = 0; cy < g.H; cy++) {
      const rho = g.rowRho[cy];
      let o = cy * g.W;
      for (let cx = 0; cx < g.W; cx++, o++) {
        const fi = (rho * g.colSin[cx] - x0) / dx, fj = (rho0 - rho * g.colCos[cx] - y0) / dx;
        if (fi < -0.5 || fj < -0.5 || fi > nx - 0.5 || fj > ny - 0.5) continue;
        let v;
        if (smooth) {
          let i0 = Math.floor(fi), j0 = Math.floor(fj);
          const tx = fi - i0, ty = fj - j0;
          let i1 = i0 + 1, j1 = j0 + 1;
          if (i0 < 0) i0 = 0; if (j0 < 0) j0 = 0; if (i1 > nx - 1) i1 = nx - 1; if (j1 > ny - 1) j1 = ny - 1; if (i0 > nx - 1) i0 = nx - 1; if (j0 > ny - 1) j0 = ny - 1;
          v = Math.round(vals[j0 * nx + i0] * (1 - tx) * (1 - ty) + vals[j0 * nx + i1] * tx * (1 - ty) + vals[j1 * nx + i0] * (1 - tx) * ty + vals[j1 * nx + i1] * tx * ty);
        } else {
          let i = (fi + 0.5) | 0, j = (fj + 0.5) | 0;
          if (i > nx - 1) i = nx - 1; if (j > ny - 1) j = ny - 1;
          v = vals[j * nx + i];
        }
        if (v > last) v = last;
        const px = lut[v];
        if (px) buf[o] = px;
      }
    }
    ctx.putImageData(img, 0, 0);
  };
  return L2;
}
function render() {
  if (!wx || !S.cur) return;
  wx.reset();
  wx.paint(S.cur.vals, S.cur.kind, S.smooth);
  wx.raster.style.opacity = S.opacity;
  drawStations();
}

// ================================================================================== station values
/** The NBM value at the grid cell nearest each active ASOS/AWOS station (the list comes from the build), drawn as a dot and a number without the station name.  Redrawn with the map, so it follows the statistic, window and hour. */
const stnCanvas = document.createElement('canvas');
let stnShown = [];          // [{ st, x, y }]: the stations that have room on the current view, in map-container pixels
function stnText(v, kind) { return kind === 'prob' ? v + '%' : isWind(kind) ? String(v) : kind === 'qpf' ? (v === 0 ? '0' : (v / 100).toFixed(2)) : v === 0 ? '0' : v < 10 ? 'T' : (v / 100).toFixed(1); }
/** Pick the stations that fit, in list order, clear of the place names already on the map ("taken", container pixels).  The room each needs does not depend on its value, so this only
 *  changes with the view.  The basemap calls it between the big cities and the small towns, so the small towns are placed around the stations; it returns the boxes it used. */
function placeStations(taken) {
  stnShown = [];
  if (!S.stations || !S.G || !S.stn.length || !map) return [];
  const sz = map.getSize(), occ = taken.slice(), used = [];
  for (const st of S.stn) {
    if (st.idx == null) st.idx = cellAt(st.lat, st.lon);
    if (st.idx < 0) continue;
    const p = map.latLngToContainerPoint([st.lat, st.lon]);
    if (p.x < -10 || p.y < -10 || p.x > sz.x + 10 || p.y > sz.y + 10) continue;
    const hit = (r) => occ.some((q) => r[0] < q[2] && r[2] > q[0] && r[1] < q[3] && r[3] > q[1]), dot = [p.x - 5, p.y - 5, p.x + 5, p.y + 5];
    if (hit(dot)) continue;
    // the number goes to the right of its dot; if a place name is there, to the left, then above, then below
    const spots = [['r', [p.x + 5, p.y - 9, p.x + 32, p.y + 9]], ['l', [p.x - 32, p.y - 9, p.x - 5, p.y + 9]], ['a', [p.x - 14, p.y - 22, p.x + 14, p.y - 5]], ['b', [p.x - 14, p.y + 5, p.x + 14, p.y + 22]]];
    const sp = spots.find(([, r]) => !hit(r));
    if (!sp) continue;
    occ.push(dot, sp[1]); used.push(dot, sp[1]); stnShown.push({ st, x: p.x, y: p.y, side: sp[0] });
  }
  return used;
}
BM.reserve = placeStations;
BM.onDraw = () => { if (map && S.cur) drawStations(); };
/** A dot and a number at each placed station: the NBM value at the grid cell nearest the station.  Redrawn with the map, so it follows the statistic, window and hour. */
function drawStations() {
  const size = map.getSize(), pad = 0.25, px = Math.round(size.x * pad), py = Math.round(size.y * pad), cssW = size.x + 2 * px, cssH = size.y + 2 * py, dpr = Math.min(2, window.devicePixelRatio || 1);
  if (!stnCanvas.parentNode) { stnCanvas.style.position = 'absolute'; stnCanvas.style.pointerEvents = 'none'; map.getPane('stn').appendChild(stnCanvas); }
  stnCanvas.width = Math.ceil(cssW * dpr); stnCanvas.height = Math.ceil(cssH * dpr); stnCanvas.style.width = cssW + 'px'; stnCanvas.style.height = cssH + 'px';
  L.DomUtil.setPosition(stnCanvas, map.containerPointToLayerPoint([-px, -py]));
  if (!S.stations || !S.cur || !S.G || !S.stn.length) return;
  if (BM.pending()) return;                                          // the names are about to move; the basemap calls this again when it has placed them
  if (!S.labels || !(BM.labelBoxes || []).length) placeStations([]);          // no names on the map (or the basemap is not loaded): nothing to keep clear of
  const ctx = stnCanvas.getContext('2d'), vals = S.cur.vals, kind = S.cur.kind, lut = LUTS[kind], dark = S.theme === 'dark';
  ctx.scale(dpr, dpr); ctx.textBaseline = 'middle'; ctx.lineJoin = 'round';
  const ink = dark ? '#eef2f6' : '#141b24', halo = dark ? 'rgba(10,16,24,.88)' : 'rgba(255,255,255,.92)';
  for (const { st, x: cx, y: cy, side } of stnShown) {
    const x = cx + px, y = cy + py, c = lut[vals[st.idx]];
    ctx.beginPath(); ctx.arc(x, y, 3.6, 0, 6.2832); ctx.fillStyle = c ? `rgb(${c & 255},${(c >> 8) & 255},${(c >> 16) & 255})` : (dark ? '#4a5663' : '#cfd6dd');
    ctx.fill(); ctx.lineWidth = 1.3; ctx.strokeStyle = dark ? '#e8ecf1' : '#18202a'; ctx.stroke();
    const val = stnText(vals[st.idx], kind);
    ctx.font = `700 11.5px ${FAM}`; ctx.lineWidth = 3; ctx.strokeStyle = halo; ctx.fillStyle = ink;
    const w = ctx.measureText(val).width, tx = side === 'r' ? x + 7 : side === 'l' ? x - 7 - w : x - w / 2, ty = side === 'a' ? y - 13 : side === 'b' ? y + 14 : y;
    ctx.strokeText(val, tx, ty); ctx.fillText(val, tx, ty);
  }
}

// ================================================================================== selection and loading
const maxHour = () => 270;
function toast(msg, ms = 4200) {
  const t = $('#toast'); t.textContent = msg; t.style.display = 'block';
  clearTimeout(toast.t); toast.t = setTimeout(() => { t.style.display = 'none'; }, ms);
}
/** Make (stat, win, v) a combination that exists, with the least surprise: change the statistic only when this window has no such field. */
function settle(stat, win, v) {
  if (!isSnow()) {          // QPF, wind and gust are one field each: no statistic to choose
    const V = VARS[S.varKey];
    stat = { t: 'mean' }; if (!V.wins.includes(win)) win = V.wins.includes('6') ? '6' : V.wins[0];
    const list = C.validHours(S.ix, stat, win, maxHour(), S.varKey);
    return { stat, win, v: C.nearest(list, v), list };
  }
  if (!VARS.snow.wins.includes(win)) win = '24';
  const spec = WIN[win];
  if (stat.t === 'prob') {
    const list = S.ix.thr[spec.len] || [];
    if (!spec.prob || !list.length) {
      toast('NBM publishes chance maps only for 1, 6, 24, 48 and 72 hour windows. Showing the mean.');
      stat = { t: 'mean' };
    } else if (C.thrIndex(S.ix, spec.len, stat.thr) < 0) {
      const near = list.reduce((a, b) => (Math.abs(b - stat.thr) < Math.abs(a - stat.thr) ? b : a));
      toast(`No ${C.fmtIn(stat.thr)} in chance for ${win === 'run' ? 'this' : winLabel(win).toLowerCase()} window. Showing ${C.fmtIn(near)} in.`);
      stat = { t: 'prob', thr: near };
    }
  }
  const list = C.validHours(S.ix, stat, win, maxHour());
  return { stat, win, v: C.nearest(list, v), list };
}
async function select(stat, win, v, opts = {}) {
  const s = settle(stat, win, v);
  S.stat = s.stat; S.win = s.win; S.v = s.v; S.valid = s.list;
  if (isSnow()) { S.snowStat = s.stat; S.snowWin = s.win; }
  syncControls();
  await show(opts);
}
async function show(opts = {}) {
  const seq = ++S.seq, plan = C.plan(S.ix, S.stat, S.win, S.v, S.varKey);
  if (!plan) return;
  $('#loading').style.display = 'block';
  try {
    const vals = await compose(plan);
    if (seq !== S.seq) return;
    S.cur = { vals, plan, kind: kindOf(), v: S.v };
    let mx = 0; for (let i = 0; i < vals.length; i++) if (vals[i] > mx) mx = vals[i];
    S.cur.max = mx;
    render(); legend(plan, mx); timeLabel(); saveHash();
    if (S.point) drawPoint();
    preload(plan);
  } catch (e) {
    console.error(e);
    if (seq === S.seq) toast('Could not load this map: ' + e.message);
  } finally { if (seq === S.seq) $('#loading').style.display = 'none'; }
}
/** While the map is on screen, fetch the frames of the next hour so playing is smooth. */
function preload(plan) {
  const i = S.valid.indexOf(S.v), nx = S.valid[i + 1];
  if (nx == null) return;
  const p2 = C.plan(S.ix, S.stat, S.win, nx, S.varKey);
  if (p2) p2.parts.forEach((p) => Store.frame(p.ds, p.h).catch(() => {}));
}
function timeLabel() {
  const v = S.v, end = at(v);
  $('#tlHour').textContent = `Hour ${v} · ${fmtDay.format(end)}`;
  $('#tlValid').innerHTML = spanHtml(v);
  const sl = $('#slider'); sl.max = Math.max(0, S.valid.length - 1); sl.value = Math.max(0, S.valid.indexOf(S.v));
}

// ================================================================================== controls
function buildStatMenu() {
  if (!isSnow()) return;
  const sel = $('#selStat'), spec = WIN[S.win], thr = spec.prob ? (S.ix.thr[spec.len] || []) : [];
  let h = `<optgroup label="Mean"><option value="mean">Mean (expected snowfall)</option></optgroup><optgroup label="Percentile">`;
  for (const p of C.PCTS) h += `<option value="p${String(p).padStart(2, '0')}">${C.ordinal(p)} percentile</option>`;
  h += `</optgroup><optgroup label="Chance of at least">`;
  if (!spec.prob) h += '<option disabled>Only for 1, 6, 24, 48, 72 hour</option>';
  thr.forEach((t) => { h += `<option value="${C.statKey({ t: 'prob', thr: t })}">Chance of at least ${C.fmtIn(t)} in</option>`; });
  sel.innerHTML = h + '</optgroup>';
}
function syncControls() {
  const V = VARS[S.varKey];
  $('#selVar').value = S.varKey;
  $('#selWin').innerHTML = V.wins.map((k) => `<option value="${k}">${WIN[k].label}</option>`).join('');
  $('#ctlStat').hidden = !isSnow(); $('#ctlWin').hidden = V.wins.length < 2;          // one field, one time step: nothing to choose
  buildStatMenu();
  if (isSnow()) $('#selStat').value = C.statKey(S.stat);
  $('#selWin').value = S.win;
  const sl = $('#slider'); sl.max = Math.max(0, S.valid.length - 1); sl.value = Math.max(0, S.valid.indexOf(S.v));
}
function step(d) {
  const i = clamp(S.valid.indexOf(S.v) + d, 0, S.valid.length - 1);
  if (S.valid[i] !== S.v) { S.v = S.valid[i]; show(); }
}
function play(on) {
  S.playing = on; $('#btnPlay').innerHTML = on ? '&#10074;&#10074;' : '&#9654;'; $('#btnPlay').setAttribute('aria-label', on ? 'Pause' : 'Play');
  clearInterval(play.t);
  if (on) play.t = setInterval(() => { const i = S.valid.indexOf(S.v); if (i >= S.valid.length - 1) { S.v = S.valid[0]; } else S.v = S.valid[i + 1]; show(); }, 750);
}
const POPS = ['#popInfo', '#popLayers', '#popDisplay', '#popHelp'], POP_BTN = { '#popInfo': '#btnInfo', '#popLayers': '#btnLayers', '#popDisplay': '#btnDisplay', '#popHelp': '#btnHelp' };
function pop(id, on) {
  for (const p of POPS) { const open = p === id && on; $(p).hidden = !open; const b = $(POP_BTN[p]); if (b) b.setAttribute('aria-expanded', open ? 'true' : 'false'); }
  const narrow = matchMedia('(max-width: 760px)').matches;
  $('#scrim').style.display = on && narrow ? 'block' : 'none';
  if (on && id === '#popInfo') $('#about').innerHTML = aboutHtml();
}
function wire() {
  $('#selStat').addEventListener('change', (e) => select(C.parseStat(e.target.value), S.win, S.v));
  $('#selWin').addEventListener('change', (e) => select(S.stat, e.target.value, S.v));
  $('#selVar').addEventListener('change', (e) => {          // back to snowfall: the statistic and period it had
    S.varKey = e.target.value;
    if (isSnow()) select(S.snowStat, S.snowWin, S.v); else select({ t: 'mean' }, S.win, S.v);
  });
  $('#slider').addEventListener('input', (e) => { S.v = S.valid[+e.target.value]; show(); });
  $('#btnPrev').addEventListener('click', () => step(-1));
  $('#btnNext').addEventListener('click', () => step(1));
  $('#btnPlay').addEventListener('click', () => play(!S.playing));
  for (const id of POPS) {
    const b = $(POP_BTN[id]);
    b.addEventListener('click', (e) => { e.stopPropagation(); pop(id, $(id).hidden); });
    $(id).querySelector('.popclose').addEventListener('click', () => pop(id, false));
  }
  $('#scrim').addEventListener('click', () => pop(null, false));
  document.addEventListener('keydown', (e) => {
    const tag = (e.target.tagName || '').toLowerCase();
    if (e.key === 'Escape') { pop(null, false); $('#point').hidden = true; S.point = null; return; }
    if (tag === 'select' || tag === 'input' && e.target.type !== 'range') return;
    if (e.key === 'ArrowRight' && tag !== 'input' && !e.target.closest('#map')) step(1);
    else if (e.key === 'ArrowLeft' && tag !== 'input' && !e.target.closest('#map')) step(-1);
    else if (e.key === ' ' && tag !== 'button') { e.preventDefault(); play(!S.playing); }
    else if (e.key === ',') step(-1); else if (e.key === '.') step(1);
  });
  $('#btnTheme').addEventListener('click', () => setTheme(S.theme === 'dark' ? 'light' : 'dark'));
  $('#chkStates').addEventListener('change', (e) => { S.states = e.target.checked; BM.set({ states: S.states }); saveHash(); });
  $('#chkCounties').addEventListener('change', (e) => { S.counties = e.target.checked; BM.set({ counties: S.counties }); saveHash(); });
  $('#chkLabels').addEventListener('change', (e) => { S.labels = e.target.checked; BM.set({ labels: S.labels }); saveHash(); });
  $('#chkShore').addEventListener('change', (e) => { S.shore = e.target.checked; BM.set({ shore: S.shore }); saveHash(); });
  $('#chkStations').addEventListener('change', (e) => { S.stations = e.target.checked; BM.redraw(); drawStations(); saveHash(); });
  $('#chkScale').addEventListener('change', (e) => { setScale(e.target.checked); saveHash(); });
  $('#rngOpacity').addEventListener('input', (e) => { S.opacity = +e.target.value / 100; if (wx) wx.raster.style.opacity = S.opacity; saveHash(); });
  $('#chkSmooth').addEventListener('change', (e) => { S.smooth = e.target.checked; render(); saveHash(); });
  $('#btnPng').addEventListener('click', exportPng);
  $('#pointClose').addEventListener('click', () => { $('#point').hidden = true; S.point = null; });
}
function setTheme(t) {
  S.theme = t; document.body.classList.toggle('dark', t === 'dark'); $('#btnTheme').textContent = t === 'dark' ? 'Light' : 'Dark';
  BM.set({ theme: t }); try { localStorage.setItem('nbm-theme', t); } catch (e) { /* private mode */ }
  if (map && S.cur) drawStations();
  saveHash();
}
function setScale(on) {
  S.scale = on;
  if (on && !scaleCtl) { scaleCtl = L.control.scale({ imperial: true, metric: false, position: 'bottomright' }); scaleCtl.addTo(map); }
  else if (!on && scaleCtl) { scaleCtl.remove(); scaleCtl = null; }
}

// ================================================================================== hash
function saveHash() {
  clearTimeout(saveHash.t);
  saveHash.t = setTimeout(() => {
    if (!map || !S.man) return;
    const c = map.getCenter(), ov = (S.states ? 's' : '') + (S.counties ? 'c' : '') + (S.labels ? 'n' : '') + (S.shore ? '' : 'x') + (S.scale ? 'k' : '') + (S.stations ? 't' : '');
    const h = `e=${S.varKey}&s=${C.statKey(S.stat)}&w=${S.win}&h=${S.v}&o=${Math.round(S.opacity * 100)}&sm=${S.smooth ? 1 : 0}&ov=${ov}&d=${S.theme === 'dark' ? 1 : 0}&view=${c.lat.toFixed(3)},${c.lng.toFixed(3)},${map.getZoom()}`;
    try { history.replaceState(null, '', '#' + h); } catch (e) { /* sandboxed frame */ }
  }, 250);
}
function loadHash() {
  const o = {};
  for (const kv of location.hash.replace(/^#/, '').split('&')) { const [k, v] = kv.split('='); if (k) o[k] = decodeURIComponent(v || ''); }
  return o;
}

// ================================================================================== hover and point panel
let hoverLL = null, hoverPt = null, tipTouch = false, tipTimer = 0;
function cellAt(lat, lon) {
  const f = C.cellOf(S.G, lat, lon), i = Math.round(f.fi), j = Math.round(f.fj);
  return i < 0 || j < 0 || i >= S.G.nx || j >= S.G.ny ? -1 : j * S.G.nx + i;
}
function fmtVal(v, kind) {
  if (kind === 'prob') return v + '%';
  if (isWind(kind)) return v + ' mph';
  if (kind === 'qpf') return v === 0 ? '0 in' : (v / 100).toFixed(2) + ' in';
  if (v === 0) return '0 in';
  return v < 10 ? 'Under 0.1 in' : (v / 100).toFixed(1) + ' in';
}
function refreshTip() {
  const tip = $('#tip');
  if (!S.cur || !hoverLL) { tip.style.display = 'none'; return; }
  const idx = cellAt(hoverLL.lat, hoverLL.lng);
  if (idx < 0) { tip.style.display = 'none'; return; }
  const v = S.cur.vals[idx];
  tip.innerHTML = `<b>${fmtVal(v, S.cur.kind)}</b><small>${isSnow() ? `${C.statLabel(S.stat)} · ${period()}` : productTitle()}</small>`;
  tip.style.display = 'block';
  const w = $('#mapwrap').getBoundingClientRect(), m = $('#map').getBoundingClientRect(), x = hoverPt.x + (m.left - w.left) + 14, y = hoverPt.y + (m.top - w.top) + 14;
  const tw = tip.offsetWidth, th = tip.offsetHeight;
  tip.style.left = Math.min(x, w.width - tw - 6) + 'px'; tip.style.top = Math.min(y, w.height - th - 6) + 'px';
}
async function drawPoint() {
  const p = S.point; if (!p) return;
  const panel = $('#point'), body = $('#pointBody'), seq = S.seq, v = S.v, win = S.win;
  panel.hidden = false;
  $('#pointTitle').textContent = `${isSnow() ? period() : productTitle()} · ${p.lat.toFixed(2)}°N, ${Math.abs(p.lng).toFixed(2)}°W`;
  if (!isSnow()) {          // one value, from the map on screen
    const val = S.cur && S.cur.vals ? S.cur.vals[p.idx] : null;
    body.innerHTML = val == null ? '' : `<div class="pr"><span><b>${fmtVal(val, S.cur.kind)}</b></span></div><div class="sub" style="margin-top:4px">${spanHtml(v)}</div>`;
    return;
  }
  body.innerHTML = '<span class="sub">Loading the distribution&hellip;</span>';
  const read = async (stat) => {
    const pl = C.plan(S.ix, stat, win, v, 'snow'); if (!pl) return null;
    const fr = await Promise.all(pl.parts.map((q) => Store.frame(q.ds, q.h, false)));
    let s = 0; for (const f of fr) s += f[p.idx];
    return { v: s, native: pl.native };
  };
  try {
    const pcts = await Promise.all(C.PCTS.map((q) => read({ t: 'pct', p: q })));
    const mean = await read({ t: 'mean' });
    const thrs = WIN[win].prob ? (S.ix.thr[WIN[win].len] || []) : [], prob = thrs.length ? await Promise.all(thrs.map((t) => read({ t: 'prob', thr: t }))) : null;
    if (S.point !== p || S.v !== v || S.win !== win) return;
    const hasP = pcts.every(Boolean);
    let html = '';
    if (hasP) html += distSvg(pcts.map((x) => x.v / 100), mean ? mean.v / 100 : null, S.stat.t === 'pct' ? C.PCTS.indexOf(S.stat.p) : -1);
    else html += '<div class="sub">No percentile field covers this window at this hour, so only the mean is shown.</div>';
    html += `<div class="pr">${mean ? `<span><b>Mean:</b> ${(mean.v / 100).toFixed(1)} in</span>` : ''}${hasP ? `<span><b>Median:</b> ${(pcts[C.PCTS.indexOf(50)].v / 100).toFixed(1)} in</span><span><b>90th:</b> ${(pcts[C.PCTS.indexOf(90)].v / 100).toFixed(1)} in</span><span><b>10th:</b> ${(pcts[C.PCTS.indexOf(10)].v / 100).toFixed(1)} in</span>` : ''}</div>`;
    if (prob && prob.every(Boolean)) {
      html += `<div class="pr">${thrs.map((t, k) => `<span>≥${C.fmtIn(t)} in: <b>${prob[k].v}%</b></span>`).join('')}</div>`;
    }
    html += `<div class="sub" style="margin-top:4px">${spanHtml(v)}</div>`;
    body.innerHTML = html;
  } catch (e) { console.error(e); if (seq === S.seq || true) body.innerHTML = '<span class="sub">Could not read the distribution here.</span>'; }
}
function distSvg(vals, mean, sel) {
  const W = 340, H = 150, L = 34, R = 8, T = 8, B = 24, n = vals.length, top = Math.max(1, Math.ceil(Math.max(...vals, mean || 0) * 1.1 * 2) / 2);
  const x = (k) => L + (W - L - R) * k / (n - 1), y = (q) => T + (H - T - B) * (1 - q / top);
  let s = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Snowfall by percentile at this point">`;
  const ticks = [0, top / 2, top];
  for (const t of ticks) s += `<line x1="${L}" x2="${W - R}" y1="${y(t)}" y2="${y(t)}" stroke="currentColor" opacity=".15"/><text x="${L - 4}" y="${y(t) + 4}" font-size="10" text-anchor="end" fill="currentColor" opacity=".7">${C.fmtIn(+t.toFixed(1))}</text>`;
  s += vals.map((q, k) => `<rect x="${x(k) - 7}" y="${y(q)}" width="14" height="${Math.max(0, y(0) - y(q))}" fill="${barColor(q)}" opacity="${k === sel ? 1 : .85}" ${k === sel ? 'stroke="currentColor" stroke-width="1.6"' : ''}/>`).join('');
  if (mean != null) s += `<line x1="${L}" x2="${W - R}" y1="${y(mean)}" y2="${y(mean)}" stroke="currentColor" stroke-dasharray="4 3" stroke-width="1.4"/><text x="${L + 3}" y="${y(mean) - 3}" font-size="10" text-anchor="start" fill="currentColor">mean ${mean.toFixed(1)} in</text>`;
  s += C.PCTS.map((p, k) => (k % 2 === 0 || p === 99 ? `<text x="${x(k)}" y="${H - 8}" font-size="9.5" text-anchor="middle" fill="currentColor" opacity=".75">${p}</text>` : '')).join('');
  return s + `<text x="${(L + W - R) / 2}" y="${H - 0.5}" font-size="9.5" text-anchor="middle" fill="currentColor" opacity=".6">percentile</text></svg>`;
}
function barColor(inches) {
  const cin = Math.round(inches * 100);
  if (cin < 10) return 'rgba(128,140,152,.45)';
  const px = LUTS.snow[Math.min(cin, C.CIN_MAX)];
  return `rgb(${px & 255},${(px >>> 8) & 255},${(px >>> 16) & 255})`;
}

// ================================================================================== about and help
function aboutHtml() {
  if (!S.man) return '';
  const st = S.stat, w = S.win, plan = S.cur && S.cur.plan, d = derivation(plan), run = at(0);
  let h = `<p><b>${productTitle()}</b>, NBM run ${z(run)} ${new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(run)}.</p>`;
  if (!isSnow()) {
    const last = (ds) => Math.max(...(S.ix.sets[ds] || [0]));
    if (S.varKey === 'qpf') h += `<p>NBM's liquid precipitation (QPF) forecast: the water content of rain, snow and ice. NBM publishes it as one forecast field, with no percentiles, for 1-hour windows (every hour to hour ${last('q1.mean')}) and 6-hour windows (to hour ${last('q6.mean')}). ${d ? d.long : 'This is a published NBM field, drawn cell for cell.'}</p>`;
    else if (S.varKey === 'gswath') h += `<p>The highest NBM 10 m wind gust forecast at any valid hour from hour 1 up to the hour shown, in each grid cell (a swath: where the strongest gusts are expected to occur at some point). It only looks at the hours NBM publishes (hourly to hour 48, then every 3 hours, every 6 late in the run), so a brief peak between two of those hours is not included and the true maximum can be higher. It never decreases as the hour advances. It is a model forecast, not an observation.</p>`;
    else h += `<p>NBM's ${S.varKey === 'gust' ? 'wind gust' : 'wind speed'} forecast at 10 m (33 ft) above the ground, valid at the hour shown: one forecast field with no percentiles, hourly to hour 48, then every 3 hours (every 6 late in the run) to hour ${last('wind.inst')}. ${S.varKey === 'gust' ? 'Gust is the peak short-lived speed, not the sustained wind.' : 'Wind speed is the sustained speed, not the gust.'} It is a model forecast, not an observation.</p>`;
    h += `<h4>Data</h4><p>${SOURCE}. Run ${z(at(0))}. Built ${new Date(S.man.generated).toLocaleString()}.</p>`;
    return h;
  }
  if (st.t === 'mean') h += '<p>The <b>mean</b> is the probability-weighted average snowfall: the single best number if you could only have one, and the one statistic published for every window.</p>';
  else if (st.t === 'pct') h += `<p>The <b>${C.ordinal(st.p)} percentile</b> is the snowfall that NBM expects to be exceeded ${100 - st.p}% of the time. ${st.p < 50 ? 'Low percentiles are the "it could turn out less" cases.' : st.p > 50 ? 'High percentiles are the "it could turn out more" cases, the ones to plan a worst reasonable case around.' : 'The median is the middle outcome: half the blend\'s outcomes are above it, half below.'}</p>`;
  else h += '<p>The <b>chance of at least</b> map is NBM\'s own probability that the window\'s snowfall reaches the amount, as published.</p>';
  if (d) h += `<p>${d.long}</p>`;
  else if (plan) h += `<p>This is a published NBM field, drawn cell for cell.</p>`;
  const mx = (ds) => Math.max(...(S.ix.sets[ds] || [0]));
  h += `<h4>Data</h4><p>${SOURCE}. Run ${z(at(0))}. Published here: 1-hour windows to hour ${mx('w1.p50')}, 6-hour to ${mx('w6.p50')}, 24, 48 and 72-hour windows to ${mx('w72.p50')}. Percentiles are only drawn where NBM publishes them, so a 24, 48 or 72-hour window has none at some hours (the slider skips them). Running Total adds the means. Past hour ${mx('w72.mean')} the only snowfall field NBM publishes is the 6-hour mean, to hour ${mx('w6.mean')}; it comes from the 00/06/12/18Z run an hour earlier (${S.man.run.companion || 'n/a'}), whose windows cover the same clock hours. Windows of 6 hours and longer begin one hour before the run time. Built ${new Date(S.man.generated).toLocaleString()}.</p>`;
  return h;
}
function helpHtml() {
  return `<p><b>What this is.</b> The National Blend of Models (NBM) snowfall forecast, shown the way NBM publishes it: not one number per grid cell, but a range of outcomes (15 percentiles from 1st to 99th, the mean, and the chance of reaching set amounts). The Variable menu also draws NBM's liquid precipitation (QPF), wind speed and wind gust.</p>
<h4>QPF, Wind Speed And Wind Gust</h4><ul><li><b>QPF</b> is published as a single forecast field (no percentiles or chances) for 1-hour windows, every hour, and 6-hour windows. The 1 and 6-hour maps are those fields as published. <b>24, 48 and 72-hour QPF and the Running Total are sums of 6-hour windows</b> (the Running Total starts with the 1-hour windows of hours 1 to 5, so it begins at the run time), because NBM does not publish longer QPF windows. The legend says how many pieces were added.</li><li><b>Wind speed and gust</b> are the values at the valid hour at 10 m (33 ft), in miles per hour: every hour to hour 48, then every 3 hours, then every 6. They have no accumulation period.</li><li><b>Running Max Wind Gust</b> is the highest gust forecast at any published valid hour from hour 1 to the hour shown, in each grid cell. It never decreases. Only the published hours are sampled (hourly to 48, then every 3 or 6 hours), so a brief peak between them is missed and the real maximum can be higher.</li></ul>
<h4>Accumulation Periods</h4><ul><li><b>1, 6, 24, 48 and 72 Hours</b> are NBM's own fields, drawn as published: 15 percentiles, the mean and the chance of at least set amounts. Nothing is added up or filled in, so the slider only lands on hours where NBM publishes that window.</li><li><b>Running Total</b> starts at the first window (one hour before the run time) and adds NBM's 6-hour mean fields, so it never decreases. Its percentiles are NBM's own and exist only at hours 5, 23, 47 and 71.</li></ul>
<h4>Using the map</h4><ul><li>Click the map for the distribution of outcomes at that point (snowfall) or the value there (QPF, wind, gust).</li><li>Left and right arrow keys step the hour, space plays. The slider only lands on hours where the window exists.</li><li>PNG saves the view with title, legend and credit.</li></ul>
<h4>Station Values</h4><p>The number beside each dot is the NBM value at the grid cell nearest an active ASOS or AWOS station, for the statistic, period and hour on screen. It is a forecast grid value, not an observation or a station-adjusted forecast. For snowfall, T means under 0.1 in. Crowded labels are skipped and appear as you zoom in. Turn them off under Layers.</p>
<h4>Colors</h4><p>Snowfall uses the NWS Boston/Taunton total snowfall legend (the same as the RRFS+HRRR Winter Weather Blender Tool). Chance maps use the blue-purple ramp, drawn from 5%. QPF uses the NWS Boston/Taunton total precipitation legend, drawn from 0.01 in. Wind speed uses the 11-class wind legend (5 to 70 mph, nothing drawn below 5 mph). Wind gust and the running max gust use the 17-class NWS Portland/Gray maximum wind gust legend (0 to 150 mph). Wind speed and gust have different legends, so read the legend, not the color alone.</p>
<p class="fine">${SOURCE}. ${CREDIT}.</p>`;
}

// ================================================================================== PNG
async function exportPng() {
  if (!S.cur) return;
  const m = $('#map'), mr = m.getBoundingClientRect(), sc = 2, W = Math.round(mr.width), H = Math.round(mr.height);
  const out = document.createElement('canvas'); out.width = W * sc; out.height = H * sc;
  const ctx = out.getContext('2d'); ctx.scale(sc, sc);
  const dark = S.theme === 'dark', fam = '"Segoe UI", system-ui, Arial, sans-serif', ink = dark ? '#f2f5f8' : '#111820', mute = dark ? '#a9b4bf' : '#55606b', panel = dark ? 'rgba(20,26,34,.92)' : 'rgba(255,255,255,.93)';
  ctx.fillStyle = dark ? '#0d1721' : '#cfe0ec'; ctx.fillRect(0, 0, W, H);
  const put = (c, alpha = 1) => { const r = c.getBoundingClientRect(); ctx.globalAlpha = alpha; ctx.drawImage(c, r.left - mr.left, r.top - mr.top, r.width, r.height); ctx.globalAlpha = 1; };
  map.getPane('base').querySelectorAll('canvas').forEach((c) => put(c));
  put(wx.raster, S.opacity);
  map.getPane('bnd').querySelectorAll('canvas').forEach((c) => put(c));
  if (S.stations) map.getPane('stn').querySelectorAll('canvas').forEach((c) => put(c));
  const { from, to } = windowSpan(S.v), a = at(from), b = at(to);
  const title = productTitle(), sub = `${isInst() ? 'Valid ' + fmtDay.format(b) + ' (' + z(b) + ')' : isMax() ? `Highest Gust ${fmtDay.format(a)} (${z(a)}) to ${fmtDay.format(b)} (${z(b)})` : `${fmtDay.format(a)} (${z(a)}) to ${fmtDay.format(b)} (${z(b)})`} · NBM ${z(at(0))} ${new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(at(0))} Run`;
  const d = derivation(S.cur.plan);
  ctx.font = `700 17px ${fam}`; const w1 = ctx.measureText(title).width; ctx.font = `13px ${fam}`; const w2 = ctx.measureText(sub).width; ctx.font = `12px ${fam}`; const w3 = d ? ctx.measureText(d.short).width : 0;
  const k = Math.min(1, (W - 44) / Math.max(w1, w2, w3));          // a long line is made smaller so it stays inside the box on a narrow screen
  const bx = 10, by = 10, bw = Math.min(W - 20, Math.max(w1, w2, w3) * k + 24), bh = d ? 70 : 52;
  ctx.fillStyle = panel; ctx.beginPath(); ctx.roundRect(bx, by, bw, bh, 8); ctx.fill();
  ctx.fillStyle = ink; ctx.font = `700 ${17 * k}px ${fam}`; ctx.fillText(title, bx + 12, by + 23);
  ctx.fillStyle = mute; ctx.font = `${13 * k}px ${fam}`; ctx.fillText(sub, bx + 12, by + 43);
  if (d) { ctx.fillStyle = mute; ctx.font = `${12 * k}px ${fam}`; ctx.fillText(d.short, bx + 12, by + 62); }
  // legend
  const kind = S.cur.kind, cls = C.legendClasses(kind), cw = Math.min(36, (W - 60) / cls.length), lh = 12, lx = 10, ly = W < 700 ? H - 112 : H - 62, lw = cls.length * cw + 20;
  ctx.fillStyle = panel; ctx.beginPath(); ctx.roundRect(lx, ly - 30, lw, 62, 8); ctx.fill();
  ctx.fillStyle = ink; ctx.font = `600 12px ${fam}`; ctx.fillText(kind === 'snow' ? 'Snowfall (Inches)' : kind === 'qpf' ? 'QPF (Inches)' : isWind(kind) ? `${VARS[S.varKey].label} (Mph)` : 'Chance (Percent)', lx + 10, ly - 13);
  cls.forEach((c, k) => { ctx.fillStyle = c.color; ctx.fillRect(lx + 10 + k * cw, ly - 4, cw, lh); });
  ctx.fillStyle = ink; ctx.font = `11px ${fam}`; ctx.textAlign = 'center';
  cls.forEach((c, k) => cw >= 26 || k % 2 === 0 ? ctx.fillText((kind === 'prob' ? c.lo + '%' : c.lo) + (k === cls.length - 1 ? '+' : ''), lx + 10 + k * cw, ly + 22) : 0);          // a phone-width picture labels every other class of a long legend
  ctx.textAlign = 'left';
  // credit
  ctx.font = `12px ${fam}`; const cr = [SOURCE, CREDIT], cwid0 = Math.max(...cr.map((t) => ctx.measureText(t).width)), ck = Math.min(1, (W - 40) / cwid0); ctx.font = `${12 * ck}px ${fam}`; const cwid = cwid0 * ck;
  ctx.fillStyle = panel; ctx.beginPath(); ctx.roundRect(W - cwid - 28, H - 48, cwid + 18, 40, 6); ctx.fill();
  ctx.fillStyle = mute; cr.forEach((t, k) => ctx.fillText(t, W - cwid - 19, H - 30 + k * 16));
  out.toBlob((blob) => {
    const a2 = document.createElement('a'); a2.href = URL.createObjectURL(blob);
    a2.download = `nbm-${isSnow() ? 'snowfall-' + C.statKey(S.stat) + '-' + S.win : S.varKey + (isInst() || isMax() ? '' : '-' + S.win)}-f${String(S.v).padStart(3, '0')}.png`; document.body.appendChild(a2); a2.click(); a2.remove();
    setTimeout(() => URL.revokeObjectURL(a2.href), 4000);
  }, 'image/png');
}

// ================================================================================== startup
function initMap(h) {
  map = L.map('map', { zoomControl: true, zoomSnap: 0.5, zoomDelta: 0.5, wheelPxPerZoomLevel: 90, zoomAnimation: false, fadeAnimation: false, markerZoomAnimation: false, minZoom: 5, maxZoom: 10, preferCanvas: true, attributionControl: true });
  for (const [n, zi] of [['base', 200], ['wx', 250], ['bnd', 300], ['stn', 320]]) { const p = map.createPane(n); p.style.zIndex = zi; if (n !== 'base') p.style.pointerEvents = 'none'; }
  map.attributionControl.setPrefix(false);
  map.attributionControl.addAttribution(`${CREDIT} · <a href="https://www.naturalearthdata.com/">Natural Earth</a>, US Census Bureau, <a href="https://www.geonames.org/">GeoNames</a> · Stations: <a href="https://mesonet.agron.iastate.edu/">Iowa Environmental Mesonet</a> · NBM data: NOAA/NWS`);
  BM.init(map);
  const v = (h.view || '').split(',').map(Number);
  if (v.length === 3 && v.every(Number.isFinite)) map.setView([v[0], v[1]], v[2]); else map.fitBounds([[38.9, -80.8], [47.5, -66.5]]);
  map.setMaxBounds([[36.0, -83.0], [50.5, -60.0]]);
  wx = createWxLayer();
  map.on('moveend', () => { render(); saveHash(); });
  let rz = 0; map.on('resize', () => { clearTimeout(rz); rz = setTimeout(render, 140); });
  let rq = null, dragging = false;
  map.on('mousemove', (e) => { if (dragging) return; tipTouch = false; hoverLL = e.latlng; hoverPt = e.containerPoint; if (rq) return; rq = requestAnimationFrame(() => { rq = null; refreshTip(); }); });
  map.on('mouseout', () => { if (!tipTouch) $('#tip').style.display = 'none'; });
  map.on('dragstart zoomstart', () => { dragging = true; $('#tip').style.display = 'none'; });
  map.on('dragend zoomend', () => { dragging = false; });
  map.on('click', (e) => {
    if (!S.G) return;
    const idx = cellAt(e.latlng.lat, e.latlng.lng);
    if (matchMedia('(pointer: coarse)').matches) { tipTouch = true; hoverLL = e.latlng; hoverPt = e.containerPoint; refreshTip(); clearTimeout(tipTimer); tipTimer = setTimeout(() => { $('#tip').style.display = 'none'; }, 5000); }
    if (idx < 0) return;
    S.point = { lat: e.latlng.lat, lng: e.latlng.lng, idx };
    drawPoint();
  });
}

async function boot() {
  const h = loadHash();
  let theme = h.d === '1' ? 'dark' : 'light';
  try { if (h.d == null) theme = localStorage.getItem('nbm-theme') || 'light'; } catch (e) { /* private mode */ }
  if (h.o) S.opacity = clamp(+h.o / 100, 0.3, 1); $('#rngOpacity').value = Math.round(S.opacity * 100);
  if (h.sm === '1') { S.smooth = true; $('#chkSmooth').checked = true; }
  if (h.ov != null) { S.states = h.ov.includes('s'); S.counties = h.ov.includes('c'); S.labels = h.ov.includes('n'); S.shore = !h.ov.includes('x'); S.scale = h.ov.includes('k'); S.stations = h.ov.includes('t'); }
  $('#chkStates').checked = S.states; $('#chkCounties').checked = S.counties; $('#chkLabels').checked = S.labels; $('#chkShore').checked = S.shore; $('#chkScale').checked = S.scale; $('#chkStations').checked = S.stations;
  initMap(h);
  setTheme(theme);
  BM.set({ states: S.states, counties: S.counties, labels: S.labels, shore: S.shore, vector: true, theme });
  BM.load('basemap.json?v=' + window.BUILD);
  setScale(S.scale);
  $('#helpBody').innerHTML = helpHtml();
  wire();
  $('#selVar').innerHTML = Object.values(VARS).map((x) => `<option value="${x.key}">${x.label}</option>`).join('');

  let man;
  try {
    const r = await fetch(DATA + 'manifest.json?_=' + Date.now(), { cache: 'no-store' });
    if (!r.ok) throw new Error('manifest ' + r.status);
    man = await r.json();
  } catch (e) { console.error(e); $('#nodata').style.display = 'flex'; $('#runinfo').textContent = 'No data'; return; }
  if (typeof DecompressionStream === 'undefined') { $('#nodata').style.display = 'flex'; $('#nodata').textContent = 'This browser is too old to read the data files. Use a current Chrome, Edge, Safari or Firefox.'; return; }
  S.man = man; S.ix = C.index(man); S.G = C.makeGrid(man.grid); S.T0 = new Date(man.run.cycle);
  try { const rs = await fetch(DATA + 'stations.json?g=' + encodeURIComponent(man.generated)); if (rs.ok) { S.stn = (await rs.json()).stations.map((q) => ({ id: q[0], name: q[1], lat: q[2], lon: q[3] })); BM.redraw(); } } catch (e) { /* no station labels */ }
  const lastH = Math.max(...man.run.hours);
  $('#runinfo').textContent = `NBM ${z(S.T0)} ${new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(S.T0)} Run · To Hour ${lastH} · Built ${new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(man.generated))}`;
  if (VARS[h.e]) S.varKey = h.e;
  const stat = C.parseStat(h.s) || S.stat, win = C.WIN_BY[h.w] ? h.w : S.win, v = h.h ? +h.h : 24;
  if (isSnow()) { S.snowStat = stat; S.snowWin = win; }
  await select(stat, win, v);
}
boot();
})();
