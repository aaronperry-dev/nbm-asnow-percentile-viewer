"""NBM snowfall percentile grids (and QPF, 10 m wind and gust): where they are, how to read one message out of a 170 MB file, and how a message becomes a cropped, quantized array.

NOAA's National Blend of Models (v5) publishes its CONUS "core" GRIB2 files on AWS (noaa-nbm-grib2-pds).  Every file has a .idx index, so one message can be fetched with an
HTTP Range request instead of the whole file.  Only the 01, 07, 13 and 19Z runs carry the full winter snowfall suite (the 00/06/12/18Z runs stop their 6-hour percentiles at hour 54
and have no 24/48/72-hour windows).  Snowfall (ASNOW) in a 01/07/13/19Z run, read from the files of 2026-12-11, is published as

  * 1-hour windows  ending at hours 1..48:                       15 percentiles (1..99), the mean, 8 exceedance probabilities
  * 6-hour windows  ending at hours 5, 11, ... 137:              the same, 8 probabilities
  * 24-hour windows ending at hours 23, 29, ... 83, then 95, 107, 119, 131 (the mean every 6 h to 137):   percentiles, mean, 10 probabilities
  * 48- and 72-hour windows, the same way

Windows are aligned to 00/06/12/18Z valid times: they start at forecast hour -1 (the 13Z run's first 6-hour window is 12Z to 18Z), so a window's start is its end minus its length.
The grid is the NDFD CONUS 2.5 km Lambert conformal grid.  Values are accumulated snowfall in meters.

QPF (APCP, surface, millimetres) is one forecast field per window: 1-hour windows ending at hours 1..140 and 6-hour windows ending 11, 17 ... 137, no percentiles.  The 10 m WIND and GUST (m/s)
are one field at the valid hour: hourly to 48, then every 3 hours (every 6 past 192 in the 00/06/12/18Z run).
"""
from __future__ import annotations

import math
import re
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone

import numpy as np

S3 = "https://noaa-nbm-grib2-pds.s3.amazonaws.com"
PCTS = [1, 5, 10, 20, 25, 30, 40, 50, 60, 70, 75, 80, 90, 95, 99]
M_TO_IN = 39.37007874
CIN = 100.0                      # stored snowfall is hundredths of an inch (u16), so sums of many windows do not drift by rounding
U16_MAX = 65535
CYCLES = (1, 7, 13, 19)          # the runs with the full winter snowfall suite
WLENS = (1, 6, 24, 48, 72)       # window lengths NBM publishes
LAST_HOUR = 137                  # the last 6-hour window ends here; the files go to forecast hour 140
FILE_HOURS = 140                 # the last forecast hour of a full-suite run's files
QLENS = (1, 6)                   # liquid-precipitation (APCP) windows in the files: 1-hour at every hour, 6-hour ending at hours 11, 17 ... 137.  No percentiles, no 24/48/72-hour windows.
M_TO_IN_MM = 1 / 25.4            # APCP is kg/m2 = mm of water
MS_TO_MPH = 2.2369362921

# hours of the run at which some window ends: every hour to 48 (1-hour windows) and every 6 h from hour 5 (6, 24, 48, 72-hour windows)
FETCH_HOURS = list(range(1, FILE_HOURS + 1))          # snowfall windows end at hours 1..48 and 5, 11 ...; QPF 1-hour windows at every hour; wind and gust at 1..48 and every 3 h after
# Past hour 137 only one snowfall field exists: the 6-hour mean, out to forecast hour 264 in the 00/06/12/18Z runs (the full-suite runs stop at 137).  Those runs start one hour before
# the full-suite run, and their windows (ending 144, 150 ... 264) cover the same clock hours as this run's windows ending 143, 149 ... 263.  The same runs carry the 6-hour QPF to hour 264 and the
# wind and gust every 3 h to hour 192, then every 6 h (their hours 144, 147 ... 192, 198 ... 264 are this run's 143, 146 ... 191, 197 ... 263).
EXT_FETCH = list(range(144, 265, 3))
EXT_SHIFT = -1
LAST_FRAME = 263
# exceedance thresholds of each window length, as published (meters) and shown (inches)
THR_M = {1: [0.00254, 0.0127, 0.0254, 0.0381, 0.0508, 0.0635, 0.0762, 0.1016],
         6: [0.00254, 0.0254, 0.0508, 0.1016, 0.1524, 0.2032, 0.254, 0.3048],
         24: [0.00254, 0.0254, 0.0508, 0.1016, 0.1524, 0.2032, 0.254, 0.3048, 0.4572, 0.6096],
         48: [0.0254, 0.0508, 0.1016, 0.1524, 0.2032, 0.3048, 0.4572, 0.6096, 0.762, 0.9144],
         72: [0.0254, 0.1016, 0.1524, 0.2032, 0.3048, 0.4572, 0.6096, 0.762, 0.9144, 1.219]}
