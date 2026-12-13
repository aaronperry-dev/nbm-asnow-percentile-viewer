"""Build the data files of the NBM Snowfall Percentile Viewer from NOAA's National Blend of Models on AWS.

    python build.py --out site/data [--procs 4] [--from-live https://user.github.io/repo] [--domain northeast] [--cycle 2026121112]

What it does
  1. Picks the newest 01/07/13/19Z run (the ones with the full winter snowfall suite) whose last 6-hour window, ending at forecast hour 137, is out, or the run named with --cycle.
  2. For every forecast hour at which a window ends, reads that hour's snowfall (ASNOW) index and downloads the messages of the windows ending there (1, 6, 24, 48 and 72 hours long),
     with one HTTP Range request per run of neighbouring messages.
  3. Decodes each message, crops it to the domain, stores it as hundredths of an inch (u16) or whole percent (u8), and packs every frame as its own gzip member.
  3b. Past hour 137 the full-suite runs have no snowfall.  The only field that goes on is the 6-hour mean (to hour 264) in the 00/06/12/18Z run one hour earlier, whose windows cover the
     same clock hours; those frames are stored under this run's hour numbers (its hour minus 1) in the w6.mean file.
  3c. The same files also give the 1 and 6-hour QPF (q1.mean, q6.mean, hundredths of an inch), the 10 m wind and gust (wind.inst, gust.inst, whole mph) and, from the gust, the running
     maximum (gswath.inst: the highest gust of any published hour 1..v).  The companion run supplies these past hour 137 too.
  4. Writes one file per statistic and window length ("w24.p50.bin" = every 24-hour frame of the 50th percentile) plus manifest.json, which holds the grid, the file list and each frame's
     end hour and byte range.  A frame's window starts at its end hour minus the window length.

--from-live: a scheduled poll passes the site's address.  If that site already has this run with every forecast hour that NOAA has published, nothing is built and "built=false" goes to
$GITHUB_OUTPUT, so the deploy is skipped.  A push or a manual run builds everything.
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import time
from concurrent.futures import ProcessPoolExecutor, ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import requests

import nbm

FORMAT = 3
RETRIES = 4
UA = {"User-Agent": "nbm-snowfall-percentile-viewer (github.com/aaronperry-dev)"}


# ------------------------------------------------------------------------------------------------------ network
def _get(sess: requests.Session, url: str, headers: dict | None = None, timeout: int = 120) -> requests.Response:
    last = None
    for k in range(RETRIES):
        try:
            r = sess.get(url, headers={**UA, **(headers or {})}, timeout=timeout)
            if r.status_code in (200, 206):
                return r
            last = RuntimeError(f"{r.status_code} {url}")
            if r.status_code in (403, 404):          # not there (yet): do not hammer
                break
        except requests.RequestException as e:
            last = e
        time.sleep(1.5 * (k + 1))
    raise last if last else RuntimeError(url)


def fetch_idx(sess, cycle, fh) -> list[nbm.Msg] | None:
    try:
        return nbm.parse_idx(_get(sess, nbm.url(cycle, fh) + ".idx", timeout=60).text)
    except Exception:
        return None


def pick_cycle(sess, forced: str | None):
    """The cycle to build, and the forecast hours (with messages) it has so far."""
    if forced:
        cands = [datetime.strptime(forced, "%Y%m%d%H").replace(tzinfo=timezone.utc)]
    else:
        cands = nbm.candidate_cycles()
    for c in cands:
        last = fetch_idx(sess, c, nbm.LAST_HOUR)
        if last and any(m.kind == "pct" and m.length == 6 and m.t1 == nbm.LAST_HOUR for m in last):
            return c
        print(f"cycle {nbm.cycle_id(c)}: forecast hour {nbm.LAST_HOUR} is not out yet", flush=True)
    return None


def available_hours(cycle, procs: int = 16):
    """{forecast hour: its wanted messages} for every hour of the run that has been published."""
    hours = nbm.FETCH_HOURS
    out = {}
    with ThreadPoolExecutor(procs) as ex, requests.Session() as sess:
        futs = {ex.submit(fetch_idx, sess, cycle, h): h for h in hours}
        for f in as_completed(futs):
            ms = f.result()
            if ms:
                w = nbm.wanted(ms, futs[f])
                if w:
                    out[futs[f]] = w
    return dict(sorted(out.items()))


def available_ext(cycle, procs: int = 16):
    """{companion forecast hour: its messages} past hour 137, from the run one hour before: the 6-hour snowfall mean and 6-hour QPF, and the wind and gust.  Hours the file does not have yet are left out."""
    comp = nbm.companion(cycle)
    out = {}
    with ThreadPoolExecutor(procs) as ex, requests.Session() as sess:
        futs = {ex.submit(fetch_idx, sess, comp, h): h for h in nbm.EXT_FETCH}
        for f in as_completed(futs):
            ms = f.result()
            if ms:
                w = [m for m in nbm.wanted(ms, futs[f]) if (m.var in ("ASNOW", "APCP") and m.kind == "mean" and m.length == 6) or m.var in ("WIND", "GUST")]
                if w:
                    out[futs[f]] = w
    return dict(sorted(out.items()))


# ------------------------------------------------------------------------------------------------------ stations
IEM = "https://mesonet.agron.iastate.edu/geojson/network/{}_ASOS.geojson"


def parse_stations(features: list, dom: dict, pad: float = 0.3) -> list:
    """Active ASOS/AWOS (METAR) stations inside the domain box, as [id, name, lat, lon], airports with a letters-only id first (the page draws them first when labels crowd)."""
    out = []
    for f in features:
        p = f.get("properties") or {}
        if p.get("archive_end") is not None or p.get("online") is False:
            continue
        lon, lat = f["geometry"]["coordinates"][:2]
        if not (dom["lon0"] - pad <= lon <= dom["lon1"] + pad and dom["lat0"] - pad <= lat <= dom["lat1"] + pad):
            continue
        sid = str(f.get("id") or p.get("sid") or "")
        if sid:
            out.append([sid, str(p.get("sname") or sid).strip(), round(lat, 4), round(lon, 4)])
    out.sort(key=lambda r: (not r[0].isalpha(), r[0]))
    return out


def fetch_stations(domain_name: str, from_live: str | None = None) -> list:
    """The domain's station list from the Iowa Environmental Mesonet; if that fails, the list on the live site.  An empty list just means no station labels."""
    dom = nbm.DOMAINS[domain_name]
    feats = []
    try:
        with ThreadPoolExecutor(6) as ex, requests.Session() as sess:
            for r in ex.map(lambda st: _get(sess, IEM.format(st), timeout=60).json()["features"], nbm.DOMAIN_STATES[domain_name]):
                feats += r
        out = parse_stations(feats, dom)
        if out:
            return out
    except Exception as e:
        print(f"station list: {e}", flush=True)
    if from_live:
        try:
            return requests.get(from_live.rstrip("/") + "/data/stations.json", headers=UA, timeout=30).json()["stations"]
        except Exception as e:
            print(f"station list from the live site: {e}", flush=True)
    return []


