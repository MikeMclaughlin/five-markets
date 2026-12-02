#!/usr/bin/env python3
"""Fetch daily closes from Yahoo Finance's public chart API and write data/markets.json.

For each market we keep ~3 years of visible daily closes plus the 150-day
simple moving average, computed from extra history so the SMA spans the
whole visible window.
"""
import json, os, sys, time, urllib.request, urllib.parse
from datetime import datetime, timezone, timedelta

SMA_N = 150
VISIBLE_DAYS = 1095         # calendar days shown on the chart (~3 years, ~750 trading days; v1.13)
SLOPE_LOOKBACK = 10         # trading days used to judge SMA slope

MARKETS = [
    {"id": "stocks", "name": "Stocks", "subtitle": "S&P 500 Equal Weight", "symbol": "^SPXEW", "fallback": "RSP", "decimals": 2, "unit": ""},
    {"id": "qqq", "name": "QQQ", "subtitle": "Invesco QQQ (Nasdaq-100)", "symbol": "QQQ", "decimals": 2, "unit": ""},
    {"id": "tnx", "name": "10-Year Yield", "subtitle": "US Treasury yield", "symbol": "^TNX", "decimals": 3, "unit": "%"},
    {"id": "bonds", "name": "Bonds", "subtitle": "30-Year Treasury bond futures", "symbol": "ZB=F", "decimals": 3, "unit": ""},
    {"id": "dollar", "name": "US Dollar", "subtitle": "Dollar index", "symbol": "DX-Y.NYB", "decimals": 2, "unit": ""},
    {"id": "gold", "name": "Gold", "subtitle": "Gold futures", "symbol": "GC=F", "decimals": 1, "unit": ""},
]


def _day(t, meta):
    """Trading date of a Yahoo bar in the exchange's own time zone, DST-aware (v1.11).
    The old fixed meta.gmtoffset is today's offset; applied to summer bars stamped at 00:00 local
    it pushed them back one calendar day (Mon->Sun ... Fri->Thu), which misaligned those panels."""
    try:
        from zoneinfo import ZoneInfo
        dt = datetime.fromtimestamp(t, tz=ZoneInfo(meta["exchangeTimezoneName"]))
    except Exception:
        dt = datetime.fromtimestamp(t + meta.get("gmtoffset", 0), tz=timezone.utc)
    return dt.strftime("%Y-%m-%d"), dt.hour


def fetch(symbol):
    url = ("https://query1.finance.yahoo.com/v8/finance/chart/"
           + urllib.parse.quote(symbol) + "?range=5y&interval=1d&includePrePost=false")
    last_err = None
    for attempt in range(4):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (five-markets)"})
            with urllib.request.urlopen(req, timeout=30) as r:
                res = json.load(r)["chart"]["result"][0]
            ts = res["timestamp"]
            closes = res["indicators"]["quote"][0]["close"]
            meta = res.get("meta", {})
            pts = {}
            for t, c in zip(ts, closes):
                if c is None:
                    continue
                d, _ = _day(t, meta)
                pts[d] = c  # last value for a date wins (intraday bar for today)
            live = meta.get("regularMarketPrice")
            return sorted(pts.items()), live
        except Exception as e:  # noqa
            last_err = e
            time.sleep(2 * (attempt + 1))
    raise RuntimeError(f"{symbol}: {last_err}")


# Dollar volume: real traded volume only. Futures notional = contracts x price x multiplier;
# fall back to an ETF's shares x price when the futures volume is missing or thin.
DV_AVG_N = 50
VOLUME = {
    "stocks": [("RSP", 1, "etf")],
    "tnx": [("ZN=F", 1000, "futures"), ("IEF", 1, "etf")],
    "bonds": [("ZB=F", 1000, "futures"), ("TLT", 1, "etf")],
    "dollar": [("DX=F", 1000, "futures"), ("UUP", 1, "etf")],
    "gold": [("GC=F", 100, "futures"), ("GLD", 1, "etf")],
    "qqq": [("QQQ", 1, "etf")],
}
FUT_NAMES = {"ZN=F": "ZN 10Y note", "ZB=F": "ZB 30Y bond", "DX=F": "DX dollar index", "GC=F": "GC gold"}


def _et_now():
    from zoneinfo import ZoneInfo
    return datetime.now(ZoneInfo("America/New_York"))


