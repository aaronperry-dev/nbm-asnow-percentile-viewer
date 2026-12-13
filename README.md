# NBM Snowfall Percentile Viewer

A GitHub Pages viewer for the **National Blend of Models (NBM) v5 snowfall probability fields** on NBM's native 2.5 km grid, for the Northeast US. It shows the 15 published percentiles (1st to 99th), the mean, and the chance of reaching set amounts, in 1, 6, 24, 48 and 72 hour windows, plus a running total of the mean. A Variable menu adds **QPF** for the same periods, **10 m wind speed**, **10 m wind gust** and a **running max wind gust** swath, all in imperial units.

Data compiled and map created by Aaron Perry (aaronperry-dev.github.io). Source: NOAA/NWS National Blend of Models, from the public AWS bucket `noaa-nbm-grib2-pds`.

Colors, taken from the author's other projects: snowfall and QPF use the NWS Boston/Taunton total snowfall and total precipitation legends (the "Snow" and "QPF" ramps of the RRFS+HRRR Winter Weather Blender Tool); wind speed uses the 11-class wind legend (5 to 70 mph) of the Ensemble Blender Tool; wind gust and the running max gust use its 17-class NWS Portland/Gray maximum wind gust legend (0 to 150 mph); chance maps use the blue-purple ramp from 5%. Imperial units. Each cell is drawn as the cell NBM computed (no smoothing unless you turn it on under Display).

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

The page draws NBM's published fields as they are. **Percentiles are never added up.** Only the Running Total adds anything.

| You pick | What is drawn |
|---|---|
| 1, 6, 24, 48, 72 Hours | NBM's own field, cell for cell. If NBM publishes no such window ending at an hour, the slider skips that hour. |
| Running Total | From forecast hour -1 to the chosen hour. The mean is the cumulative sum of NBM's 6-hour mean fields, so it never decreases, and it runs to hour 263. (NBM's own 24, 48 and 72-hour means can differ from the 6-hour sum later in the run, so those windows are not mixed in.) Percentiles are NBM's own and exist only at hours 5, 23, 47 and 71, where a published window starts at hour -1. |
| Chance of at least X | NBM's own field for that window length (1, 6, 24, 48, 72 hours only). Never summed. |

There is no 3 or 12 hour window: NBM does not publish them, and summing percentile fields gives wrong results (measured: low and middle percentiles come out far too low, and a summed running-total percentile could fall as time went on). Past hour 137 the full-suite runs have no snowfall at all. The only field that goes on is the 6-hour mean, to hour 264, in the 00/06/12/18Z run one hour earlier (its windows cover the same clock hours as this run's windows ending 143, 149 ... 263). The build adds those frames to the 6-hour mean, so the 6 Hours mean and the Running Total mean run to hour 263. Percentiles, chances and the 1, 24, 48 and 72 hour windows end at 137 (1 hour at 48).

### QPF, wind and gust (audited on the 19Z, 13Z, 07Z and 18Z runs of 2026-12-12)

| Field | What NBM publishes | What this page draws |
|---|---|---|
| QPF (APCP) | One forecast field, **no percentiles**. 1-hour windows ending at every hour 1 to 140, 6-hour windows ending 11, 17 ... 137 (and every 6 hours to 263 in the 00/06/12/18Z run). No 12, 24, 48 or 72-hour windows. Only a "chance of at least 0.01 in" exists (not drawn). | 1 and 6 hours: NBM's field. **24, 48, 72 hours and the Running Total are sums of 6-hour windows** (the legend says "Sum of NBM QPF"); the Running Total starts at the run time with the 1-hour windows of hours 1 to 5 and never decreases. |
| Wind speed, 10 m | One field at the valid hour: every hour to 48, every 3 hours to 140 (to 192 in the companion run, then every 6 hours to 264). No percentiles. | The field, whole mph. Labeled "Wind Speed", not "Mean": the file does not say it is a mean. |
| Wind gust, 10 m | Same hours as the wind. | The field, whole mph, with its own legend. |
| Running max wind gust | Not an NBM field. | The build takes the highest gust of every published hour from hour 1 to the hour shown, per cell. It **only sees the published hours** (hourly to 48, then every 3 and 6 hours), so a brief peak between two of them is missed and the true maximum can be higher. |

Hours past 137 for QPF and wind come from the 00/06/12/18Z run one hour earlier, like the 6-hour snowfall mean.

Not determined: whether the exceedance fields in the GRIB2 files are the raw or the calibrated variant (the NOAA archive has both).

## How it works

```
NOAA AWS (NBM core GRIB2)  ->  build.py (GitHub Actions)  ->  data/*.bin + manifest.json  ->  index.html + app.js (browser)
```

* `build.py` picks the newest 01/07/13/19Z run whose hour-137 files are out, downloads only the snowfall, QPF, wind and gust messages (one HTTP Range request per forecast hour, using the `.idx` files), crops to the Northeast, and stores snowfall as hundredths of an inch (`u16`) and probabilities as whole percent (`u8`). Every frame is its own gzip member, one file per statistic and window (`w1.p50.bin`, `w6.x2.bin`, `w24.mean.bin` ...), with the byte range of each frame in `manifest.json`. A full build is about 100 seconds and 50 MB (169 forecast hours, about 135 files; the snowfall, QPF, wind, gust and gust swath files).
* `app.js` fetches the one file a map needs (and, for the running-total mean, the frames that add up to it), and paints the result on a canvas by sampling the NBM Lambert grid for every screen pixel. Clicking the map reads that one cell's whole distribution with Range requests, so the point panel does not download the map files.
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

* Station values: the build reads the active ASOS/AWOS stations in the domain from the Iowa Environmental Mesonet (`stations.json`, about 250 for the Northeast; US stations only, no Canadian METARs). The map shows the NBM value at the grid cell nearest each station, as a dot in the map's color and a number. It follows the statistic, window and hour, and can be turned off under Layers. These are forecast grid values at the station location, not observations and not station-adjusted forecasts; labels that would overlap are skipped.
* Northeast US only by default (Northeast, New England, East US crops are built in; the CONUS west and Alaska are not drawn). Percentiles end at hour 137, the 6-hour and running-total means at hour 263.
* NBM is itself a statistical blend. Percentiles describe NBM's spread of outcomes, not a verified probability for a point.
* Snowfall is NBM's own (ASNOW) with its snow-to-liquid ratio.
* QPF, wind, gust and the swath have no percentiles or chances here; wind and gust are stored in whole mph and QPF in hundredths of an inch.
