# NBM Snowfall Percentile Viewer

A GitHub Pages viewer for the **National Blend of Models (NBM) v5 snowfall probability fields** on NBM's native 2.5 km grid, for the Northeast US. It shows the 15 published percentiles (1st to 99th), the mean, and the chance of reaching set amounts, in 1, 3, 6, 12, 24, 48 and 72 hour windows and as a running total.

Data compiled and map created by Aaron Perry (aaronperry-dev.github.io). Source: NOAA/NWS National Blend of Models, from the public AWS bucket `noaa-nbm-grib2-pds`.

Colors: the NWS Boston/Taunton total snowfall legend (the "Snow" ramp used in the RRFS+HRRR Winter Weather Blender Tool); chance maps use the blue-purple ramp from 5%. Imperial units. Each cell is drawn as the cell NBM computed (no smoothing unless you turn it on under Display).

## What NBM publishes, and what this page does with it

Read from the index files and files of the real runs of 2026-12-11 (AWS bucket `noaa-nbm-grib2-pds`, CONUS core files).

NBM runs every hour, but **only the 01, 07, 13 and 19Z runs carry the full winter snowfall suite**. The 00, 06, 12 and 18Z runs stop their 6-hour percentiles at hour 54, so this viewer uses the four full-suite runs.

| Window | Published in the full-suite runs | Statistics NBM publishes |
|---|---|---|
| 1 hour | ending hours 1 to 48 | 15 percentiles, mean, chance of at least 0.1, 0.5, 1, 1.5, 2, 2.5, 3, 4 in |
| 6 hours | ending hours 5, 11 ... 137 | 15 percentiles, mean, chance of at least 0.1, 1, 2, 4, 6, 8, 10, 12 in |
| 24 hours | ends depend on the cycle (see below) | 15 percentiles, mean, chance of at least 0.1, 1, 2, 4, 6, 8, 10, 12, 18, 24 in |
| 48 hours | same pattern as 24 hours | 15 percentiles, mean, chance of at least 1, 2, 4, 6, 8, 12, 18, 24, 30, 36 in |
| 72 hours | same pattern as 24 hours | 15 percentiles, mean, chance of at least 1, 4, 6, 8, 12, 18, 24, 30, 36, 48 in |