def fetch_ohlcv(symbol):
    url = ("https://query1.finance.yahoo.com/v8/finance/chart/"
           + urllib.parse.quote(symbol) + "?range=5y&interval=1d&includePrePost=false")
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (five-markets)"})
    with urllib.request.urlopen(req, timeout=30) as r:
        res = (json.load(r).get("chart") or {}).get("result")
    if not res:
        raise RuntimeError(f"{symbol}: no chart data")
    res = res[0]
    meta = res.get("meta", {})
    q = res["indicators"]["quote"][0]
    pts = {}
    for t, c, v in zip(res["timestamp"], q["close"], q["volume"]):
        if c is None:
            continue
        d, hr = _day(t, meta)
        if hr >= 18 and d in pts:
            continue  # evening futures bar = next session's first minutes; keep the completed day
        pts[d] = (c, v or 0)
    return sorted(pts.items())


def build_volume(mid, start_date):
    notes = []
    for sym, mult, kind in VOLUME.get(mid, []):
        try:
            rows = fetch_ohlcv(sym)
        except Exception as e:
            notes.append(f"{sym}: {e}")
            continue
        dates = [d for d, _ in rows]
        closes = [c for _, (c, _) in rows]
        dv = [c * v * mult for _, (c, v) in rows]
        try:
            i0 = next(i for i, d in enumerate(dates) if d >= start_date)
        except StopIteration:
            notes.append(f"{sym}: no recent data")
            continue
        vis = dv[i0:]
        zero = sum(1 for x in vis if x <= 0)
        # roll-week lows on ZN/ZB are real (small) bars, not empty days, so only true zeros count here
        if not vis or zero > 0.1 * len(vis) or vis[-1] <= 0 and vis[-2] <= 0:
            notes.append(f"{sym}: thin/zero volume ({zero}/{len(vis)} empty days)")
            continue
        up, avg = [], []
        for i in range(i0, len(dates)):
            up.append(1 if i > 0 and closes[i] >= closes[i - 1] else 0)
            win = [x for x in dv[max(0, i - DV_AVG_N + 1):i + 1] if x > 0]
            avg.append(round(sum(win) / len(win)) if win else None)
        return {
            "symbol": sym, "kind": kind, "multiplier": mult,
            "note": f"{FUT_NAMES.get(sym, sym)} futures notional" if kind == "futures" else f"via {sym}",
            "dates": dates[i0:], "dv": [round(x) for x in vis], "up": up, "avg50": avg,
            "last": round(vis[-1]), "lastDate": dates[-1], "skipped": notes,
            "partial": dates[-1] == _et_now().strftime("%Y-%m-%d") and _et_now().hour < 17,
        }
    print("no volume data for", mid, notes, file=sys.stderr)
    return None


def build(m):
    used = m["symbol"]
    try:
        series, live = fetch(used)
    except Exception:
        if not m.get("fallback"):
            raise
        used = m["fallback"]
        series, live = fetch(used)
    dates = [d for d, _ in series]
    closes = [c for _, c in series]
    if len(closes) < SMA_N + 50:
        raise RuntimeError(f"{used}: not enough history ({len(closes)})")
    sma = [None] * len(closes)
    run = sum(closes[:SMA_N])
    sma[SMA_N - 1] = run / SMA_N
    for i in range(SMA_N, len(closes)):
        run += closes[i] - closes[i - SMA_N]
        sma[i] = run / SMA_N
    cutoff = (datetime.strptime(dates[-1], "%Y-%m-%d") - timedelta(days=VISIBLE_DAYS)).strftime("%Y-%m-%d")
    start = max(next(i for i, d in enumerate(dates) if d >= cutoff), SMA_N - 1)
    dec = m["decimals"] + 2
    last, last_sma = closes[-1], sma[-1]
    prev_sma = sma[-1 - SLOPE_LOOKBACK]
    above = last > last_sma
    up = last_sma > prev_sma
    trend = "bullish" if (above and up) else "bearish" if (not above and not up) else "mixed"
    return {
        "id": m["id"], "name": m["name"], "subtitle": m["subtitle"],
        "symbol": used, "decimals": m["decimals"], "unit": m["unit"],
        "dates": dates[start:],
        "close": [round(c, dec) for c in closes[start:]],
        "sma150": [round(s, dec) for s in sma[start:]],
        "last": round(last, dec), "lastDate": dates[-1],
        "smaLast": round(last_sma, dec),
        "pctFromSma": round((last / last_sma - 1) * 100, 2),
        "above": above, "smaSlope": "up" if up else "down", "trend": trend,
        "volume": build_volume(m["id"], dates[start]),
    }


