/**
 * Crowding badges (v1.25): CFTC Commitments of Traders, Legacy futures-only (Socrata dataset 6dca-aqww).
 * For each Markets chart, non-commercial net position (long minus short) and its percentile rank against the
 * trailing 156 weekly reports (3 years, latest included). No futures pricing or odds data.
 * On failure the previous cot.json is kept and marked stale.
 */
import { pathToFileURL } from "node:url";
import { fetchText, writeJson, readJson, rebuildHealth } from "./common.mjs";

const WINDOW = 156;
const CONTRACTS = [
  { id: "stocks", code: "13874A", name: "E-mini S&P 500" },
  { id: "qqq", code: "209742", name: "Nasdaq Mini (Nasdaq-100 E-mini)" },
  { id: "tnx", code: "043602", name: "UST 10Y Note" },
  { id: "bonds", code: "043602", name: "UST 10Y Note" },
  { id: "dollar", code: "098662", name: "USD Index (ICE Futures U.S.)" },
  { id: "gold", code: "088691", name: "Gold (COMEX)" },
];

async function fetchContract(code) {
  const q = new URLSearchParams({
    cftc_contract_market_code: code,
    $select: "report_date_as_yyyy_mm_dd,market_and_exchange_names,noncomm_positions_long_all,noncomm_positions_short_all",
    $order: "report_date_as_yyyy_mm_dd DESC",
    $limit: String(WINDOW + 10),
  });
  const url = `https://publicreporting.cftc.gov/resource/6dca-aqww.json?${q}`;
  let err;
  for (let i = 0; i < 3; i++) {
    try {
      const rows = JSON.parse(await fetchText(url, { timeout: 40000 }));
      const pts = rows
        .map((r) => ({
          date: String(r.report_date_as_yyyy_mm_dd || "").slice(0, 10),
          market: r.market_and_exchange_names,
          long: Number(r.noncomm_positions_long_all),
          short: Number(r.noncomm_positions_short_all),
        }))
        .filter((p) => /^\d{4}-\d{2}-\d{2}$/.test(p.date) && Number.isFinite(p.long) && Number.isFinite(p.short))
        .map((p) => ({ ...p, net: p.long - p.short }));
      const uniq = [...new Map(pts.map((p) => [p.date, p])).values()].sort((a, b) => (a.date < b.date ? -1 : 1));
      if (uniq.length < WINDOW) throw new Error(`CFTC ${code}: only ${uniq.length} weekly reports`);
      return uniq.slice(-WINDOW);
    } catch (e) {
      err = e;
      await new Promise((r) => setTimeout(r, 1500 * (i + 1)));
    }
  }
  throw err;
}

// percentile rank of the latest value: share of the window at or below it, in percent (0..100)
function percentile(values, latest) {
  const below = values.filter((v) => v < latest).length;
  const ties = values.filter((v) => v === latest).length;
  return Math.round(((below + 0.5 * ties) / values.length) * 1000) / 10;
}

export async function fetchCot(prev) {
  const codes = [...new Set(CONTRACTS.map((c) => c.code))];
  const got = {};
  await Promise.all(codes.map(async (code) => {
    try { got[code] = await fetchContract(code); } catch (err) { console.error(`FAIL cot ${code}: ${err.message}`); got[code] = err.message; }
  }));
  const old = prev?.markets || {};
  const markets = {};
  let stale = false;
  for (const c of CONTRACTS) {
    const rows = got[c.code];
    if (Array.isArray(rows)) {
      const last = rows.at(-1);
      const pct = percentile(rows.map((r) => r.net), last.net);
      markets[c.id] = {
        contract: c.name,
        market: last.market,
        code: c.code,
        date: last.date,
        long: last.long,
        short: last.short,
        net: last.net,
        percentile: pct,
        weeks: rows.length,
        state: pct >= 90 ? "long" : pct <= 10 ? "short" : "neutral",
        status: "ok",
      };
    } else if (old[c.id]) {
      markets[c.id] = { ...old[c.id], status: "stale", error: rows };
      stale = true;
    } else {
      stale = true;
    }
  }
  if (!Object.keys(markets).length) throw new Error("no COT data and nothing to keep");
  return {
    id: "cot",
    name: "CFTC COT non-commercial net positions and 3-year percentile",
    source: "CFTC Commitments of Traders, Legacy futures-only, publicreporting.cftc.gov dataset 6dca-aqww",
    window: WINDOW,
    asOf: Object.values(markets).map((m) => m.date).sort().at(-1),
    status: stale ? "stale" : "ok",
    markets,
  };
}

async function main() {
  const prev = readJson("cot.json");
  try {
    const next = await fetchCot(prev);
    next.fetchedAt = new Date().toISOString();
    writeJson("cot.json", next);
    console.log(`OK   cot status=${next.status} asOf=${next.asOf}`);
  } catch (err) {
    console.error(`FAIL cot: ${err.message}`);
    if (prev?.markets && Object.keys(prev.markets).length) {
      writeJson("cot.json", { ...prev, status: "stale", error: err.message, fetchedAt: new Date().toISOString() });
      console.log(`KEEP cot last good asOf=${prev.asOf || "-"}`);
    }
  }
  rebuildHealth();
  console.log("cot fetch complete");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => { console.error(err); process.exit(1); });
}