THR_IN = {w: [round(t * M_TO_IN, 1) for t in v] for w, v in THR_M.items()}


# ------------------------------------------------------------------------------------------------------ grid
class Lambert:
    """The NDFD CONUS 2.5 km grid: Lambert conformal tangent at 25N, centered on 95W, spherical Earth of radius 6371200 m (GRIB shape code 1)."""
    R = 6371200.0
    LAT1 = 25.0
    LOV = -95.0
    DX = 2539.703
    NX, NY = 2345, 1597
    FIRST = (19.229, -126.2766)          # latitude, longitude of grid point (0, 0), the south-west corner

    def __init__(self):
        p1 = math.radians(self.LAT1)
        self.n = math.sin(p1)
        self.F = math.cos(p1) * math.tan(math.pi / 4 + p1 / 2) ** self.n / self.n
        self.rho0 = self.R * self.F / math.tan(math.pi / 4 + p1 / 2) ** self.n
        self.x0, self.y0 = self.fwd(*self.FIRST)

    def fwd(self, lat, lon):
        lat, lon = np.asarray(lat, float), np.asarray(lon, float)
        rho = self.R * self.F / np.tan(np.pi / 4 + np.radians(lat) / 2) ** self.n
        d = (lon - self.LOV + 180.0) % 360.0 - 180.0
        th = self.n * np.radians(d)
        return rho * np.sin(th), self.rho0 - rho * np.cos(th)

    def ij(self, lat, lon):
        x, y = self.fwd(lat, lon)
        return (x - self.x0) / self.DX, (y - self.y0) / self.DX

    def inv(self, x, y):
        x, y = np.asarray(x, float), np.asarray(y, float)
        rho = np.hypot(x, self.rho0 - y) * np.sign(self.n)
        th = np.arctan2(x, self.rho0 - y)
        lat = 2 * np.arctan((self.R * self.F / rho) ** (1 / self.n)) - np.pi / 2
        return np.degrees(lat), self.LOV + np.degrees(th / self.n)


# the Northeast, same box as the RRFS+HRRR blender: Erie and Pittsburgh to Downeast Maine, Cape May to the Canadian border
DOMAINS = {
    "northeast": dict(lon0=-80.9, lon1=-66.4, lat0=38.8, lat1=47.6),
    "newengland": dict(lon0=-74.2, lon1=-66.6, lat0=40.8, lat1=47.6),
    "eastus": dict(lon0=-91.0, lon1=-66.0, lat0=30.0, lat1=48.5),
}

# States whose ASOS/AWOS networks (Iowa Environmental Mesonet) can fall inside each domain.
_NE = ["ME", "NH", "VT", "MA", "CT", "RI", "NY", "NJ", "PA", "DE", "MD", "DC", "OH", "MI", "WV", "VA"]
DOMAIN_STATES = {
    "northeast": _NE,
    "newengland": ["ME", "NH", "VT", "MA", "CT", "RI", "NY"],
    "eastus": sorted(set(_NE) | {"AL", "AR", "FL", "GA", "IL", "IN", "IA", "KY", "LA", "MN", "MS", "MO", "NC", "SC", "TN", "WI"}),
}


def window_for(domain: dict, lam: Lambert | None = None):
    """Index window (j0, j1, i0, i1) of a lat/lon box on the full grid (j counts north from the south-west corner)."""
    lam = lam or Lambert()
    e = np.linspace(0.0, 1.0, 400)
    lat = np.concatenate([domain["lat0"] + e * (domain["lat1"] - domain["lat0"])] * 2 + [np.full(400, domain["lat0"]), np.full(400, domain["lat1"])])
    lon = np.concatenate([np.full(400, domain["lon0"]), np.full(400, domain["lon1"])] + [domain["lon0"] + e * (domain["lon1"] - domain["lon0"])] * 2)
    i, j = lam.ij(lat, lon)
    i0, i1 = int(math.floor(i.min())), int(math.ceil(i.max())) + 1
    j0, j1 = int(math.floor(j.min())), int(math.ceil(j.max())) + 1
    clamp = lambda a, hi: max(0, min(hi, a))
    return clamp(j0, lam.NY), clamp(j1, lam.NY), clamp(i0, lam.NX), clamp(i1, lam.NX)


