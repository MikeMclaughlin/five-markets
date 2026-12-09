/**
 * G7 Yield Curves (v1.23): the latest government yield curve for each of US, Canada, UK, Germany, France, Italy
 * and Japan, from official sources only, plotted across maturities. No futures, no FedWatch.
 *
 *   US       US Treasury daily par yield curve (CMT) CSV
 *   Canada   Bank of Canada Valet, daily benchmark bond yields
 *   UK       Bank of England nominal spot (zero-coupon) curve, daily (latest-yield-curve-data.zip, GLC nominal)
 *   Germany  Bundesbank BBSIS Svensson curve for listed Federal securities (yields, annual coupon), daily
 *   France   Banque de France Webstat FM: CNO-TEC constant-maturity OAT rates (Euronext/MTS France), daily
 *   Italy    Banca d'Italia BDS table BMK0200: benchmark BTP gross yields to maturity, daily series
 *            (the file is refreshed monthly, so its last date is up to about six weeks old)
 *   Japan    Ministry of Finance JGB interest rates, current-month CSV
 *
 * If one country fails, its last good curve is kept and marked stale; the others still update.
 */
import zlib from "node:zlib";
import { pathToFileURL } from "node:url";
import { fetchBuffer, fetchText, parseCsv, runSource, rebuildHealth, num, addDays, isoToday, daysBetween, assertDates } from "./common.mjs";

export const GRID = [1, 2, 3, 5, 7, 10, 15, 20, 30];
const label = (y) => `${y}Y`;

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

// ---------- minimal zip reader (single-disk archives, deflate or stored) ----------
export function unzip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 70000); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("zip: end of central directory not found");
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const files = {};
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error("zip: bad central directory");
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf8", p + 46, p + 46 + nameLen);
    const lh = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const raw = buf.subarray(lh, lh + csize);
    files[name] = method === 0 ? raw : zlib.inflateRawSync(raw);
    p += 46 + nameLen + extraLen + commentLen;
  }
  return files;
}

function xmlUnescape(s) {
  return s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
}

// Read one sheet of an .xlsx as { rowNumber: { columnLetters: number | string } }.
export function readSheet(xlsxBuf, sheetName) {
  const files = unzip(xlsxBuf);
  const wb = files["xl/workbook.xml"]?.toString("utf8");
  const rels = files["xl/_rels/workbook.xml.rels"]?.toString("utf8");
  if (!wb || !rels) throw new Error("xlsx: workbook missing");
  const sheetTag = [...wb.matchAll(/<sheet\b[^>]*>/g)].map((m) => m[0]).find((t) => xmlUnescape(t.match(/\bname="([^"]*)"/)?.[1] || "") === sheetName);
  if (!sheetTag) throw new Error(`xlsx: sheet "${sheetName}" not found`);
  const rid = sheetTag.match(/\br:id="([^"]*)"/)?.[1];
  const relTag = [...rels.matchAll(/<Relationship\b[^>]*>/g)].map((m) => m[0]).find((t) => t.includes(`Id="${rid}"`));
  const target = relTag?.match(/\bTarget="([^"]*)"/)?.[1];
  if (!target) throw new Error("xlsx: sheet target missing");
  const sheetXml = files[`xl/${target.replace(/^\/?(xl\/)?/, "")}`]?.toString("utf8");
  if (!sheetXml) throw new Error("xlsx: sheet xml missing");
  const strings = [];
  const sst = files["xl/sharedStrings.xml"]?.toString("utf8");
  if (sst) for (const si of sst.matchAll(/<si>([\s\S]*?)<\/si>/g)) strings.push(xmlUnescape([...si[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((m) => m[1]).join("")));
  const rows = {};
  for (const c of sheetXml.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
    const attrs = c[1];
    const ref = attrs.match(/\br="([A-Z]+)(\d+)"/);
    if (!ref || c[2] == null) continue;
    const type = attrs.match(/\bt="([^"]*)"/)?.[1];
    const v = c[2].match(/<v>([\s\S]*?)<\/v>/)?.[1];
    if (v == null) continue;
    const value = type === "s" ? strings[Number(v)] : type === "str" || type === "e" ? v : Number(v);
    (rows[ref[2]] ||= {})[ref[1]] = value;
  }
  return rows;
}

function colIndex(letters) {
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n;
}

function excelDate(serial) {
  return new Date(Date.UTC(1899, 11, 30) + Math.round(serial) * 86400000).toISOString().slice(0, 10);
}

