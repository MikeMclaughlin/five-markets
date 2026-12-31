# Markets

Live page: **https://mikemclaughlin.github.io/five-markets/**

(Repo name and URL stay `five-markets`.) A one-page dashboard of six markets plus Global Liquidity, each plotted as ~3 years of daily closes with its
**150-day simple moving average** (the yellow line).

| Panel | Market | Ticker (Yahoo Finance) |
|---|---|---|
| Stocks | S&P 500 Equal Weight index | `^SPXEW` (falls back to `RSP` ETF if unavailable) |
| QQQ | Invesco QQQ (Nasdaq-100 ETF) | `QQQ` |
| SOXX | iShares Semiconductor ETF | `SOXX` |
| 10-Year Yield | US 10-year Treasury yield | `^TNX` |
| Bonds | 30-Year Treasury bond futures | `ZB=F` |
| US Dollar | US Dollar Index | `DX-Y.NYB` |
| Gold | Gold futures | `GC=F` |
| Global Liquidity | Fed − TGA − RRP + ECB + BoJ, USD trillions | FRED (see below) |
| SOFR | Secured Overnight Financing Rate, % | FRED (SOFR); volume: NY Fed |

## Reading it
- **Yellow line** = 150-day SMA, computed from ~5 years of history so it covers the full visible window.
- **Price-line glow**: green = price above the SMA *and* the SMA sloping up (bullish);
  red = price below *and* SMA sloping down (bearish); amber = mixed. Slope = SMA today vs 10 trading days ago.
