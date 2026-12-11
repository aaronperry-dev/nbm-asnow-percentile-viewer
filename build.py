"""Build the data files of the NBM Snowfall Percentile Viewer from NOAA's National Blend of Models on AWS.

    python build.py --out site/data [--procs 4] [--from-live https://user.github.io/repo] [--domain northeast] [--cycle 2026121112]

What it does
  1. Picks the newest 00/06/12/18Z run whose 6-hour percentile windows are all out (forecast hour 54 exists), or the run named with --cycle.
  2. For every forecast hour, reads that hour's snowfall (ASNOW) index and downloads the snowfall messages with one HTTP Range request per hour (they sit side by side in the file).
  3. Decodes each message, crops it to the domain, stores it as hundredths of an inch (u16) or whole percent (u8), and packs every frame as its own gzip member.
  4. Writes one file per statistic and window ("h1.p50.bin" = every 1-hour frame of the 50th percentile) plus manifest.json, which holds the grid, the file list and each frame's byte range.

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

FORMAT = 1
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
        m54 = fetch_idx(sess, c, nbm.PCT_MAX_HOUR)
        if m54 and any(m.kind == "pct" and m.length == 6 for m in m54):
            return c
        print(f"cycle {nbm.cycle_id(c)}: forecast hour {nbm.PCT_MAX_HOUR} is not out yet", flush=True)
    return None


def available_hours(cycle, procs: int = 16):
    """{forecast hour: its wanted messages} for every hour of the run that has been published."""
    hours = sorted(set(nbm.H1_HOURS) | set(nbm.M6_HOURS))
    out = {}
    with ThreadPoolExecutor(procs) as ex, requests.Session() as sess:
        futs = {ex.submit(fetch_idx, sess, cycle, h): h for h in hours}
        for f in as_completed(futs):
            ms = f.result()
            if ms:
                w = nbm.wanted(ms)
                if w:
                    out[futs[f]] = w
    return dict(sorted(out.items()))


# ------------------------------------------------------------------------------------------------------ one forecast hour
def dataset_of(m: nbm.Msg) -> str | None:
    """Which file a message belongs to, or None when this viewer does not store it."""
    if m.length == 1:
        pre = "h1"
        if m.t1 not in nbm.H1_HOURS:
            return None
    elif m.length == 6:
        pre = "h6"
        if m.t1 not in nbm.M6_HOURS:
            return None
    else:
        return None
    if m.kind == "mean":
        return "h1.mean" if m.length == 1 else "m6.mean"
    if m.length == 6 and m.t1 > nbm.PCT_MAX_HOUR:
        return None
    if m.kind == "pct":
        return f"{pre}.p{m.pct:02d}"
    if m.kind == "prob":
        thr = nbm.THR_M[m.length]
        k = min(range(len(thr)), key=lambda q: abs(thr[q] - m.thr_m))
        return f"{pre}.x{k}" if abs(thr[k] - m.thr_m) < 1e-4 else None
    return None


def hour_job(args):
    """Worker: download and decode every snowfall message of one forecast hour.  Returns {(dataset, frame hour): packed gzip bytes}."""
    cycle_iso, fh, msgs, win, level = args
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
                    if info["hours"] is not None and info["hours"] != m.length:
                        raise ValueError(f"message covers {info['hours']} h, index says {m.length}")
                    arr = nbm.to_pct(v) if m.kind == "prob" else nbm.to_cin(v)
                    out[(dataset_of(m), m.t1)] = nbm.pack(arr, level)
                except Exception as e:
                    bad.append((m.n, str(e)))
    return fh, out, bad


# ------------------------------------------------------------------------------------------------------ files and manifest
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
        entries[ds] = dict(file=f"{ds}.bin", dtype="u8" if ".x" in ds else "u16", hours=hours, offsets=offsets)
    return entries


def make_manifest(cycle, entries, domain_name, win, lam, missing, mean_hours):
    j0, j1, i0, i1 = win
    return dict(
        format=FORMAT,
        generated=datetime.now(timezone.utc).isoformat(timespec="seconds"),
        run=dict(id=nbm.cycle_id(cycle), cycle=cycle.isoformat(), model="NBM v5 CONUS 2.5 km core", mean_hours=mean_hours),
        domain=dict(name=domain_name, **nbm.DOMAINS[domain_name]),
        grid=dict(nx=i1 - i0, ny=j1 - j0, dx=lam.DX, x0=float(lam.x0 + i0 * lam.DX), y0=float(lam.y0 + j0 * lam.DX), lov=lam.LOV, latin=lam.LAT1, R=lam.R,
                  i0=i0, j0=j0, full_nx=lam.NX, full_ny=lam.NY),
        percentiles=nbm.PCTS,
        windows=dict(h1=dict(hours=nbm.H1_HOURS, thr=nbm.THR_IN[1]), h6=dict(hours=nbm.H6_HOURS, thr=nbm.THR_IN[6]), m6=dict(hours=nbm.M6_HOURS)),
        datasets=entries,
        missing=missing,
    )


def live_has(site: str, cycle, mean_hours) -> bool:
    try:
        man = requests.get(site.rstrip("/") + "/data/manifest.json", headers=UA, timeout=30).json()
        r = man["run"]
        return man.get("format") == FORMAT and r["id"] == nbm.cycle_id(cycle) and r["mean_hours"] == mean_hours and not man.get("missing")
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
    mean_hours = sorted(h for h, ms in avail.items() if any(m.kind == "mean" and m.length == 6 for m in ms))
    print(f"{len(avail)} forecast hours published; 6-hour means to hour {mean_hours[-1] if mean_hours else None}", flush=True)
    if a.from_live and live_has(a.from_live, cycle, mean_hours):
        print("the live site already has this run with every published hour: nothing to build")
        set_output(built="false")
        return 0

    lam = nbm.Lambert()
    win = nbm.window_for(nbm.DOMAINS[a.domain], lam)
    shape = (win[1] - win[0], win[3] - win[2])
    outdir = Path(a.out) / nbm.cycle_id(cycle)
    outdir.mkdir(parents=True, exist_ok=True)

    jobs = [(cycle.isoformat(), fh, ms, win, a.level) for fh, ms in avail.items()]
    frames, missing = {}, []
    with ProcessPoolExecutor(a.procs) as ex:
        for pass_ in range(2):
            todo = jobs if pass_ == 0 else [j for j in jobs if j[1] in {m['hour'] for m in missing}]
            if not todo:
                break
            missing = []
            futs = {ex.submit(hour_job, j): j for j in todo}
            for k, f in enumerate(as_completed(futs), 1):
                j = futs[f]
                try:
                    fh, out, bad = f.result()
                except Exception as e:
                    missing.append(dict(hour=j[1], error=str(e)))
                    continue
                frames.update(out)
                for n, err in bad:
                    missing.append(dict(hour=fh, msg=n, error=err))
                if k % 10 == 0 or k == len(futs):
                    print(f"  {k}/{len(futs)} hours decoded ({time.time() - t0:.0f} s)", flush=True)
            if not missing:
                break
            print(f"{len(missing)} messages failed; trying again", flush=True)
    if not frames:
        print("nothing decoded", file=sys.stderr)
        set_output(built="false")
        return 1

    entries = write_datasets(frames, outdir, shape)
    man = make_manifest(cycle, entries, a.domain, win, lam, missing, mean_hours)
    (Path(a.out) / "manifest.json").write_text(json.dumps(man, separators=(",", ":")))
    size = sum(p.stat().st_size for p in outdir.glob("*.bin"))
    print(f"wrote {len(entries)} files, {size / 1e6:.1f} MB, in {time.time() - t0:.0f} s; {len(missing)} messages missing", flush=True)
    set_output(built="true", run=nbm.cycle_id(cycle))
    return 0


if __name__ == "__main__":
    sys.exit(main())