function country(code, name, asOf, points, extra) {
  const pts = points.filter((p) => p.yield != null).sort((a, b) => a.years - b.years);
  return { code, name, asOf, points: pts.map((p) => ({ years: p.years, label: label(p.years), yield: Math.round(p.yield * 10000) / 10000 })), ...extra };
}

// ---------- US ----------
async function fetchUs() {
  const year = isoToday().slice(0, 4);
  const url = `https://home.treasury.gov/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv/${year}/all?type=daily_treasury_yield_curve&field_tdr_date_value=${year}&page&_format=csv`;
  const rows = parseCsv(await fetchText(url));
  const head = rows[0];
  const cols = { 1: "1 Yr", 2: "2 Yr", 3: "3 Yr", 5: "5 Yr", 7: "7 Yr", 10: "10 Yr", 20: "20 Yr", 30: "30 Yr" };
  const idx = Object.fromEntries(Object.entries(cols).map(([y, h]) => [y, head.indexOf(h)]));
  if (Object.values(idx).some((i) => i < 0)) throw new Error("Treasury CSV columns changed");
  let best = null;
  for (const r of rows.slice(1)) {
    const m = r[0].match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
    if (!m) continue;
    const date = `${m[3]}-${m[1]}-${m[2]}`;
    if (!best || date > best.date) best = { date, r };
  }
  if (!best) throw new Error("Treasury CSV has no rows");
  const points = Object.entries(idx).map(([y, i]) => ({ years: Number(y), yield: num(best.r[i]) }));
  return country("US", "United States", best.date, points, {
    source: "US Treasury daily par yield curve (constant maturity)",
    sourceUrl: url,
    basis: "par yield",
    limits: "",
  });
}

// ---------- Canada ----------
async function fetchCanada() {
  const url = "https://www.bankofcanada.ca/valet/observations/group/bond_yields_benchmark/json?recent=10";
  const doc = JSON.parse(await fetchText(url));
  const series = { "BD.CDN.2YR.DQ.YLD": 2, "BD.CDN.3YR.DQ.YLD": 3, "BD.CDN.5YR.DQ.YLD": 5, "BD.CDN.7YR.DQ.YLD": 7, "BD.CDN.10YR.DQ.YLD": 10, "BD.CDN.LONG.DQ.YLD": 30 };
  const obs = (doc.observations || []).filter((o) => Object.keys(series).every((k) => o[k]?.v != null)).sort((a, b) => a.d.localeCompare(b.d));
  const last = obs.at(-1);
  if (!last) throw new Error("Bank of Canada: no complete day");
  const points = Object.entries(series).map(([k, y]) => ({ years: y, yield: num(last[k].v) }));
  return country("CA", "Canada", last.d, points, {
    source: "Bank of Canada Valet, benchmark bond yields (group bond_yields_benchmark)",
    sourceUrl: url,
    basis: "benchmark bond yield",
    limits: "No 1Y, 15Y or 20Y benchmark. The 'long-term' benchmark (BD.CDN.LONG) is plotted at 30Y; the Bank does not state its exact maturity in the series.",
  });
}

// ---------- UK ----------
async function fetchUk() {
  const url = "https://www.bankofengland.co.uk/-/media/boe/files/statistics/yield-curves/latest-yield-curve-data.zip";
  const outer = unzip(await fetchBuffer(url, { timeout: 90000 }));
  const name = Object.keys(outer).find((n) => /GLC Nominal daily data/i.test(n));
  if (!name) throw new Error("BoE zip: GLC nominal workbook missing");
  const sheet = readSheet(outer[name], "4. spot curve");
  const maturities = {};
  for (const [col, v] of Object.entries(sheet["4"] || {})) if (col !== "A" && typeof v === "number") maturities[col] = v;
  let lastRow = null;
  for (const [rn, cells] of Object.entries(sheet)) {
    const v = cells.A;
    if (typeof v === "number" && v > 40000 && v < 80000 && (!lastRow || v > lastRow.serial)) lastRow = { serial: v, cells, rn };
  }
  if (!lastRow) throw new Error("BoE sheet: no dated rows");
  const byYears = {};
  for (const [col, y] of Object.entries(maturities)) {
    const v = lastRow.cells[col];
    if (typeof v === "number") byYears[y] = v;
  }
  const points = GRID.filter((y) => byYears[y] != null).map((y) => ({ years: y, yield: byYears[y] }));
  return country("GB", "United Kingdom", excelDate(lastRow.serial), points, {
    source: "Bank of England nominal spot (zero-coupon) curve, daily, GLC nominal",
    sourceUrl: url,
    basis: "zero-coupon spot rate",
    limits: "Zero-coupon spot rates, not par yields: at long maturities they sit above the par yields other countries publish (about 0.1–0.2 pp at 20Y).",
  });
}

