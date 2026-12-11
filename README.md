# NBM Snowfall Percentile Viewer

A GitHub Pages viewer for the **National Blend of Models (NBM) v5 snowfall probability fields** on NBM's native 2.5 km grid, for the Northeast US. It shows the 15 published percentiles (1st to 99th), the mean, and the chance of reaching set amounts, in 1, 3, 6, 12, 24, 48 and 72 hour windows and as a running total from the start of the run.

Data compiled and map created by Aaron Perry (aaronperry-dev.github.io). Source: NOAA/NWS National Blend of Models, from the public AWS bucket `noaa-nbm-grib2-pds`.

Colors: the NWS Boston/Taunton total snowfall legend (the "Snow" ramp used in the RRFS+HRRR Winter Weather Blender Tool); chance maps use the blue-purple ramp from 5%. Imperial units. Each cell is drawn as the cell NBM computed (no smoothing unless you turn it on under Display).

## What NBM publishes, and what this page does with it

All of this was read from the index files of the real 12Z and 18Z runs of 2026-12-11.

| Statistic | 1-hour windows (hours 1 to 48) | 6-hour windows ending hours 6 to 54 | 6-hour windows ending hours 60 to 264 |
|---|---|---|---|
| 15 percentiles | published | published | **not published** |
| Mean | published | published | published |
| Chance of at least 0.1, 0.5, 1, 1.5, 2, 2.5, 3, 4 in (1 h) / 0.1, 1, 2, 4, 6, 8, 10, 12 in (6 h) | published | published | not published |

NBM publishes no 3, 12, 24, 48 or 72 hour window and no running total in the files, so this viewer builds them:

| Window | How it is built | Statistics available |
|---|---|---|
| 1 Hour, 6 Hours | Published field, drawn as is | Mean, percentiles, chances |
| 3 Hours | Sum of three 1-hour fields | Mean, percentiles (estimate) |
| 12, 24, 48 Hours | Sum of 6-hour fields | Mean, percentiles to hour 54 (estimate) |
| 72 Hours | Sum of 6-hour fields | Mean only |
| Running Total | Sum of 6-hour fields from hour 0 | Mean to hour 264; percentiles to hour 54 (estimate) |

If you pick a combination that does not exist (for example the 72-hour 50th percentile) the page switches to the mean and says so.

### Read this: derived percentiles are estimates

Percentiles do not add. The 90th percentile of 24 hours of snow is not the sum of four 6-hour 90th percentiles. Adding percentile maps assumes every window comes in at the same extreme at the same time, which stretches the spread: **low percentiles come out too low and high percentiles too high**. This was measured on a real run (18Z run, Northeast domain, 1-hour percentiles summed over six hours versus NBM's own 6-hour percentile, median of the sum-to-NBM ratio):

| Percentile | up to 40th | 50th | 60th | 70th | 75th | 80th | 90th | 95th | 99th |
|---|---|---|---|---|---|---|---|---|---|
| Sum divided by NBM's own | 0.00 | 0.20 | 0.46 | 0.65 | 0.72 | 0.83 | 1.02 | 1.21 | 1.49 |

So the sum is a fair guide to the upper-middle of the range and overstates the extremes; the lower and middle percentiles are badly understated. Derived percentile maps carry an "Estimate" badge on the legend, in the point panel and on exported PNGs. The mean is the reliable derived statistic: NBM builds its own 24, 48 and 72 hour totals by adding 6-hour forecasts. Even so, the sum of the 1-hour means is not exactly NBM's 6-hour mean (up to roughly half an inch at the worst cells), so the 3-hour mean is an approximation too.

A calibrated alternative (modelling how the windows' amounts depend on each other, then sampling) would give better derived percentiles. It is not built.

## How it works

```
NOAA AWS (NBM core GRIB2)  ->  build.py (GitHub Actions)  ->  data/*.bin + manifest.json  ->  index.html + app.js (browser)
```

* `build.py` picks the newest 00/06/12/18Z run whose 6-hour percentiles are all out, downloads only the snowfall messages (one HTTP Range request per forecast hour, using the `.idx` files), crops to the Northeast, and stores snowfall as hundredths of an inch (`u16`) and probabilities as whole percent (`u8`). Every frame is its own gzip member, one file per statistic and window (`h1.p50.bin`, `h6.x2.bin`, `m6.mean.bin` ...), with the byte range of each frame in `manifest.json`. A full build is about 50 seconds and 2.7 MB.
* `app.js` fetches the one file a map needs, adds frames where a window has to be built, and paints the result on a canvas by sampling the NBM Lambert grid for every screen pixel. Clicking the map reads that one cell's whole distribution with Range requests, so the point panel does not download the map files.
* `core.js` holds the color ramps, the rules for which windows and statistics exist (`plan`), and the grid math. It is tested in Node.

## Setup

1. Create the repo and push these files to `main`.
2. **Settings, Pages, Build and deployment, Source: GitHub Actions.**
3. Run **Actions, Update NBM data and deploy, Run workflow** once. After that it polls only 1 to 4 hours after each 00/06/12/18Z cycle (cron `10,40 1-4,7-10,13-16,19-22 * * *`) and deploys only when there is a new run. One build runs at a time.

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

* Northeast US only by default; hours beyond 54 have the mean only.
* NBM is itself a statistical blend. Percentiles describe NBM's spread of outcomes, not a verified probability for a point.
* Snowfall is NBM's own (ASNOW) with its snow-to-liquid ratio.
