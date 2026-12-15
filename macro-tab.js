const APP_VERSION = "1.20";
const FILES = [
  "health", "eurusd", "dxy", "treasury", "fx", "cftc", "bunds",
  "bonds", "policy-rates", "real-yield", "commodities", "auctions", "meetings", "g7-curves",
];
const HEAT_ORDER = ["EUR", "JPY", "GBP", "CHF", "CAD", "AUD", "NZD", "SEK", "NOK"];
const HEAT_COLS = [
  ["1D", "One-day percent change in the currency's value versus the US dollar. Positive (blue) means stronger versus the dollar; negative (orange) means weaker."],
  ["1W", "One-week percent change versus the US dollar, from the fixing on or before seven days earlier. Positive means the currency strengthened versus the dollar."],
  ["1M", "Thirty-day percent change versus the US dollar. Positive means the currency strengthened versus the dollar."],
];

let period = Number(localStorage.getItem("fm.macroPeriod") || 90);
if (![30, 90, 180, 365].includes(period)) period = 90;
let heatSort = { key: "order", dir: 1 };
let data = {};

function addDays(iso, days) {
  return new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);
}
function pretty(iso) {
  if (!iso) return "—";
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${d} ${months[m - 1]} ${y}`;
}
function stamp(iso) {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return pretty(iso);
  return date.toLocaleString("en-US", { hour: "numeric", minute: "2-digit", day: "numeric", month: "short", year: "numeric", timeZone: "America/New_York" }) + " ET";
}
function fmt(n, digits) {
  const value = Number(n);
  if (!Number.isFinite(value)) return "—";
  return value.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}
function signed(n, digits, suffix = "") {
  if (!Number.isFinite(n)) return "—";
  const body = fmt(Math.abs(n), digits);
  if (n > 0) return `+${body}${suffix}`;
  if (n < 0) return `−${body}${suffix}`;
  return `${body}${suffix}`;
}
function cls(n) { return n < 0 ? "down" : "up"; }
function onOrBefore(points, date) {
  let ans = null;
  for (const p of points) {
    if (p.date <= date) ans = p;
    else break;
  }
  return ans;
}
function windowOf(points, days) {
  if (!points?.length) return [];
  const end = points[points.length - 1].date;
  const start = addDays(end, -days);
  return points.filter((p) => p.date >= start);
}
function xs(n) {
  return Array.from({ length: n }, (_, i) => (n === 1 ? 1 : i / (n - 1)));
}
function xLabels(days) {
  return [1, 2 / 3, 1 / 3, 0].map((frac) => ({
    at: 1 - frac,
    text: frac === 0 ? "Now" : frac === 1 ? `${days}d ago` : `${Math.round(days * frac)}d`,
  }));
}
function asof(date, extra = "") {
  return `as of ${pretty(date)}${extra}`;
}
// Period change (v1.22): first datapoint in the selected window to the last.
// mode "pct" = percent change; "bp" = change in basis points for a series in percent / percentage points;
// "bpRaw" = change for a series already in bp; "count" = change in contracts.
function periodChange(points, mode, digits, unit = "") {
  const pts = points.filter((p) => Number.isFinite(p.value));
  if (pts.length < 2) return "";
  const a = pts[0], b = pts.at(-1);
  let chg, text;
  if (mode === "pct") { chg = (b.value / a.value - 1) * 100; text = signed(chg, 2, "%"); }
  else if (mode === "bp") { chg = (b.value - a.value) * 100; text = signed(Math.round(chg), 0, " bp"); }
  else if (mode === "bpRaw") { chg = b.value - a.value; text = signed(Math.round(chg), 0, " bp"); }
  else { chg = b.value - a.value; text = `${chg > 0 ? "+" : chg < 0 ? "−" : ""}${Math.abs(Math.round(chg)).toLocaleString("en-US")} contracts`; }
  const v = (x) => `${x < 0 ? "−" : ""}${mode === "count" ? Math.abs(Math.round(x)).toLocaleString("en-US") : fmt(Math.abs(x), digits)}${mode === "count" ? "" : unit}`;
  return `${period}d change: <b class="${cls(chg)}">${text}</b> (${v(a.value)} on ${pretty(a.date)} → ${v(b.value)} on ${pretty(b.date)})`;
}
// Axis labels (v1.22, Global Macro tab): round tick values with units, and real dates on the time axis.
function stepDecimals(step) {
  const t = String(Number(step.toPrecision(6)));
  return t.includes(".") ? t.split(".")[1].length : 0;
}
function tickFmt(prefix = "", suffix = "") {
  return (v, step) => `${v < 0 ? "−" : ""}${prefix}${Math.abs(v).toFixed(stepDecimals(step))}${suffix}`;
}
function tickK(v, step) {
  if (v === 0) return "0";
  const k = Math.abs(v) / 1000;
  return `${v < 0 ? "−" : ""}${k.toFixed(stepDecimals(step / 1000))}k`;
}
function dateLabels(points) {
  const n = points.length;
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const short = (iso) => {
    const [y, m, d] = iso.split("-").map(Number);
    return `${d} ${months[m - 1]}${period >= 180 ? ` ’${String(y).slice(2)}` : ""}`;
  };
  return [0, 1 / 3, 2 / 3, 1].map((frac) => {
    const i = Math.round(frac * (n - 1));
    return { at: n > 1 ? i / (n - 1) : 1, text: short(points[i].date) };
  });
}
function setChange(id, html) {
  const el = document.getElementById(id);
  if (el) el.innerHTML = html;
}
function empty(el, message) {
  el.innerHTML = `<div class="empty">${message}</div>`;
}

async function load() {
  const rows = await Promise.all(FILES.map(async (name) => {
    try {
      const res = await fetch(`data/macro/${name}.json`, { cache: "no-cache" });
      if (!res.ok) throw new Error(String(res.status));
      return [name, await res.json()];
    } catch (err) {
      return [name, { status: "error", error: err.message, points: [] }];
    }
  }));
  const next = Object.fromEntries(rows);
  for (const [name, doc] of Object.entries(next)) {
    if (doc && (doc.points?.length || doc.levels || doc.bars || doc.meetings || doc.auctions || doc.gold || doc.de2y || doc.anchor || doc.effr?.points?.length || doc.estr?.points?.length)) {
      data[name] = doc;
    } else if (!data[name]) {
      data[name] = doc;
    }
  }
  render();
}


function lockDates(root) {
  root.querySelectorAll(".sub, .k-asof, #foot-fresh").forEach((el) => {
    const text = el.textContent;
    if (!/as of \d{1,2} [A-Za-z]{3} \d{4}/.test(text)) return;
    const frag = document.createDocumentFragment();
    const re = /as of \d{1,2} [A-Za-z]{3} \d{4}/g;
    let last = 0;
    let match;
    while ((match = re.exec(text))) {
      frag.append(text.slice(last, match.index));
      const span = document.createElement("span");
      span.className = "nowrap";
      span.textContent = match[0];
      frag.append(span);
      last = match.index + match[0].length;
    }
    frag.append(text.slice(last));
    el.replaceChildren(frag);
  });
}

function kpi(label, value, change, changeText, sparkValues, sparkColor, dateLine, perf = "") {
  return `<article class="card">
    <div class="k-label">${label}</div>
    <div class="k-value">${value}</div>
    <div class="k-change ${cls(change)}">${changeText}</div>
    <div class="k-asof">${dateLine}</div>
    ${perf ? `<div class="k-asof">${perf}</div>` : ""}
    <div class="spark" data-spark="${sparkColor}">${sparkValues.join(",")}</div>
  </article>`;
}

function renderKpis() {
  const host = document.getElementById("kpis");
  const eur = data.eurusd?.points || [];
  const dxyDoc = data.dxy?.points?.length ? data.dxy : data["broad-usd"];
  const dxy = dxyDoc?.points || [];
  const ust = data.treasury?.points || [];
  const cards = [];
  if (eur.length > 1) {
    const w = windowOf(eur, period);
    const last = eur.at(-1);
    const prev = eur.at(-2);
    const pct = (last.value / prev.value - 1) * 100;
    cards.push(kpi("EUR/USD", fmt(last.value, 4), pct, `${signed(pct, 2, "%")} <span>today</span>`, w.map((p) => p.value), pct < 0 ? Chart.ORANGE : Chart.BLUE, asof(last.date), periodChange(w, "pct", 4)));
  } else cards.push(kpi("EUR/USD", "—", 0, "Unavailable", [], Chart.BLUE, data.eurusd?.error || "No print yet"));
  if (dxy.length > 1) {
    const last = dxy.at(-1);
    const prev = dxy.at(-2);
    const pct = (last.value / prev.value - 1) * 100;
    const name = dxyDoc.name || "Dollar Index (DXY)";
    const badge = dxyDoc.fallback ? `<span class="badge">Fed broad</span>` : "";
    cards.push(kpi(`${name}${badge}`, fmt(last.value, 1), pct, `${signed(pct, 2, "%")} <span>today</span>`, windowOf(dxy, period).map((p) => p.value), pct < 0 ? Chart.ORANGE : Chart.BLUE, asof(last.date, dxyDoc.fallback ? " · not ICE DXY" : ""), periodChange(windowOf(dxy, period), "pct", 2)));
  } else cards.push(kpi("Dollar Index (DXY)", "—", 0, "Unavailable", [], Chart.BLUE, data.dxy?.error || "No print yet"));
  if (ust.length > 1 && ust.at(-1)["10yr"] != null) {
    const last = ust.at(-1);
    const prev = ust.at(-2);
    const bp = (last["10yr"] - prev["10yr"]) * 100;
    cards.push(kpi("US 10Y Treasury", `${fmt(last["10yr"], 2)}%`, bp, `${signed(Math.round(bp), 0, " bp")} <span>today</span>`, windowOf(ust, period).map((p) => p["10yr"]).filter(Number.isFinite), bp < 0 ? Chart.ORANGE : Chart.BLUE, asof(last.date), periodChange(windowOf(ust, period).filter((p) => p["10yr"] != null).map((p) => ({ date: p.date, value: p["10yr"] })), "bp", 2, "%")));
  } else cards.push(kpi("US 10Y Treasury", "—", 0, "Unavailable", [], Chart.BLUE, data.treasury?.error || "No print yet"));
  host.innerHTML = cards.join("");
  host.querySelectorAll(".spark").forEach((el) => {
    const values = el.textContent.split(",").map(Number).filter(Number.isFinite);
    Chart.sparkline(el, values, el.dataset.spark);
  });

  const wide = document.getElementById("curve-card");
  if (ust.length > 1 && ust.at(-1)["10yr"] != null && ust.at(-1)["2yr"] != null) {
    const series = ust.filter((p) => p["10yr"] != null && p["2yr"] != null).map((p) => ({ date: p.date, value: (p["10yr"] - p["2yr"]) * 100 }));
    const last = series.at(-1);
    const prev = series.at(-2);
    const chg = last.value - prev.value;
    const w = windowOf(series, period);
    wide.innerHTML = `<div>
      <div class="k-label">2s10s curve</div>
      <div class="k-value">${signed(Math.round(last.value), 0, " bp")}</div>
      <div class="k-change ${cls(chg)}">${signed(Math.round(chg), 0, " bp")} <span>today</span></div>
      <div class="k-asof">${asof(last.date)} · 10Y minus 2Y</div>
      <div class="k-asof">${periodChange(w, "bpRaw", 0, " bp")}</div>
    </div><div class="spark" id="curve-spark"></div>`;
    Chart.sparkline(document.getElementById("curve-spark"), w.map((p) => p.value), chg < 0 ? Chart.ORANGE : Chart.BLUE);
  } else {
    wide.innerHTML = `<div><div class="k-label">2s10s curve</div><div class="empty">${data.treasury?.error || "Unavailable"}</div></div>`;
  }
}

function renderEur() {
  const points = windowOf(data.eurusd?.points || [], period);
  const sub = document.getElementById("eur-sub");
  const el = document.getElementById("eur-chart");
  if (points.length < 2) return empty(el, data.eurusd?.error || "EUR/USD is not available yet");
  sub.textContent = `Last ${period} days · falling price = euro weakening vs dollar · ${asof(points.at(-1).date)}`;
  setChange("eur-chg", periodChange(points, "pct", 4));
  const maMap = new Map((data.eurusd.ma200 || []).map((p) => [p.date, p.value]));
  const ma = points.filter((p) => maMap.has(p.date));
  const decision = (data.meetings?.meetings || [])
    .filter((m) => m.bank === "ECB" && m.decisionDate >= points[0].date && m.decisionDate <= points.at(-1).date)
    .sort((a, b) => a.decisionDate.localeCompare(b.decisionDate))
    .at(-1);
  let marker = null;
  if (decision) {
    const idx = points.findIndex((p) => p.date >= decision.decisionDate);
    const at = idx < 0 ? 1 : idx / (points.length - 1);
    marker = { x: at, label: "ECB decision", color: Chart.BLUE };
  }
  Chart.lineChart(el, {
    xLabels: dateLabels(points),
    yFormat: tickFmt("$"),
    ticks: 5,
    marker,
    series: [
      {
        name: "EUR/USD",
        color: Chart.ORANGE,
        area: true,
        points: points.map((p, i) => ({ x: i / (points.length - 1), y: p.value, title: `${pretty(p.date)} · ${fmt(p.value, 4)}` })),
      },
      {
        name: "200-day average",
        color: "#c5ceda",
        dashed: true,
        width: 1.6,
        dot: false,
        points: ma.map((p) => ({ x: points.findIndex((row) => row.date === p.date) / (points.length - 1), y: maMap.get(p.date), title: `${pretty(p.date)} · 200d ${fmt(maMap.get(p.date), 4)}` })),
      },
    ],
  });
}

function heatColor(value) {
  const t = Math.min(1, Math.abs(value) / 6);
  const mix = (a, b) => a.map((v, i) => Math.round(v + (b[i] - v) * Math.pow(t, 0.8)));
  const rgb = value < 0 ? mix([42, 34, 30], [255, 159, 74]) : mix([22, 40, 72], [61, 141, 255]);
  return `rgb(${rgb.join(",")})`;
}

function renderHeat() {
  const fx = data.fx;
  const host = document.getElementById("heat");
  if (!fx?.changes) return empty(host, fx?.error || "FX heatmap is not available yet");
  const rows = HEAT_ORDER.map((ccy, index) => ({ ccy, index, ...fx.changes[ccy] }));
  const key = heatSort.key;
  rows.sort((a, b) => {
    if (key === "order") return (a.index - b.index) * heatSort.dir;
    if (key === "ccy") return a.ccy.localeCompare(b.ccy) * heatSort.dir;
    return ((a[key] ?? 0) - (b[key] ?? 0)) * heatSort.dir;
  });
  const arrow = (col) => heatSort.key === col ? (heatSort.dir > 0 ? "▲" : "▼") : "";
  const head = `<th data-sort="ccy" title="G10 currency code. Click to sort the rows alphabetically.">Currency <span class="arrow">${arrow("ccy")}</span></th>`
    + HEAT_COLS.map(([col, title]) => `<th data-sort="${col}" title="${title}">${col} <span class="arrow">${arrow(col)}</span></th>`).join("");
  const body = rows.map((row) => `<tr><td class="name">${row.ccy}</td>${HEAT_COLS.map(([col]) => {
    const v = row[col];
    return `<td class="cell" style="background:${heatColor(v)}" title="${row.ccy} ${col}: ${signed(v, 2, "%")} versus the US dollar">${signed(v, 1)}</td>`;
  }).join("")}</tr>`).join("");
  host.innerHTML = `<table class="heat"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>
    <p class="sub">${asof(fx.asOf)} · USD value of each currency, percent change. ECB reference rates.</p>`;
  host.querySelectorAll("th").forEach((th) => {
    th.addEventListener("click", () => {
      const col = th.dataset.sort;
      heatSort = { key: col, dir: heatSort.key === col ? -heatSort.dir : (col === "ccy" ? 1 : -1) };
    renderHeat();
  });
  lockDates(host);
});
}

function renderCftc() {
  const points = windowOf(data.cftc?.points || [], period);
  const el = document.getElementById("cftc-chart");
  document.getElementById("cftc-sub").textContent = `Last ${period} days, weekly · CFTC legacy futures-only EURO FX (099741). Net = noncommercial long − short. Below zero = net short euro. ${asof(data.cftc?.asOf)}`;
  if (points.length < 2) return empty(el, data.cftc?.error || "CFTC positioning is not available yet");
  setChange("cftc-chg", periodChange(points.map((p) => ({ date: p.date, value: p.net })), "count", 0));
  Chart.columnBars(el, {
    bars: points.map((p) => ({
      value: p.net,
      color: p.net < 0 ? Chart.ORANGE : Chart.BLUE,
      title: `${pretty(p.date)} · net ${p.net.toLocaleString("en-US")} · long ${p.long.toLocaleString("en-US")} · short ${p.short.toLocaleString("en-US")} · open interest ${p.openInterest.toLocaleString("en-US")}`,
    })),
    xLabels: [{ at: 0, text: dateLabels(points)[0].text }, { at: 1, text: dateLabels(points)[3].text }],
    yFormat: tickK,
    ticks: 4,
  });
}

function paired(german, field, sign) {
  const us = (data.treasury?.points || []).filter((p) => p[field] != null);
  const out = [];
  let j = 0;
  for (const g of german) {
    while (j < us.length && us[j].date < g.date) j += 1;
    if (j < us.length && us[j].date === g.date) {
      const gap = sign * (us[j][field] - g.value);
      out.push({ date: g.date, value: gap, us: us[j][field], de: g.value });
    }
  }
  return out;
}

function renderGap() {
  const all = paired(data.bunds?.de2y || [], "2yr", 1);
  const points = windowOf(all, period);
  const el = document.getElementById("gap-chart");
  document.getElementById("gap-sub").textContent = `Last ${period} days · wider gap = rates pull toward the dollar · US 2Y minus German 2Y, percentage points. ${asof(points.at(-1)?.date || data.bunds?.asOf)}`;
  if (points.length < 2) return empty(el, "No overlapping US and German 2Y dates in this period");
  setChange("gap-chg", periodChange(points, "bp", 2, " pp"));
  Chart.lineChart(el, {
    xLabels: dateLabels(points),
    yFormat: tickFmt("", " pp"),
    ticks: 5,
    series: [{
      name: "US−DE 2Y",
      color: Chart.BLUE,
      points: points.map((p, i) => ({ x: i / (points.length - 1), y: p.value, title: `${pretty(p.date)} · gap ${fmt(p.value, 2)} pp · US ${fmt(p.us, 2)} · DE ${fmt(p.de, 2)}` })),
    }],
  });
}

function renderBund() {
  const all = paired(data.bunds?.de10y || [], "10yr", -1);
  const points = windowOf(all, period);
  const el = document.getElementById("bund-chart");
  document.getElementById("bund-sub").textContent = `Last ${period} days · more negative = Europe offers less yield vs US · German 10Y minus US 10Y. ${asof(points.at(-1)?.date || data.bunds?.asOf)}`;
  if (points.length < 2) return empty(el, "No overlapping Bund and Treasury 10Y dates in this period");
  setChange("bund-chg", periodChange(points, "bp", 2, " pp"));
  Chart.lineChart(el, {
    xLabels: dateLabels(points),
    yFormat: tickFmt("", " pp"),
    ticks: 5,
    series: [{
      name: "Bund−UST",
      color: Chart.ORANGE,
      points: points.map((p, i) => ({ x: i / (points.length - 1), y: p.value, title: `${pretty(p.date)} · ${fmt(p.value, 2)} pp · Bund ${fmt(p.de, 2)} · UST ${fmt(p.us, 2)}` })),
    }],
  });
}

function renderCurve() {
  const ust = data.treasury?.points || [];
  const el = document.getElementById("ust-chart");
  const legend = document.getElementById("ust-legend");
  if (!ust.length) return empty(el, data.treasury?.error || "Yield curve is not available yet");
  const last = ust.at(-1);
  const tenors = [["3mo", "3M"], ["2yr", "2Y"], ["5yr", "5Y"], ["10yr", "10Y"], ["30yr", "30Y"]];
  const snaps = [
    { name: "Today", color: Chart.BLUE, dashed: false, row: last },
    { name: "45d ago", color: "#c5ceda", dashed: true, row: onOrBefore(ust, addDays(last.date, -45)) },
    { name: "90d ago", color: Chart.ORANGE, dashed: false, row: onOrBefore(ust, addDays(last.date, -90)) },
  ];
  document.getElementById("curve-sub").textContent = `Today (${pretty(last.date)}) vs 45d ago (${pretty(snaps[1].row?.date)}) vs 90d ago (${pretty(snaps[2].row?.date)})`;
  Chart.lineChart(el, {
    tickMode: "half",
    suffix: "%",
    yFormat: tickFmt("", "%"),
    xLabels: tenors.map(([, label], i) => ({ at: i / (tenors.length - 1), text: label })),
    series: snaps.filter((s) => s.row).map((s) => ({
      name: s.name,
      color: s.color,
      dashed: s.dashed,
      dot: false,
      points: tenors.map(([,], i) => ({
        x: i / (tenors.length - 1),
        y: s.row[tenors[i][0]],
        title: `${s.name} ${tenors[i][1]} · ${fmt(s.row[tenors[i][0]], 2)}% · ${pretty(s.row.date)}`,
      })).filter((p) => Number.isFinite(p.y)),
    })),
  });
  legend.innerHTML = snaps.map((s) => `<span><i style="background:${s.color}"></i>${s.name}</span>`).join("");
}

function renderBonds() {
  const el = document.getElementById("bond-chart");
  const bars = data.bonds?.bars || [];
  if (bars.length !== 7) return empty(el, data.bonds?.error || "Bond spreads are not available yet");
  const rows = [...bars].sort((a, b) => a.spreadBp - b.spreadBp);
  Chart.horizontalBars(el, rows.map((bar) => ({
    label: bar.country,
    sub: `${bar.badges.length ? `${bar.badges.join(" · ")} · ` : ""}as of ${pretty(bar.asOf)}`,
    value: bar.spreadBp,
    color: bar.spreadBp < 0 ? Chart.ORANGE : Chart.BLUE,
    display: signed(bar.spreadBp, 0, " bp"),
    title: `${bar.country} 10Y ${fmt(bar.yield, 2)}% on ${pretty(bar.asOf)} minus US 10Y ${fmt(bar.us10y, 2)}% on ${pretty(bar.us10yDate)} = ${bar.spreadBp} bp. ${bar.source}`,
  })));
}

function renderPolicy() {
  const el = document.getElementById("path-chart");
  const doc = data["policy-rates"] || {};
  const sub = document.getElementById("path-sub");
  sub.textContent = `Last 2 years of actual published rates. This chart does not follow the period selector. Fed: NY Fed EFFR (blue) with the official target range. ECB: €STR (orange) and the deposit facility rate (dashed). ${asof(doc.asOf)}`;
  const cut = addDays(new Date().toISOString().slice(0, 10), -730);
  const effr = (doc.effr?.points || []).filter((p) => p.date >= cut);
  const estr = (doc.estr?.points || []).filter((p) => p.date >= cut);
  const dfr = (doc.dfr?.changes || []).filter((p) => p.date >= cut);
  if (effr.length < 2 && estr.length < 2) return empty(el, doc.error || "Policy rates are not available yet");
  const dates = [...effr.map((p) => p.date), ...estr.map((p) => p.date), ...dfr.map((p) => p.date)].sort();
  const x0 = dates[0], x1 = dates.at(-1);
  const t0 = Date.parse(`${x0}T00:00:00Z`), t1 = Date.parse(`${x1}T00:00:00Z`);
  const xOf = (iso) => (t1 === t0 ? 0 : (Date.parse(`${iso}T00:00:00Z`) - t0) / (t1 - t0));
  const series = [];
  if (effr.some((p) => p.targetFrom != null && p.targetTo != null)) {
    series.push({
      name: "Fed target floor",
      color: "rgba(74,163,255,0.55)",
      dashed: true,
      points: effr.filter((p) => p.targetFrom != null).map((p) => ({
        x: xOf(p.date), y: p.targetFrom, title: `${pretty(p.date)} · Fed target floor ${fmt(p.targetFrom, 2)}%`,
      })),
    });
    series.push({
      name: "Fed target ceiling",
      color: "rgba(74,163,255,0.55)",
      dashed: true,
      points: effr.filter((p) => p.targetTo != null).map((p) => ({
        x: xOf(p.date), y: p.targetTo, title: `${pretty(p.date)} · Fed target ceiling ${fmt(p.targetTo, 2)}%`,
      })),
    });
  }
  if (effr.length) series.push({
    name: "EFFR",
    color: Chart.BLUE,
    points: effr.map((p) => ({ x: xOf(p.date), y: p.value, title: `${pretty(p.date)} · EFFR ${fmt(p.value, 2)}%` })),
  });
  if (estr.length) series.push({
    name: "€STR",
    color: Chart.ORANGE,
    points: estr.map((p) => ({ x: xOf(p.date), y: p.value, title: `${pretty(p.date)} · €STR ${fmt(p.value, 3)}%` })),
  });
  if (dfr.length) series.push({
    name: "ECB deposit facility",
    color: Chart.ORANGE,
    dashed: true,
    points: dfr.map((p) => ({ x: xOf(p.date), y: p.value, title: `${pretty(p.date)} · ECB deposit facility ${fmt(p.value, 2)}%` })),
  });
  const year0 = x0.slice(0, 4), year1 = x1.slice(0, 4);
  Chart.lineChart(el, {
    tickMode: "half",
    suffix: "%",
    ticks: 5,
    xLabels: [
      { at: 0, text: pretty(x0) },
      { at: 0.5, text: year0 === year1 ? "" : year1 },
      { at: 1, text: pretty(x1) },
    ].filter((l) => l.text),
    series,
  });
  const legend = document.getElementById("path-legend");
  const lastF = effr.at(-1), lastE = estr.at(-1), lastD = dfr.at(-1);
  legend.innerHTML =
    `<span><i style="background:${Chart.BLUE}"></i>EFFR ${lastF ? fmt(lastF.value, 2) + "%" : ""}</span>` +
    `<span><i style="background:rgba(74,163,255,0.55)"></i>Fed target ${lastF && lastF.targetFrom != null ? fmt(lastF.targetFrom, 2) + "–" + fmt(lastF.targetTo, 2) + "%" : "range"}</span>` +
    `<span><i style="background:${Chart.ORANGE}"></i>€STR ${lastE ? fmt(lastE.value, 3) + "%" : ""}</span>` +
    `<span><i style="background:${Chart.ORANGE}"></i>ECB DFR ${lastD ? fmt(lastD.value, 2) + "%" : ""}</span>`;
}

function renderReal() {
  const points = windowOf(data["real-yield"]?.points || [], period);
  const el = document.getElementById("real-chart");
  const doc = data["real-yield"] || {};
  const realTitle = el.closest("article")?.querySelector("h2");
  if (realTitle) realTitle.textContent = "US 10Y real yield (TIPS)";
  document.getElementById("real-sub").textContent = `Last ${period} days · higher real yields tend to support the dollar · Treasury real yield curve · ${asof(doc.asOf)}`;
  if (points.length < 2) return empty(el, doc.error || "Real yield is not available yet");
  Chart.lineChart(el, {
    tickMode: "half",
    suffix: "%",
    xLabels: xLabels(period),
    series: [{
      name: "US 10Y real",
      color: Chart.BLUE,
      points: points.map((p, i) => ({ x: i / (points.length - 1), y: p.value, title: `${pretty(p.date)} · ${fmt(p.value, 2)}%` })),
    }],
  });
}

function renderCmd() {
  const doc = data.commodities || {};
  const el = document.getElementById("cmd-chart");
  const gold = windowOf(doc.gold?.points || [], period);
  const oil = windowOf(doc.oil?.points || [], period);
  const flags = [doc.gold?.fallback ? "gold delayed" : "", doc.oil?.fallback ? "oil delayed" : ""].filter(Boolean).join(" · ");
  document.getElementById("cmd-sub").textContent = `Last ${period} days, rebased to 100 · blue = gold · orange = oil${flags ? ` · ${flags}` : ""} · gold ${asof(doc.gold?.asOf)} · oil ${asof(doc.oil?.asOf)}`;
  if (gold.length < 2 && oil.length < 2) return empty(el, "Gold and oil are not available yet");
  const rebase = (points, name, color) => {
    const base = points[0]?.value;
    if (!base) return null;
    return {
      name, color,
      points: points.map((p, i) => ({ x: i / (points.length - 1), y: (p.value / base) * 100, title: `${name} ${pretty(p.date)} · ${fmt(p.value, 2)} · rebased ${fmt((p.value / base) * 100, 1)}` })),
    };
  };
  Chart.lineChart(el, {
    xLabels: xLabels(period),
    series: [rebase(gold, "Gold", Chart.BLUE), rebase(oil, "Oil", Chart.ORANGE)].filter(Boolean),
  });
}

function renderAuctions() {
  const rows = windowOf(data.auctions?.auctions || [], period);
  const el = document.getElementById("auc-chart");
  document.getElementById("auc-sub").textContent = `Last ${period} days · Notes and Bonds (bills excluded; TIPS included when classified as a note or bond). Dashed line = average bid-to-cover. Hover a bar for the security and yield. ${asof(data.auctions?.asOf)}`;
  if (!rows.length) return empty(el, data.auctions?.error || "No note or bond auctions in this period");
  const avg = rows.reduce((s, r) => s + r.bidToCover, 0) / rows.length;
  Chart.columnBars(el, {
    average: avg,
    tickMode: "half",
    ticks: 3,
    bars: rows.map((r) => ({
      value: r.bidToCover,
      color: Chart.BLUE,
      title: `${r.securityTerm || r.securityType} ${r.securityType}${r.tips ? " TIPS" : ""} · yield ${r.highYield == null ? "n/a" : fmt(r.highYield, 3) + "%"} · bid-to-cover ${fmt(r.bidToCover, 2)} · ${pretty(r.date)}`,
    })),
    xLabels: [{ at: 0, text: `${period}d ago` }, { at: 1, text: "Latest auction" }],
  });
}

function renderCalendar() {
  const el = document.getElementById("cal-chart");
  const meetings = data.meetings?.meetings || [];
  if (!meetings.length) return empty(el, "Calendar file is missing");
  const today = new Date();
  const todayIso = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate())).toISOString().slice(0, 10);
  const banks = [
    ["Fed", Chart.BLUE],
    ["ECB", Chart.ORANGE],
    ["BoJ", Chart.ORANGE],
    ["BoE", Chart.ORANGE],
  ];
  const rows = banks.map(([name, color]) => {
    const events = meetings
      .filter((m) => m.bank === name)
      .map((m) => ({ ...m, days: Math.round((Date.parse(`${m.decisionDate}T00:00:00Z`) - Date.parse(`${todayIso}T00:00:00Z`)) / 86400000) }))
      .filter((m) => m.days >= 0 && m.days <= 90)
      .sort((a, b) => a.days - b.days);
    events.forEach((ev, i) => {
      const prev = events[i - 1];
      ev.shift = prev && ev.days - prev.days < 8 ? 16 : 0;
      ev.label = `+${ev.days}d`;
    });
    return { name, color, events };
  });
  Chart.timeline(el, { rows, maxDays: 90 });
}

function displayedNotes() {
  const notes = [];
  const stale = (doc, label) => {
    if (!doc) return;
    if (doc.status === "stale") notes.push(`${label}: showing the last good print`);
    else if (doc.status === "error" && !(doc.points?.length || doc.bars?.length || doc.auctions?.length)) notes.push(`${label}: unavailable`);
  };
  stale(data.eurusd, "EUR/USD");
  if (data.dxy?.points?.length) {
    if (data.dxy.fallback) notes.push("Dollar index: showing Broad USD index (Fed)");
    else if (data.dxy.status === "stale") notes.push("Dollar index: showing the last good print");
  } else if (data["broad-usd"]?.points?.length) {
    notes.push("Dollar index: showing Broad USD index (Fed) because ICE DXY did not load");
  } else {
    stale(data.dxy, "Dollar index");
  }
  stale(data.treasury, "US Treasury");
  stale(data.fx, "G10 heatmap");
  stale(data.cftc, "EUR positioning");
  stale(data.bunds, "German yields");
  stale(data.bonds, "10Y spreads");
  const real = data["real-yield"];
  if (real?.fallback) notes.push("US 10Y real yield: using Treasury source");
  else stale(real, "US 10Y real yield");
  stale(data["policy-rates"], "Fed and ECB policy rates");
  const cmd = data.commodities || {};
  if (cmd.gold?.fallback) notes.push("Gold: using the GLD fallback");
  if (cmd.oil?.fallback) notes.push("Oil: using the delayed WTI series");
  if (cmd.status === "stale") notes.push("Gold and oil: showing the last good print");
  stale(data.auctions, "Treasury auctions");
  stale(data.meetings, "Central bank calendar");
  for (const c of data["g7-curves"]?.countries || []) {
    if (c.status === "stale") notes.push(`${c.name} yield curve: showing the last good curve`);
  }
  return notes;
}

function renderChrome() {
  const health = data.health || {};
  const updated = `Updated ${stamp(health.generatedAt)}`;
  document.querySelectorAll(".gm-updated").forEach((el) => { el.textContent = updated; });
  const notes = displayedNotes();
  document.querySelectorAll(".gm-fresh").forEach((el) => { el.textContent = notes.join(" · "); });
  document.querySelectorAll(".gm-period").forEach((el) => { el.value = String(period); });
}

function render() {
  renderChrome();
  renderKpis();
  renderEur();
  renderHeat();
  renderCftc();
  renderGap();
  renderBund();
  renderCurve();
  renderBonds();
  renderPolicy();
  renderReal();
  renderCmd();
  renderAuctions();
  renderCalendar();
  renderG7();
  lockDates(document);
}

// G7 Yield Curves (v1.23): one chart, maturity on x (equal steps), yield % on y, one line per country.
const G7_GRID = [1, 2, 3, 5, 7, 10, 15, 20, 30];
const G7_COLORS = { US: "#4aa3ff", CA: "#e8505b", GB: "#b07cff", DE: "#f5d142", FR: "#3ddc97", IT: "#ff9f4a", JP: "#e6e8ec" };
function renderG7() {
  const el = document.getElementById("g7-chart");
  if (!el) return;
  const doc = data["g7-curves"] || {};
  const countries = doc.countries || [];
  if (!countries.length) return empty(el, doc.error || "Yield curves are not available yet");
  const xOf = (years) => G7_GRID.indexOf(years) / (G7_GRID.length - 1);
  const series = countries.map((c) => ({
    name: c.name,
    color: G7_COLORS[c.code] || "#ffffff",
    dot: false,
    markers: true,
    points: c.points.filter((p) => G7_GRID.includes(p.years)).map((p) => ({ x: xOf(p.years), y: p.yield })),
  }));
  Chart.lineChart(el, {
    suffix: "%",
    ticks: 6,
    xLabels: G7_GRID.map((y) => ({ at: xOf(y), text: `${y}Y` })),
    series,
    hoverTip: (nx) => {
      const idx = Math.round(Math.min(1, Math.max(0, nx)) * (G7_GRID.length - 1));
      const years = G7_GRID[idx];
      const rows = countries
        .map((c) => ({ c, p: c.points.find((p) => p.years === years) }))
        .filter((r) => r.p)
        .sort((a, b) => b.p.yield - a.p.yield);
      return `${years}-year maturity\n` + rows.map((r) => `${r.c.name}: ${fmt(r.p.yield, 2)}% (as of ${pretty(r.c.asOf)})`).join("\n");
    },
  });
  document.getElementById("g7-legend").innerHTML = countries
    .map((c) => `<span><i style="background:${G7_COLORS[c.code] || "#fff"}"></i>${c.name} · ${asof(c.asOf)}</span>`)
    .join("");
  document.getElementById("g7-sources").innerHTML = countries
    .map((c) => `<p><b>${c.name}</b>: ${c.source}. Maturities: ${c.points.map((p) => p.label).join(", ")}.${c.limits ? " " + c.limits : ""}</p>`)
    .join("");
}

function macroTabVisible() {
  return document.body.classList.contains("tab-macro") || document.body.classList.contains("tab-indicators") || document.body.classList.contains("tab-curves");
}
document.querySelectorAll(".gm-period").forEach((el) => {
  el.addEventListener("change", (event) => {
    period = Number(event.target.value);
    if (![30, 90, 180, 365].includes(period)) period = 90;
    try { localStorage.setItem("fm.macroPeriod", String(period)); } catch (_) {}
    render();
  });
});
let resizeTimer = 0;
window.addEventListener("resize", () => {
  if (!macroTabVisible()) return;
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(render, 60);
});
window.addEventListener("fm-tab-change", () => { if (macroTabVisible() && Object.keys(data).length) render(); });
load();