# ------------------------------------------------------------------------------------------------------ files and the index
def key(cycle: datetime, fh: int) -> str:
    return f"blend.{cycle:%Y%m%d}/{cycle:%H}/core/blend.t{cycle:%H}z.core.f{fh:03d}.co.grib2"


def url(cycle: datetime, fh: int) -> str:
    return f"{S3}/{key(cycle, fh)}"


def cycle_id(cycle: datetime) -> str:
    return f"{cycle:%Y%m%dT%H}"


def companion(cycle: datetime) -> datetime:
    """The 00/06/12/18Z run one hour before a full-suite run: it carries the 6-hour mean to hour 264."""
    return cycle - timedelta(hours=1)


def candidate_cycles(now: datetime | None = None, n: int = 6):
    """The latest n full-suite cycles (01/07/13/19Z) at or before now, newest first."""
    now = (now or datetime.now(timezone.utc)).astimezone(timezone.utc)
    c = now.replace(minute=0, second=0, microsecond=0)
    while c.hour not in CYCLES:
        c -= timedelta(hours=1)
    return [c - timedelta(hours=6 * k) for k in range(n)]          # the full-suite cycles are 6 h apart


@dataclass(frozen=True)
class Msg:
    """One ASNOW message of an index: which window it covers and what statistic it holds."""
    n: int
    start: int
    end: int | None            # last byte (inclusive), None for the final message of the file
    t0: int                    # window start, forecast hour
    t1: int                    # window end, forecast hour (for wind and gust, the valid hour)
    kind: str                  # 'pct' | 'mean' | 'prob' (ASNOW), 'mean' (APCP), 'inst' (WIND, GUST)
    pct: int | None = None
    thr_m: float | None = None
    var: str = "ASNOW"         # 'ASNOW' | 'APCP' | 'WIND' | 'GUST'

    @property
    def length(self) -> int:
        return self.t1 - self.t0


_WIN = re.compile(r"^(-?\d+)-(\d+) hour acc")
_INST = re.compile(r"^(\d+) hour fcst$")          # the start can be negative: -1-23 is the 24 hours that begin one hour before the 13Z run
_PCT = re.compile(r"^(\d+)% level$")
_THR = re.compile(r"^prob >([0-9.]+)$")


def parse_idx(text: str) -> list[Msg]:
    """The ASNOW (snowfall), APCP (QPF) and 10 m WIND and GUST messages of a .idx file, with the byte range of each.  Lines look like  119:114259554:d=2026121112:ASNOW:surface:23-24 hour acc@(fcst,dt=1 hour),missing=0:1% level"""
    rows = [ln.split(":") for ln in text.strip().splitlines() if ln.strip()]
    starts = [int(r[1]) for r in rows]
    out = []
    for k, r in enumerate(rows):
        if len(r) >= 6 and r[3] == "APCP" and r[4] == "surface" and (len(r) < 7 or r[6] == ""):          # the QPF: window mean only (a "prob >" line is a chance of at least 0.01 in)
            m = _WIN.match(r[5])
            if m:
                out.append(Msg(int(r[0]), starts[k], starts[k + 1] - 1 if k + 1 < len(rows) else None, int(m.group(1)), int(m.group(2)), "mean", var="APCP"))
            continue
        if len(r) >= 6 and r[3] in ("WIND", "GUST") and r[4] == "10 m above ground" and (len(r) < 7 or r[6] == ""):          # not the "ens std dev" line
            m = _INST.match(r[5])
            if m:
                out.append(Msg(int(r[0]), starts[k], starts[k + 1] - 1 if k + 1 < len(rows) else None, int(m.group(1)), int(m.group(1)), "inst", var=r[3]))
            continue
        if len(r) < 6 or r[3] != "ASNOW":
            continue
        m = _WIN.match(r[5])
        if not m:
            continue
        t0, t1 = int(m.group(1)), int(m.group(2))
        extra = r[6] if len(r) > 6 else ""
        end = starts[k + 1] - 1 if k + 1 < len(rows) else None
        if "@" in r[5]:
            p = _PCT.match(extra)
            if not p:
                continue
            out.append(Msg(int(r[0]), starts[k], end, t0, t1, "pct", pct=int(p.group(1))))
        elif extra.startswith("prob"):
            p = _THR.match(extra)
            if p:                                     # only exceedance ("prob >x") messages; a "prob <x" would be a different thing
                out.append(Msg(int(r[0]), starts[k], end, t0, t1, "prob", thr_m=float(p.group(1))))
        elif extra == "":
            out.append(Msg(int(r[0]), starts[k], end, t0, t1, "mean"))
    return out