Windows of 6 hours and longer start at forecast hour -1, so they line up with 00/06/12/18Z clock times (the 13Z run's first window is 12Z to 18Z). Percentile windows of 24, 48 and 72 hours end every 6 hours to roughly hour 83 to 89 and then every 12 hours to hour 137 (the exact hours depend on the cycle; the page reads them from the data). Means for the longer windows end every 6 hours to hour 137.

The page uses a published field wherever one exists and builds the rest:

| You pick | What is drawn |
|---|---|
| 1, 6, 24, 48, 72 Hours | NBM's own field when it exists for that hour. Otherwise a tiling of NBM's published windows (the fewest pieces) labelled "Estimate" for percentiles. |
| 3 Hours, 12 Hours | Sums of 1-hour (3 h) or 6-hour (12 h) fields. Not published by NBM. |
| Running Total | From forecast hour -1 to the chosen hour. The percentile is NBM's own at hours 5, 23, 47 and 71 and a sum of published windows elsewhere. |
| Chance of at least X | Always NBM's own field for that window length. Probabilities are never summed, so they are not offered for 3 h, 12 h or running totals. |

Means can be added exactly in principle (NBM builds its 24, 48 and 72 hour totals by adding 6-hour forecasts, and the archive's running total equals the cumulative sum of its 6-hour amounts exactly). The mean ends at hour 137 here. The 00/06/12/18Z runs publish 6-hour means to hour 264; adding them would extend the mean but is not built.

### Read this: derived percentiles are estimates

Percentiles do not add. Adding percentile maps assumes every window comes in at the same extreme at the same time. Measured on real runs (Northeast domain, median of sum divided by NBM's own field, cells where NBM has at least 0.1 in):

| Percentile | 1st | 5th | 10th | 25th | 50th | 75th | 90th | 95th | 99th |
|---|---|---|---|---|---|---|---|---|---|
| Six 1-hour fields into a 6-hour field (18Z run) | 0.00 | 0.00 | 0.00 | 0.00 | 0.20 | 0.72 | 1.02 | 1.21 | 1.49 |
| Four 6-hour fields into a 24-hour field (13Z run) | 0.00 | 0.13 | 0.24 | 0.43 | 0.39 | 0.83 | 1.00 | 1.00 | 1.11 |

A ratio under 1 means the sum is too low. The low and middle percentiles read too low. The high end is about right when adding 6-hour windows and too high when adding 1-hour windows. Treat those maps as a rough guide to the spread and trust the mean and the published windows more. Estimates carry an "Estimate" badge on the legend, in the point panel and on exported PNGs.

Not determined: whether the exceedance fields in the GRIB2 files are the raw or the calibrated variant (the NOAA archive has both).

## How it works

```
NOAA AWS (NBM core GRIB2)  ->  build.py (GitHub Actions)  ->  data/*.bin + manifest.json  ->  index.html + app.js (browser)
```

* `build.py` picks the newest 01/07/13/19Z run whose hour-137 files are out, downloads only the snowfall messages (one HTTP Range request per forecast hour, using the `.idx` files), crops to the Northeast, and stores snowfall as hundredths of an inch (`u16`) and probabilities as whole percent (`u8`). Every frame is its own gzip member, one file per statistic and window (`w1.p50.bin`, `w6.x2.bin`, `w24.mean.bin` ...), with the byte range of each frame in `manifest.json`. A full build is about 90 seconds and 23 MB (63 forecast hours, 126 files).
* `app.js` fetches the one file a map needs, adds frames where a window has to be built, and paints the result on a canvas by sampling the NBM Lambert grid for every screen pixel. Clicking the map reads that one cell's whole distribution with Range requests, so the point panel does not download the map files.
* `core.js` holds the color ramps, the rules for which windows and statistics exist (`plan`), and the grid math. It is tested in Node.

## Setup

1. Create the repo and push these files to `main`.
2. **Settings, Pages, Build and deployment, Source: GitHub Actions.**
3. Run **Actions, Update NBM data and deploy, Run workflow** once. After that it polls only 1 to 4 hours after each 01/07/13/19Z cycle (cron `10,40 2-5,8-11,14-17,20-23 * * *`; the first scheduled runs have not been watched yet) and deploys only when there is a new run. One build runs at a time.

Local build and preview:

```
pip install -r requirements.txt
python build.py --out site/data
cp index.html style.css core.js app.js leaflet.js leaflet.css LEAFLET-LICENSE basemap.json basemap.js site/
python stamp.py site
python -m http.server -d site 8000
```

Other domains: `python build.py --domain newengland` or `--domain eastus` (defined in `nbm.py`; larger domains mean larger files).

Tests: `python -m pytest tests/test_nbm.py` and `node --test tests/core.test.js`.

## Layout

| File | Purpose |
|---|---|
| `nbm.py`, `build.py` | Index parsing, grid, decoding, packing; the build |
| `core.js`, `app.js` | Shared logic; the viewer |
| `index.html`, `style.css` | Page |
| `basemap.js`, `basemap.json`, `leaflet.*` | Vector basemap and Leaflet (same as the blender) |
| `stamp.py` | Content-hash cache busting of the static files |
| `.github/workflows/` | `update.yml` (build and deploy), `tests.yml` |

## Limits

* Northeast US only by default; forecasts end at hour 137.
* NBM is itself a statistical blend. Percentiles describe NBM's spread of outcomes, not a verified probability for a point.
* Snowfall is NBM's own (ASNOW) with its snow-to-liquid ratio.
