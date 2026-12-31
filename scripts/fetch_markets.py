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
    {"id": "soxx", "name": "SOXX", "subtitle": "iShares Semiconductor ETF", "symbol": "SOXX", "decimals": 2, "unit": ""},
    {"id": "tnx", "name": "10-Year Yield", "subtitle": "US Treasury yield", "symbol": "^TNX", "decimals": 3, "unit": "%"},
    {"id": "bonds", "name": "Bonds", "subtitle": "30-Year Treasury bond futures", "symbol": "ZB=F", "decimals": 3, "unit": ""},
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
    "soxx": [("SOXX", 1, "etf")],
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



# ---------- SOFR (v1.20) ----------
# A standard chart: the daily Secured Overnight Financing Rate (%) from FRED with its 150-day SMA, plus the NY Fed's
# daily SOFR transaction volume ($ billions) as the volume strip. Only real print dates are kept (no forward-fill),
# restricted to the shared trading-day axis. Keeps last good data if FRED fails; keeps last good volume if the NY Fed fails.
SOFR_META = {
    "id": "sofr", "name": "SOFR", "symbol": "FRED",
    "subtitle": "Secured Overnight Financing Rate, %",
    "decimals": 2, "unit": "%",
}
NYFED_SOFR = "https://markets.newyorkfed.org/api/rates/secured/sofr/search.json?startDate={a}&endDate={b}"


def fetch_nyfed_sofr(start, end):
    last_err = None
    for attempt in range(3):
        try:
            req = urllib.request.Request(NYFED_SOFR.format(a=start, b=end),
                                         headers={"User-Agent": "five-markets/1.19 (github.com/MikeMclaughlin/five-markets)"})
            with urllib.request.urlopen(req, timeout=30) as r:
                rows = json.load(r)["refRates"]
            vol = {x["effectiveDate"]: float(x["volumeInBillions"]) for x in rows
                   if x.get("volumeInBillions") is not None}
            if len(vol) < 10:
                raise RuntimeError("too few observations")
            return vol
        except Exception as e:  # noqa
            last_err = e
            time.sleep(2 * (attempt + 1))
    raise RuntimeError(f"NY Fed SOFR volume: {last_err}")