def wanted(msgs: list[Msg], fh: int) -> list[Msg]:
    """Messages of the file for forecast hour fh that this viewer stores: snowfall windows of a published length that END at fh (later files repeat some earlier windows' probabilities),
    the 1 and 6-hour QPF windows that end at fh, and the wind and gust at fh."""
    out = []
    for m in msgs:
        if m.t1 != fh:
            continue
        if m.var == "ASNOW" and m.length in WLENS or m.var == "APCP" and m.length in QLENS or m.var in ("WIND", "GUST"):
            out.append(m)
    return out


def byte_groups(msgs: list[Msg]) -> list[list[Msg]]:
    """Group messages into runs that are adjacent in the file, so each run is one Range request."""
    msgs = sorted(msgs, key=lambda m: m.start)
    groups: list[list[Msg]] = []
    for m in msgs:
        if groups and groups[-1][-1].end is not None and groups[-1][-1].end + 1 == m.start:
            groups[-1].append(m)
        else:
            groups.append([m])
    return groups


# ------------------------------------------------------------------------------------------------------ decoding and quantizing
def decode(raw: bytes, win: tuple[int, int, int, int]):
    """One GRIB2 message -> (values cropped to win as float32 in meters or percent, the message's own idea of what it is)."""
    import pygrib
    g = pygrib.fromstring(raw)
    v = np.ma.filled(g.values, np.nan).astype(np.float32)
    j0, j1, i0, i1 = win
    info = dict(pct=int(g["percentileValue"]) if g.has_key("percentileValue") else None, hours=int(g["lengthOfTimeRange"]) if g.has_key("lengthOfTimeRange") else None,
                nx=int(g["Nx"]), ny=int(g["Ny"]))
    return np.ascontiguousarray(v[j0:j1, i0:i1]), info


def to_cin(meters: np.ndarray) -> np.ndarray:
    """Meters of snow -> hundredths of an inch, u16.  NaN (not expected) becomes 0, anything past the range clips."""
    x = np.nan_to_num(meters.astype(np.float64) * M_TO_IN * CIN, nan=0.0, posinf=U16_MAX, neginf=0.0)
    return np.clip(np.rint(x), 0, U16_MAX).astype(np.uint16)


def to_qpf(mm: np.ndarray) -> np.ndarray:
    """Liquid precipitation, kg/m2 (= mm), -> hundredths of an inch, u16."""
    x = np.nan_to_num(mm.astype(np.float64) * M_TO_IN_MM * CIN, nan=0.0, posinf=U16_MAX, neginf=0.0)
    return np.clip(np.rint(x), 0, U16_MAX).astype(np.uint16)


def to_mph(ms: np.ndarray) -> np.ndarray:
    """Wind speed or gust, m/s, -> whole miles per hour, u8 (a smooth field in whole mph packs to a third of the size of tenths, and the maps and labels are whole mph)."""
    x = np.nan_to_num(ms.astype(np.float64) * MS_TO_MPH, nan=0.0, posinf=255.0, neginf=0.0)
    return np.clip(np.rint(x), 0, 255).astype(np.uint8)


def to_pct(prob: np.ndarray) -> np.ndarray:
    """A probability field -> whole percent, u8.  The files hold percent (0-100) already, checked against real runs: a frame whose largest value is 1 is 1 percent, not 100."""
    p = np.nan_to_num(prob.astype(np.float64), nan=0.0)
    return np.clip(np.rint(p), 0, 100).astype(np.uint8)


def pack(frame: np.ndarray, level: int = 6) -> bytes:
    """One frame -> a self-contained gzip member.  u16 is byte-shuffled (all low bytes, then all high bytes): snow is mostly zero, so the high bytes become one long run."""
    import zlib
    a = np.ascontiguousarray(frame)
    if a.dtype == np.uint16:
        b = np.concatenate([(a & 0xFF).astype(np.uint8).ravel(), (a >> 8).astype(np.uint8).ravel()]).tobytes()
    elif a.dtype == np.uint8:
        b = a.tobytes()
    else:
        raise TypeError(a.dtype)
    c = zlib.compressobj(level, zlib.DEFLATED, 31)
    return c.compress(b) + c.flush()


def unpack(blob: bytes, shape: tuple[int, int], dtype: str) -> np.ndarray:
    import zlib
    b = zlib.decompress(blob, 31)
    n = shape[0] * shape[1]
    if dtype == "u16":
        a = np.frombuffer(b, np.uint8)
        return (a[:n].astype(np.uint16) | (a[n:2 * n].astype(np.uint16) << 8)).reshape(shape)
    return np.frombuffer(b, np.uint8).reshape(shape).copy()
