/**
 * Policy vs Bonds (v1.24): central-bank policy rates against 2Y and 10Y government yields over 5 years,
 * plus 52-week changes in DXY, gold and Brent. Official / free sources only; no rate futures, no FedWatch.
 *
 *   US       FRED DFEDTARU + DFEDTARL (target range midpoint), DGS2, DGS10
 *   Canada   Bank of Canada Valet: V39079 (target for the overnight rate), BD.CDN.2YR / 10YR benchmark yields
 *   UK       BoE IADB IUDBEDR (Bank Rate); 2Y and 10Y from the BoE nominal spot (zero-coupon) curve archive
 *   Euro     FRED ECBDFR (deposit facility rate); Germany 2Y/10Y from the Bundesbank Svensson curve (BBSIS)
 *   Japan    FRED IRSTCI01JPM156N (OECD call money rate, MONTHLY average); 2Y/10Y from MOF JGB rates
 *   Macro    Yahoo DX-Y.NYB and GC=F, FRED DCOILBRENTEU, weekly (W-FRI) 52-week % change as on the Liquidity tab
 * A failing country keeps its last good data and is marked stale; the others still update.
 */
import { pathToFileURL } from "node:url";
import { fetchText, fetchBuffer, parseCsv, runSource, rebuildHealth, num, addDays, isoToday } from "./common.mjs";
import { fetchFred, fetchYahoo, toDay, toIso, fridayOnOrAfter, weeklyLast, pct } from "./fetch-liquidity.mjs";
import { unzip, readSheet } from "./fetch-curves.mjs";

const FETCH_FROM = "2021-06-01";
const MONTHS = { jan: "01", feb: "02", mar: "03", apr: "04", may: "05", jun: "06", jul: "07", aug: "08", sep: "09", oct: "10", nov: "11", dec: "12" };

async function retry(fn, tries = 3) {
  let err;
  for (let i = 0; i < tries; i++) {
    try { return await fn(); } catch (e) { err = e; await new Promise((r) => setTimeout(r, 1500 * (i + 1))); }
  }
  throw err;
}
const r4 = (v) => Math.round(v * 10000) / 10000;

// step points [[date, value]] -> points at changes only
function stepsOf(daily) {
  const out = [];
  for (const [d, v] of daily) if (!out.length || Math.abs(out.at(-1)[1] - v) > 1e-9) out.push([d, v]);
  return out;
}
// value in effect at `start`, then every later change; also returns the decisions (changes after start)
function windowSteps(steps, start) {
  let cur = null;
  const later = [];
  for (const [d, v] of steps) { if (d <= start) cur = v; else later.push([d, v]); }
  const out = cur == null ? later : [[start, cur], ...later];
  const decisions = later.map(([d, v], i) => ({ date: d, from: i ? later[i - 1][1] : cur, to: v })).filter((x) => x.from != null);
  return { steps: out, decisions };
}

// ---------- countries ----------
async function fetchUs() {
  const [u, l, y2, y10] = await Promise.all(["DFEDTARU", "DFEDTARL", "DGS2", "DGS10"].map((id) => fetchFred(id, FETCH_FROM)));
  const lo = new Map(l);
  const mid = u.filter(([d]) => lo.has(d)).map(([d, v]) => [d, (v + lo.get(d)) / 2]);
  return {
    code: "US", name: "United States", policyName: "Fed target midpoint",
    policy: stepsOf(mid), y2, y10,
    sources: { policy: "FRED DFEDTARU and DFEDTARL (target range midpoint), daily", y2: "FRED DGS2", y10: "FRED DGS10" },
    flags: [],
  };
}

async function fetchCanada() {
  const url = `https://www.bankofcanada.ca/valet/observations/V39079,BD.CDN.2YR.DQ.YLD,BD.CDN.10YR.DQ.YLD/json?start_date=${FETCH_FROM}`;
  const doc = JSON.parse(await retry(() => fetchText(url, { timeout: 40000 })));
  const col = (k) => doc.observations.filter((o) => o[k]?.v != null && o[k].v !== "").map((o) => [o.d, num(o[k].v)]);
  const policy = col("V39079"), y2 = col("BD.CDN.2YR.DQ.YLD"), y10 = col("BD.CDN.10YR.DQ.YLD");
  if (!policy.length || !y2.length || !y10.length) throw new Error("Bank of Canada: a series is empty");
  return {
    code: "CA", name: "Canada", policyName: "BoC target rate",
    policy: stepsOf(policy), y2, y10,
    sources: { policy: "Bank of Canada Valet V39079 (target for the overnight rate)", y2: "Bank of Canada Valet BD.CDN.2YR.DQ.YLD", y10: "Bank of Canada Valet BD.CDN.10YR.DQ.YLD" },
    flags: ["Benchmark bond yields are CanDeal data, marked by the Bank of Canada as for reference only."],
  };
}

