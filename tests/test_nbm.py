"""Offline tests of the data pipeline (no network): index parsing, which file a message goes to, packing, the grid, and the manifest."""
import json
import sys
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import build  # noqa: E402
import nbm  # noqa: E402

IDX = """\
1:0:d=2026121112:TMP:2 m above ground:1 hour fcst:
2:1000:d=2026121112:ASNOW:surface:0-1 hour acc@(fcst,dt=1 hour),missing=0:1% level
3:2000:d=2026121112:ASNOW:surface:0-1 hour acc@(fcst,dt=1 hour),missing=0:50% level
4:3000:d=2026121112:ASNOW:surface:0-1 hour acc fcst:
5:4000:d=2026121112:ASNOW:surface:0-1 hour acc fcst:prob >0.00254
6:5000:d=2026121112:ASNOW:surface:0-6 hour acc@(fcst,dt=6 hour),missing=0:90% level
7:6000:d=2026121112:ASNOW:surface:0-6 hour acc fcst:prob >0.0254
8:7000:d=2026121112:ASNOW:surface:0-6 hour acc fcst:prob <0.0254
9:8000:d=2026121112:ASNOW:surface:0-6 hour acc fcst:
10:9000:d=2026121112:ASNOW:surface:60-66 hour acc fcst:
11:9500:d=2026121112:TMP:2 m above ground:66 hour fcst:
"""


def test_parse_idx_kinds_and_byte_ranges():
    m = nbm.parse_idx(IDX)
    kinds = [(x.kind, x.t0, x.t1, x.pct) for x in m]
    assert kinds == [("pct", 0, 1, 1), ("pct", 0, 1, 50), ("mean", 0, 1, None), ("prob", 0, 1, None), ("pct", 0, 6, 90),
                     ("prob", 0, 6, None), ("mean", 0, 6, None), ("mean", 60, 66, None)]       # the "prob <" message and non-ASNOW lines are ignored
    assert m[0].start == 1000 and m[0].end == 1999
    assert m[-1].end == 9499
    assert m[3].thr_m == pytest.approx(0.00254)


def test_dataset_names():
    m = {(x.kind, x.t1, x.pct): x for x in nbm.parse_idx(IDX)}
    assert build.dataset_of(m[("pct", 1, 1)]) == "h1.p01"
    assert build.dataset_of(m[("pct", 6, 90)]) == "h6.p90"
    assert build.dataset_of(m[("mean", 1, None)]) == "h1.mean"
    assert build.dataset_of(m[("mean", 66, None)]) == "m6.mean"
    prob1 = [x for x in nbm.parse_idx(IDX) if x.kind == "prob" and x.length == 1][0]
    assert build.dataset_of(prob1) == "h1.x0"
    prob6 = [x for x in nbm.parse_idx(IDX) if x.kind == "prob" and x.length == 6][0]
    assert build.dataset_of(prob6) == "h6.x1"                 # 1 in is the second 6-hour threshold


def test_no_percentiles_past_hour_54():
    late = nbm.Msg(1, 0, 10, 54, 60, "pct", pct=50)
    assert build.dataset_of(late) is None
    assert build.dataset_of(nbm.Msg(1, 0, 10, 54, 60, "mean")) == "m6.mean"


def test_thresholds_in_inches():
    assert nbm.THR_IN[1] == [0.1, 0.5, 1.0, 1.5, 2.0, 2.5, 3.0, 4.0]
    assert nbm.THR_IN[6] == [0.1, 1.0, 2.0, 4.0, 6.0, 8.0, 10.0, 12.0]


def test_units_and_clipping():
    assert nbm.to_cin(np.array([0.0, 0.0254, 0.254, np.nan])).tolist() == [0, 100, 1000, 0]
    assert nbm.to_cin(np.array([1e9])).tolist() == [65535]
    assert nbm.to_pct(np.array([0.0, 1.0, 28.4, 100.0, 140.0])).tolist() == [0, 1, 28, 100, 100]      # 1 is 1 percent, never 100


@pytest.mark.parametrize("dtype,maker", [("u16", lambda r: r.integers(0, 3600, (37, 53)).astype(np.uint16)), ("u8", lambda r: r.integers(0, 101, (37, 53)).astype(np.uint8))])
def test_pack_round_trip(dtype, maker):
    a = maker(np.random.default_rng(1))
    assert np.array_equal(nbm.unpack(nbm.pack(a), a.shape, dtype), a)


def test_frames_are_independent_gzip_members():
    import gzip
    a = np.zeros((10, 10), np.uint16); a[3, 4] = 513
    blob = nbm.pack(a) + nbm.pack(a)
    assert gzip.decompress(blob) == gzip.decompress(blob[:len(blob) // 2]) * 2          # concatenated members still decode, so a Range fetch of one is valid on its own


def test_lambert_round_trip_and_window():
    lam = nbm.Lambert()
    for lat, lon in [(42.83, -75.78), (44.27, -71.30), (47.0, -67.0), (38.9, -80.8)]:
        x, y = lam.fwd(lat, lon)
        la, lo = lam.inv(x, y)
        assert (la, lo) == pytest.approx((lat, lon), abs=1e-6)
    j0, j1, i0, i1 = nbm.window_for(nbm.DOMAINS["northeast"], lam)
    assert (i1 - i0, j1 - j0) == (548, 481)
    la, lo = lam.inv(lam.x0 + (i0 + i1) / 2 * lam.DX, lam.y0 + (j0 + j1) / 2 * lam.DX)
    assert 38.8 < la < 47.6 and -80.9 < lo < -66.4


def test_write_datasets_and_manifest(tmp_path):
    lam = nbm.Lambert()
    win = nbm.window_for(nbm.DOMAINS["northeast"], lam)
    shape = (win[1] - win[0], win[3] - win[2])
    z16 = np.zeros(shape, np.uint16)
    frames = {("h6.p50", 12): nbm.pack(z16), ("h6.p50", 6): nbm.pack(z16 + 1), ("h6.x0", 6): nbm.pack(z16.astype(np.uint8))}
    ent = build.write_datasets(frames, tmp_path, shape)
    assert ent["h6.p50"]["hours"] == [6, 12] and ent["h6.p50"]["dtype"] == "u16" and ent["h6.x0"]["dtype"] == "u8"
    raw = (tmp_path / "h6.p50.bin").read_bytes()
    o = ent["h6.p50"]["offsets"]
    assert o[0] == 0 and o[-1] == len(raw)
    assert nbm.unpack(raw[o[0]:o[1]], shape, "u16").max() == 1          # hour 6 is the first frame whatever the dict order
    man = build.make_manifest(datetime(2026, 12, 11, 18, tzinfo=timezone.utc), ent, "northeast", win, lam, [], [6, 12])
    json.dumps(man)
    assert man["run"]["id"] == "20261211T18" and man["grid"]["nx"] == shape[1] and man["grid"]["ny"] == shape[0]
    assert man["grid"]["x0"] == pytest.approx(lam.x0 + win[2] * lam.DX)