# ---------- Global Liquidity (v1.17) ----------
# FRED public CSV (no key). Units as published by FRED:
#   WALCL      Fed total assets, weekly (Wed), millions of USD
#   WTREGEN    Treasury General Account, weekly (Wed), millions of USD
#   RRPONTSYD  Overnight reverse repo, daily, billions of USD
#   ECBASSETSW ECB total assets, weekly (Fri), millions of EUR  -> x DEXUSEU (USD per EUR)
#   JPNASSETS  Bank of Japan total assets, monthly, 100 millions of JPY -> / DEXJPUS (JPY per USD)
# Liquidity ($T) = WALCL/1e6 - WTREGEN/1e6 - RRP/1e3 + ECB*EURUSD/1e6 + BoJ*1e8/USDJPY/1e12.
# Each series is forward-filled onto every weekday (an observation holds until the next one),
# the 150-day SMA is computed on that daily series, then the panel is put on the shared trading-day axis.
FRED_IDS = ["WALCL", "WTREGEN", "RRPONTSYD", "ECBASSETSW", "DEXUSEU", "JPNASSETS", "DEXJPUS"]
LIQ = {"id": "liquidity", "name": "Global Liquidity", "symbol": "FRED",
       "subtitle": "Fed − TGA − RRP + ECB + BoJ, USD trillions · updates weekly",
       "decimals": 2, "unit": "T", "prefix": "$"}


def fetch_fred(sid, since):
    url = f"https://fred.stlouisfed.org/graph/fredgraph.csv?id={sid}&cosd={since}"
    last_err = None
    for attempt in range(3):
        try:
            # FRED stalls requests with a browser-like "Mozilla/5.0" UA; a plain descriptive UA is answered
            req = urllib.request.Request(url, headers={"User-Agent": "five-markets/1.17 (github.com/MikeMclaughlin/five-markets)"})
            with urllib.request.urlopen(req, timeout=30) as r:
                lines = r.read().decode("utf-8").strip().splitlines()
            if not lines or "," not in lines[0] or sid not in lines[0]:
                raise RuntimeError("unexpected CSV header")
            pts = []
            for ln in lines[1:]:
                d, _, v = ln.partition(",")
                try:
                    pts.append((d, float(v)))
                except ValueError:
                    continue  # "." / blank = no observation
            if len(pts) < 10:
                raise RuntimeError("too few observations")
            return pts
        except Exception as e:  # noqa
            last_err = e
            time.sleep(2 * (attempt + 1))
    raise RuntimeError(f"FRED {sid}: {last_err}")