# ------------------------------------------------------------------------------------------------------ one forecast hour
def dataset_of(m: nbm.Msg) -> str | None:
    """Which file a message belongs to ("w24.p90", "w6.mean", "w1.x3": window length, then the statistic; "q6.mean" is the 6-hour QPF, "wind.inst" and "gust.inst" the wind and gust),
    or None when this viewer does not store it."""
    if m.var == "APCP":
        return f"q{m.length}.mean" if m.length in nbm.QLENS else None
    if m.var in ("WIND", "GUST"):
        return f"{m.var.lower()}.inst"
    if m.length not in nbm.WLENS:
        return None
    pre = f"w{m.length}"
    if m.kind == "mean":
        return f"{pre}.mean"
    if m.kind == "pct":
        return f"{pre}.p{m.pct:02d}"
    if m.kind == "prob":
        thr = nbm.THR_M[m.length]
        k = min(range(len(thr)), key=lambda q: abs(thr[q] - m.thr_m))
        return f"{pre}.x{k}" if abs(thr[k] - m.thr_m) < 1e-3 else None
    return None


def convert(m: nbm.Msg, v: np.ndarray) -> np.ndarray:
    """A decoded field in the file's units -> what is stored: hundredths of an inch (snowfall, QPF), whole percent, or whole miles per hour."""
    if m.var == "APCP":
        return nbm.to_qpf(v)
    if m.var in ("WIND", "GUST"):
        return nbm.to_mph(v)
    return nbm.to_pct(v) if m.kind == "prob" else nbm.to_cin(v)