function ukSheetRows(xlsx, y2, y10) {
  const sheet = readSheet(xlsx, "4. spot curve");
  const hdr = Object.entries(sheet).find(([, c]) => typeof c.A === "string" && /^years/i.test(c.A));
  if (!hdr) throw new Error("BoE sheet: maturity row missing");
  const colOf = (yrs) => Object.entries(hdr[1]).find(([c, v]) => c !== "A" && v === yrs)?.[0];
  const c2 = colOf(2), c10 = colOf(10);
  if (!c2 || !c10) throw new Error("BoE sheet: 2Y/10Y columns missing");
  for (const cells of Object.values(sheet)) {
    const a = cells.A;
    if (typeof a !== "number" || a < 40000 || a > 80000) continue;
    const d = new Date(Date.UTC(1899, 11, 30) + Math.round(a) * 86400000).toISOString().slice(0, 10);
    if (d < FETCH_FROM) continue;
    if (typeof cells[c2] === "number") y2.set(d, cells[c2]);
    if (typeof cells[c10] === "number") y10.set(d, cells[c10]);
  }
}

// The archive workbooks end at the last month end; the "latest" zip carries the current month.
async function fetchUkYields() {
  const base = "https://www.bankofengland.co.uk/-/media/boe/files/statistics/yield-curves/";
  const [arch, latest] = await Promise.all([
    fetchBuffer(base + "glcnominalddata.zip", { timeout: 180000 }).then(unzip),
    fetchBuffer(base + "latest-yield-curve-data.zip", { timeout: 90000 }).then(unzip),
  ]);
  const books = [
    ...Object.keys(arch).filter((n) => /2016 to 2024|2025 to present/i.test(n)).map((n) => arch[n]),
    ...Object.keys(latest).filter((n) => /GLC Nominal daily data/i.test(n)).map((n) => latest[n]),
  ];
  if (books.length < 3) throw new Error("BoE archive: expected workbooks missing");
  const y2 = new Map(), y10 = new Map();
  for (const b of books) ukSheetRows(b, y2, y10); // later workbooks overwrite earlier ones on the same date
  const list = (m) => [...m.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1));
  return { y2: list(y2), y10: list(y10) };
}

async function fetchUk() {
  const from = "01/Jun/2021";
  const url = `https://www.bankofengland.co.uk/boeapps/database/_iadb-fromshowcolumns.asp?csv.x=yes&Datefrom=${from}&Dateto=now&SeriesCodes=IUDBEDR&CSVF=TN&UsingCodes=Y&VPD=Y&VFD=N`;
  const text = await retry(() => fetchText(url, { timeout: 40000 }));
  const policy = [];
  for (const r of parseCsv(text).slice(1)) {
    const m = r[0].match(/^(\d{1,2}) ([A-Za-z]{3}) (\d{4})$/);
    const v = num(r[1]);
    if (m && v != null) policy.push([`${m[3]}-${MONTHS[m[2].toLowerCase()]}-${m[1].padStart(2, "0")}`, v]);
  }
  if (policy.length < 100) throw new Error("BoE Bank Rate: too few rows");
  const { y2, y10 } = await fetchUkYields();
  return {
    code: "GB", name: "United Kingdom", policyName: "BoE Bank Rate",
    policy: stepsOf(policy), y2, y10,
    sources: { policy: "Bank of England IADB IUDBEDR (official Bank Rate)", y2: "Bank of England nominal spot curve, 2-year", y10: "Bank of England nominal spot curve, 10-year" },
    flags: ["2Y and 10Y are the Bank's zero-coupon spot rates, not par yields; they come from a large archive workbook (about 39 MB download)."],
  };
}

async function fetchEuro() {
  const start = FETCH_FROM;
  const bb = async (y) => {
    const code = `R${String(y).padStart(2, "0")}XX`;
    const url = `https://api.statistiken.bundesbank.de/rest/data/BBSIS/D.I.ZST.ZI.EUR.S1311.B.A604.${code}.R.A.A._Z._Z.A?format=csv&startPeriod=${start}`;
    return retry(async () => {
      const out = [];
      for (const r of parseCsv(await fetchText(url, { timeout: 40000 }), ";")) {
        if (/^\d{4}-\d{2}-\d{2}$/.test(r[0]) && num(r[1]) != null) out.push([r[0], num(r[1])]);
      }
      if (!out.length) throw new Error(`Bundesbank ${code}: no observations`);
      return out;
    });
  };
  const [policy, y2, y10] = await Promise.all([fetchFred("ECBDFR", FETCH_FROM), bb(2), bb(10)]);
  return {
    code: "EA", name: "Euro area / Germany", policyName: "ECB deposit rate",
    policy: stepsOf(policy), y2, y10,
    sources: { policy: "FRED ECBDFR (ECB deposit facility rate)", y2: "Bundesbank BBSIS Svensson 2-year (German Federal securities)", y10: "Bundesbank BBSIS Svensson 10-year (German Federal securities)" },
    flags: ["Germany stands in for the euro area: the policy rate is the ECB's, the yields are German."],
  };
}