// ---------- Germany ----------
async function fetchGermany() {
  const start = addDays(isoToday(), -20);
  const get = async (y) => {
    const code = `R${String(y).padStart(2, "0")}XX`;
    const url = `https://api.statistiken.bundesbank.de/rest/data/BBSIS/D.I.ZST.ZI.EUR.S1311.B.A604.${code}.R.A.A._Z._Z.A?format=csv&startPeriod=${start}`;
    const pts = await retry(async () => {
      const rows = parseCsv(await fetchText(url), ";");
      const out = [];
      for (const r of rows) {
        if (/^\d{4}-\d{2}-\d{2}$/.test(r[0]) && num(r[1]) != null) out.push({ date: r[0], value: num(r[1]) });
      }
      if (!out.length) throw new Error(`Bundesbank ${code}: no observations`);
      return out;
    });
    return { url, pts };
  };
  const all = await Promise.all(GRID.map((y) => get(y).then((r) => ({ y, ...r }))));
  const dates = all.map((a) => new Set(a.pts.map((p) => p.date)));
  const common = [...dates[0]].filter((d) => dates.every((s) => s.has(d))).sort();
  const date = common.at(-1);
  if (!date) throw new Error("Bundesbank: no common date across maturities");
  const points = all.map((a) => ({ years: a.y, yield: a.pts.find((p) => p.date === date).value }));
  return country("DE", "Germany", date, points, {
    source: "Bundesbank BBSIS, Svensson yield curve for listed Federal securities (A604), daily",
    sourceUrl: all[0].url.replace("R01XX", "R<maturity>XX"),
    basis: "yield on listed Federal securities (annual coupon)",
    limits: "",
  });
}

// ---------- France ----------
async function fetchFrance() {
  const url = "https://webstat.banque-france.fr/export/csv-columns/fr/selection/5385693";
  const rows = parseCsv(await retry(() => fetchText(url)), ";");
  const head = rows[0];
  const cols = {};
  for (const y of GRID) {
    const i = head.findIndex((h) => h.trim() === `Taux de l'Echéance Constante - ${y} an${y > 1 ? "s" : ""}`);
    if (i >= 0) cols[y] = i;
  }
  if (Object.keys(cols).length < 7) throw new Error("Webstat TEC export: columns changed");
  let best = null;
  for (const r of rows) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(r[0])) continue;
    if (Object.values(cols).some((i) => num(r[i]) == null)) continue;
    if (!best || r[0] > best[0]) best = r;
  }
  if (!best) throw new Error("Webstat TEC export: no complete day");
  const points = Object.entries(cols).map(([y, i]) => ({ years: Number(y), yield: num(best[i]) }));
  return country("FR", "France", best[0], points, {
    source: "Banque de France Webstat FM, OAT constant-maturity rates (CNO-TEC, Euronext/MTS France), daily",
    sourceUrl: url,
    basis: "constant-maturity OAT yield",
    limits: "Euronext's licence note on TEC values limits them to information-only use.",
  });
}

// ---------- Italy ----------
async function fetchItaly() {
  const url = "https://a2a.bancaditalia.it/infostat/dataservices/export/EN/CSV/DATA/CUBE/BANKITALIA/DIFF/BMK0200";
  const files = unzip(await fetchBuffer(url, { timeout: 90000 }));
  const name = Object.keys(files).find((n) => n.toLowerCase().endsWith(".csv"));
  if (!name) throw new Error("Banca d'Italia zip: csv missing");
  const rows = parseCsv(files[name].toString("utf8"), ";");
  const head = rows[0];
  const series = { "MFN_BMK.D.020.922.0.EUR.203": 3, "MFN_BMK.D.020.922.0.EUR.205": 5, "MFN_BMK.D.020.922.0.EUR.210": 10, "MFN_BMK.D.020.922.0.EUR.230": 30 };
  const idx = Object.fromEntries(Object.entries(series).map(([k, y]) => [y, head.indexOf(k)]));
  if (Object.values(idx).some((i) => i < 0)) throw new Error("BMK0200 columns changed");
  let best = null;
  for (const r of rows.slice(1)) {
    const m = r[0].match(/^(\d{4})\/(\d{2})\/(\d{2})$/);
    if (!m) continue;
    if (Object.values(idx).some((i) => num(r[i]) == null)) continue;
    const date = `${m[1]}-${m[2]}-${m[3]}`;
    if (!best || date > best.date) best = { date, r };
  }
  if (!best) throw new Error("BMK0200: no complete day");
  const points = Object.entries(idx).map(([y, i]) => ({ years: Number(y), yield: num(best.r[i]) }));
  return country("IT", "Italy", best.date, points, {
    source: "Banca d'Italia BDS table BMK0200, benchmark BTP gross yields to maturity (daily)",
    sourceUrl: url,
    basis: "benchmark BTP gross yield to maturity",
    limits: "Only 3Y, 5Y, 10Y and 30Y benchmarks. The Bank of Italy refreshes this file about once a month, so the latest date is typically 2–6 weeks old.",
  });
}