- **Top-right pill** on each panel: "Above 150 SMA" / "Below 150 SMA" with % distance from the SMA.
  Last price and SMA value are shown under each market name. Prices above 100 are shown with no decimals
  (yields and percentages keep theirs; values of 100 or under keep the market's usual decimals).
- **Panel shading** follows the pill: dark green background when price is above the 150 SMA, dark pink when below (updates with every data refresh).

## Chart view: Price / % from SMA (v1.9)
A segmented control in the controls bar switches all six panels between **Price** (daily close with the
yellow 150 SMA) and **% from SMA**: one bar per trading day of (close / 150 SMA − 1) × 100, green above
zero and red below, with a yellow 0% baseline (= the 150 SMA) and ±% gridlines. Hover or tap a bar for its
date and %. The choice is saved in `localStorage` (default Price). Pills, Dollar Volume, lag notes and the
Outlook card are the same in both views. All panels share one trading-day x-axis (the union of the
markets' trading dates), so weekends take no space and every chart, bar strip and month label lines up.

## Collapsible panels and pinned controls (v1.10)
- Click/tap a panel's header (or its chevron) to collapse or expand it, from the Market Outlook card through
  Gold. A collapsed panel is one compact row with the name and its Above/Below pill (%); the collapsed Outlook
  shows its headline and score. "Collapse all / Expand all" sit in the controls bar. States are saved in
  `localStorage` (default all expanded) and survive refreshes; headers are keyboard buttons (Enter/Space,
  `aria-expanded`).
- (v1.12.1) Collapsed panels, including the Market Outlook card, stay collapsed across reloads, auto-updates,
  Price/% switches and new-build self-updates. Settings use stable `fm.*` keys (not tied to a build); if the
  browser blocks storage the page still works and remembers for the current visit.
- The controls bar (auto-update, period, Refresh, Price/% toggle, Collapse/Expand all, Data as of / STALE) stays
  pinned at the top while the Outlook and panels scroll beneath it (solid backdrop once the title scrolls away).

## Signed percentages, cycle bars and a pinned date (v1.17)
- Every signed percentage is green when positive and red when negative (theme `--green` / `--red`): the panel
  Above/Below pills, the Swing report's % from SMA column, % view axis ticks and hover tooltips. Zero stays
  neutral. Prices, SMA values, day counts and the Outlook score are left alone.
- Cycle bars (v1.20) mark turns in the **% from 150 SMA** line, the same rule for
  every chart: a HIGH is a peak in % from SMA and a LOW is a trough, confirmed once % from SMA has reversed from that
  extreme by 1.0 × the chart's own typical deviation (RMS of its % from SMA over the full history). Highs are subtle
  green, lows subtle red, labeled with the close (liquidity in $T, 10-year yield and SOFR as %). The Swing report
  uses the same turns.
- Click a chart to add a solid vertical bar at that date on that panel only; several bars per chart are allowed and
  clicking an existing bar removes just that bar (saved as `fm.pin`, a map of market id to a list of dates; the v1.18
  single-date value is migrated). The dashed hover bar still follows the pointer.

## Global Liquidity panel (v1.17)
Seventh panel, drawn like the others (price line vs 150-day SMA, pill, cycle bars, pin/hover, Show range, collapsible).
Data comes from FRED's free public CSV (`https://fred.stlouisfed.org/graph/fredgraph.csv?id=…`, no key):

| Series | What | FRED units | To USD trillions |
|---|---|---|---|
| `WALCL` | Fed total assets (weekly, Wed) | millions USD | ÷ 1e6 |
| `WTREGEN` | Treasury General Account (weekly, Wed) | millions USD | ÷ 1e6, subtracted |
| `RRPONTSYD` | Overnight reverse repo (daily) | billions USD | ÷ 1e3, subtracted |
| `ECBASSETSW` | ECB total assets (weekly, Fri) | millions EUR | × `DEXUSEU` (USD per EUR) ÷ 1e6 |
| `JPNASSETS` | Bank of Japan total assets (monthly) | 100 millions JPY | × 1e8 ÷ `DEXJPUS` (JPY per USD) ÷ 1e12 |

Each series is forward-filled onto every weekday (a value holds until the next print), the 150-day SMA is computed
on that daily series, and the panel is then placed on the shared trading-day axis. It updates weekly (BoJ monthly);
the strip under the chart names the source and the latest Fed/ECB/BoJ print dates. `fetch_markets.py` builds it on
every data refresh (`id: "liquidity"` in `data/markets.json`); if FRED fails, the previous liquidity data is kept.
FRED stalls browser-like "Mozilla/5.0" user agents, so the script sends a plain descriptive one.
It is in the Swing report but **not** in the Outlook score (the score is unchanged).


## SOFR panel (v1.20)

A standard chart after Global Liquidity: the daily Secured Overnight Financing Rate (%) from FRED (`SOFR`) with the
150-day SMA, % from SMA view, cycle bars, pins, hover and the page duration selector. The volume strip is the NY Fed's
daily SOFR transaction volume (`markets.newyorkfed.org/api/rates/secured/sofr`), shown as dollar volume like the
other charts. Only real print dates are plotted (no forward-fill). On a failure the previous series is kept.

## DXY vs Gold & Central Banks tab (v1.18, duration v1.19)

The tab has its own **Show** selector (6 months to 3 years, same options as the Markets page, default 3 years), saved as
`fm.dxyRange`. Shorter windows rebase the central-bank tonnes area to 0 t at the window start (net purchases since then);
the 3-year view keeps the cumulative-since-30-Sep-2023 series. Annotations are the extremes of the visible window.

## Swing report (v1.15, v1.16)
Inside the Market Outlook card, one row per market: swing direction (rising since a trough / falling since a peak of
its % from 150 SMA, zigzag with per-market thresholds), start date, age in trading days, today's % from SMA, the usual
length (25th–75th percentile of past swings of the same kind over the 3-year data) and a status: **Young** (younger
than usual), **Typical**, or **past the usual** (with an Overdue tag). "Few swings" marks fewer than 10 past samples.
No dated predictions are shown. It does not affect the Outlook score.

## Chart duration (v1.14)
A **Show** dropdown in the pinned controls bar picks 6 months, 1 year, 18 months, 2 years, 30 months or 3 years
(default 3 years). It trims the already-loaded 3-year data on the page (no refetch); the 150-day SMA keeps its
full-history values, and pills, values and the Outlook always use the latest bar. Month labels adapt (monthly at
6 months–1 year, every 2 months mid-range, quarterly at 3 years). The choice is remembered under `fm.range`.

## 3-year window (v1.13)
Every panel shows ~3 years (~750 trading days) of price, 150-day SMA, % from SMA bars and Dollar Volume on the
shared trading-day axis. The fetch pulls 5 years so the SMA and 50-day volume average are warmed up from day one.
Month labels pick their spacing from the chart width (quarterly on desktop: Jan, Apr, Jul, Oct; January shows the year).

## 18-month window (v1.12, superseded by v1.13)
Every panel shows ~18 months (~378 trading days) of price, 150-day SMA, % from SMA bars and Dollar Volume on
the shared trading-day axis. The fetch pulls 3 years from Yahoo so the 150-day SMA and the 50-day volume average
are fully warmed up from the first visible day.

## Gap-free bars (v1.11)
- Dollar Volume and % from SMA bars fill their whole trading-day slot (snapped to pixels), so neighbours touch.
- Bar dates use each exchange's own time zone with DST (`exchangeTimezoneName`). The old fixed offset shifted
  summer futures/ICE bars one day earlier, so their panels had empty slots on the shared axis.
- Evening futures bars (after 6 PM ET, the next session's first minutes) no longer replace the completed day's volume.
- 10-Year Yield and Bonds keep futures notional (ZN=F / ZB=F). Their low bars in roll weeks (Yahoo's continuous
  contract stays on the expiring month for a few weeks each quarter) are real reported volume, shown as small bars.
- A day the source reports no volume at all (e.g. two GC=F days) shows a short grey marker instead of a hole.

## Dollar Volume strip (v1.4)
The bottom of each panel shows daily **dollar volume** bars (green = up day, red = down day) on the same
time axis, with a thin 50-day average line and the latest value. Only real traded volume is used:

| Panel | Primary | Fallback |
|---|---|---|
| Stocks | RSP shares × price | — |
| QQQ | QQQ shares × price | — |
| 10-Year Yield | ZN=F contracts × price × 1,000 | IEF |
| Bonds | ZB=F contracts × price × 1,000 | TLT |
| US Dollar | DX=F contracts × price × 1,000 | UUP |
| Gold | GC=F contracts × price × 100 | GLD |

A futures series is skipped for its ETF fallback if Yahoo returns no data or more than 10% empty
days. If nothing is available the strip says "No volume data". Futures bars for the current day are
marked "partial" until the session closes; futures volume also spikes around quarterly contract rolls.

## Market Outlook sign
Above the panels, a **Market Outlook** card combines the five trend states into one rule-based read
for stocks (intermarket logic, scored from the equity market's point of view):

| Market | Bullish trend | Bearish trend | Why |
|---|---|---|---|
| Stocks | +2 | −2 | the trend itself, double weight |
| QQQ (Nasdaq-100) | +1 | −1 | risk-on growth confirmation; single weight |
| 10-Year Yield | −1 | +1 | rising rates tighten financial conditions |
| Bonds | +1 | −1 | mirrors yields |
| US Dollar | −1 | +1 | a strong dollar tightens global liquidity and hurts earnings |
| Gold | −0.5 | +0.5 | fear / inflation hedging; half weight because the signal is ambiguous |

Mixed = 0. Total ranges −6.5 to +6.5 and maps to: **≥ +3.5** Strong Tailwind · **+1 to +3** Tailwind ·
**−0.5 to +0.5** Neutral–Choppy · **−1 to −3** Headwind · **≤ −3.5** Strong Headwind.
The card shows the headline, a plain-English sentence built from the actual combination, per-market
contribution chips and an expandable "How this is scored" note. It is recomputed in the browser on
every data refresh. *Rule-based trend read, not a forecast or investment advice.*

## How updates work
1. **Data pipeline** – `.github/workflows/update-and-deploy.yml` runs on weekdays at
   8:07 AM, 12:07 PM and 4:07 PM ET (13:07, 17:07, 21:07 UTC; cron `7 13,17,21 * * 1-5`), on manual `workflow_dispatch`, and on pushes to `master`.
   It runs `scripts/fetch_markets.py` (Python stdlib only, free Yahoo Finance chart API and FRED CSV, no keys),
   commits `data/markets.json` if it changed, and deploys the site to GitHub Pages.
   If a ticker fails to fetch, its last good data is kept.
2. **Page** – `index.html` / `app.js` read `data/markets.json` from the same origin (no CORS).
   - **Auto-update toggle**: when ON, the page re-fetches the JSON (cache-busted) on a timer.
   - **Period**: 1, 5, 15, 30, 60 minutes or a custom number of minutes.
   - Toggle and period are saved in `localStorage`.
   - **Refresh now** fetches immediately.
   - During a refresh the current charts stay on screen; on an error a small note appears and the last good data is kept.
   - **"Data as of"** (controls bar and footer) is the `generatedAt` time the fetch job wrote into
     `markets.json`, shown in ET — not when the page was loaded. No page-load or next-update time is shown.
   - **Staleness**: during the regular session (Mon–Fri 9:30 AM–4:00 PM ET) data older than 4.5 hours is tagged
     **STALE** (amber; red when more than 2 hours past that). Outside the session, data is only flagged if nothing was
     fetched since the most recent 4:00 PM ET close (after a 4.5-hour grace). Exchange holidays are not modeled.
     A panel whose last daily bar lags the other markets and the expected session date gets a small "Last bar" note.

Note: the page can only be as fresh as the data file, which the workflow refreshes at 8:07 AM,
12:07 PM and 4:07 PM ET on weekdays (GitHub may delay scheduled runs by a few minutes). Run the workflow manually from the
Actions tab for an immediate update.

## Always the latest version (no stale cache)
GitHub Pages serves files with a 10-minute cache, so the page busts it itself:
- The deploy runs `scripts/build_site.sh`, which stamps a **build id** (a hash of `index.html`, `app.js`
  and `style.css`) into `index.html` as `<meta name="build">` and as `?v=<build>` on `app.js` and
  `style.css`, and writes `version.json`. The id only changes when the code changes, not on data refreshes.
- `index.html` carries no-cache meta hints; `data/markets.json` and `version.json` are fetched with
  `cache: "no-store"` plus a `?t=` timestamp.
- Every data refresh and every 60 seconds the page checks `version.json`. If a newer build is live it
  navigates to `./?b=<build>` (a fresh URL, so the cached HTML is skipped) while the current page stays on
  screen until the new one loads. It tries at most once per build per tab, so it can't loop.

## Run locally
```sh
python3 scripts/fetch_markets.py   # writes data/markets.json
python3 -m http.server 8000        # open http://localhost:8000
```

v1.27
