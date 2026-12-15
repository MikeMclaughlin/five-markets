(() => {
  "use strict";

  const LS_TAB = "fm.tab";
  const LS_RANGE = "fm.dxyRange", RANGES = [6, 12, 18, 24, 30, 36]; // months, same options as the Markets page
  let RANGE = 36;
  const DATA_URL = "data/dxy-gold.json";
  const MARKETS_URL = "data/markets.json";
  const WINDOW_START = "2023-12-01";

  // World Gold Council, Gold Demand Trends Q3 2026 (published 3 Nov 2026).
  // Quarterly net purchases by central banks and other official institutions, tonnes.
  // Cumulative starts at 0 t on 30 September 2023 (the start of Q4 2023).
  // Q4 2026 has not been published; add it when the WGC releases it (around early Feb 2027).
  const WGC_SOURCE = "World Gold Council, Gold Demand Trends Q3 2026 (Metals Focus; Refinitiv GFMS)";
  const WGC_LAST_QUARTER = "2026-09-30";
  const WGC_QUARTERLY_NET = [
    ["2023-09-30", 0.0],
    ["2023-12-31", 216.8],
    ["2024-03-31", 313.3],
    ["2024-06-30", 211.5],
    ["2024-09-30", 196.4],
    ["2024-12-31", 365.1],
    ["2025-03-31", 235.9],
    ["2025-06-30", 177.9],
    ["2025-09-30", 226.3],
    ["2025-12-31", 209.9],
    ["2026-03-31", 57.7],
    ["2026-06-30", 296.3],
    ["2026-09-30", 321.2],
  ];

  const C = {
    dxy: "#9BD6EC",
    gold: "#F0A14A",
    areaFill: "#3F6D78",
    areaEdge: "#8FB8C2",
    halo: "#0b1226",
    muted: "#8a95b3",
    tick: "#B8BDC6",
    grid: "rgba(255,255,255,0.06)",
    axis: "#3A3F4A",
    panel: "#131a33",
    label: "#E6E8EC",
  };
  const NS = "http://www.w3.org/2000/svg";

  const TAB_IDS = ["markets", "dxy", "macro", "indicators", "curves", "liquidity", "policybonds"];
  const tabBtns = {
    markets: document.getElementById("tabBtnMarkets"),
    dxy: document.getElementById("tabBtnDxy"),
    macro: document.getElementById("tabBtnMacro"),
    indicators: document.getElementById("tabBtnIndicators"),
    curves: document.getElementById("tabBtnCurves"),
    liquidity: document.getElementById("tabBtnLiquidity"),
    policybonds: document.getElementById("tabBtnPolicyBonds"),
  };
  const panels = {
    markets: document.getElementById("tab-markets"),
    dxy: document.getElementById("tab-dxy"),
    macro: document.getElementById("tab-macro"),
    indicators: document.getElementById("tab-indicators"),
    curves: document.getElementById("tab-curves"),
    liquidity: document.getElementById("tab-liquidity"),
    policybonds: document.getElementById("tab-policybonds"),
  };
  const TITLES = {
    markets: "Markets",
    dxy: "Broad Dollar vs Gold & Central Banks · Markets",
    macro: "Global Macro · Markets",
    indicators: "Macro Indicators · Markets",
    curves: "G7 Yield Curves · Markets",
    liquidity: "Liquidity Cycle · Markets",
    policybonds: "Policy vs Bonds · Markets",
  };
  const host = document.getElementById("dxyChart");
  const tip = document.getElementById("dxyTip");
  const rangeEl = document.getElementById("dxyRange");
  const sourcesEl = document.getElementById("dxySources");

  let data = null;
  let inflight = null;
  let hover = null;

  // ---------- storage / hash ----------
  function readStore(k) {
    try { return window.localStorage.getItem(k); } catch (_) { return null; }
  }
  function writeStore(k, v) {
    try { window.localStorage.setItem(k, v); } catch (_) {}
  }
  { const r = parseInt(readStore(LS_RANGE), 10); if (RANGES.includes(r)) RANGE = r; }
  function hashTab() {
    const h = (location.hash || "").replace(/^#/, "").toLowerCase();
    if (!h) return null;
    if (h === "markets") return "markets";
    if (h === "dxy" || h.indexOf("dxy") === 0 || h.indexOf("gold") !== -1) return "dxy";
    if (h === "macro" || h === "global-macro" || h === "global") return "macro";
    if (h === "indicators" || h === "macro-indicators") return "indicators";
    if (h === "policybonds" || h === "policy-vs-bonds" || h === "policy-bonds") return "policybonds";
    if (h === "liquidity" || h === "liquidity-cycle") return "liquidity";
    if (h === "curves" || h === "g7" || h === "yield-curves" || h === "g7-yield-curves") return "curves";
    return null;
  }
  function currentTab() {
    const fromHash = hashTab();
    if (fromHash) return fromHash;
    const stored = readStore(LS_TAB);
    return TAB_IDS.includes(stored) ? stored : "markets";
  }
  function setTab(tab, persist) {
    const next = TAB_IDS.includes(tab) ? tab : "markets";
    document.body.classList.toggle("tab-dxy", next === "dxy");
    document.body.classList.toggle("tab-markets", next === "markets");
    document.body.classList.toggle("tab-macro", next === "macro");
    document.body.classList.toggle("tab-indicators", next === "indicators");
    document.body.classList.toggle("tab-curves", next === "curves");
    document.body.classList.toggle("tab-liquidity", next === "liquidity");
    document.body.classList.toggle("tab-policybonds", next === "policybonds");
    TAB_IDS.forEach((id) => {
      if (!tabBtns[id] || !panels[id]) return;
      tabBtns[id].setAttribute("aria-selected", String(next === id));
      tabBtns[id].tabIndex = next === id ? 0 : -1;
      panels[id].setAttribute("aria-hidden", String(next !== id));
      if (id === "markets") return; // keep Markets in the layout so its charts don't remmeasure at 0px
      if (next === id) panels[id].removeAttribute("hidden");
      else panels[id].setAttribute("hidden", "");
    });
    document.title = TITLES[next] || "Markets";
    if (persist) {
      writeStore(LS_TAB, next);
      const want = "#" + next;
      if (location.hash !== want) {
        if (history.replaceState) history.replaceState(null, "", want);
        else location.hash = next;
      }
    }
    if (next === "markets") {
      window.dispatchEvent(new Event("resize"));
    } else if (next === "dxy" && data) {
      draw(data);
    }
    window.dispatchEvent(new CustomEvent("fm-tab-change", { detail: next }));
  }

  Object.values(tabBtns).forEach((btn) => {
    btn.addEventListener("click", () => setTab(btn.dataset.tab, true));
  });
  document.querySelector(".fm-tabs").addEventListener("keydown", (ev) => {
    if (ev.key !== "ArrowLeft" && ev.key !== "ArrowRight") return;
    ev.preventDefault();
    const cur = currentTab();
    const i = TAB_IDS.indexOf(cur);
    const dir = ev.key === "ArrowRight" ? 1 : -1;
    const next = TAB_IDS[(i + dir + TAB_IDS.length) % TAB_IDS.length];
    setTab(next, true);
    tabBtns[next].focus();
  });
  window.addEventListener("hashchange", () => setTab(currentTab(), true));

  // ---------- dates / format ----------
  const toT = (d) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10));
  const iso = (ms) => {
    const d = new Date(ms);
    const m = String(d.getUTCMonth() + 1).padStart(2, "0");
    const day = String(d.getUTCDate()).padStart(2, "0");
    return `${d.getUTCFullYear()}-${m}-${day}`;
  };
  const MONTHS = ["January","February","March","April","May","June","July","August","September","October","November","December"];
  const MON = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
  function fmtLong(d) {
    const dt = new Date(d + "T00:00:00Z");
    return `${dt.getUTCDate()} ${MONTHS[dt.getUTCMonth()]} ${dt.getUTCFullYear()}`;
  }
  function fmtShort(d) {
    const dt = new Date(d + "T00:00:00Z");
    return `${dt.getUTCDate()} ${MON[dt.getUTCMonth()]} ${dt.getUTCFullYear()}`;
  }
  function fmtDxy(v) {
    return v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  function fmtGold(v) {
    return "$" + Math.round(v).toLocaleString("en-US");
  }
  function fmtTonnes(v) {
    return Math.round(v).toLocaleString("en-US") + " t";
  }

  function extrema(dates, closes, pred) {
    let i = 0;
    for (let k = 1; k < closes.length; k++) if (pred(closes[k], closes[i])) i = k;
    return { date: dates[i], value: closes[i] };
  }
  function nearest(dates, target) {
    let lo = 0, hi = dates.length - 1;
    const t = toT(target);
    if (t <= toT(dates[0])) return 0;
    if (t >= toT(dates[hi])) return hi;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (toT(dates[mid]) <= t) lo = mid; else hi = mid;
    }
    return (t - toT(dates[lo]) <= toT(dates[hi]) - t) ? lo : hi;
  }
  function lookup(dates, values, day) {
    const i = dates.indexOf(day);
    if (i >= 0) return values[i];
    const j = nearest(dates, day);
    return dates[j] === day ? values[j] : (toT(dates[j]) <= toT(day) ? values[j] : (j > 0 ? values[j - 1] : values[0]));
  }

  // ---------- WGC interpolation (fallback when the sibling file is missing) ----------
  function interpolateWgc(start, end) {
    let total = 0;
    const quarters = WGC_QUARTERLY_NET.map(([d, net]) => {
      total += net;
      return { date: d, net, cumulative: Math.round(total * 10) / 10 };
    });
    const pts = quarters.map((q) => [q.date, q.cumulative]);
    const lastQ = toT(WGC_LAST_QUARTER);
    const dates = [], cumulative = [];
    for (let t = toT(start); t <= toT(end); t += 86400000) {
      const day = iso(t);
      const tt = toT(day);
      let v = pts[pts.length - 1][1];
      if (tt <= lastQ) {
        for (let i = 0; i < pts.length - 1; i++) {
          const a = toT(pts[i][0]), b = toT(pts[i + 1][0]);
          if (tt >= a && tt <= b) {
            const span = b - a;
            const f = span <= 0 ? 0 : (tt - a) / span;
            v = pts[i][1] + (pts[i + 1][1] - pts[i][1]) * f;
            break;
          }
        }
        if (tt <= toT(pts[0][0])) v = pts[0][1];
      }
      dates.push(day);
      cumulative.push(Math.round(v * 10000) / 10000);
    }
    return {
      source: WGC_SOURCE,
      unit: "tonnes",
      lastQuarter: WGC_LAST_QUARTER,
      cumulativeLast: quarters[quarters.length - 1].cumulative,
      quarters,
      dates,
      cumulative,
    };
  }

  function fromMarkets(j) {
    const dollar = (j.markets || []).find((m) => m.id === "dollar");
    const gold = (j.markets || []).find((m) => m.id === "gold");
    if (!dollar || !gold) throw new Error("markets.json missing dollar/gold");
    const slice = (m) => {
      const i0 = m.dates.findIndex((d) => d >= WINDOW_START);
      const i = i0 < 0 ? 0 : i0;
      return { dates: m.dates.slice(i), close: m.close.slice(i) };
    };
    const dxy = slice(dollar), gc = slice(gold);
    const end = dxy.dates[dxy.dates.length - 1] > gc.dates[gc.dates.length - 1]
      ? dxy.dates[dxy.dates.length - 1] : gc.dates[gc.dates.length - 1];
    return {
      generatedAt: j.generatedAt,
      start: WINDOW_START,
      end,
      source: "FRED DTWEXBGS (Broad Dollar Index) + Yahoo Finance chart API (gold daily closes) + " + WGC_SOURCE,
      dxy: { name: "Broad Dollar Index", symbol: "DTWEXBGS", decimals: 2, ...dxy, last: dxy.close[dxy.close.length - 1], lastDate: dxy.dates[dxy.dates.length - 1] },
      gold: { name: "Gold (COMEX front-month futures)", symbol: "GC=F", decimals: 0, unit: "USD/troy oz", ...gc, last: gc.close[gc.close.length - 1], lastDate: gc.dates[gc.dates.length - 1] },
      cbGold: interpolateWgc(WINDOW_START, end),
    };
  }

  // ---------- duration window (v1.19) ----------
  // The last RANGE months, measured back from the newest bar (same rule as the Markets page). 36 months = the full data.
  // Cumulative central-bank tonnes are rebased to 0 t at the start of a shorter window (net purchases since then);
  // the 3-year view keeps the original cumulative-since-30-Sep-2023 series. Annotations are the extremes of what is
  // on screen, so they never point at a date outside the window.
  function windowView(payload) {
    const dxy = payload.dxy, gc = payload.gold, cb = payload.cbGold;
    const end = payload.end || dxy.lastDate;
    let start = WINDOW_START;
    if (RANGE < 36) {
      const d = new Date(toT(end)); d.setUTCMonth(d.getUTCMonth() - RANGE);
      start = iso(d.getTime());
      if (start < WINDOW_START) start = WINDOW_START;
    }
    const cut = (o, keys) => {
      let i = o.dates.findIndex((d) => d >= start);
      if (i < 0) i = 0;
      const c = { ...o };
      keys.forEach((k) => { c[k] = o[k].slice(i); });
      return c;
    };
    const wd = cut(dxy, ["dates", "close"]), wg = cut(gc, ["dates", "close"]);
    let wc = cut(cb, ["dates", "cumulative"]);
    const rebased = RANGE < 36;
    if (rebased) {
      const base = wc.cumulative[0];
      wc = { ...wc, cumulative: wc.cumulative.map((v) => Math.round((v - base) * 10) / 10) };
      const lq = wc.dates.indexOf(cb.lastQuarter);
      wc.cumulativeLast = lq >= 0 ? wc.cumulative[lq] : wc.cumulative[wc.cumulative.length - 1];
    }
    return { dxy: wd, gold: wg, cb: wc, start, rebased, months: RANGE };
  }
  // month numbers that get a tick/gridline: every month up to 6M, every 2nd up to 12M, otherwise quarterly (as before)
  function tickMonths(months) {
    return months <= 6 ? [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] : months <= 12 ? [2, 4, 6, 8, 10, 12] : [3, 6, 9, 12];
  }
  function pickStep(span, steps, maxTicks) {
    return steps.find((st) => span / st <= maxTicks) || steps[steps.length - 1];
  }

  // ---------- svg helpers ----------
  function el(name, attrs, parent) {
    const e = document.createElementNS(NS, name);
    for (const k in attrs) e.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(e);
    return e;
  }
  function textEl(attrs, text, parent) {
    const e = el("text", attrs, parent);
    e.textContent = text;
    return e;
  }
  function linePath(xs, ys) {
    if (!xs.length) return "";
    let d = `M${xs[0].toFixed(2)},${ys[0].toFixed(2)}`;
    for (let i = 1; i < xs.length; i++) d += ` L${xs[i].toFixed(2)},${ys[i].toFixed(2)}`;
    return d;
  }
  function areaPath(xs, ys, y0) {
    if (!xs.length) return "";
    let d = `M${xs[0].toFixed(2)},${y0.toFixed(2)} L${xs[0].toFixed(2)},${ys[0].toFixed(2)}`;
    for (let i = 1; i < xs.length; i++) d += ` L${xs[i].toFixed(2)},${ys[i].toFixed(2)}`;
    d += ` L${xs[xs.length - 1].toFixed(2)},${y0.toFixed(2)} Z`;
    return d;
  }
  function niceTicks(min, max, target, forcedStep) {
    const span = max - min || 1;
    let step = forcedStep;
    if (!step) {
      const raw = span / target;
      const mag = Math.pow(10, Math.floor(Math.log10(raw)));
      step = [1, 2, 2.5, 5, 10].map((n) => n * mag).find((s) => span / s <= target + 0.5) || mag * 10;
    }
    const start = Math.ceil((min - 1e-9) / step) * step;
    const out = [];
    for (let v = start; v <= max + 1e-6; v += step) out.push(v);
    return out;
  }
  function scaleY(min, max, top, bot) {
    const span = max - min || 1;
    return (v) => top + (max - v) / span * (bot - top);
  }

  function writeSources(payload, viewStart, rebased) {
    const end = payload.end || payload.dxy.lastDate;
    const lastQ = payload.cbGold.lastQuarter;
    const lq = fmtLong(lastQ);
    sourcesEl.innerHTML =
      `Sources: Broad Dollar Index, the Federal Reserve's nominal broad trade-weighted dollar index (goods and services, Jan 2006 = 100), via FRED (DTWEXBGS), published weekly with about a one-week lag, ${fmtLong(viewStart)}–${fmtLong(end)}. ` +
      `Gold price: COMEX front-month futures, daily closes via Yahoo Finance (GC=F), US dollars per troy ounce. ` +
      `Central-bank gold: ${payload.cbGold.source}, quarterly net purchases by central banks and other official institutions. ` +
      (rebased
        ? `The area series shows net purchases since ${fmtLong(viewStart)} (0 t at the start of the selected window), `
        : `The area series is cumulative from 0 t at 30 September 2023 (the start of Q4 2023), `) +
      `with a linear path between quarter-ends, and is held flat after ${lq}. Q4 2026 has not been published (expected around early February 2027).`;
    rangeEl.textContent = `${fmtLong(viewStart)}  –  ${fmtLong(end)}`;
  }

  function draw(payload) {
    if (!host || !payload) return;
    const width = host.clientWidth || 1100;
    if (width < 40) return;
    const height = width < 700 ? 400 : 520;
    const m = { top: 16, right: 138, bottom: 42, left: 72 };
    const L = m.left, R = width - m.right, T = m.top, B = height - m.bottom;
    const plotW = R - L, plotH = B - T;

    const view = windowView(payload);
    const dxy = view.dxy, gc = view.gold, cb = view.cb, rebased = view.rebased, viewStart = view.start;
    const x0 = toT(viewStart);
    const x1 = toT(payload.end || dxy.lastDate) + 10 * 86400000; // a little room on the right, like the reference
    const x = (d) => L + (toT(d) - x0) / (x1 - x0) * plotW;

    const dxyMin = Math.min(...dxy.close), dxyMax = Math.max(...dxy.close);
    const dxyPad = (dxyMax - dxyMin) * 0.20;
    const dxyLo = dxyMin - dxyPad, dxyHi = dxyMax + dxyPad * 0.90;
    const gcMin = Math.min(...gc.close), gcMax = Math.max(...gc.close);
    const gcSpan = gcMax - gcMin || 1;
    const gcLo = gcMin - gcSpan * 0.14, gcHi = gcMax + gcSpan * 0.16;
    const tLo = 0;
    const cbMax = Math.max(...cb.cumulative, 1);
    const tStep = rebased ? pickStep(cbMax * 1.2, [50, 100, 200, 250, 500, 1000], 6) : 500;
    const tHi = rebased ? Math.ceil(cbMax * 1.22 / tStep) * tStep : 3450;
    const dxySpan = dxyHi - dxyLo, dxyStep = pickStep(dxySpan, [0.5, 1, 2, 5], 9);
    const gcSpanV = gcHi - gcLo, gcStep = pickStep(gcSpanV, [50, 100, 200, 250, 500, 1000], 7);
    const tickMo = tickMonths(view.months);

    const yD = scaleY(dxyLo, dxyHi, T, B);
    const yG = scaleY(gcLo, gcHi, T, B);
    const yT = scaleY(tLo, tHi, T, B);

    const svg = el("svg", {
      viewBox: `0 0 ${width} ${height}`,
      width: String(width),
      height: String(height),
      role: "img",
      "aria-label": `Broad Dollar Index, gold price, and central-bank gold purchases, ${fmtLong(viewStart)} to present`,
    });

    // panel
    el("rect", { x: L, y: T, width: plotW, height: plotH, fill: C.panel, rx: "0" }, svg);

    // grid
    niceTicks(dxyLo, dxyHi, 7, dxyStep).forEach((v) => {
      const yy = yD(v);
      el("line", { x1: L, x2: R, y1: yy, y2: yy, stroke: C.grid, "stroke-width": "1" }, svg);
    });
    // vertical at quarter-ish months
    for (let y = 2023; y <= 2027; y++) {
      tickMo.forEach((mo) => {
        const d = `${y}-${String(mo).padStart(2, "0")}-01`;
        if (toT(d) < x0 || toT(d) > x1) return;
        const xx = x(d);
        el("line", { x1: xx, x2: xx, y1: T, y2: B, stroke: "rgba(255,255,255,0.035)", "stroke-width": "1" }, svg);
      });
    }

    // area: solid to last quarter, lighter + dashed after
    const lastQ = cb.lastQuarter;
    const pubDates = [], pubVals = [], flatDates = [], flatVals = [];
    for (let i = 0; i < cb.dates.length; i++) {
      if (cb.dates[i] <= lastQ) { pubDates.push(cb.dates[i]); pubVals.push(cb.cumulative[i]); }
      if (cb.dates[i] >= lastQ) { flatDates.push(cb.dates[i]); flatVals.push(cb.cumulative[i]); }
    }
    const pubX = pubDates.map(x), pubY = pubVals.map(yT);
    const flatX = flatDates.map(x), flatY = flatVals.map(yT);
    el("path", { d: areaPath(pubX, pubY, B), fill: C.areaFill, "fill-opacity": "0.38" }, svg);
    if (flatX.length) el("path", { d: areaPath(flatX, flatY, B), fill: C.areaFill, "fill-opacity": "0.16" }, svg);
    el("path", { d: linePath(pubX, pubY), fill: "none", stroke: C.areaEdge, "stroke-width": "1.7", "stroke-linecap": "round", "stroke-linejoin": "round" }, svg);
    if (flatX.length) {
      el("path", { d: linePath(flatX, flatY), fill: "none", stroke: C.areaEdge, "stroke-width": "1.45", "stroke-linecap": "round", "stroke-dasharray": "3.2 2.4", "stroke-opacity": "0.9" }, svg);
    }

    // gold then DXY (DXY on top), with a dark halo
    const gx = gc.dates.map(x), gy = gc.close.map(yG);
    const dx = dxy.dates.map(x), dy = dxy.close.map(yD);
    el("path", { d: linePath(gx, gy), fill: "none", stroke: C.halo, "stroke-width": "3.3", "stroke-linecap": "round", "stroke-linejoin": "round", "stroke-opacity": "0.88" }, svg);
    el("path", { d: linePath(gx, gy), fill: "none", stroke: C.gold, "stroke-width": "2.05", "stroke-linecap": "round", "stroke-linejoin": "round" }, svg);
    el("path", { d: linePath(dx, dy), fill: "none", stroke: C.halo, "stroke-width": "3.35", "stroke-linecap": "round", "stroke-linejoin": "round", "stroke-opacity": "0.88" }, svg);
    el("path", { d: linePath(dx, dy), fill: "none", stroke: C.dxy, "stroke-width": "2.15", "stroke-linecap": "round", "stroke-linejoin": "round" }, svg);

    // axes
    el("line", { x1: L, x2: L, y1: T, y2: B, stroke: C.dxy, "stroke-width": "1.1" }, svg);
    el("line", { x1: R, x2: R, y1: T, y2: B, stroke: C.areaEdge, "stroke-width": "1.1" }, svg);
    const r2 = R + 70;
    el("line", { x1: r2, x2: r2, y1: T, y2: B, stroke: C.gold, "stroke-width": "1.15" }, svg);
    el("line", { x1: L, x2: R, y1: B, y2: B, stroke: C.axis, "stroke-width": "0.8" }, svg);

    const tickFont = { "font-family": "Inter,system-ui,sans-serif", "font-size": "11px" };
    niceTicks(dxyLo, dxyHi, 7, dxyStep).forEach((v) => {
      const yy = yD(v);
      el("line", { x1: L - 4, x2: L, y1: yy, y2: yy, stroke: C.dxy, "stroke-width": "0.8" }, svg);
      textEl({ x: L - 8, y: yy + 3.5, fill: C.dxy, "text-anchor": "end", ...tickFont }, dxyStep < 1 ? v.toFixed(1) : String(Math.round(v)), svg);
    });
    niceTicks(tLo, tHi, 7, tStep).forEach((v) => {
      const yy = yT(v);
      el("line", { x1: R, x2: R + 4, y1: yy, y2: yy, stroke: C.areaEdge, "stroke-width": "0.8" }, svg);
      textEl({ x: R + 8, y: yy + 3.5, fill: C.areaEdge, "text-anchor": "start", ...tickFont }, v.toLocaleString("en-US"), svg);
    });
    niceTicks(gcLo, gcHi, 6, gcStep).forEach((v) => {
      const yy = yG(v);
      el("line", { x1: r2, x2: r2 + 4, y1: yy, y2: yy, stroke: C.gold, "stroke-width": "0.8" }, svg);
      textEl({ x: r2 + 8, y: yy + 3.5, fill: C.gold, "text-anchor": "start", ...tickFont }, "$" + Math.round(v).toLocaleString("en-US"), svg);
    });

    // x ticks
    for (let y = 2023; y <= 2027; y++) {
      tickMo.forEach((mo) => {
        const d = `${y}-${String(mo).padStart(2, "0")}-01`;
        if (toT(d) < x0 || toT(d) > toT(payload.end || dxy.lastDate) + 20 * 86400000) return;
        const xx = x(d);
        el("line", { x1: xx, x2: xx, y1: B, y2: B + 5, stroke: C.tick, "stroke-width": "0.7" }, svg);
        textEl({ x: xx, y: B + 18, fill: C.tick, "text-anchor": "middle", ...tickFont, "font-size": "10.5px" }, `${MON[mo - 1]} ${y}`, svg);
      });
    }

    // axis titles
    const titleFont = { "font-family": "Inter,system-ui,sans-serif", "font-size": "11px", "font-weight": "600" };
    const midY = (T + B) / 2;
    const yl = textEl({ x: 16, y: midY, fill: C.dxy, "text-anchor": "middle", ...titleFont, transform: `rotate(-90 16 ${midY})` }, "Broad Dollar Index", svg);
    textEl({ x: R + 52, y: midY, fill: C.areaEdge, "text-anchor": "middle", ...titleFont, transform: `rotate(90 ${R + 52} ${midY})` }, (rebased ? "Net purchases in window  (tonnes)" : "Cumulative net purchases  (tonnes)"), svg);
    textEl({ x: r2 + 52, y: midY, fill: C.gold, "text-anchor": "middle", ...titleFont, transform: `rotate(90 ${r2 + 52} ${midY})` }, "Gold price  (USD/troy oz)", svg);
    void yl;

    // legend
    const lx = L + 10, ly = T + 14;
    const legend = [
      { color: C.dxy, label: "Broad Dollar Index", kind: "line" },
      { color: C.gold, label: "Gold price (COMEX front-month)", kind: "line" },
      { color: C.areaFill, edge: C.areaEdge, label: rebased ? `Central-bank net gold purchases since ${fmtShort(viewStart)}` : "Cumulative central-bank net gold purchases", kind: "swatch" },
    ];
    legend.forEach((item, i) => {
      const y = ly + i * 18;
      if (item.kind === "line") el("line", { x1: lx, x2: lx + 18, y1: y, y2: y, stroke: item.color, "stroke-width": "2.2", "stroke-linecap": "round" }, svg);
      else el("rect", { x: lx, y: y - 6, width: 18, height: 12, fill: item.color, "fill-opacity": "0.55", stroke: item.edge, "stroke-width": "1" }, svg);
      textEl({ x: lx + 24, y: y + 3.5, fill: "#E6E8EC", "text-anchor": "start", "font-family": "Inter,system-ui,sans-serif", "font-size": "12px" }, item.label, svg);
    });

    // annotations from the data
    const peakD = extrema(dxy.dates, dxy.close, (a, b) => a > b);
    const troughD = extrema(dxy.dates, dxy.close, (a, b) => a < b);
    const peakG = extrema(gc.dates, gc.close, (a, b) => a > b);
    const lastCum = cb.cumulativeLast;
    const lastPubX = x(lastQ), lastPubY = yT(lastCum);

    function callout(px, py, lines, opts) {
      const ha = opts.ha || "left";
      const color = opts.color || C.label;
      const dxOff = opts.dx || 12, dyOff = opts.dy || 14;
      let tx = px + dxOff, ty = py + dyOff;
      const w = 112; // keep the label inside the plot when an extreme sits near an edge
      let ha2 = ha;
      if (ha2 === "left" && tx + w > R) { ha2 = "right"; tx = px - Math.abs(dxOff); }
      else if (ha2 === "right" && tx - w < L) { ha2 = "left"; tx = px + Math.abs(dxOff); }
      ty = Math.min(Math.max(ty, T + 14), B - 22);
      el("line", { x1: px, y1: py, x2: tx, y2: ty, stroke: "#6A707A", "stroke-width": "0.7" }, svg);
      lines.forEach((line, i) => {
        textEl({
          x: tx + (ha2 === "right" ? -2 : 2),
          y: ty + i * 13 + (opts.va === "top" ? -2 : 4),
          fill: color,
          "text-anchor": ha2 === "right" ? "end" : "start",
          "font-family": "Inter,system-ui,sans-serif",
          "font-size": "11px",
        }, line, svg);
      });
    }

    // a peak on the very last bar would sit under the last-value label, so lift its callout clear of it
    const peakIsLast = peakD.date === dxy.dates[dxy.dates.length - 1];
    callout(x(peakD.date), yD(peakD.value), [`Broad Dollar peak  ${fmtDxy(peakD.value)}`, fmtShort(peakD.date)],
      peakIsLast ? { dx: -10, dy: -44, ha: "right" } : { dx: 12, dy: -16 });
    callout(x(troughD.date), yD(troughD.value), [`Broad Dollar trough  ${fmtDxy(troughD.value)}`, fmtShort(troughD.date)], { dx: 16, dy: 22 });
    callout(x(peakG.date), yG(peakG.value), [`Gold peak  ${fmtGold(peakG.value)}`, fmtShort(peakG.date)], { dx: -14, dy: -16, ha: "right", color: C.gold });

    // last values and 2,828 t endpoint
    const lastDx = dxy.lastDate, lastDv = dxy.last;
    const lastGx = gc.lastDate, lastGv = gc.last;
    textEl({
      x: x(lastDx) - 4, y: yD(lastDv) - 8, fill: C.dxy, "text-anchor": "end",
      "font-family": "Inter,system-ui,sans-serif", "font-size": "12px", "font-weight": "600",
    }, fmtDxy(lastDv), svg);
    // gold last, slightly offset so it doesn't sit on the line
    el("line", { x1: x(lastGx), y1: yG(lastGv), x2: x(lastGx) - 22, y2: yG(lastGv) + 16, stroke: C.gold, "stroke-width": "0.6" }, svg);
    textEl({
      x: x(lastGx) - 24, y: yG(lastGv) + 20, fill: C.gold, "text-anchor": "end",
      "font-family": "Inter,system-ui,sans-serif", "font-size": "12px", "font-weight": "600",
    }, fmtGold(lastGv), svg);

    el("circle", { cx: lastPubX, cy: lastPubY, r: "3.4", fill: C.areaEdge, stroke: C.halo, "stroke-width": "0.7" }, svg);
    textEl({
      x: lastPubX - 10, y: lastPubY - 8, fill: C.areaEdge, "text-anchor": "end",
      "font-family": "Inter,system-ui,sans-serif", "font-size": "12px", "font-weight": "600",
    }, fmtTonnes(lastCum), svg);

    // hover overlay
    const hoverG = el("g", { class: "dxy-hover", "pointer-events": "none" }, svg);
    const hoverLine = el("line", { x1: 0, x2: 0, y1: T, y2: B, stroke: "rgba(235,240,255,0.7)", "stroke-width": "1.4", "stroke-dasharray": "4 3.5", visibility: "hidden" }, hoverG);
    const catcher = el("rect", { x: L, y: T, width: plotW, height: plotH, fill: "transparent", style: "cursor:crosshair" }, svg);

    const tradeDates = [];
    {
      const s = new Set(dxy.dates.concat(gc.dates));
      s.forEach((d) => tradeDates.push(d));
      tradeDates.sort();
    }

    function tipFor(day) {
      const dxyV = lookup(dxy.dates, dxy.close, day);
      const gcV = lookup(gc.dates, gc.close, day);
      const tV = lookup(cb.dates, cb.cumulative, day);
      tip.innerHTML =
        `<div class="dxy-tip-date">${fmtShort(day)}</div>` +
        `<div class="row"><span>Broad Dollar</span><span class="c-dxy">${fmtDxy(dxyV)}</span></div>` +
        `<div class="row"><span>Gold</span><span class="c-gold">${fmtGold(gcV)}</span></div>` +
        `<div class="row"><span>${rebased ? "CB gold (window)" : "CB gold"}</span><span class="c-tonnes">${fmtTonnes(tV)}</span></div>`;
    }
    function placeTip(clientX, clientY) {
      const box = host.getBoundingClientRect();
      const z = window.fmZoom ? window.fmZoom() : 1; // font-size step (v1.22): rects are screen px, styles are CSS px
      const cx = (clientX - box.left) / z, cy = (clientY - box.top) / z, bw = box.width / z;
      const tw = tip.offsetWidth || 168, th = tip.offsetHeight || 80;
      let left = cx + 14, top = cy - th - 10;
      if (left + tw > bw - 8) left = cx - tw - 14;
      if (top < 8) top = cy + 16;
      tip.style.left = left + "px";
      tip.style.top = top + "px";
    }
    function onMove(ev) {
      const box = host.getBoundingClientRect();
      const px = (ev.clientX - box.left) / (window.fmZoom ? window.fmZoom() : 1);
      // map px to date, snap to nearest trading day
      const t = x0 + (px - L) / plotW * (x1 - x0);
      const day = iso(t);
      const i = nearest(tradeDates, day);
      const snap = tradeDates[i];
      hover = snap;
      const xx = x(snap);
      hoverLine.setAttribute("x1", xx.toFixed(2));
      hoverLine.setAttribute("x2", xx.toFixed(2));
      hoverLine.setAttribute("visibility", "visible");
      tip.hidden = false;
      tipFor(snap);
      placeTip(ev.clientX, ev.clientY);
    }
    function onLeave() {
      hover = null;
      hoverLine.setAttribute("visibility", "hidden");
      tip.hidden = true;
    }
    catcher.addEventListener("mousemove", onMove);
    catcher.addEventListener("mouseleave", onLeave);

    // swap in without blanking: replace children of host in one step, keep placeholder hidden
    const prev = host.querySelector("svg");
    host.classList.add("has-chart");
    if (prev) host.replaceChild(svg, prev);
    else host.insertBefore(svg, host.firstChild);
    writeSources(payload, viewStart, rebased);
  }

  // ---------- data load (never blank a drawn chart) ----------
  function load() {
    if (inflight) return inflight;
    inflight = fetch(`${DATA_URL}?t=${Date.now()}`, { cache: "no-store" })
      .then((r) => { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
      .then((j) => {
        if (!j || !j.dxy || !j.gold || !j.cbGold) throw new Error("bad dxy-gold data");
        data = j;
        draw(j);
      })
      .catch(() => {
        // Fall back to markets.json + hardcoded WGC series; keep any chart already on screen if this also fails.
        return fetch(`${MARKETS_URL}?t=${Date.now()}`, { cache: "no-store" })
          .then((r) => { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
          .then((j) => {
            const built = fromMarkets(j);
            data = built;
            draw(built);
          });
      })
      .catch(() => {
        if (host && !host.querySelector("svg")) {
          const p = host.querySelector(".dxy-placeholder");
          if (p) p.textContent = "Couldn't load Broad Dollar / gold data. Showing nothing new; try Refresh on the Markets tab after the next fetch.";
        }
      })
      .finally(() => { inflight = null; });
    return inflight;
  }

  let rt;
  window.addEventListener("resize", () => {
    clearTimeout(rt);
    rt = setTimeout(() => { if (data && document.body.classList.contains("tab-dxy")) draw(data); }, 120);
  });

  const rangeSel = document.getElementById("dxyRangeSelect");
  if (rangeSel) {
    rangeSel.value = String(RANGE);
    rangeSel.addEventListener("change", () => {
      const r = parseInt(rangeSel.value, 10);
      if (!RANGES.includes(r)) return;
      RANGE = r;
      writeStore(LS_RANGE, String(r));
      if (data) draw(data);
    });
  }

  setTab(currentTab(), false);
  load();
})();