async function fetchJapan() {
  const parse = (text) => {
    const rows = parseCsv(text);
    const head = rows.find((r) => r[0] === "Date");
    if (!head) throw new Error("MOF CSV: header missing");
    const i2 = head.indexOf("2Y"), i10 = head.indexOf("10Y");
    const y2 = [], y10 = [];
    for (const r of rows) {
      const m = r[0].match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})$/);
      if (!m) continue;
      const d = `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
      if (d < FETCH_FROM) continue;
      if (num(r[i2]) != null) y2.push([d, num(r[i2])]);
      if (num(r[i10]) != null) y10.push([d, num(r[i10])]);
    }
    return { y2, y10 };
  };
  const base = "https://www.mof.go.jp/english/policy/jgbs/reference/interest_rate/";
  const [hist, cur, call] = await Promise.all([
    retry(async () => parse(await fetchText(base + "historical/jgbcme_all.csv", { timeout: 60000 }))),
    retry(async () => parse(await fetchText(base + "jgbcme.csv", { timeout: 40000 }))),
    fetchFred("IRSTCI01JPM156N", FETCH_FROM),
  ]);
  const merge = (a, b) => [...new Map([...a, ...b]).entries()].sort((x, y) => (x[0] < y[0] ? -1 : 1));
  return {
    code: "JP", name: "Japan", policyName: "Call rate (monthly avg.)",
    policy: call.map(([d, v]) => [d, Math.round(v * 1000) / 1000]), // monthly values, no rounding to a step
    monthlyPolicy: true,
    y2: merge(hist.y2, cur.y2), y10: merge(hist.y10, cur.y10),
    sources: { policy: "FRED IRSTCI01JPM156N (OECD uncollateralised overnight call money rate, monthly average)", y2: "Japan Ministry of Finance JGB rates, 2-year", y10: "Japan Ministry of Finance JGB rates, 10-year" },
    flags: ["No free daily Bank of Japan policy-rate series: the policy line is the MONTHLY average call rate (it lags about two months and wiggles around the policy rate). Decision markers are months where it moved 0.05 pp or more."],
  };
}

// ---------- assembly ----------
function finishCountry(c, start) {
  const trim = (pts) => pts.filter(([d]) => d >= start).map(([d, v]) => [d, r4(v)]);
  const y2 = trim(c.y2), y10 = trim(c.y10);
  let steps, decisions;
  if (c.monthlyPolicy) {
    const m = c.policy;
    steps = m.filter(([d]) => d >= addDays(start, -31)).map(([d, v], i) => [d < start ? start : d, v]);
    decisions = [];
    for (let i = 1; i < m.length; i++) if (m[i][0] >= start && Math.abs(m[i][1] - m[i - 1][1]) >= 0.05) decisions.push({ date: m[i][0], from: m[i - 1][1], to: m[i][1] });
  } else {
    ({ steps, decisions } = windowSteps(c.policy, start));
  }
  if (!y2.length || !y10.length || !steps.length) throw new Error(`${c.code}: empty series after trimming`);
  const last = (a) => a.at(-1);
  const polAt = (d) => { let v = null; for (const [pd, pv] of steps) { if (pd <= d) v = pv; else break; } return v; };
  const polEnd = c.monthlyPolicy ? last(steps)[0] : null; // monthly policy is not carried past its last month
  const l10 = last(y10);
  const policyNow = c.monthlyPolicy ? last(steps)[1] : polAt(l10[0]);
  return {
    code: c.code, name: c.name, policyName: c.policyName, monthlyPolicy: Boolean(c.monthlyPolicy),
    policy: steps.map(([d, v]) => [d, r4(v)]), y2, y10, decisions: decisions.map((x) => ({ ...x, from: r4(x.from), to: r4(x.to) })),
    latest: {
      date: l10[0], policy: r4(policyNow), policyDate: c.monthlyPolicy ? polEnd : l10[0],
      y2: last(y2)[1], y10: l10[1], gap: r4(l10[1] - policyNow),
    },
    sources: c.sources, flags: c.flags,
  };
}

async function fetchMacro(endDay, startIso) {
  const [dxy, gold, brent] = await Promise.all([
    fetchYahoo({ symbol: "DX-Y.NYB", adjusted: false }),
    fetchYahoo({ symbol: "GC=F", adjusted: false }),
    fetchFred("DCOILBRENTEU", "2019-01-01"),
  ]);
  const firstWeek = fridayOnOrAfter(toDay("2020-06-01"));
  const finalLabel = fridayOnOrAfter(endDay);
  const weeks = [];
  for (let w = firstWeek; w <= finalLabel; w += 7) weeks.push(w);
  const L = Object.fromEntries(Object.entries({ DXY: dxy, Gold: gold, Brent: brent }).map(([k, pts]) => [k, weeklyLast(pts, endDay, firstWeek, finalLabel)]));
  const view = weeks.map((w, i) => i).filter((i) => weeks[i] >= toDay(startIso));
  const yoy = Object.fromEntries(Object.entries(L).map(([k, m]) => {
    const arr = weeks.map((w) => m.get(w));
    return [k, view.map((i) => { const v = i >= 52 ? pct(arr, i, 52) : null; return v == null ? null : Math.round(v * 1000) / 1000; })];
  }));
  const endIsoD = toIso(endDay);
  const lastDate = Object.fromEntries(Object.entries({ DXY: dxy, Gold: gold, Brent: brent }).map(([k, pts]) => [k, pts.filter(([d]) => d <= endIsoD).at(-1)[0]]));
  const latest = Object.fromEntries(Object.keys(yoy).map((k) => {
    const j = yoy[k].map((v) => v != null).lastIndexOf(true);
    return [k, { value: yoy[k][j], date: lastDate[k] }];
  }));
  return {
    weeks: view.map((i) => toIso(Math.min(weeks[i], endDay))), yoy, latest,
    sources: { DXY: "Yahoo Finance DX-Y.NYB", Gold: "Yahoo Finance GC=F (COMEX gold futures)", Brent: "FRED DCOILBRENTEU (EIA daily Europe Brent spot)" },
    flags: ["Brent is a daily FRED/EIA series published with a lag of a few days."],
  };
}

export async function fetchPolicyBonds(prev) {
  const fetchers = [["US", fetchUs], ["CA", fetchCanada], ["GB", fetchUk], ["EA", fetchEuro], ["JP", fetchJapan]];
  const raw = await Promise.all(fetchers.map(async ([code, fn]) => {
    try { return { code, data: await fn() }; } catch (err) { console.error(`FAIL policy-bonds ${code}: ${err.message}`); return { code, error: err.message }; }
  }));
  const fresh = raw.filter((r) => r.data);
  if (!fresh.length) throw new Error("no country could be fetched");
  const endIso = fresh.map((r) => r.data.y10.at(-1)[0]).sort().at(-1);
  const endDate = new Date(`${endIso}T00:00:00Z`);
  const start = `${endDate.getUTCFullYear() - 5}${endIso.slice(4)}`;
  const old = Object.fromEntries((prev?.countries || []).map((c) => [c.code, c]));
  const countries = raw.map((r) => {
    if (r.data) {
      try { return { ...finishCountry(r.data, start), status: "ok", error: null }; } catch (err) { r.error = err.message; }
    }
    return old[r.code] ? { ...old[r.code], status: "stale", error: r.error } : null;
  }).filter(Boolean);
  let macro;
  try { macro = { ...(await fetchMacro(toDay(endIso), start)), status: "ok", error: null }; } catch (err) {
    console.error(`FAIL policy-bonds macro: ${err.message}`);
    macro = prev?.macro?.weeks?.length ? { ...prev.macro, status: "stale", error: err.message } : null;
  }
  if (!macro) throw new Error("macro panel could not be built");
  const missing = ["US", "CA", "GB", "EA", "JP"].filter((c) => !countries.find((x) => x.code === c));
  return {
    id: "policy-bonds", name: "Policy vs Bonds", unit: "percent", asOf: endIso, view: { start, end: endIso },
    status: countries.every((c) => c.status === "ok") && macro.status === "ok" && !missing.length ? "ok" : "stale",
    error: missing.length ? `missing: ${missing.join(", ")}` : null,
    source: "FRED, Bank of Canada Valet, Bank of England, Bundesbank, Japan MOF, Yahoo Finance (no rate futures)",
    countries, macro,
  };
}

export function validatePolicyBonds(doc) {
  if (doc.countries.length < 3) throw new Error(`only ${doc.countries.length} countries`);
  for (const c of doc.countries) {
    for (const k of ["policy", "y2", "y10"]) if (!c[k]?.length) throw new Error(`${c.code} ${k} empty`);
    for (const [, v] of [...c.y2, ...c.y10, ...c.policy]) if (!(v > -2 && v < 20)) throw new Error(`${c.code} value ${v} out of range`);
  }
  if (!doc.macro?.weeks?.length) throw new Error("macro panel empty");
}

async function main() {
  await runSource("policy-bonds", "policy-bonds.json", fetchPolicyBonds, validatePolicyBonds);
  rebuildHealth();
  console.log("policy-bonds fetch complete");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => { console.error(err); process.exit(1); });
}