def build_sofr(start_date, end_date, old_volume=None):
    d0 = datetime.strptime(start_date, "%Y-%m-%d")
    since = (d0 - timedelta(days=SMA_N * 7 // 5 + 60)).strftime("%Y-%m-%d")  # SMA warm-up
    pts = [(d, v) for d, v in fetch_fred("SOFR", since) if d <= end_date]
    dates, vals = [d for d, _ in pts], [v for _, v in pts]
    if len(vals) < SMA_N + 50:
        raise RuntimeError(f"sofr: not enough history ({len(vals)})")
    sma = [None] * len(vals)
    run = sum(vals[:SMA_N]); sma[SMA_N - 1] = run / SMA_N
    for i in range(SMA_N, len(vals)):
        run += vals[i] - vals[i - SMA_N]; sma[i] = run / SMA_N
    # volume strip (dollars) on the same print dates
    volume = None
    try:
        vb = fetch_nyfed_sofr(since, end_date)
        dv = [vb[d] * 1e9 if d in vb else None for d in dates]
        axis_ok = [d in vb for d in dates]
        i0v = next(i for i, d in enumerate(dates) if d >= start_date)
        vd, vv, up, avg = [], [], [], []
        for i in range(i0v, len(dates)):
            if not axis_ok[i]:
                continue
            win = [x for x in dv[max(0, i - DV_AVG_N + 1):i + 1] if x]
            vd.append(dates[i]); vv.append(round(dv[i]))
            up.append(1 if i > 0 and vals[i] >= vals[i - 1] else 0)
            avg.append(round(sum(win) / len(win)) if win else None)
        volume = {"symbol": "SOFR", "kind": "rate", "multiplier": 1, "note": "NY Fed SOFR transaction volume",
                  "dates": vd, "dv": vv, "up": up, "avg50": avg, "last": vv[-1], "lastDate": vd[-1],
                  "skipped": [], "partial": False}
        print("ok NY Fed SOFR volume", vd[-1], round(vv[-1] / 1e9), "B")
    except Exception as e:
        print("FAIL NY Fed SOFR volume", e, file=sys.stderr)
        volume = old_volume
    i0 = max(next(i for i, d in enumerate(dates) if d >= start_date), SMA_N - 1)
    return {**SOFR_META, "dates": dates[i0:], "close": [round(v, 4) for v in vals[i0:]],
            "sma150": [round(v, 4) for v in sma[i0:]], "volume": volume,
            "source": "FRED: SOFR; NY Fed: SOFR volume", "latestObs": {"SOFR": dates[-1]}}


def place_sofr(series, axis):
    """Keep only print dates that are on the shared axis and recompute the summary fields.
    Also used for last-good data when FRED fails."""
    ax = set(axis)
    keep = [i for i, d in enumerate(series["dates"]) if d in ax]
    if len(keep) < SLOPE_LOOKBACK + 2:
        raise RuntimeError("sofr: too few prints on the shared axis")
    d = [series["dates"][i] for i in keep]
    c = [series["close"][i] for i in keep]
    sm = [series["sma150"][i] for i in keep]
    out = dict(series, dates=d, close=c, sma150=sm)
    v = series.get("volume")
    if v:
        k = [i for i, x in enumerate(v["dates"]) if x in ax]
        v = dict(v, dates=[v["dates"][i] for i in k], dv=[v["dv"][i] for i in k],
                 up=[v["up"][i] for i in k], avg50=[v["avg50"][i] for i in k])
        v.update(last=v["dv"][-1], lastDate=v["dates"][-1])
        out["volume"] = v
    last, last_sma, prev_sma = c[-1], sm[-1], sm[-1 - SLOPE_LOOKBACK]
    above, up = last > last_sma, last_sma > prev_sma
    out.update(last=last, lastDate=d[-1], smaLast=last_sma,
               pctFromSma=round((last / last_sma - 1) * 100, 2), above=above,
               smaSlope="up" if up else "down",
               trend="bullish" if (above and up) else "bearish" if (not above and not up) else "mixed")
    return out


# ---------- Broad Dollar Index (v1.22) ----------
# The Dollar panel uses the Fed's nominal broad trade-weighted dollar index (goods and services, Jan 2006 = 100)
# from FRED DTWEXBGS. It is a daily series published weekly (about a one-week lag). Only real print dates on the
# shared axis are kept (no forward-fill), like SOFR. The volume strip stays traded dollar volume (DX futures, else
# UUP), since the broad index itself is not traded. Keeps last good data if FRED fails.
DOLLAR_META = {
    "id": "dollar", "name": "Broad Dollar Index", "symbol": "DTWEXBGS",
    "subtitle": "Fed nominal broad dollar index (FRED), updates weekly",
    "decimals": 2, "unit": "",
}


def build_broad_dollar(start_date, end_date):
    d0 = datetime.strptime(start_date, "%Y-%m-%d")
    since = (d0 - timedelta(days=SMA_N * 7 // 5 + 60)).strftime("%Y-%m-%d")  # SMA warm-up
    pts = [(d, v) for d, v in fetch_fred("DTWEXBGS", since) if d <= end_date]
    dates, vals = [d for d, _ in pts], [v for _, v in pts]
    if len(vals) < SMA_N + 50:
        raise RuntimeError(f"dollar: not enough history ({len(vals)})")
    sma = [None] * len(vals)
    run = sum(vals[:SMA_N]); sma[SMA_N - 1] = run / SMA_N
    for i in range(SMA_N, len(vals)):
        run += vals[i] - vals[i - SMA_N]; sma[i] = run / SMA_N
    i0 = max(next(i for i, d in enumerate(dates) if d >= start_date), SMA_N - 1)
    return {**DOLLAR_META, "dates": dates[i0:], "close": [round(v, 4) for v in vals[i0:]],
            "sma150": [round(v, 4) for v in sma[i0:]], "volume": build_volume("dollar", dates[i0]),
            "source": "FRED: DTWEXBGS", "latestObs": {"DTWEXBGS": dates[-1]}}


def align(markets):
    """Shared calendar (v1.12): keep a date only if at least half the panels traded it, and start every
    panel on the same first day. Drops lone holiday stubs (e.g. futures/ICE bars on Jul 4 or Memorial
    Day, usually with zero volume) that would otherwise open an empty slot in every other panel."""
    from collections import Counter
    # SOXX (v1.27) follows the existing shared calendar without changing it for the other panels.
    base = [m for m in markets if m.get("id") != "soxx"] or markets
    cnt = Counter(d for m in base for d in m["dates"])
    first = max(m["dates"][0] for m in base)
    keep = {d for d, c in cnt.items() if 2 * c >= len(base) and d >= first}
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
    # Broad Dollar (v1.22): not part of align(); placed on the shared axis. Keeps last good data if FRED fails.
    prev_d = old.get("dollar")
    if prev_d and prev_d.get("symbol") != DOLLAR_META["symbol"]:
        prev_d = None  # an older Yahoo DXY entry is not the broad index; ignore it
    try:
        placed = place_sofr(build_broad_dollar(axis[0], axis[-1]), axis)
        print("ok FRED DTWEXBGS", placed["lastDate"], placed["last"])
        out["markets"].append(placed)
    except Exception as e:
        print("FAIL FRED DTWEXBGS", e, file=sys.stderr)
        if prev_d:
            try:
                out["markets"].append(place_sofr(prev_d, axis))
            except Exception:
                out["markets"].append(prev_d)
    # SOFR: not part of align(); placed on the shared axis. Keeps last good data if FRED fails.
    prev = old.get(SOFR_META["id"])
    if prev and (prev.get("spread") or "sma150" not in prev):
        prev = None  # an older SOFR − EFFR spread entry is not a rate chart; ignore it
    try:
        placed = place_sofr(build_sofr(axis[0], axis[-1], prev and prev.get("volume")), axis)
        print("ok FRED SOFR", placed["lastDate"], placed["last"], "%")
        out["markets"].append(placed)
    except Exception as e:
        print("FAIL FRED SOFR", e, file=sys.stderr)
        if prev:
            try:
                out["markets"].append(place_sofr(prev, axis))
            except Exception:
                out["markets"].append(prev)
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    with open(out_path, "w") as f:
        json.dump(out, f, separators=(",", ":"))
        f.write("\n")

    try:
        write_history(out, os.path.join(os.path.dirname(out_path), "markets-history.json"))
    except Exception as e:
        print("FAIL history", e, file=sys.stderr)  # keep the previous history file

    try:
        from fetch_dxy_gold import write_dxy_gold
        write_dxy_gold(fetch, dollar_fn=lambda since: fetch_fred("DTWEXBGS", since))
    except Exception as e:
        # Sibling series for the DXY tab; a failure must not block markets.json.
        print("FAIL dxy-gold", e, file=sys.stderr)



# ---------- Full history for cycle/swing stats (v1.26) ----------
# data/markets-history.json holds each market's full available daily history (dates, close, 150-day SMA),
# used only by the cycle/zigzag math and the usual-length stats. markets.json (the chart window) is unchanged.
# Yahoo range=max is downsampled to monthly bars, so the full daily history is requested with period1=0.
# Each market keeps its last good history if its fetch fails; the file is left alone if nothing could be built.
HIST_FRED_START = "1900-01-01"


def fetch_full(symbol):
    url = ("https://query1.finance.yahoo.com/v8/finance/chart/" + urllib.parse.quote(symbol)
           + f"?period1=0&period2={int(time.time()) + 86400}&interval=1d&includePrePost=false")
    last_err = None
    for attempt in range(4):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (five-markets)"})
            with urllib.request.urlopen(req, timeout=60) as r:
                res = json.load(r)["chart"]["result"][0]
            if res.get("meta", {}).get("dataGranularity") not in (None, "1d"):
                raise RuntimeError(f"not daily ({res['meta'].get('dataGranularity')})")
            meta = res.get("meta", {})
            pts = {}
            for t, c in zip(res["timestamp"], res["indicators"]["quote"][0]["close"]):
                if c is None:
                    continue
                d, _ = _day(t, meta)
                pts[d] = c
            return sorted(pts.items())
        except Exception as e:  # noqa
            last_err = e
            time.sleep(2 * (attempt + 1))
    raise RuntimeError(f"{symbol}: {last_err}")


def _sma(vals):
    sma = [None] * len(vals)
    if len(vals) < SMA_N:
        return sma
    run = sum(vals[:SMA_N]); sma[SMA_N - 1] = run / SMA_N
    for i in range(SMA_N, len(vals)):
        run += vals[i] - vals[i - SMA_N]; sma[i] = run / SMA_N
    return sma


def _hist_entry(mid, symbol, dates, vals, dec, source):
    sma = _sma(vals)
    i0 = SMA_N - 1
    if len(vals) < SMA_N + 50:
        raise RuntimeError(f"{mid}: not enough history ({len(vals)})")
    return {"id": mid, "symbol": symbol, "source": source, "dates": dates[i0:],
            "close": [round(v, dec) for v in vals[i0:]], "sma150": [round(s, dec) for s in sma[i0:]]}


def hist_yahoo(m, shown_symbol):
    used = shown_symbol or m["symbol"]
    try:
        series = fetch_full(used)
    except Exception:
        if used != m["symbol"] or not m.get("fallback"):
            raise
        used = m["fallback"]; series = fetch_full(used)
    return _hist_entry(m["id"], used, [d for d, _ in series], [c for _, c in series], m["decimals"] + 2,
                       "Yahoo Finance chart API (daily closes, full history)")


def hist_fred_series(sid, start=HIST_FRED_START):
    return fetch_fred(sid, start)


def hist_dollar():
    pts = hist_fred_series("DTWEXBGS")
    return _hist_entry("dollar", "DTWEXBGS", [d for d, _ in pts], [v for _, v in pts], 4, "FRED: DTWEXBGS (full series)")


def hist_sofr():
    pts = [(d, v) for d, v in hist_fred_series("SOFR", "2018-01-01")]
    return _hist_entry("sofr", "FRED", [d for d, _ in pts], [v for _, v in pts], 4, "FRED: SOFR (since 2018)")


def _hist_axis(yahoo):
    """Long shared calendar, same rule as align(): a date is kept if at least half of the Yahoo panels that
    already have history on that date traded it. Drops lone holiday stubs (futures bars on Jul 4 etc.)."""
    from collections import Counter
    spans = [(e["dates"][0], e["dates"][-1], set(e["dates"])) for e in yahoo.values()]
    cnt = Counter(d for _, _, ds in spans for d in ds)
    keep = []
    for d in sorted(cnt):
        active = sum(1 for a, b, _ in spans if a <= d <= b)
        if active and 2 * cnt[d] >= active:
            keep.append(d)
    return keep


def _filter_dates(e, keep):
    idx = [i for i, d in enumerate(e["dates"]) if d in keep]
    e = dict(e)
    for k in ("dates", "close", "sma150"):
        e[k] = [e[k][i] for i in idx]
    return e


def _place_ffill(e, axis):
    """Liquidity placement (as place_liquidity): value = latest daily value on or before each axis date."""
    pts = list(zip(e["dates"], e["close"], e["sma150"]))
    out_d, out_c, out_s, k, cur = [], [], [], 0, None
    last = axis[-1] if axis else None
    for d in axis:
        while k < len(pts) and pts[k][0] <= d:
            cur = pts[k]; k += 1
        if cur is None:
            continue
        out_d.append(d); out_c.append(cur[1]); out_s.append(cur[2])
    # axis is built from Yahoo panels; extend through later axis dates only (forward-filled), as the display does
    return dict(e, dates=out_d, close=out_c, sma150=out_s)


def hist_liquidity():
    raw = {sid: hist_fred_series(sid) for sid in FRED_IDS}
    start = max(raw[sid][0][0] for sid in FRED_IDS)  # first day every component exists
    # Run through the latest observation of any component (components are forward-filled), as the display series does.
    day, end = datetime.strptime(start, "%Y-%m-%d"), datetime.strptime(max(raw[sid][-1][0] for sid in FRED_IDS), "%Y-%m-%d")
    idx = {sid: 0 for sid in FRED_IDS}; cur = {sid: None for sid in FRED_IDS}
    dates, vals = [], []
    while day <= end:
        ds = day.strftime("%Y-%m-%d")
        for sid in FRED_IDS:
            pts = raw[sid]
            while idx[sid] < len(pts) and pts[idx[sid]][0] <= ds:
                cur[sid] = pts[idx[sid]][1]; idx[sid] += 1
        if day.weekday() < 5 and all(cur[s] is not None for s in FRED_IDS):
            c = cur
            vals.append(c["WALCL"] / 1e6 - c["WTREGEN"] / 1e6 - c["RRPONTSYD"] / 1e3
                        + c["ECBASSETSW"] * c["DEXUSEU"] / 1e6 + c["JPNASSETS"] * 1e8 / c["DEXJPUS"] / 1e12)
            dates.append(ds)
        day += timedelta(days=1)
    e = _hist_entry("liquidity", "FRED", dates, vals, 4, "FRED: " + ", ".join(FRED_IDS) + " (full series)")
    e["componentsFrom"] = {sid: raw[sid][0][0] for sid in FRED_IDS}
    return e


def write_history(out, hist_path):
    old = {}
    try:
        with open(hist_path) as f:
            old = json.load(f).get("markets", {})
    except Exception:
        pass
    shown = {m["id"]: m.get("symbol") for m in out["markets"]}
    fresh = set()
    jobs = [(m["id"], lambda m=m: hist_yahoo(m, shown.get(m["id"]))) for m in MARKETS]
    jobs += [("liquidity", hist_liquidity), ("dollar", hist_dollar), ("sofr", hist_sofr)]
    res = {}
    for mid, fn in jobs:
        try:
            res[mid] = fn()
            fresh.add(mid)
            print("ok history", mid, res[mid]["dates"][0], res[mid]["dates"][-1], len(res[mid]["dates"]))
        except Exception as e:
            print("FAIL history", mid, e, file=sys.stderr)
            if mid in old:
                res[mid] = old[mid]  # keep last good history
    if not res:
        print("history: nothing built and no previous file; leaving it untouched", file=sys.stderr)
        return
    # Put every freshly built series on the long shared calendar so bar counts match the display convention.
    yahoo = {mid: res[mid] for mid in fresh if mid in {m["id"] for m in MARKETS}}
    if yahoo:
        base = {mid: e for mid, e in yahoo.items() if mid != "soxx"}
        axis = _hist_axis(base or yahoo)
        ax = set(axis)
        for mid in list(fresh):
            if mid in yahoo or mid in ("dollar", "sofr"):
                res[mid] = _filter_dates(res[mid], ax)
            elif mid == "liquidity":
                res[mid] = _place_ffill(res[mid], axis)
    doc = {"generatedAt": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
           "note": "Full daily history per market for cycle/swing stats only (v1.26).", "markets": res}
    tmp = hist_path + ".tmp"
    with open(tmp, "w") as f:
        json.dump(doc, f, separators=(",", ":")); f.write("\n")
    os.replace(tmp, hist_path)

if __name__ == "__main__":
    main()
