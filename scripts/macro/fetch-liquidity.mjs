/**
 * Liquidity Cycle (v1.23): 5-year weekly view of S&P 500, QQQ, TLT, DXY, gold and global liquidity
 * (52-week % change), SOFR and 10-year yield levels, and a correlation grid of weekly changes.
 *
 * Global liquidity (USD bn) = WALCL/1000 - WTREGEN/1000 - RRPONTSYD
 *                             + ECBASSETSW/1000 x DEXUSEU + JPNASSETS x 0.1 / DEXJPUS
 * Each input is carried forward to the next observation (FX and the monthly BoJ balance sheet included).
 * Data: FRED CSV downloads and Yahoo Finance daily closes (ETFs use adjusted closes, as in the reference script).
 */
import { pathToFileURL } from "node:url";
import { fetchText, parseCsv, runSource, rebuildHealth, num, addDays, isoToday } from "./common.mjs";

const FRED_UA = "five-markets/1.23 (github.com/MikeMclaughlin/five-markets)"; // FRED stalls browser-like user agents
const FRED_IDS = ["WALCL", "WTREGEN", "RRPONTSYD", "ECBASSETSW", "JPNASSETS", "DEXUSEU", "DEXJPUS", "SOFR", "DGS10"];
const YAHOO = [
  { key: "SPX", symbol: "^GSPC", adjusted: false },
  { key: "QQQ", symbol: "QQQ", adjusted: true },
  { key: "TLT", symbol: "TLT", adjusted: true },
  { key: "DXY", symbol: "DX-Y.NYB", adjusted: false },
  { key: "Gold", symbol: "GC=F", adjusted: false },
  { key: "TNX", symbol: "^TNX", adjusted: false },
];
const ASSETS = ["SPX", "QQQ", "TLT", "DXY", "Gold", "GlobalLiq"];
const CORR_LABELS = ["S&P 500", "QQQ", "TLT", "DXY", "Gold", "Global liq.", "SOFR", "10Y yield"];
// Fed policy windows read from SOFR steps (FOMC-aligned). end null = still running.
export const POLICY = [
  { kind: "hike", from: "2022-03-16", to: "2023-07-26", title: "Fed hiking" },
  { kind: "cut", from: "2024-09-18", to: "2025-12-15", title: "Fed cutting" },
  { kind: "hike", from: "2026-09-17", to: null, title: "Hiking" },
];

async function retry(fn, tries = 3) {
  let err;
  for (let i = 0; i < tries; i++) {
    try {
      return await fn();
    } catch (e) {
      err = e;
      await new Promise((r) => setTimeout(r, 1500 * (i + 1)));
    }
  }
  throw err;
}

export async function fetchFred(id, cosd = "2019-01-01") {
  const url = `https://fred.stlouisfed.org/graph/fredgraph.csv?id=${id}&cosd=${cosd}`;
  return retry(async () => {
    const rows = parseCsv(await fetchText(url, { headers: { "User-Agent": FRED_UA }, timeout: 40000 }));
    if (!rows.length || rows[0][1] !== id) throw new Error(`FRED ${id}: unexpected CSV header`);
    const pts = [];
    for (const r of rows.slice(1)) {
      const v = num(r[1]);
      if (/^\d{4}-\d{2}-\d{2}$/.test(r[0]) && v != null) pts.push([r[0], v]);
    }
    if (pts.length < 20) throw new Error(`FRED ${id}: only ${pts.length} observations`);
    return pts;
  });
}

