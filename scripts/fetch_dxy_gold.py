#!/usr/bin/env python3
"""Write data/dxy-gold.json for the DXY vs Gold & Central Banks tab.

The dollar line is the Fed Broad Dollar Index (FRED DTWEXBGS, v1.22); COMEX gold daily closes come from the same Yahoo Finance chart API
used by fetch_markets.py. Central-bank gold is hardcoded from the World Gold
Council and interpolated onto a daily series.

On fetch failure the previous data/dxy-gold.json is left untouched.
"""
import json
import os
import sys
from datetime import datetime, timezone, date, timedelta

# World Gold Council, Gold Demand Trends Q3 2026 (published 3 Nov 2026).
# Quarterly net purchases by central banks and other official institutions, tonnes.
# Cumulative starts at 0 t on 30 September 2023 (the start of Q4 2023).
# Q4 2026 has not been published; add it when the WGC releases it (around early Feb 2027).
WGC_SOURCE = "World Gold Council, Gold Demand Trends Q3 2026 (Metals Focus; Refinitiv GFMS)"
WGC_LAST_QUARTER = "2026-09-30"
WGC_QUARTERLY_NET = [
    ("2023-09-30", 0.0),
    ("2023-12-31", 216.8),  # Q4 2023
    ("2024-03-31", 313.3),
    ("2024-06-30", 211.5),
    ("2024-09-30", 196.4),
    ("2024-12-31", 365.1),
    ("2025-03-31", 235.9),
    ("2025-06-30", 177.9),
    ("2025-09-30", 226.3),
    ("2025-12-31", 209.9),
    ("2026-03-31", 57.7),
    ("2026-06-30", 296.3),
    ("2026-09-30", 321.2),
]

WINDOW_START = "2023-12-01"


def cumulative_quarters():
    total = 0.0
    rows = []
    for d, net in WGC_QUARTERLY_NET:
        total += net
        rows.append({"date": d, "net": net, "cumulative": round(total, 1)})
    return rows


def interpolate_daily(quarters, start, end):
    """Linear interpolation between quarter-ends; hold flat after the last quarter."""
    pts = [(q["date"], q["cumulative"]) for q in quarters]
    by = {d: c for d, c in pts}
    dates, values = [], []
    cur = date.fromisoformat(start)
    last = date.fromisoformat(end)
    last_q = date.fromisoformat(WGC_LAST_QUARTER)
    # walk pairwise segments
    segs = list(zip(pts, pts[1:]))

    def value_on(day):
        iso = day.isoformat()
        if iso in by:
            return by[iso]
        if day <= date.fromisoformat(pts[0][0]):
            return pts[0][1]
        if day >= last_q:
            return pts[-1][1]
        for (d0, v0), (d1, v1) in segs:
            a, b = date.fromisoformat(d0), date.fromisoformat(d1)
            if a <= day <= b:
                span = (b - a).days
                t = 0 if span <= 0 else (day - a).days / span
                return v0 + (v1 - v0) * t
        return pts[-1][1]

    while cur <= last:
        dates.append(cur.isoformat())
        values.append(round(value_on(cur), 4))
        cur += timedelta(days=1)
    return dates, values


def write_dxy_gold(fetch_fn, out_path=None, dollar_fn=None):
    """fetch_fn(symbol) -> ([(date, close), ...], live_price_or_None).
    dollar_fn(since) -> [(date, value), ...] from FRED DTWEXBGS (Broad Dollar Index, v1.22)."""
    if out_path is None:
        out_path = os.path.join(os.path.dirname(__file__), "..", "data", "dxy-gold.json")
    out_path = os.path.abspath(out_path)

    old = None
    try:
        with open(out_path) as f:
            old = json.load(f)
    except Exception:
        old = None

    try:
        if dollar_fn is None:
            raise RuntimeError("no Broad Dollar Index source")
        dxy_pts = dollar_fn(WINDOW_START)
        gc_pts, _gc_live = fetch_fn("GC=F")
        dxy_pts = [(d, c) for d, c in dxy_pts if d >= WINDOW_START]
        gc_pts = [(d, c) for d, c in gc_pts if d >= WINDOW_START]
        if len(dxy_pts) < 20 or len(gc_pts) < 20:
            raise RuntimeError("too few Broad Dollar/gold bars")

        # Daily series uses the Yahoo chart bars (last print on a date wins, including
        # today's in-progress bar). A separate live quote is ignored so this file
        # stays consistent with the daily close series.
        dxy_dates = [d for d, _ in dxy_pts]
        dxy_closes = [float(c) for _, c in dxy_pts]
        gc_dates = [d for d, _ in gc_pts]
        gc_closes = [float(c) for _, c in gc_pts]

        end = max(dxy_dates[-1], gc_dates[-1], date.today().isoformat())
        quarters = cumulative_quarters()
        cum_dates, cum_vals = interpolate_daily(quarters, WINDOW_START, end)
        last_cum = next(q["cumulative"] for q in quarters if q["date"] == WGC_LAST_QUARTER)

        out = {
            "generatedAt": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "start": WINDOW_START,
            "end": end,
            "source": "FRED DTWEXBGS (Broad Dollar Index) + Yahoo Finance chart API (gold daily closes) + " + WGC_SOURCE,
            "dxy": {
                "name": "Broad Dollar Index",
                "symbol": "DTWEXBGS",
                "decimals": 2,
                "dates": dxy_dates,
                "close": dxy_closes,
                "last": dxy_closes[-1],
                "lastDate": dxy_dates[-1],
            },
            "gold": {
                "name": "Gold (COMEX front-month futures)",
                "symbol": "GC=F",
                "decimals": 0,
                "unit": "USD/troy oz",
                "dates": gc_dates,
                "close": gc_closes,
                "last": gc_closes[-1],
                "lastDate": gc_dates[-1],
            },
            "cbGold": {
                # World Gold Council, Gold Demand Trends Q3 2026. Q4 2026 due ~early Feb 2027.
                "source": WGC_SOURCE,
                "unit": "tonnes",
                "lastQuarter": WGC_LAST_QUARTER,
                "cumulativeLast": last_cum,
                "quarters": quarters,
                "dates": cum_dates,
                "cumulative": cum_vals,
            },
        }
        os.makedirs(os.path.dirname(out_path), exist_ok=True)
        with open(out_path, "w") as f:
            json.dump(out, f, separators=(",", ":"))
            f.write("\n")
        print("ok dxy-gold", dxy_dates[-1], round(dxy_closes[-1], 2),
              "gold", gc_dates[-1], round(gc_closes[-1], 1),
              "cb", last_cum)
        return out
    except Exception as e:
        print("FAIL dxy-gold", e, file=sys.stderr)
        if old is not None and (old.get("dxy") or {}).get("symbol") == "DTWEXBGS":
            print("keeping previous dxy-gold.json", file=sys.stderr)
            return old
        raise


def main():
    # Allow a standalone run; reuse fetch() from fetch_markets when imported from there.
    sys.path.insert(0, os.path.dirname(__file__))
    from fetch_markets import fetch, fetch_fred
    write_dxy_gold(fetch, dollar_fn=lambda since: fetch_fred("DTWEXBGS", since))


if __name__ == "__main__":
    main()
