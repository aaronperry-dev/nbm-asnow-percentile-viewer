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
1:0:d=2026121113:TMP:2 m above ground:1 hour fcst:
2:1000:d=2026121113:ASNOW:surface:22-23 hour acc@(fcst,dt=1 hour),missing=0:1% level
3:2000:d=2026121113:ASNOW:surface:22-23 hour acc@(fcst,dt=1 hour),missing=0:50% level
4:3000:d=2026121113:ASNOW:surface:22-23 hour acc fcst:
5:4000:d=2026121113:ASNOW:surface:22-23 hour acc fcst:prob >0.00254
6:5000:d=2026121113:ASNOW:surface:17-23 hour acc@(fcst,dt=6 hour),missing=0:90% level
7:6000:d=2026121113:ASNOW:surface:17-23 hour acc fcst:prob >0.0254
8:7000:d=2026121113:ASNOW:surface:17-23 hour acc fcst:prob <0.0254
9:8000:d=2026121113:ASNOW:surface:17-23 hour acc fcst:
10:9000:d=2026121113:ASNOW:surface:-1-23 hour acc@(fcst,dt=24 hour),missing=0:50% level
11:9500:d=2026121113:ASNOW:surface:-1-23 hour acc fcst:prob >0.4572
12:9700:d=2026121113:ASNOW:surface:-1-23 hour acc fcst:
13:9800:d=2026121113:ASNOW:surface:23-47 hour acc fcst:prob >0.0254
14:9900:d=2026121113:TMP:2 m above ground:23 hour fcst:
"""


def test_parse_idx_kinds_and_byte_ranges():
    m = nbm.parse_idx(IDX)
    kinds = [(x.kind, x.t0, x.t1, x.pct) for x in m]
    assert kinds == [("pct", 22, 23, 1), ("pct", 22, 23, 50), ("mean", 22, 23, None), ("prob", 22, 23, None), ("pct", 17, 23, 90),
                     ("prob", 17, 23, None), ("mean", 17, 23, None), ("pct", -1, 23, 50), ("prob", -1, 23, None), ("mean", -1, 23, None), ("prob", 23, 47, None)]
    assert m[0].start == 1000 and m[0].end == 1999
    assert m[9].end == 9799                                   # the "prob <" message and non-ASNOW lines are ignored, the next message ends the byte range
    assert m[3].thr_m == pytest.approx(0.00254)
    assert [x.length for x in m if x.t0 == -1] == [24, 24, 24]        # a window can start before the run time


def test_wanted_keeps_windows_that_end_at_this_hour():
    m = nbm.wanted(nbm.parse_idx(IDX), 23)
    assert {(x.t0, x.t1) for x in m} == {(22, 23), (17, 23), (-1, 23)}          # the 23-47 probability repeated in this file belongs to hour 47's file
    assert nbm.wanted(nbm.parse_idx(IDX), 47)[0].t0 == 23


def test_dataset_names():
    ms = nbm.parse_idx(IDX)
    by = {(x.kind, x.t0, x.t1, x.pct): x for x in ms}
    assert build.dataset_of(by[("pct", 22, 23, 1)]) == "w1.p01"
    assert build.dataset_of(by[("pct", 17, 23, 90)]) == "w6.p90"
    assert build.dataset_of(by[("pct", -1, 23, 50)]) == "w24.p50"
    assert build.dataset_of(by[("mean", 22, 23, None)]) == "w1.mean"
    assert build.dataset_of(by[("mean", 17, 23, None)]) == "w6.mean"
    assert build.dataset_of(by[("mean", -1, 23, None)]) == "w24.mean"
    probs = [x for x in ms if x.kind == "prob"]
    assert build.dataset_of(probs[0]) == "w1.x0"
    assert build.dataset_of(probs[1]) == "w6.x1"            # 1 in is the second 6-hour threshold
    assert build.dataset_of(probs[2]) == "w24.x8"           # 18 in is the ninth 24-hour threshold
    assert build.dataset_of(probs[3]) == "w24.x1"           # 1 in
    assert build.dataset_of(nbm.Msg(1, 0, 10, 0, 3, "mean")) is None          # NBM publishes no 3-hour window


def test_windows_thresholds_and_hours():
    assert nbm.WLENS == (1, 6, 24, 48, 72) and nbm.CYCLES == (1, 7, 13, 19)
    assert nbm.THR_IN[1] == [0.1, 0.5, 1.0, 1.5, 2.0, 2.5, 3.0, 4.0]
    assert nbm.THR_IN[6] == [0.1, 1.0, 2.0, 4.0, 6.0, 8.0, 10.0, 12.0]
    assert nbm.THR_IN[24] == [0.1, 1.0, 2.0, 4.0, 6.0, 8.0, 10.0, 12.0, 18.0, 24.0]
    assert nbm.THR_IN[48] == [1.0, 2.0, 4.0, 6.0, 8.0, 12.0, 18.0, 24.0, 30.0, 36.0]
    assert nbm.THR_IN[72] == [1.0, 4.0, 6.0, 8.0, 12.0, 18.0, 24.0, 30.0, 36.0, 48.0]
    assert nbm.FETCH_HOURS[:3] == [1, 2, 3] and nbm.FETCH_HOURS[-1] == 140 and 137 in nbm.FETCH_HOURS and 53 in nbm.FETCH_HOURS


def test_candidate_cycles_are_the_full_suite_runs():
    c = nbm.candidate_cycles(datetime(2026, 12, 11, 23, 30, tzinfo=timezone.utc), 3)
    assert [x.hour for x in c] == [19, 13, 7] and c[0].day == 11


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
    frames = {("w6.p50", 11): nbm.pack(z16), ("w6.p50", 5): nbm.pack(z16 + 1), ("w6.x0", 5): nbm.pack(z16.astype(np.uint8))}
    ent = build.write_datasets(frames, tmp_path, shape)
    assert ent["w6.p50"]["hours"] == [5, 11] and ent["w6.p50"]["dtype"] == "u16" and ent["w6.x0"]["dtype"] == "u8"
    raw = (tmp_path / "w6.p50.bin").read_bytes()
    o = ent["w6.p50"]["offsets"]
    assert o[0] == 0 and o[-1] == len(raw)
    assert nbm.unpack(raw[o[0]:o[1]], shape, "u16").max() == 1          # hour 5 is the first frame whatever the dict order
    man = build.make_manifest(datetime(2026, 12, 11, 13, tzinfo=timezone.utc), ent, "northeast", win, lam, [], [5, 11])
    json.dumps(man)
    assert man["run"]["id"] == "20261211T13" and man["run"]["hours"] == [5, 11] and man["format"] == 3 and set(man["windows"]) == {"1", "6", "24", "48", "72"} and man["grid"]["nx"] == shape[1] and man["grid"]["ny"] == shape[0]
    assert man["grid"]["x0"] == pytest.approx(lam.x0 + win[2] * lam.DX)


def test_companion_run_supplies_the_six_hour_mean_past_hour_137():
    c = datetime(2026, 12, 11, 13, tzinfo=timezone.utc)
    assert nbm.companion(c) == datetime(2026, 12, 11, 12, tzinfo=timezone.utc)
    assert nbm.companion(datetime(2026, 12, 12, 1, tzinfo=timezone.utc)) == datetime(2026, 12, 12, 0, tzinfo=timezone.utc)
    # the 12Z run's window ending 144 (06Z to 12Z... same clock hours as the 13Z run's window ending 143)
    assert nbm.EXT_FETCH[0] == 144 and nbm.EXT_FETCH[-1] == 264 and nbm.EXT_SHIFT == -1 and nbm.LAST_FRAME == nbm.EXT_FETCH[-1] + nbm.EXT_SHIFT
    assert [h + nbm.EXT_SHIFT for h in nbm.EXT_FETCH][:3] == [143, 146, 149]          # every 3 hours (the wind); the 6-hour windows are every other one: 143, 149, 155 continue 5, 11 ... 137
    assert [h + nbm.EXT_SHIFT for h in nbm.EXT_FETCH if h % 6 == 0][:3] == [143, 149, 155]


def test_parse_stations_keeps_active_stations_in_the_box_airports_first():
    dom = dict(lon0=-80.0, lon1=-70.0, lat0=40.0, lat1=48.0)
    f = lambda sid, lon, lat, **p: dict(id=sid, geometry=dict(coordinates=[lon, lat]), properties=dict(sname=sid + " name", **p))
    feats = [f("1P1", -71.0, 43.0), f("BTV", -73.15, 44.47, archive_end=None), f("OLD", -72.0, 42.0, archive_end="2001-01-01"), f("OFF", -72.0, 42.0, online=False),
             f("WEST", -95.0, 42.0), f("PWM", -70.3, 43.6), f("EDGE", -69.9, 43.0)]
    out = build.parse_stations(feats, dom)
    assert [r[0] for r in out] == ["BTV", "EDGE", "PWM", "1P1"]          # letters-only ids first; retired, offline and out-of-box stations dropped; a 0.3 degree margin stays
    assert out[0] == ["BTV", "BTV name", 44.47, -73.15]


IDX2 = """1:0:d=2026121219:APCP:surface:0-1 hour acc fcst:
2:1000:d=2026121219:APCP:surface:0-1 hour acc fcst:prob >0.254
3:2000:d=2026121219:APCP:surface:5-11 hour acc fcst:
4:3000:d=2026121219:APCP:surface:6-18 hour acc fcst:
5:4000:d=2026121219:WIND:10 m above ground:11 hour fcst:
6:5000:d=2026121219:WIND:10 m above ground:11 hour fcst:ens std dev
7:6000:d=2026121219:GUST:10 m above ground:11 hour fcst:
8:7000:d=2026121219:GUST:surface:11 hour fcst:
9:8000:d=2026121219:TMP:2 m above ground:11 hour fcst:
"""


def test_qpf_wind_and_gust_messages():
    ms = nbm.parse_idx(IDX2)
    assert [(m.var, m.kind, m.t0, m.t1, m.length) for m in ms] == [("APCP", "mean", 0, 1, 1), ("APCP", "mean", 5, 11, 6), ("APCP", "mean", 6, 18, 12), ("WIND", "inst", 11, 11, 0), ("GUST", "inst", 11, 11, 0)]
    assert [m.var for m in nbm.wanted(ms, 11)] == ["APCP", "WIND", "GUST"]          # the 12-hour QPF is not stored; the 1-hour window ended at hour 1
    assert [m.var for m in nbm.wanted(ms, 1)] == ["APCP"]
    names = [build.dataset_of(m) for m in ms]
    assert names == ["q1.mean", "q6.mean", None, "wind.inst", "gust.inst"]
    assert ms[3].end == 4999 and ms[4].end == 6999          # the "ens std dev" line is skipped and ends no range early for the next message


def test_qpf_and_wind_units():
    assert nbm.to_qpf(np.array([0.0, 0.254, 3.048, 25.4, np.nan])).tolist() == [0, 1, 12, 100, 0]          # mm -> hundredths of an inch
    assert nbm.to_mph(np.array([0.0, 14.6, 44.7, 1000.0, np.nan])).tolist() == [0, 33, 100, 255, 0]          # m/s -> whole mph, clipped to a byte
    assert build.convert(nbm.Msg(1, 0, 10, 0, 6, "mean", var="APCP"), np.array([25.4])).tolist() == [100]


def test_gust_swath_is_the_running_maximum(tmp_path):
    shape = (4, 5)
    g = {1: 10, 2: 30, 3: 20, 6: 25, 9: 40}
    base = np.arange(20, dtype=np.uint8).reshape(shape)
    frames = {("gust.inst", h): nbm.pack(np.minimum(base + v, 255).astype(np.uint8)) for h, v in g.items()}
    assert build.add_gust_swath(frames, shape) == 5
    sw = {h: nbm.unpack(frames[("gswath.inst", h)], shape, "u8") for h in g}
    assert [int(sw[h][0, 0]) for h in g] == [10, 30, 30, 30, 40]          # never decreases, stays at the highest gust so far
    ent = build.write_datasets({k: v for k, v in frames.items() if k[0] == "gswath.inst"}, tmp_path, shape)
    assert ent["gswath.inst"]["dtype"] == "u8" and ent["gswath.inst"]["hours"] == [1, 2, 3, 6, 9]