export async function fetchYahoo({ symbol, adjusted }) {
  const p1 = Math.floor(Date.parse("2020-06-01T00:00:00Z") / 1000);
  const p2 = Math.floor(Date.now() / 1000) + 2 * 86400;
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?period1=${p1}&period2=${p2}&interval=1d`;
  return retry(async () => {
    const doc = JSON.parse(await fetchText(url, { headers: { Accept: "application/json" }, timeout: 30000 }));
    const res = doc.chart?.result?.[0];
    if (!res) throw new Error(`Yahoo ${symbol}: ${doc.chart?.error?.description || "empty chart"}`);
    const off = res.meta?.gmtoffset || 0;
    const closes = (adjusted && res.indicators?.adjclose?.[0]?.adjclose) || res.indicators?.quote?.[0]?.close || [];
    const pts = [];
    (res.timestamp || []).forEach((t, i) => {
      const v = closes[i];
      if (v != null && Number.isFinite(v)) pts.push([new Date((t + off) * 1000).toISOString().slice(0, 10), v]);
    });
    if (pts.length < 500) throw new Error(`Yahoo ${symbol}: only ${pts.length} rows`);
    return pts;
  });
}

// ---------- date helpers (days since epoch) ----------
const DAY = 86400000;
export const toDay = (iso) => Math.round(Date.parse(`${iso}T00:00:00Z`) / DAY);
export const toIso = (day) => new Date(day * DAY).toISOString().slice(0, 10);
export const fridayOnOrAfter = (day) => day + ((5 - new Date(day * DAY).getUTCDay() + 7) % 7);

// weekly last value per W-FRI bucket; the final (possibly partial) bucket is labelled `endDay`
export function weeklyLast(points, endDay, firstWeek, lastWeek) {
  const byWeek = new Map();
  for (const [d, v] of points) {
    const day = toDay(d);
    if (day > endDay || v == null) continue;
    byWeek.set(fridayOnOrAfter(day), v); // points are in date order, so the last one wins
  }
  const out = new Map();
  for (let w = firstWeek; w <= lastWeek; w += 7) out.set(w, byWeek.get(w) ?? null);
  const finalLabel = fridayOnOrAfter(endDay);
  if (finalLabel > endDay && byWeek.has(finalLabel)) out.set(lastWeek, byWeek.get(finalLabel));
  return out;
}

// daily calendar series with carry-forward, from startDay to endDay
function ffillDaily(points, startDay, endDay) {
  const arr = new Array(endDay - startDay + 1).fill(null);
  let i = 0;
  let cur = null;
  const sorted = points.map(([d, v]) => [toDay(d), v]).sort((a, b) => a[0] - b[0]);
  for (let day = startDay; day <= endDay; day++) {
    while (i < sorted.length && sorted[i][0] <= day) cur = sorted[i++][1];
    arr[day - startDay] = cur;
  }
  return arr;
}

export function pct(arr, i, lag) {
  const a = arr[i], b = arr[i - lag];
  return a != null && b != null && b !== 0 ? (a / b - 1) * 100 : null;
}
function diff(arr, i) {
  return arr[i] != null && arr[i - 1] != null ? arr[i] - arr[i - 1] : null;
}
function corr(a, b) {
  const xs = [], ys = [];
  for (let i = 0; i < a.length; i++) if (a[i] != null && b[i] != null) { xs.push(a[i]); ys.push(b[i]); }
  const n = xs.length;
  const mx = xs.reduce((s, v) => s + v, 0) / n, my = ys.reduce((s, v) => s + v, 0) / n;
  let sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < n; i++) { sxy += (xs[i] - mx) * (ys[i] - my); sxx += (xs[i] - mx) ** 2; syy += (ys[i] - my) ** 2; }
  return sxy / Math.sqrt(sxx * syy);
}
const r3 = (v) => (v == null ? null : Math.round(v * 1000) / 1000);

/** raw = { fred: {ID: [[date, value]...]}, yahoo: {KEY: [[date, close]...]} }; endIso optional (for checks). */
export function buildLiquidity(raw, endIso) {
  const { fred, yahoo } = raw;
  const endDay = toDay(endIso || yahoo.SPX.at(-1)[0]);
  const endDate = new Date(endDay * DAY);
  const startDay = toDay(`${endDate.getUTCFullYear() - 5}-${toIso(endDay).slice(5)}`);
  const upTo = (pts) => pts.filter(([d]) => toDay(d) <= endDay);
  const F = Object.fromEntries(Object.entries(fred).map(([k, v]) => [k, upTo(v)]));
  const Y = Object.fromEntries(Object.entries(yahoo).map(([k, v]) => [k, upTo(v)]));

  // global liquidity, daily with carry-forward
  const d0 = toDay("2019-01-01");
  const fill = (id) => ffillDaily(F[id], d0, endDay);
  const walcl = fill("WALCL"), tga = fill("WTREGEN"), rrp = fill("RRPONTSYD"), ecb = fill("ECBASSETSW");
  const boj = fill("JPNASSETS"), fxEu = fill("DEXUSEU"), fxJp = fill("DEXJPUS");
  const glob = walcl.map((_, i) => {
    const v = [walcl[i], tga[i], rrp[i], ecb[i], boj[i], fxEu[i], fxJp[i]];
    if (v.some((x) => x == null)) return null;
    return v[0] / 1000 - v[1] / 1000 - v[2] + (v[3] / 1000) * v[5] + (v[4] * 0.1) / v[6];
  });
  const globPts = glob.map((v, i) => [toIso(d0 + i), v]).filter(([, v]) => v != null);

  // weekly levels
  const finalLabel = fridayOnOrAfter(endDay);
  const firstWeek = fridayOnOrAfter(toDay("2020-06-01"));
  const wk = (pts) => weeklyLast(pts, endDay, firstWeek, finalLabel);
  const weeks = [];
  for (let w = firstWeek; w <= finalLabel; w += 7) weeks.push(w);
  const W = { SPX: wk(Y.SPX), QQQ: wk(Y.QQQ), TLT: wk(Y.TLT), DXY: wk(Y.DXY), Gold: wk(Y.Gold), GlobalLiq: wk(globPts), SOFR: wk(F.SOFR) };
  const w10 = wk(F.DGS10), wTnx = wk(Y.TNX);
  W.UST10Y = new Map(weeks.map((w) => [w, w10.get(w) ?? wTnx.get(w) ?? null]));
  const L = Object.fromEntries(Object.entries(W).map(([k, m]) => [k, weeks.map((w) => m.get(w))]));

  const view = weeks.map((w, i) => i).filter((i) => weeks[i] >= startDay);
  const yoyFull = Object.fromEntries(ASSETS.map((k) => [k, weeks.map((_, i) => (i >= 52 ? pct(L[k], i, 52) : null))]));
  const chg = [
    weeks.map((_, i) => (i ? pct(L.SPX, i, 1) : null)),
    weeks.map((_, i) => (i ? pct(L.QQQ, i, 1) : null)),
    weeks.map((_, i) => (i ? pct(L.TLT, i, 1) : null)),
    weeks.map((_, i) => (i ? pct(L.DXY, i, 1) : null)),
    weeks.map((_, i) => (i ? pct(L.Gold, i, 1) : null)),
    weeks.map((_, i) => (i ? pct(L.GlobalLiq, i, 1) : null)),
    weeks.map((_, i) => (i ? diff(L.SOFR, i) : null)),
    weeks.map((_, i) => (i ? diff(L.UST10Y, i) : null)),
  ].map((a) => view.map((i) => a[i]));
  const matrix = chg.map((a) => chg.map((b) => Math.round(corr(a, b) * 10000) / 10000));

  // Rolling 52-week correlations of weekly changes (same weekly changes as the grid)
  const rollCorr = (a, b) => chg[0].map((_, j) => {
    if (j < 51) return null;
    const x = a.slice(j - 51, j + 1), y = b.slice(j - 51, j + 1);
    if (x.some((v) => v == null) || y.some((v) => v == null)) return null;
    return Math.round(corr(x, y) * 10000) / 10000;
  });
  const ci = Object.fromEntries(CORR_LABELS.map((l, i) => [l, i]));
  const rolling = {
    window: 52,
    pairs: [
      { id: "SPX_10Y", label: "S&P 500 vs 10Y yield", values: rollCorr(chg[ci["S&P 500"]], chg[ci["10Y yield"]]) },
      { id: "DXY_GOLD", label: "Dollar (DXY) vs Gold", values: rollCorr(chg[ci.DXY], chg[ci.Gold]) },
    ],
  };
  const n = view.filter((_, j) => chg.every((a) => a[j] != null)).length;

  // daily rate levels for the bottom panel
  const sofr = F.SOFR.filter(([d]) => toDay(d) >= startDay);
  const dgsDates = new Set(F.DGS10.map(([d]) => d));
  const tenY = [...F.DGS10, ...Y.TNX.filter(([d]) => !dgsDates.has(d))].map(([d, v]) => [d, Math.round(v * 1000) / 1000]).filter(([d]) => toDay(d) >= startDay).sort((a, b) => (a[0] < b[0] ? -1 : 1));

  const yoy = Object.fromEntries(ASSETS.map((k) => [k, view.map((i) => r3(yoyFull[k][i]))]));
  const last = (pts) => pts.at(-1);
  const latest = Object.fromEntries(ASSETS.map((k) => [k, { value: yoy[k].at(-1), date: toIso(endDay) }]));
  latest.SOFR = { value: last(sofr)[1], date: last(sofr)[0] };
  latest.UST10Y = { value: last(tenY)[1], date: last(tenY)[0] };

  const asOf = {};
  for (const [k, sym] of [["SPX", "^GSPC"], ["QQQ", "QQQ"], ["TLT", "TLT"], ["DXY", "DX-Y.NYB"], ["Gold", "GC=F"]]) asOf[sym] = last(Y[k])[0];
  for (const id of FRED_IDS) asOf[id] = last(F[id])[0];

  return {
    id: "liquidity",
    name: "Liquidity cycle",
    asOf: toIso(endDay),
    view: { start: toIso(weeks[view[0]]), end: toIso(endDay) },
    weeks: view.map((i) => toIso(Math.min(weeks[i], endDay))),
    yoy,
    rates: { SOFR: sofr.map(([d, v]) => [d, v]), UST10Y: tenY.map(([d, v]) => [d, Math.round(v * 1000) / 1000]) },
    latest,
    globalLiquidity: { value: Math.round(glob.at(-1) * 100) / 100, date: toIso(endDay), unit: "USD bn" },
    corr: { labels: CORR_LABELS, matrix, n },
    rolling,
    policy: POLICY,
    sources: asOf,
    source: "FRED (WALCL, WTREGEN, RRPONTSYD, ECBASSETSW, JPNASSETS, DEXUSEU, DEXJPUS, SOFR, DGS10) and Yahoo Finance (^GSPC, QQQ, TLT, DX-Y.NYB, GC=F, ^TNX fallback)",
  };
}

export async function fetchLiquidity() {
  const [fredEntries, yahooEntries] = await Promise.all([
    Promise.all(FRED_IDS.map(async (id) => [id, await fetchFred(id)])),
    Promise.all(YAHOO.map(async (y) => [y.key, await fetchYahoo(y)])),
  ]);
  return buildLiquidity({ fred: Object.fromEntries(fredEntries), yahoo: Object.fromEntries(yahooEntries) });
}

export function validateLiquidity(doc) {
  if (doc.weeks.length < 255) throw new Error(`only ${doc.weeks.length} weeks`);
  for (const k of ASSETS) if (doc.yoy[k].at(-1) == null) throw new Error(`${k}: latest 52-week change missing`);
  const g = doc.globalLiquidity.value;
  if (!(g > 3000 && g < 60000)) throw new Error(`global liquidity ${g} bn out of range`);
  for (const k of ["SOFR", "UST10Y"]) {
    const v = doc.latest[k].value;
    if (!(v > -1 && v < 15)) throw new Error(`${k} ${v} out of range`);
  }
  if (doc.corr.n < 240) throw new Error(`correlation sample ${doc.corr.n} weeks`);
  doc.corr.matrix.forEach((row, i) => {
    if (Math.abs(row[i] - 1) > 1e-6) throw new Error("correlation diagonal is not 1");
  });
}

async function main() {
  await runSource("liquidity", "liquidity.json", fetchLiquidity, validateLiquidity);
  rebuildHealth();
  console.log("liquidity fetch complete");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => { console.error(err); process.exit(1); });
}