def build_liquidity(start_date, end_date):
    """Daily (weekday) Global Liquidity series in USD trillions with its 150-day SMA."""
    d0 = datetime.strptime(start_date, "%Y-%m-%d")
    since = (d0 - timedelta(days=SMA_N * 7 // 5 + 120)).strftime("%Y-%m-%d")  # SMA warm-up + slack for monthly BoJ
    raw = {sid: fetch_fred(sid, since) for sid in FRED_IDS}
    day, end = datetime.strptime(since, "%Y-%m-%d"), datetime.strptime(end_date, "%Y-%m-%d")
    idx = {sid: 0 for sid in FRED_IDS}
    cur = {sid: None for sid in FRED_IDS}
    dates, vals = [], []
    while day <= end:
        ds = day.strftime("%Y-%m-%d")
        for sid in FRED_IDS:
            pts = raw[sid]
            while idx[sid] < len(pts) and pts[idx[sid]][0] <= ds:
                cur[sid] = pts[idx[sid]][1]; idx[sid] += 1
        if day.weekday() < 5 and all(cur[s] is not None for s in FRED_IDS):
            c = cur
            v = (c["WALCL"] / 1e6 - c["WTREGEN"] / 1e6 - c["RRPONTSYD"] / 1e3
                 + c["ECBASSETSW"] * c["DEXUSEU"] / 1e6 + c["JPNASSETS"] * 1e8 / c["DEXJPUS"] / 1e12)
            dates.append(ds); vals.append(v)
        day += timedelta(days=1)
    if len(vals) < SMA_N + 50:
        raise RuntimeError(f"liquidity: not enough history ({len(vals)})")
    sma = [None] * len(vals)
    run = sum(vals[:SMA_N]); sma[SMA_N - 1] = run / SMA_N
    for i in range(SMA_N, len(vals)):
        run += vals[i] - vals[i - SMA_N]; sma[i] = run / SMA_N
    i0 = max(next(i for i, d in enumerate(dates) if d >= start_date), SMA_N - 1)
    obs = {sid: raw[sid][-1][0] for sid in FRED_IDS}
    return {**LIQ, "dates": dates[i0:], "close": [round(v, 4) for v in vals[i0:]],
            "sma150": [round(v, 4) for v in sma[i0:]], "volume": None,
            "source": "FRED: " + ", ".join(FRED_IDS), "latestObs": obs}


def place_liquidity(liq, axis):
    """Put the liquidity panel on the shared trading-day axis (value = latest daily value on or before
    each date) and recompute its summary fields. Also used for last-good data when FRED fails."""
    pts = list(zip(liq["dates"], liq["close"], liq["sma150"]))
    out_d, out_c, out_s, k, cur = [], [], [], 0, None
    for d in axis:
        while k < len(pts) and pts[k][0] <= d:
            cur = pts[k]; k += 1
        if cur is None:
            continue
        out_d.append(d); out_c.append(cur[1]); out_s.append(cur[2])
    liq = dict(liq, dates=out_d, close=out_c, sma150=out_s)
    last, last_sma, prev_sma = out_c[-1], out_s[-1], out_s[-1 - SLOPE_LOOKBACK]
    above, up = last > last_sma, last_sma > prev_sma
    liq.update(last=last, lastDate=out_d[-1], smaLast=last_sma,
               pctFromSma=round((last / last_sma - 1) * 100, 2), above=above,
               smaSlope="up" if up else "down",
               trend="bullish" if (above and up) else "bearish" if (not above and not up) else "mixed")
    return liq



# ---------- SOFR − EFFR spread (v1.19) ----------
# Official daily SOFR and effective federal funds rate from FRED, in percent.
# The panel plots (SOFR − EFFR) in basis points. A widening positive spread is a
# funding-stress signal (SOFR trading above the funds rate). No 150 SMA and no
# cycle bars — this is a spread around 0, not a price. Placed on the shared
# trading-day axis after Global Liquidity; a FRED failure keeps the previous series.
SOFR_META = {
    "id": "sofr", "name": "SOFR − EFFR", "symbol": "FRED",
    "subtitle": "Overnight funding spread (SOFR minus effective fed funds), basis points",
    "decimals": 1, "unit": " bp", "spread": True,
}

def build_sofr_spread(start_date, end_date):
    """Daily SOFR, EFFR and spread in basis points, on dates both series printed."""
    since = (datetime.strptime(start_date, "%Y-%m-%d") - timedelta(days=40)).strftime("%Y-%m-%d")
    sofr_pts = fetch_fred("SOFR", since)
    effr_pts = fetch_fred("EFFR", since)
    sofr = dict(sofr_pts)
    effr = dict(effr_pts)
    dates = [d for d in sorted(set(sofr) & set(effr)) if start_date <= d <= end_date]
    if len(dates) < 20:
        raise RuntimeError(f"sofr-effr: not enough overlapping prints ({len(dates)})")
    close = [round((sofr[d] - effr[d]) * 100, 2) for d in dates]  # percent * 100 = bp
    sofr_v = [round(sofr[d], 4) for d in dates]
    effr_v = [round(effr[d], 4) for d in dates]
    return {**SOFR_META, "dates": dates, "close": close, "sofr": sofr_v, "effr": effr_v,
            "volume": None, "source": "FRED: SOFR, EFFR",
            "sourceNote": "Source: FRED · SOFR − EFFR, official daily rates, basis points",
            "latestObs": {"SOFR": sofr_pts[-1][0], "EFFR": effr_pts[-1][0]}}


def place_sofr_spread(series, axis):
    """Keep prints that fall on the shared trading-day axis. No forward-fill: a missing
    official rate should not look like a new day's print. lastDate is the last actual print."""
    by = {d: (c, so, ef) for d, c, so, ef in zip(series["dates"], series["close"], series["sofr"], series["effr"])}
    out_d, out_c, out_so, out_ef = [], [], [], []
    for d in axis:
        row = by.get(d)
        if not row:
            continue
        out_d.append(d); out_c.append(row[0]); out_so.append(row[1]); out_ef.append(row[2])
    if len(out_d) < 10:
        raise RuntimeError("sofr-effr: too few prints on the shared axis")
    last, look = out_c[-1], out_c[max(0, len(out_c) - 1 - SLOPE_LOOKBACK)]
    delta = last - look
    if delta > 0.5:
        slope = "widening"
    elif delta < -0.5:
        slope = "narrowing"
    else:
        slope = "steady"
    # Card tone: positive spread = funding stress (red / below-style), negative = ease (green).
    series = dict(series, dates=out_d, close=out_c, sofr=out_so, effr=out_ef)
    series.update(last=last, lastDate=out_d[-1], lastSofr=out_so[-1], lastEffr=out_ef[-1],
                  smaLast=None, sma150=None, above=last <= 0, smaSlope=slope,
                  trend="stress" if last > 0 else "ease" if last < 0 else "flat",
                  pctFromSma=None)
    return series


def align(markets):
    """Shared calendar (v1.12): keep a date only if at least half the panels traded it, and start every
    panel on the same first day. Drops lone holiday stubs (e.g. futures/ICE bars on Jul 4 or Memorial
    Day, usually with zero volume) that would otherwise open an empty slot in every other panel."""
    from collections import Counter
    cnt = Counter(d for m in markets for d in m["dates"])
    first = max(m["dates"][0] for m in markets)
    keep = {d for d, c in cnt.items() if 2 * c >= len(markets) and d >= first}
    for m in markets:
        idx = [i for i, d in enumerate(m["dates"]) if d in keep]
        for k in ("dates", "close", "sma150"):
            m[k] = [m[k][i] for i in idx]
        v = m.get("volume")
        if v:
            idx = [i for i, d in enumerate(v["dates"]) if d in keep]
            for k in ("dates", "dv", "up", "avg50"):
                v[k] = [v[k][i] for i in idx]


def main():
    out_path = os.path.join(os.path.dirname(__file__), "..", "data", "markets.json")
    out = {"generatedAt": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
           "source": "Yahoo Finance chart API (daily closes)", "smaPeriod": SMA_N, "markets": []}
    old = {}
    try:
        with open(out_path) as f:
            old = {x["id"]: x for x in json.load(f)["markets"]}
    except Exception:
        pass
    failures = 0
    for m in MARKETS:
        try:
            out["markets"].append(build(m))
            print("ok", m["symbol"], out["markets"][-1]["lastDate"], out["markets"][-1]["last"])
        except Exception as e:
            failures += 1
            print("FAIL", m["symbol"], e, file=sys.stderr)
            if m["id"] in old:
                out["markets"].append(old[m["id"]])  # keep last good data
    if failures == len(MARKETS):
        sys.exit("all fetches failed; leaving existing data untouched")
    align(out["markets"])
    # Global Liquidity (v1.17): not part of align(); placed on the shared axis. Keeps last good data if FRED fails.
    axis = sorted({d for m in out["markets"] for d in m["dates"]})
    try:
        liq = build_liquidity(axis[0], axis[-1])
        print("ok FRED liquidity", liq["dates"][-1], round(liq["close"][-1], 3), liq["latestObs"])
    except Exception as e:
        print("FAIL FRED liquidity", e, file=sys.stderr)
        liq = old.get(LIQ["id"])
    if liq:
        out["markets"].append(place_liquidity(liq, axis))
    # SOFR − EFFR spread: not part of align(); placed on the shared axis. Keeps last good data if FRED fails.
    try:
        sofr = build_sofr_spread(axis[0], axis[-1])
        placed = place_sofr_spread(sofr, axis)
        print("ok FRED SOFR-EFFR", placed["lastDate"], placed["last"], "bp",
              "SOFR", placed["lastSofr"], "EFFR", placed["lastEffr"])
        out["markets"].append(placed)
    except Exception as e:
        print("FAIL FRED SOFR-EFFR", e, file=sys.stderr)
        prev = old.get(SOFR_META["id"])
        if prev:
            try:
                out["markets"].append(place_sofr_spread(prev, axis))
            except Exception:
                out["markets"].append(prev)
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    with open(out_path, "w") as f:
        json.dump(out, f, separators=(",", ":"))
        f.write("\n")

    try:
        from fetch_dxy_gold import write_dxy_gold
        write_dxy_gold(fetch)
    except Exception as e:
        # Sibling series for the DXY tab; a failure must not block markets.json.
        print("FAIL dxy-gold", e, file=sys.stderr)


if __name__ == "__main__":
    main()