// ---------- Japan ----------
async function fetchJapan() {
  const url = "https://www.mof.go.jp/english/policy/jgbs/reference/interest_rate/jgbcme.csv";
  const rows = parseCsv(await retry(() => fetchText(url)));
  const head = rows.find((r) => r[0] === "Date");
  if (!head) throw new Error("MOF CSV: header missing");
  const cols = {};
  for (const y of GRID) {
    const i = head.indexOf(`${y}Y`);
    if (i >= 0) cols[y] = i;
  }
  if (Object.keys(cols).length < GRID.length) throw new Error("MOF CSV: maturities missing");
  let best = null;
  for (const r of rows) {
    const m = r[0].match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})$/);
    if (!m) continue;
    if (Object.values(cols).some((i) => num(r[i]) == null)) continue;
    const date = `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
    if (!best || date > best.date) best = { date, r };
  }
  if (!best) throw new Error("MOF CSV: no complete day");
  const points = Object.entries(cols).map(([y, i]) => ({ years: Number(y), yield: num(best.r[i]) }));
  return country("JP", "Japan", best.date, points, {
    source: "Japan Ministry of Finance, JGB interest rates (current month CSV)",
    sourceUrl: url,
    basis: "JGB yield by remaining maturity",
    limits: "",
  });
}

const FETCHERS = [fetchUs, fetchCanada, fetchUk, fetchGermany, fetchFrance, fetchItaly, fetchJapan];

function validateCountry(c) {
  if (c.points.length < 3) throw new Error(`${c.code}: only ${c.points.length} maturities`);
  for (const p of c.points) if (!(p.yield > -1 && p.yield < 15)) throw new Error(`${c.code} ${p.label} yield ${p.yield} outside -1..15`);
  if (c.asOf > addDays(isoToday(), 2)) throw new Error(`${c.code}: future date ${c.asOf}`);
  if (daysBetween(c.asOf, isoToday()) > 120) throw new Error(`${c.code}: curve older than 120 days (${c.asOf})`);
}

export async function fetchCurves(prev) {
  const old = Object.fromEntries((prev?.countries || []).map((c) => [c.code, c]));
  const codes = ["US", "CA", "GB", "DE", "FR", "IT", "JP"];
  const results = await Promise.all(FETCHERS.map(async (fn, i) => {
    try {
      const c = await fn();
      validateCountry(c);
      return { ...c, status: "ok", error: null, fetchedAt: new Date().toISOString() };
    } catch (err) {
      console.error(`FAIL curve ${codes[i]}: ${err.message}`);
      if (old[codes[i]]?.points?.length) return { ...old[codes[i]], status: "stale", error: err.message };
      return null;
    }
  }));
  const countries = results.filter(Boolean);
  if (!countries.some((c) => c.status === "ok")) throw new Error("no country curve could be fetched");
  const missing = codes.filter((c) => !countries.find((x) => x.code === c));
  return {
    id: "g7-curves",
    name: "G7 yield curves",
    unit: "percent",
    asOf: countries.map((c) => c.asOf).sort().at(-1),
    status: countries.every((c) => c.status === "ok") && !missing.length ? "ok" : "stale",
    error: missing.length ? `missing: ${missing.join(", ")}` : countries.filter((c) => c.status !== "ok").map((c) => `${c.code}: ${c.error}`).join("; ") || null,
    source: "Official sources per country (see each country's source)",
    countries,
  };
}

export function validateCurves(doc) {
  if (!doc.countries?.length) throw new Error("no countries");
  for (const c of doc.countries) if (!c.points?.length) throw new Error(`${c.code} empty`);
}

async function main() {
  await runSource("g7-curves", "g7-curves.json", fetchCurves, validateCurves);
  rebuildHealth();
  console.log("g7-curves fetch complete");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => { console.error(err); process.exit(1); });
}