def hour_job(args):
    """Worker: download and decode every snowfall message of one forecast hour.  Returns {(dataset, frame hour): packed gzip bytes}."""
    cycle_iso, fh, msgs, win, level, shift = args       # shift: frame hour minus the message's own end hour (-1 for the earlier run that supplies hours past 137)
    cycle = datetime.fromisoformat(cycle_iso)
    url = nbm.url(cycle, fh)
    out, bad = {}, []
    with requests.Session() as sess:
        for grp in nbm.byte_groups([m for m in msgs if dataset_of(m)]):
            a, b = grp[0].start, grp[-1].end
            raw = _get(sess, url, {"Range": f"bytes={a}-{b if b is not None else ''}"}).content
            for m in grp:
                lo = m.start - a
                hi = (m.end - a + 1) if m.end is not None else None
                try:
                    v, info = nbm.decode(raw[lo:hi], win)
                    if m.kind == "pct" and info["pct"] is not None and info["pct"] != m.pct:
                        raise ValueError(f"message says percentile {info['pct']}, index says {m.pct}")
                    if m.var in ("ASNOW", "APCP") and info["hours"] is not None and info["hours"] != m.length:
                        raise ValueError(f"message covers {info['hours']} h, index says {m.length}")
                    arr = convert(m, v)
                    out[(dataset_of(m), m.t1 + shift)] = nbm.pack(arr, level)
                except Exception as e:
                    bad.append((m.n, str(e)))
    return fh, out, bad


# ------------------------------------------------------------------------------------------------------ files and manifest
def add_gust_swath(frames: dict, shape: tuple[int, int], level: int = 6) -> int:
    """The running maximum of the gust: for every published gust hour v, the highest gust of any published hour 1..v ("gswath.inst").  Only the hours NBM publishes are sampled
    (hourly to 48, every 3 h to 192, every 6 h after), so a peak between two of them is not seen.  Returns the number of frames made."""
    hours = sorted(h for (ds, h) in frames if ds == "gust.inst")
    peak = None
    for h in hours:
        g = nbm.unpack(frames[("gust.inst", h)], shape, "u8")
        peak = g if peak is None else np.maximum(peak, g)
        frames[("gswath.inst", h)] = nbm.pack(peak, level)
    return len(hours)


def write_datasets(frames: dict, outdir: Path, shape: tuple[int, int]):
    """frames: {(dataset, hour): packed bytes}.  One file per dataset; returns the manifest entries."""
    by = {}
    for (ds, h), blob in frames.items():
        by.setdefault(ds, {})[h] = blob
    entries = {}
    for ds, hs in sorted(by.items()):
        hours = sorted(hs)
        offsets, pos = [0], 0
        with open(outdir / f"{ds}.bin", "wb") as f:
            for h in hours:
                f.write(hs[h])
                pos += len(hs[h])
                offsets.append(pos)
        u8 = ".x" in ds or ds.startswith(("wind.", "gust.", "gswath."))
        entries[ds] = dict(file=f"{ds}.bin", dtype="u8" if u8 else "u16", hours=hours, offsets=offsets)
    return entries


def make_manifest(cycle, entries, domain_name, win, lam, missing, hours):
    j0, j1, i0, i1 = win
    return dict(
        format=FORMAT,
        generated=datetime.now(timezone.utc).isoformat(timespec="seconds"),
        run=dict(id=nbm.cycle_id(cycle), cycle=cycle.isoformat(), model="NBM v5 CONUS 2.5 km core", hours=hours, companion=nbm.cycle_id(nbm.companion(cycle))),
        domain=dict(name=domain_name, **nbm.DOMAINS[domain_name]),
        grid=dict(nx=i1 - i0, ny=j1 - j0, dx=lam.DX, x0=float(lam.x0 + i0 * lam.DX), y0=float(lam.y0 + j0 * lam.DX), lov=lam.LOV, latin=lam.LAT1, R=lam.R,
                  i0=i0, j0=j0, full_nx=lam.NX, full_ny=lam.NY),
        percentiles=nbm.PCTS,
        windows={str(w): dict(thr=nbm.THR_IN[w]) for w in nbm.WLENS},
        datasets=entries,
        missing=missing,
    )


def live_has(site: str, cycle, hours) -> bool:
    try:
        man = requests.get(site.rstrip("/") + "/data/manifest.json", headers=UA, timeout=30).json()
        r = man["run"]
        return man.get("format") == FORMAT and r["id"] == nbm.cycle_id(cycle) and r["hours"] == hours and not man.get("missing")
    except Exception:
        return False


