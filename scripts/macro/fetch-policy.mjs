/**
 * Item 9: actual published policy rates only — no futures, forwards, or implied paths.
 * Fed: NY Fed EFFR plus the official target range from the same NY Fed series.
 * ECB: euro short-term rate (€STR) and the deposit facility rate (date-of-change levels, forward-filled).
 * Fixed window: last 2 years. This series does not follow the dashboard period selector.
 */
import { pathToFileURL } from "node:url";
import { fetchText, parseCsv, writeJson, runSource, rebuildHealth, addDays, isoToday } from "./common.mjs";

function num(v) {
  const n = Number(String(v).trim().replace(",", "."));
  return Number.isFinite(n) ? n : null;
}

function parseEcbCsv(text) {
  const rows = parseCsv(text);
  const header = rows[0];
  const dateIdx = header.indexOf("TIME_PERIOD");
  const valueIdx = header.indexOf("OBS_VALUE");
  if (dateIdx < 0 || valueIdx < 0) throw new Error("unexpected ECB CSV header");
  const points = [];
  for (const row of rows.slice(1)) {
    const date = row[dateIdx];
    const value = num(row[valueIdx]);
    if (date && value != null) points.push({ date, value });
  }
  points.sort((a, b) => a.date.localeCompare(b.date));
  return points;
}

async function fetchEffr() {
  const end = isoToday();
  const start = addDays(end, -800);
  const url = `https://markets.newyorkfed.org/api/rates/unsecured/effr/search.json?startDate=${start}&endDate=${end}`;
  const doc = JSON.parse(await fetchText(url));
  const rows = doc.refRates || [];
  if (rows.length < 50) throw new Error(`EFFR rows ${rows.length}`);
  const points = rows
    .map((r) => ({
      date: r.effectiveDate,
      value: num(r.percentRate),
      targetFrom: num(r.targetRateFrom),
      targetTo: num(r.targetRateTo),
    }))
    .filter((p) => p.date && p.value != null)
    .sort((a, b) => a.date.localeCompare(b.date));
  const last = points.at(-1);
  if (last.value < -1 || last.value > 15) throw new Error(`EFFR out of range ${last.value}`);
  return {
    points,
    asOf: last.date,
    source: "NY Fed Markets Data API, unsecured EFFR (percentRate, targetRateFrom, targetRateTo)",
    sourceUrl: url,
    last,
  };
}

async function fetchEstr() {
  const url = "https://data-api.ecb.europa.eu/service/data/EST/B.EU000A2X2A25.WT?format=csvdata&startPeriod=2020-01-01";
  const points = parseEcbCsv(await fetchText(url));
  if (points.length < 50) throw new Error(`€STR rows ${points.length}`);
  const last = points.at(-1);
  if (last.value < -2 || last.value > 15) throw new Error(`€STR out of range ${last.value}`);
  return {
    points,
    asOf: last.date,
    source: "ECB Data Portal EST/B.EU000A2X2A25.WT (euro short-term rate, volume-weighted trimmed mean)",
    sourceUrl: url,
    last,
  };
}

async function fetchDfr() {
  const url = "https://data-api.ecb.europa.eu/service/data/FM/D.U2.EUR.4F.KR.DFR.LEV?format=csvdata&startPeriod=2015-01-01";
  const changes = parseEcbCsv(await fetchText(url));
  if (!changes.length) throw new Error("ECB deposit facility rate missing");
  const last = changes.at(-1);
  if (last.value < -2 || last.value > 15) throw new Error(`DFR out of range ${last.value}`);
  return {
    changes,
    asOf: last.date,
    source: "ECB Data Portal FM/D.U2.EUR.4F.KR.DFR.LEV (deposit facility, date of changes)",
    sourceUrl: url,
    last,
  };
}

export async function fetchPolicyRates() {
  const [effr, estr, dfr] = await Promise.all([fetchEffr(), fetchEstr(), fetchDfr()]);
  const cut = addDays(isoToday(), -730); // last 2 years
  const trim = (pts) => pts.filter((p) => p.date >= cut);
  const asOf = [effr.asOf, estr.asOf, dfr.asOf].sort().at(-1);
  return {
    id: "policy-rates",
    name: "Fed and ECB actual policy rates",
    window: "Last 2 years of actual published rates (this chart does not follow the period selector)",
    unit: "percent",
    asOf,
    source: "NY Fed EFFR (with target range); ECB €STR and deposit facility rate",
    effr: { ...effr, points: trim(effr.points) },
    estr: { ...estr, points: trim(estr.points) },
    dfr,
  };
}

export function validatePolicyRates(doc) {
  if (!doc.effr?.points?.length || !doc.estr?.points?.length) throw new Error("policy rates incomplete");
  if (!doc.dfr?.changes?.length) throw new Error("DFR missing");
  const e = doc.effr.points.at(-1).value;
  const s = doc.estr.points.at(-1).value;
  if (e < -1 || e > 15) throw new Error("EFFR range");
  if (s < -2 || s > 15) throw new Error("€STR range");
}

async function main() {
  await runSource("policy-rates", "policy-rates.json", fetchPolicyRates, validatePolicyRates);
  rebuildHealth();
  console.log("policy-rates fetch complete");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => { console.error(err); process.exit(1); });
}