def set_output(**kw):
    p = os.environ.get("GITHUB_OUTPUT")
    for k, v in kw.items():
        print(f"{k}={v}", flush=True)
        if p:
            with open(p, "a") as f:
                f.write(f"{k}={v}\n")


def main(argv=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="site/data")
    ap.add_argument("--procs", type=int, default=4)
    ap.add_argument("--from-live", default=None)
    ap.add_argument("--domain", default="northeast", choices=sorted(nbm.DOMAINS))
    ap.add_argument("--cycle", default=None, help="YYYYMMDDHH of a run to build instead of the newest complete one")
    ap.add_argument("--level", type=int, default=6, help="zlib level of the frames")
    a = ap.parse_args(argv)
    t0 = time.time()

    with requests.Session() as sess:
        cycle = pick_cycle(sess, a.cycle)
    if cycle is None:
        print("no complete NBM run found", file=sys.stderr)
        set_output(built="false")
        return 1
    print(f"building run {nbm.cycle_id(cycle)}", flush=True)
    avail = available_hours(cycle)
    ext = available_ext(cycle)
    hours = sorted(set(avail) | {h + nbm.EXT_SHIFT for h in ext})
    print(f"{len(avail)} forecast hours published, to hour {max(avail) if avail else None}; {len(ext)} more 6-hour means from the {nbm.cycle_id(nbm.companion(cycle))} run, to hour {hours[-1] if hours else None}", flush=True)
    if a.from_live and live_has(a.from_live, cycle, hours):
        print("the live site already has this run with every published hour: nothing to build")
        set_output(built="false")
        return 0

    lam = nbm.Lambert()
    win = nbm.window_for(nbm.DOMAINS[a.domain], lam)
    shape = (win[1] - win[0], win[3] - win[2])
    outdir = Path(a.out) / nbm.cycle_id(cycle)
    outdir.mkdir(parents=True, exist_ok=True)

    jobs = [(cycle.isoformat(), fh, ms, win, a.level, 0) for fh, ms in avail.items()]
    jobs += [(nbm.companion(cycle).isoformat(), fh, ms, win, a.level, nbm.EXT_SHIFT) for fh, ms in ext.items()]
    frames, missing = {}, []
    with ProcessPoolExecutor(a.procs) as ex:
        for pass_ in range(2):
            todo = jobs if pass_ == 0 else [j for j in jobs if (j[1] + j[5]) in {m['hour'] for m in missing}]
            if not todo:
                break
            missing = []
            futs = {ex.submit(hour_job, j): j for j in todo}
            for k, f in enumerate(as_completed(futs), 1):
                j = futs[f]
                try:
                    fh, out, bad = f.result()
                except Exception as e:
                    missing.append(dict(hour=j[1] + j[5], error=str(e)))
                    continue
                frames.update(out)
                for n, err in bad:
                    missing.append(dict(hour=fh + j[5], msg=n, error=err))
                if k % 10 == 0 or k == len(futs):
                    print(f"  {k}/{len(futs)} hours decoded ({time.time() - t0:.0f} s)", flush=True)
            if not missing:
                break
            print(f"{len(missing)} messages failed; trying again", flush=True)
    if not frames:
        print("nothing decoded", file=sys.stderr)
        set_output(built="false")
        return 1

    stations = fetch_stations(a.domain, a.from_live)
    (Path(a.out) / "stations.json").write_text(json.dumps(dict(source="Iowa Environmental Mesonet, active ASOS/AWOS stations", stations=stations), separators=(",", ":")))
    print(f"{len(stations)} stations", flush=True)
    print(f"{add_gust_swath(frames, shape, a.level)} gust-swath frames", flush=True)
    entries = write_datasets(frames, outdir, shape)
    man = make_manifest(cycle, entries, a.domain, win, lam, missing, hours)
    (Path(a.out) / "manifest.json").write_text(json.dumps(man, separators=(",", ":")))
    size = sum(p.stat().st_size for p in outdir.glob("*.bin"))
    print(f"wrote {len(entries)} files, {size / 1e6:.1f} MB, in {time.time() - t0:.0f} s; {len(missing)} messages missing", flush=True)
    set_output(built="true", run=nbm.cycle_id(cycle))
    return 0


if __name__ == "__main__":
    sys.exit(main())
