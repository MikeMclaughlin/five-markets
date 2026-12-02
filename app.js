(() => {
  "use strict";
  const DATA_URL = "data/markets.json";
  const LS_ON = "fm.autoUpdate", LS_PERIOD = "fm.period", LS_CUSTOM = "fm.customMinutes", LS_VIEW = "fm.view";
  let VIEW = "price", lastMs = null, lastDom = null;
  // Settings store (v1.12.1): stable keys (never tied to build/version), every access guarded, and an
  // in-memory copy so the page keeps working (and remembers within the visit) if storage is blocked or full.
  const store = (() => {
    const mem = {};
    let ls = null;
    try { ls = window.localStorage; const k = "fm.__t"; ls.setItem(k, "1"); ls.removeItem(k); } catch (_) { ls = null; }
    return {
      get(k) { if (k in mem) return mem[k]; try { return ls ? ls.getItem(k) : null; } catch (_) { return null; } },
      set(k, v) { mem[k] = String(v); try { if (ls) ls.setItem(k, String(v)); } catch (_) {} },
    };
  })();
  const LS_COLLAPSED = "fm.collapsed";
  const collapsed = new Set();
  try { (JSON.parse(store.get(LS_COLLAPSED) || "[]") || []).forEach((id) => typeof id === "string" && collapsed.add(id)); } catch (_) {}
  if (store.get(LS_VIEW) === "pct") VIEW = "pct";
  // chart duration (v1.14): months shown, cut from the 3-year data on the client; SMA stays full-history
  const LS_RANGE = "fm.range", RANGES = [6, 12, 18, 24, 30, 36];
  let RANGE = 36;
  { const r = parseInt(store.get(LS_RANGE), 10); if (RANGES.includes(r)) RANGE = r; }
  // Per-panel pin (v1.18): { [marketId]: "YYYY-MM-DD" }. A click pins only that chart.
  // The old v1.17 value was a single date string (global pin); that format is ignored.
  const LS_PIN = "fm.pin";
  let PINS = {};
  try {
    const raw = store.get(LS_PIN);
    const j = raw ? JSON.parse(raw) : null;
    if (j && typeof j === "object" && !Array.isArray(j)) {
      Object.keys(j).forEach((id) => { if (/^\d{4}-\d{2}-\d{2}$/.test(j[id])) PINS[id] = j[id]; });
    }
  } catch (_) {}
  function savePins() { store.set(LS_PIN, JSON.stringify(PINS)); }
  function sliceSeries(m, cutoff) {
    const i0 = m.dates.findIndex((d) => d >= cutoff);
    const cut = (o, keys) => { const i = o.dates.findIndex((d) => d >= cutoff); if (i <= 0) return o;
      const c = { ...o }; keys.forEach((k) => { c[k] = o[k].slice(i); }); return c; };
    if (i0 <= 0 && !(m.volume && m.volume.dates && m.volume.dates[0] < cutoff)) return m;
    const keys = ["dates", "close"];
    if (m.sma150) keys.push("sma150");
    if (m.sofr) keys.push("sofr");
    if (m.effr) keys.push("effr");
    const c = cut(m, keys);
    if (m.volume && m.volume.dates) c.volume = cut(m.volume, ["dates", "dv", "up", "avg50"]);
    return c;
  }
  function windowed(ms) { // last RANGE months, measured back from the newest bar of any panel
    if (RANGE >= 36) return ms;
    const last = ms.reduce((a, m) => (m.dates[m.dates.length - 1] > a ? m.dates[m.dates.length - 1] : a), "");
    const d = new Date(last + "T00:00:00Z"); d.setUTCMonth(d.getUTCMonth() - RANGE);
    const cutoff = d.toISOString().slice(0, 10);
    return ms.map((m) => sliceSeries(m, cutoff));
  }
  const ORDER = ["stocks", "qqq", "tnx", "bonds", "dollar", "gold", "liquidity", "sofr"]; // liquidity and the SOFR−EFFR spread are not in the Outlook score
  const PLACEHOLDER = [
    ["Stocks", "S&P 500 Equal Weight"], ["QQQ", "Invesco QQQ (Nasdaq-100)"], ["10-Year Yield", "US Treasury yield"],
    ["Bonds", "30-Year Treasury bond futures"], ["US Dollar", "Dollar index"], ["Gold", "Gold futures"]];
  const COLORS = { bullish: "#2ee6a0", bearish: "#ff4d6a", mixed: "#ff8a2b" };
  const NS = "http://www.w3.org/2000/svg";

  const $ = (id) => document.getElementById(id);
  const panelsEl = $("panels"), statusEl = $("status"), toggle = $("autoToggle"),
        sel = $("periodSelect"), custom = $("customMinutes"), btn = $("refreshBtn");

  let data = null, timer = null, inflight = null;

  // ---------- formatting ----------
  const etFmt = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", month: "short", day: "numeric",
    year: "numeric", hour: "numeric", minute: "2-digit" });
  const etTime = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" });
  // Prices above 100 show with no decimals (v1.17). Yields (unit "%") and values of 100 or under keep the market's decimals.
  // Percentages are formatted separately and are not passed through here.
  const fmtNum = (v, d, unit, prefix) => {
    const n = unit === "%" || Math.abs(v) <= 100 ? d : 0;
    return (prefix || "") + v.toLocaleString("en-US", { minimumFractionDigits: n, maximumFractionDigits: n }) + (unit || "");
  };
  const fmtBp = (v) => (v > 0 ? "+" : v < 0 ? "−" : "") + Math.abs(v).toFixed(1) + " bp";
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const toT = (d) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10));

  // ---------- placeholders (first load only) ----------
  function renderSkeleton() {
    panelsEl.innerHTML = PLACEHOLDER.map(([n, s]) => `
      <article class="card skeleton"><div class="info"><div class="name">${n}</div><div class="sub">${s}</div>
      <div class="vals"><span>Last</span><b>—</b><span>150 SMA</span><b>—</b></div></div>
      <div class="chart"><div class="shimmer"></div></div></article>`).join("");
  }

  // ---------- chart drawing ----------
  // Shared trading-day axis (v1.9): the union of all panels' trading dates, one slot per day,
  // so weekends never take space and price line, % bars, volume bars and month labels all align.
  function domain(markets) {
    const set = new Set();
    markets.forEach((m) => m.dates.forEach((d) => set.add(toT(d))));
    const ts = [...set].sort((a, b) => a - b);
    return { ts, N: ts.length };
  }
  function xScale(dom, W) {
    const a = dom.ts, N = Math.max(dom.N, 1);
    return (t) => {
      let pos;
      if (t <= a[0]) pos = 0;
      else if (t >= a[N - 1]) pos = N - 1;
      else {
        let lo = 0, hi = N - 1;
        while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (a[mid] <= t) lo = mid; else hi = mid; }
        pos = a[lo] === t ? lo : lo + (t - a[lo]) / (a[hi] - a[lo]);
      }
      return ((pos + 0.5) / N) * W;
    };
  }

  // Flush bar edges (v1.11): each trading day owns exactly one slot of width W/N; bars span the whole
  // slot, snapped to whole pixels so neighbours share an edge (no hairline gaps, no overlaps).
  function slotEdges(x, t, W, N) {
    const slot = W / Math.max(N, 1), k = Math.round(x(t) / slot - 0.5); // slot index, immune to float noise
    const l = Math.round(k * slot), r = Math.round((k + 1) * slot);
    return [l, Math.max(1, r - l)];
  }

  function el(name, attrs, parent) {
    const e = document.createElementNS(NS, name);
    for (const k in attrs) e.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(e);
    return e;
  }

  function smoothPath(pts) {
    // Catmull-Rom -> cubic Bezier for a smooth SMA line
    if (pts.length < 3) return "M" + pts.map((p) => p.join(",")).join("L");
    let d = `M${pts[0][0].toFixed(1)},${pts[0][1].toFixed(1)}`;
    for (let i = 0; i < pts.length - 1; i++) {
      const p0 = pts[i - 1] || pts[i], p1 = pts[i], p2 = pts[i + 1], p3 = pts[i + 2] || p2;
      const c1x = p1[0] + (p2[0] - p0[0]) / 6, c1y = p1[1] + (p2[1] - p0[1]) / 6;
      const c2x = p2[0] - (p3[0] - p1[0]) / 6, c2y = p2[1] - (p3[1] - p1[1]) / 6;
      d += `C${c1x.toFixed(1)},${c1y.toFixed(1)} ${c2x.toFixed(1)},${c2y.toFixed(1)} ${p2[0].toFixed(1)},${p2[1].toFixed(1)}`;
    }
    return d;
  }

  // first trading day of every Nth month, N picked from the pixels a month gets so labels never crowd:
  // 1 (every month), 2 (Jan, Mar...), 3 (Jan, Apr, Jul, Oct), 6 (Jan, Jul) or 12 (Jan). N divides 12, so Jan is always a tick.
  function tickStep(dom, W) {
    const monthPx = W / Math.max(dom.N / 21, 1);
    return [1, 2, 3, 6, 12].find((n) => n * monthPx >= 58) || 12;
  }
  function monthTicks(dom, W) {
    const step = tickStep(dom, W), out = [];
    dom.ts.forEach((t, i) => {
      const mo = new Date(t).getUTCMonth();
      if (i > 0 && mo !== new Date(dom.ts[i - 1]).getUTCMonth() && mo % step === 0) out.push(t);
    });
    return out;
  }

  function drawSpread(svg, m, dom, x, W, H, top, bot, STRIP) {
    // SOFR − EFFR in basis points. Always include 0 in the scale; no SMA, no cycle bars.
    const vals = m.close;
    let lo = Math.min(0, ...vals), hi = Math.max(0, ...vals);
    const pad = (hi - lo) * 0.10 || 1; lo -= pad; hi += pad;
    const y = (v) => top + (1 - (v - lo) / (hi - lo)) * (H - top - bot);
    const g = el("g", { class: "grid" }, svg);
    monthTicks(dom, W).forEach((t) => el("line", { x1: x(t), x2: x(t), y1: 0, y2: H }, g));
    const y0 = y(0);
    const ts = m.dates.map(toT);
    const pts = ts.map((t, i) => [x(t), y(m.close[i]), m.close[i]]);
    const fid = "glow-" + m.id;
    const defs = el("defs", {}, svg);
    const f = el("filter", { id: fid, x: "-5%", y: "-30%", width: "110%", height: "160%" }, defs);
    el("feGaussianBlur", { stdDeviation: "4" }, f);
    // Split the path at 0 so positive (funding stress) is red and negative (easy funding) is green.
    const segs = { pos: [], neg: [] };
    const areas = { pos: [], neg: [] };
    const pushPt = (bucket, px, py, v) => {
      const arr = segs[bucket];
      if (!arr.length || arr[arr.length - 1].done) arr.push({ pts: [[px, py]], done: false });
      else arr[arr.length - 1].pts.push([px, py]);
    };
    const endSeg = (bucket) => { const arr = segs[bucket]; if (arr.length && !arr[arr.length - 1].done) arr[arr.length - 1].done = true; };
    const cross = (x1, y1, v1, x2, y2, v2) => {
      const t = v1 / (v1 - v2);
      return [x1 + (x2 - x1) * t, y1 + (y2 - y1) * t];
    };
    for (let i = 0; i < pts.length; i++) {
      const [px, py, v] = pts[i];
      const side = v > 0 ? "pos" : v < 0 ? "neg" : null;
      if (i > 0) {
        const [qx, qy, u] = pts[i - 1];
        if ((u > 0 && v < 0) || (u < 0 && v > 0)) {
          const [zx, zy] = cross(qx, qy, u, px, py, v);
          const from = u > 0 ? "pos" : "neg";
          pushPt(from, zx, zy, 0); endSeg("pos"); endSeg("neg");
          const to = v > 0 ? "pos" : "neg";
          if (to) pushPt(to, zx, zy, 0);
        } else if (u === 0 && side) {
          endSeg("pos"); endSeg("neg");
        } else if (v === 0) {
          const from = u > 0 ? "pos" : u < 0 ? "neg" : null;
          if (from) { pushPt(from, px, py, 0); endSeg("pos"); endSeg("neg"); }
        }
      }
      if (side) pushPt(side, px, py, v);
      else { endSeg("pos"); endSeg("neg"); }
    }
    const areaPath = (sp) => {
      const a = sp.pts;
      if (a.length < 2) return "";
      return "M" + a[0][0].toFixed(1) + "," + y0.toFixed(1) +
        " L" + a.map((p) => p[0].toFixed(1) + "," + p[1].toFixed(1)).join("L") +
        " L" + a[a.length - 1][0].toFixed(1) + "," + y0.toFixed(1) + " Z";
    };
    const linePath = (sp) => "M" + sp.pts.map((p) => p[0].toFixed(1) + "," + p[1].toFixed(1)).join("L");
    ["pos", "neg"].forEach((k) => {
      segs[k].forEach((sp) => {
        if (sp.pts.length < 2) return;
        const ad = areaPath(sp);
        if (ad) el("path", { d: ad, class: k === "pos" ? "spread-fill-stress" : "spread-fill-ease" }, svg);
      });
    });
    el("line", { x1: 0, x2: W, y1: y0, y2: y0, class: "zero-line" }, svg);
    const zl = el("text", { x: 3, y: y0 + (y0 > H - bot - 14 ? -5 : 13), class: "zero-label" }, svg);
    zl.textContent = "0 bp";
    ["pos", "neg"].forEach((k) => {
      const color = k === "pos" ? COLORS.bearish : COLORS.bullish;
      segs[k].forEach((sp) => {
        if (sp.pts.length < 2) return;
        const d = linePath(sp);
        el("path", { d, fill: "none", stroke: color, "stroke-width": 6, opacity: 0.55, filter: `url(#${fid})`, "stroke-linejoin": "round" }, svg);
        el("path", { d, fill: "none", stroke: color, "stroke-width": 1.8, "stroke-linejoin": "round" }, svg);
      });
    });
    const lastP = pts[pts.length - 1];
    const lastC = lastP[2] > 0 ? COLORS.bearish : lastP[2] < 0 ? COLORS.bullish : COLORS.mixed;
    el("circle", { cx: lastP[0], cy: lastP[1], r: 3.5, fill: lastC }, svg);
    const lab = el("text", {
      x: (lastP[0] - 8).toFixed(1), y: (lastP[1] + (lastP[2] >= 0 ? -8 : 14)).toFixed(1),
      "text-anchor": "end", class: "spread-last " + (lastP[2] > 0 ? "stress" : lastP[2] < 0 ? "ease" : "flat"),
    }, svg);
    lab.textContent = fmtBp(m.close[m.close.length - 1]);
    drawVolume(svg, null, x, H - STRIP, STRIP, W, dom.N, srcNote(m));
    addGuides(svg, m, x, ts, m.dates, W, H, 2, H - 2, (i) => {
      const v = m.close[i];
      const so = m.sofr ? m.sofr[i] : null, ef = m.effr ? m.effr[i] : null;
      return `<span>${esc(dateLbl(ts[i]))}</span><b class="${v > 0 ? "down" : v < 0 ? "up" : ""}">${fmtBp(v)}</b>` +
        (so != null && ef != null ? `<span>SOFR ${so.toFixed(2)}% · EFFR ${ef.toFixed(2)}%</span>` : "");
    });
  }

  function drawChart(svg, m, dom) {
    const W = Math.max(svg.clientWidth || svg.parentNode.clientWidth, 120);
    const H = Math.max(svg.clientHeight, 110);
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    svg.innerHTML = "";
    const top = window.matchMedia("(max-width:760px)").matches ? 10 : 50;
    const STRIP = Math.round(Math.min(64, Math.max(46, H * 0.27))), GAP = 14;
    const bot = STRIP + GAP;
    if (m.spread) {
      const x = xScale(dom, W);
      return drawSpread(svg, m, dom, x, W, H, top, bot, STRIP);
    }
    const vals = m.close.concat(m.sma150);
    let lo = Math.min(...vals), hi = Math.max(...vals);
    const pad = (hi - lo) * 0.08 || 1; lo -= pad; hi += pad;
    const x = xScale(dom, W);
    const y = (v) => top + (1 - (v - lo) / (hi - lo)) * (H - top - bot);
    if (VIEW === "pct") return drawPct(svg, m, dom, x, W, H, top, bot, STRIP);
    const color = COLORS[m.trend] || COLORS.mixed;
    const fid = "glow-" + m.id;
    const defs = el("defs", {}, svg);
    const f = el("filter", { id: fid, x: "-5%", y: "-30%", width: "110%", height: "160%" }, defs);
    el("feGaussianBlur", { stdDeviation: "4" }, f);

    const g = el("g", { class: "grid" }, svg);
    monthTicks(dom, W).forEach((t) => el("line", { x1: x(t), x2: x(t), y1: 0, y2: H }, g));

    const ts = m.dates.map(toT);
    const pricePts = ts.map((t, i) => [x(t), y(m.close[i])]);
    const pd = "M" + pricePts.map((p) => p[0].toFixed(1) + "," + p[1].toFixed(1)).join("L");
    el("path", { d: pd, fill: "none", stroke: color, "stroke-width": 6, opacity: 0.55, filter: `url(#${fid})`, "stroke-linejoin": "round" }, svg);
    el("path", { d: pd, fill: "none", stroke: color, "stroke-width": 1.8, "stroke-linejoin": "round" }, svg);

    const smaPts = ts.map((t, i) => [x(t), y(m.sma150[i])]);
    const sd = smoothPath(smaPts);
    el("path", { d: sd, fill: "none", stroke: "#ffe600", "stroke-width": 7, opacity: 0.35, filter: `url(#${fid})` }, svg);
    el("path", { d: sd, fill: "none", stroke: "#ffe600", "stroke-width": 3.4, "stroke-linecap": "round" }, svg);

    // label the gold line
    const lp = smaPts[Math.floor(smaPts.length * 0.06)];
    const lbl = el("text", { x: lp[0] + 4, y: lp[1] < top + 16 ? lp[1] + 16 : lp[1] - 7, class: "sma-label" }, svg);
    lbl.textContent = "150 SMA";

    const lastP = pricePts[pricePts.length - 1];
    el("circle", { cx: lastP[0], cy: lastP[1], r: 3.5, fill: color }, svg);

    drawVolume(svg, m.volume, x, H - STRIP, STRIP, W, dom.N, srcNote(m));
    drawTurns(svg, m, x, 12, H - STRIP - 6);
    addGuides(svg, m, x, ts, m.dates, W, H, 2, H - 2, (i) => {
      const pv = (m.close[i] / m.sma150[i] - 1) * 100;
      return `<span>${esc(dateLbl(ts[i]))}</span><b>${fmtNum(m.close[i], m.decimals, m.unit, m.prefix)}</b>` +
        `<b class="${pv > 0 ? "up" : pv < 0 ? "down" : ""}">${pv >= 0 ? "+" : "−"}${Math.abs(pv).toFixed(1)}%</b>`;
    });
  }

  // ---------- % from 150 SMA histogram (v1.9) ----------
  function niceStep(range) {
    const raw = range / 5, p = Math.pow(10, Math.floor(Math.log10(raw || 1)));
    const f = raw / p;
    return (f <= 1.5 ? 1 : f <= 3 ? 2 : f <= 7 ? 5 : 10) * p;
  }
  function drawPct(svg, m, dom, x, W, H, top, bot, STRIP) {
    const pct = m.close.map((c, i) => (c / m.sma150[i] - 1) * 100);
    let lo = Math.min(0, ...pct), hi = Math.max(0, ...pct);
    const pad = (hi - lo) * 0.08 || 1; lo -= pad; hi += pad;
    const y = (v) => top + (1 - (v - lo) / (hi - lo)) * (H - top - bot);
    const g = el("g", { class: "grid" }, svg);
    monthTicks(dom, W).forEach((t) => el("line", { x1: x(t), x2: x(t), y1: 0, y2: H }, g));
    const step = niceStep(hi - lo);
    const yl = el("g", { class: "pct-axis" }, svg);
    for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) {
      if (Math.abs(v) < 1e-9) continue;
      el("line", { x1: 0, x2: W, y1: y(v), y2: y(v), class: "pct-grid" }, yl);
      const tx = el("text", { x: 3, y: y(v) - 3, class: "pct-tick " + (v > 0 ? "pct-pos" : "pct-neg") }, yl);
      tx.textContent = (v > 0 ? "+" : "−") + (+Math.abs(v).toFixed(2)) + "%";
    }
    const ts = m.dates.map(toT);
    const y0 = y(0);
    const bars = el("g", { class: "pct-bars", "shape-rendering": "crispEdges" }, svg);
    pct.forEach((v, i) => {
      const yy = y(v), h = Math.max(0.8, Math.abs(yy - y0));
      const [bx, bw] = slotEdges(x, ts[i], W, dom.N);
      el("rect", { x: bx, y: (v >= 0 ? y0 - h : y0).toFixed(1), width: bw, height: h.toFixed(1),
        class: v >= 0 ? "pct-up" : "pct-down" }, bars);
    });
    el("line", { x1: 0, x2: W, y1: y0, y2: y0, class: "pct-zero" }, svg);
    const zl = el("text", { x: 3, y: y0 + (y0 > H - bot - 14 ? -5 : 13), class: "pct-zero-label" }, svg);
    zl.textContent = "0% = 150 SMA";
    // hover / tap tooltip: date and %
    drawVolume(svg, m.volume, x, H - STRIP, STRIP, W, dom.N, srcNote(m));
    drawTurns(svg, m, x, 12, H - STRIP - 6);
    addGuides(svg, m, x, ts, m.dates, W, H, 2, H - 2, (i) => {
      const v = pct[i];
      return `<span>${esc(dateLbl(ts[i]))}</span>` +
        `<b class="${v > 0 ? "up" : v < 0 ? "down" : ""}">${v >= 0 ? "+" : "−"}${Math.abs(v).toFixed(1)}%</b>`;
    });
  }

  // ---------- dollar volume strip ----------
  function fmtUsd(v) {
    const a = Math.abs(v);
    if (a >= 1e12) return "$" + (v / 1e12).toFixed(2) + "T";
    if (a >= 1e9) return "$" + (v / 1e9).toFixed(1) + "B";
    if (a >= 1e6) return "$" + (v / 1e6).toFixed(1) + "M";
    if (a >= 1e3) return "$" + (v / 1e3).toFixed(1) + "K";
    return "$" + Math.round(v);
  }
  // Global Liquidity (v1.17) has no volume; its strip names the FRED source and the latest weekly/monthly prints.
  function srcNote(m) {
    if (m.sourceNote) return m.sourceNote;
    const o = m.latestObs; if (!o) return "";
    const md = (iso) => iso ? new Date(iso + "T00:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" }) : "?";
    return `Source: FRED · WALCL − WTREGEN − RRPONTSYD + ECBASSETSW × DEXUSEU + JPNASSETS ÷ DEXJPUS · updates weekly ` +
      `(Fed ${md(o.WALCL)}, ECB ${md(o.ECBASSETSW)}, BoJ monthly ${md(o.JPNASSETS)})`;
  }
  function drawVolume(svg, vol, x, y0, h, W, N, note) {
    const g = el("g", { class: "dv" }, svg);
    el("line", { x1: 0, x2: W, y1: y0 - 6, y2: y0 - 6, class: "dv-sep" }, g);
    const lab = el("text", { x: 2, y: y0 + 6, class: "dv-label" }, g);
    if (!vol || !vol.dv || !vol.dv.length) {
      lab.textContent = note || "Dollar Volume · No volume data";
      return;
    }
    const ts = vol.dates.map(toT);
    const max = Math.max(...vol.dv, ...vol.avg50.filter((v) => v != null)) || 1;
    const yb = y0 + h;
    const bars = el("g", { "shape-rendering": "crispEdges" }, g);
    vol.dv.forEach((v, i) => {
      const [bx, bw] = slotEdges(x, ts[i], W, N);
      if (!(v > 0)) { // the source reported no volume that day: a dim marker, not a silent hole
        const r = el("rect", { x: bx, y: (yb - 4).toFixed(1), width: bw, height: 4, class: "dv-none" }, bars);
        el("title", {}, r).textContent = vol.dates[i] + ": no volume reported";
        return;
      }
      const bh = Math.max(1, (v / max) * (h - 12));
      el("rect", { x: bx, y: (yb - bh).toFixed(1), width: bw, height: bh.toFixed(1),
        class: vol.up[i] ? "dv-up" : "dv-down" }, bars);
    });
    const ap = vol.avg50.map((v, i) => v == null ? null : [x(ts[i]).toFixed(1), (yb - (v / max) * (h - 12)).toFixed(1)]).filter(Boolean);
    if (ap.length > 1) el("path", { d: "M" + ap.map((p) => p.join(",")).join("L"), class: "dv-avg" }, g);
    const d = vol.lastDate;
    const md = new Date(toT(d)).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
    lab.innerHTML = `<tspan class="dv-title">Dollar Volume</tspan><tspan class="dv-val" dx="6">${fmtUsd(vol.last)}</tspan>` +
      (W < 560
        ? `<tspan class="dv-note" dx="6">${esc(md)}${vol.partial ? " (partial)" : ""} · ${esc(vol.kind === "futures" ? vol.symbol.replace("=F", "") + " futures" : vol.note)}</tspan>`
        : `<tspan class="dv-note" dx="6">${esc(md)}${vol.partial ? " (partial day)" : ""} · 50d avg ${fmtUsd(vol.avg50[vol.avg50.length - 1] || 0)} · ${esc(vol.note)}</tspan>`);
  }

  function drawAxis(dom) {
    const svg = $("axis");
    const W = Math.max(svg.clientWidth, 120), H = 24;
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    svg.innerHTML = "";
    const names = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    const ticks = monthTicks(dom, W), x = xScale(dom, W);
    const W0 = ticks.length ? x(ticks[0]) : W;
    // start label only when it can't touch the first tick's centred label
    if (W0 > 72) { const s0 = el("text", { x: 0, y: 16, "text-anchor": "start" }, svg); const d0 = new Date(dom.ts[0]); s0.textContent = names[d0.getUTCMonth()] + " \u2019" + String(d0.getUTCFullYear()).slice(2); }
    ticks.forEach((t) => {
      const xx = x(t);
      const tx = el("text", { x: xx, y: 16, "text-anchor": xx < 14 ? "start" : xx > W - 14 ? "end" : "middle" }, svg);
      const d = new Date(t); // January carries the year so the two Novembers etc. can't be confused
      tx.textContent = names[d.getUTCMonth()] + (d.getUTCMonth() === 0 ? " \u2019" + String(d.getUTCFullYear()).slice(2) : "");
    });
  }

  function render() {
    if (!data) return;
    const full = ORDER.map((id) => data.markets.find((m) => m.id === id)).filter(Boolean);
    const ms = windowed(full); // pills, values and Outlook come from the newest bar, so they don't change with range
    const dom = domain(ms);
    // Build new DOM off-screen, then swap in one step so nothing blanks.
    const laggers = findLaggers(ms, Date.parse(data.generatedAt));
    const frag = document.createDocumentFragment();
    ms.forEach((m) => {
      const card = document.createElement("article");
      card.className = "card " + (m.above ? "p-above" : "p-below") + (collapsed.has(m.id) ? " collapsed" : "");
      card.dataset.id = m.id;
      let cardBody;
      if (m.spread) {
        const stress = m.last > 0, pillCls = stress ? "down" : "up";
        const pillTxt = stress ? "Funding stress" : m.last < 0 ? "Easy funding" : "At 0 bp";
        const tone = m.trend === "stress" ? "bearish" : m.trend === "ease" ? "bullish" : "mixed";
        card.className = "card " + (stress ? "p-below" : "p-above") + (collapsed.has(m.id) ? " collapsed" : "");
        cardBody = `
        <div class="info">
          <div class="head" role="button" tabindex="0" aria-expanded="${!collapsed.has(m.id)}" aria-controls="chart-${m.id}" data-panel="${m.id}"><svg class="chev" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg><span class="name">${esc(m.name)}</span>
            <span class="pill mini ${pillCls}">${pillTxt}<span class="pct">${fmtBp(m.last)}</span></span></div>
          <div class="sub">${esc(m.subtitle)} · ${esc(m.symbol)}</div>
          ${laggers[m.id] ? `<span class="lag">Last bar ${esc(laggers[m.id])} · lags other markets</span>` : ""}
          <div class="vals"><span>Last</span><b>${fmtBp(m.last)}</b>
            <span>SOFR</span><b>${m.lastSofr != null ? m.lastSofr.toFixed(2) + "%" : "—"}</b>
            <span>EFFR</span><b>${m.lastEffr != null ? m.lastEffr.toFixed(2) + "%" : "—"}</b></div>
        </div>
        <div class="chart" id="chart-${m.id}">
          <span class="pill ${pillCls}">${pillTxt}<span class="pct">${fmtBp(m.last)}</span></span>
          <span class="trend ${tone}">${esc(m.trend)} · ${esc(m.smaSlope)}</span>
          <svg role="img" aria-label="${esc(m.name)} daily spread in basis points"></svg>
        </div>`;
      } else {
        const pv = (m.last / m.smaLast - 1) * 100;
        const pct = (pv >= 0 ? "+" : "−") + Math.abs(pv).toFixed(1) + "%";
        cardBody = `
        <div class="info">
          <div class="head" role="button" tabindex="0" aria-expanded="${!collapsed.has(m.id)}" aria-controls="chart-${m.id}" data-panel="${m.id}"><svg class="chev" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg><span class="name">${esc(m.name)}</span>
            <span class="pill mini ${m.above ? "up" : "down"}">${m.above ? "Above" : "Below"} 150 SMA<span class="pct">${pct}</span></span></div>
          <div class="sub">${esc(m.subtitle)} · ${esc(m.symbol)}</div>
          ${laggers[m.id] ? `<span class="lag">Last bar ${esc(laggers[m.id])} · lags other markets</span>` : ""}
          <div class="vals"><span>Last</span><b>${fmtNum(m.last, m.decimals, m.unit, m.prefix)}</b>
            <span>150 SMA</span><b class="s">${fmtNum(m.smaLast, m.decimals, m.unit, m.prefix)}</b></div>
        </div>
        <div class="chart" id="chart-${m.id}">
          <span class="pill ${m.above ? "up" : "down"}">${m.above ? "Above" : "Below"} 150 SMA<span class="pct">${pct}</span></span>
          <span class="trend ${m.trend}">${m.trend} · SMA ${m.smaSlope}</span>
          <svg role="img" aria-label="${esc(m.name)} daily close and 150-day SMA"></svg>
        </div>`;
      }
      card.innerHTML = cardBody;
      frag.appendChild(card);
    });
    panelsEl.replaceChildren(frag);
    renderOutlook(Object.fromEntries(ms.map((m) => [m.id, m])));
    lastMs = ms; lastDom = dom;
    // collapsed panels are drawn when expanded (so their charts get the right size)
    panelsEl.querySelectorAll(".card").forEach((c, i) => { if (!c.classList.contains("collapsed")) drawChart(c.querySelector(".chart svg"), ms[i], dom); });
    drawAxis(dom);
    syncAllCollapsed();
    $("lastUpdated").textContent = etFmt.format(new Date(data.generatedAt)) + " ET";
    renderAsOf();
  }

  // ---------- data age / staleness ----------
  // Uses the generatedAt timestamp written by the fetch job (never the page-load time).
  // Rule: regular session = Mon–Fri 9:30 AM–4:00 PM ET. During the session, data older than
  // 4.5 hours (270 min) is STALE. Outside the session (evenings, pre-market, weekends) data is fine as long
  // as it was fetched after the most recent session close (with the same 4.5-hour grace right
  // after the close). More than 2 hours past the threshold = severe (red), otherwise amber.
  const STALE_MIN = 270, SEVERE_MIN = 120, DAY = 86400000;
  const etPartsFmt = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hourCycle: "h23",
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
  function etWall(ms) { // ET wall-clock time encoded as a UTC timestamp
    const p = Object.fromEntries(etPartsFmt.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
    return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second);
  }
  const isWeekday = (w) => { const d = new Date(w).getUTCDay(); return d >= 1 && d <= 5; };
  const minsOfDay = (w) => (w % DAY) / 60000;
  function lastClose(w) { // most recent 4:00 PM ET weekday close at or before wall time w
    let c = w - (w % DAY) + 960 * 60000;
    if (!isWeekday(w) || minsOfDay(w) < 960) { do { c -= DAY; } while (!isWeekday(c)); }
    return c;
  }
  function staleness(genMs, nowMs) {
    const w = etWall(nowMs), g = etWall(genMs);
    const inSession = isWeekday(w) && minsOfDay(w) >= 570 && minsOfDay(w) < 960;
    const threshold = inSession ? w - STALE_MIN * 60000 : Math.min(lastClose(w), w - STALE_MIN * 60000);
    const behind = (threshold - g) / 60000;
    return { stale: behind > 0, severe: behind > SEVERE_MIN, inSession, ageMin: Math.max(0, (nowMs - genMs) / 60000) };
  }
  function fmtAge(min) {
    if (min < 60) return Math.round(min) + "m";
    if (min < 48 * 60) return Math.floor(min / 60) + "h " + Math.round(min % 60) + "m";
    return Math.round(min / 1440) + "d";
  }
  function sessionDate(w) { // trading date the data should cover at wall time w
    let d = w - (w % DAY);
    if (!isWeekday(w) || minsOfDay(w) < 570) { do { d -= DAY; } while (!isWeekday(d)); }
    return new Date(d).toISOString().slice(0, 10);
  }
  function findLaggers(ms, genMs) {
    const out = {}, newest = ms.reduce((a, m) => (m.lastDate > a ? m.lastDate : a), "");
    const expect = sessionDate(etWall(genMs));
    ms.forEach((m) => {
      if (m.lastDate < newest && m.lastDate < expect)
        out[m.id] = new Date(toT(m.lastDate)).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
    });
    return out;
  }
  function renderAsOf() {
    if (!data) return;
    const gen = Date.parse(data.generatedAt), now = Date.now(), el2 = $("asOf");
    const sameDay = etWall(gen) - (etWall(gen) % DAY) === etWall(now) - (etWall(now) % DAY);
    const when = sameDay ? etTime.format(new Date(gen)) : etFmt.format(new Date(gen));
    const st = staleness(gen, now);
    el2.className = "asof" + (st.stale ? (st.severe ? " stale severe" : " stale") : "");
    el2.innerHTML = `Data as of ${esc(when)} ET` + (st.stale ? ` <span class="stale-tag">STALE · ${fmtAge(st.ageMin)} old</span>` : "");
    el2.title = st.stale
      ? (st.inSession ? "Market is open and this data is more than 4.5 hours old." : "No data fetched since the last market close.")
      : "When the data file was generated by the fetch job.";
  }
  setInterval(renderAsOf, 60000);

  // ---------- self-update: reload when a new build is deployed ----------
  // The deploy stamps a build id into index.html (<meta name="build">, ?v= on app.js/style.css)
  // and writes version.json. If the deployed build differs from the one running, navigate to a
  // fresh URL (bypasses the 10-minute HTML cache). Current content stays on screen until the new
  // page loads. sessionStorage guard: at most one reload attempt per target build (no loops).
  const BUILD = (document.querySelector('meta[name="build"]') || {}).content || "";
  const RELOAD_KEY = "fm.reloadedFor";
  if (/[?&]b=/.test(location.search)) { // tidy the cache-busting param after a self-update
    try { history.replaceState(null, "", location.pathname + location.hash); } catch (_) {}
  }
  let versionInflight = false;
  function checkVersion() {
    if (!BUILD || BUILD.startsWith("__") || versionInflight) return; // unstamped local dev copy
    versionInflight = true;
    fetch(`version.json?t=${Date.now()}`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((v) => {
        if (!v || !v.build || v.build === BUILD) { sessionStorage.removeItem(RELOAD_KEY); return; }
        if (sessionStorage.getItem(RELOAD_KEY) === v.build) return; // already tried once for this build
        sessionStorage.setItem(RELOAD_KEY, v.build);
        location.replace(location.pathname + "?b=" + encodeURIComponent(v.build) + location.hash);
      })
      .catch(() => {})
      .finally(() => { versionInflight = false; });
  }
  setInterval(checkVersion, 60000);

  // ---------- market outlook (rule-based, from the equity market's point of view) ----------
  // sign: +1 means "bullish trend in this market is good for stocks", -1 means it is bad.
  const RULES = {
    stocks: { w: 2, sign: +1, label: "Stocks" },
    qqq: { w: 1, sign: +1, label: "QQQ" },
    tnx: { w: 1, sign: -1, label: "10Y Yield" },
    bonds: { w: 1, sign: +1, label: "Bonds" },
    dollar: { w: 1, sign: -1, label: "Dollar" },
    gold: { w: 0.5, sign: -1, label: "Gold" },
  };
  const PHRASE = {
    tnx: { bullish: "rising yields", bearish: "falling yields" },
    bonds: { bullish: "rallying bonds", bearish: "falling bonds" },
    dollar: { bullish: "a strong dollar", bearish: "a weakening dollar" },
    gold: { bullish: "rising gold (a fear and inflation hedge)", bearish: "fading gold (less fear)" },
  };
  const LEVELS = [
    { min: 3.5, cls: "lvl-strong-tail", name: "Strong Tailwind", phrase: "a strong tailwind" },
    { min: 1, cls: "lvl-tail", name: "Tailwind", phrase: "a tailwind" },
    { min: -0.5, cls: "lvl-neutral", name: "Neutral – Choppy", phrase: "a mixed, choppy backdrop" },
    { min: -3, cls: "lvl-head", name: "Headwind", phrase: "a headwind" },
    { min: -Infinity, cls: "lvl-strong-head", name: "Strong Headwind", phrase: "a strong headwind" },
  ];
  const listJoin = (a) => a.length < 2 ? a.join("") : a.slice(0, -1).join(", ") + " and " + a[a.length - 1];
  const cap = (t) => t.charAt(0).toUpperCase() + t.slice(1);
  const fmtScore = (v) => (v > 0 ? "+" : v < 0 ? "−" : "") + Math.abs(v).toString();

  function computeOutlook(byId) {
    let total = 0; const chips = [], heads = [], tails = [];
    Object.keys(RULES).forEach((id) => {
      const m = byId[id], r = RULES[id];
      if (!m) return;
      const dir = m.trend === "bullish" ? 1 : m.trend === "bearish" ? -1 : 0;
      const pts = dir * r.sign * r.w;
      total += pts;
      chips.push({ id, label: r.label, trend: m.trend, pts });
      if (PHRASE[id] && dir) (pts > 0 ? tails : heads).push(PHRASE[id][m.trend]);
    });
    total = Math.round(total * 2) / 2;
    const lvl = LEVELS.find((l) => total >= l.min);
    const s = byId.stocks;
    let s1;
    if (!s) s1 = "Stock trend unavailable";
    else if (s.trend === "bullish") s1 = "Stocks are in a confirmed uptrend, above a rising 150 SMA";
    else if (s.trend === "bearish") s1 = "Stocks are in a confirmed downtrend, below a falling 150 SMA";
    else if (s.above) s1 = "Stocks have climbed back above a still-falling 150 SMA, so their trend is undecided";
    else s1 = "Stocks have slipped below a still-rising 150 SMA, so their trend is undecided";
    const q = byId.qqq;
    if (q) s1 += q.trend === "bullish" ? "; QQQ (Nasdaq-100) is above a rising 150 SMA"
      : q.trend === "bearish" ? "; QQQ (Nasdaq-100) is below a falling 150 SMA"
      : `; QQQ (Nasdaq-100) is mixed, ${q.above ? "above a falling" : "below a rising"} 150 SMA`;
    let s2 = "";
    if (heads.length) s2 = `${listJoin(heads)} ${heads.length > 1 ? "are" : "is"} tightening financial conditions`;
    if (tails.length) s2 += (s2 ? ", while " : "") + `${listJoin(tails)} ${tails.length > 1 ? "are" : "is"} ${heads.length ? "easing them" : "easing financial conditions"}`;
    if (!s2) s2 = "rates, the dollar and gold give no clear signal";
    const text = `${s1}. ${cap(s2)} — net, ${lvl.phrase} for stocks ahead.`;
    return { total, lvl, text, chips };
  }

  function renderOutlook(byId) {
    const o = computeOutlook(byId), box = $("outlook");
    box.className = "outlook " + o.lvl.cls; // (v1.12.1) used to wipe "collapsed" on every render
    box.classList.toggle("collapsed", collapsed.has("outlook"));
    const oh = box.querySelector(".head"); if (oh) oh.setAttribute("aria-expanded", String(!collapsed.has("outlook")));
    $("olHeadline").textContent = o.lvl.name;
    $("olScore").innerHTML = `Score <b>${fmtScore(o.total)}</b> of ±6.5`;
    $("olText").textContent = o.text;
    renderSwings(); // does not feed the Outlook score
    $("olChips").innerHTML = o.chips.map((c) =>
      `<span class="chip ${c.pts > 0 ? "pos" : c.pts < 0 ? "neg" : "zero"}">${c.label} <span class="st">${c.id === "tnx" && c.trend !== "mixed" ? (c.trend === "bullish" ? "rising" : "falling") : c.trend}</span> <b>${fmtScore(c.pts)}</b></span>`).join("");
  }

  // ---------- swing report (v1.15–v1.16: age vs usual length; v1.18: cycles = 10-trading-day 150 SMA crosses) ----------
  // Uses cycleTurns() over the full history in markets.json (not the display range). Lengths are trading days (bars).
  function dateLbl(t) {
    return new Date(t).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
  }
  function lastStockDate() {
    const st = data && data.markets.find((z) => z.id === "stocks");
    return st ? st.dates[st.dates.length - 1] : "";
  }
  // Cycle turns (v1.18): the cycle changes only when the close crosses the 150-day SMA and stays on the
  // new side for at least HOLD consecutive trading days (10; was 21 in v1.17). Shorter crosses are ignored.
  // On a confirmed cross up the cycle LOW is the lowest close since the previous confirmed turn; on a
  // confirmed cross down the cycle HIGH is the highest close since then. For the first confirmed cross the
  // phase before it starts at the data start; its extreme counts unless it is the very first bar (then the
  // real extreme lies before the data and no turn is recorded). Same rule for all markets.
  const HOLD = 10;
  function cycleTurns(m, cut) {
    let n = m.dates.length;
    while (n > 0 && m.dates[n - 1] > cut) n--; // trailing partial-day bar after the latest Stocks bar
    if (n < 2) return [];
    const runs = []; // consecutive bars on the same side of the SMA
    for (let i = 0; i < n; i++) {
      const side = m.close[i] >= m.sma150[i] ? 1 : -1;
      const r = runs[runs.length - 1];
      if (r && r.side === side) r.end = i; else runs.push({ side, start: i, end: i });
    }
    const turns = []; let side = 0, bound = 0;
    runs.forEach((r) => {
      if (r.end - r.start + 1 < HOLD) return; // brief cross: doesn't change the cycle
      if (side === 0) { side = r.side; return; } // starting side
      if (r.side === side) return;
      // confirmed cross: extreme of the phase that just ended
      let k = bound;
      for (let i = bound; i < r.start; i++) {
        if (r.side === 1 ? m.close[i] < m.close[k] : m.close[i] > m.close[k]) k = i;
      }
      if (turns.length === 0 && k === 0) bound = r.start; // cut off by the data start
      else { turns.push({ k: r.side === 1 ? "T" : "P", i: k, date: m.dates[k] }); bound = k; }
      side = r.side;
    });
    return turns;
  }
  function drawTurns(svg, m, x, y1, y2) {
    if (!data) return;
    const full = data.markets.find((z) => z.id === m.id) || m;
    const vis = new Set(m.dates);
    const g = el("g", { class: "turns", "pointer-events": "none" }, svg);
    const W = (svg.viewBox.baseVal && svg.viewBox.baseVal.width) || svg.clientWidth || 0;
    let lastLabX = -999;
    cycleTurns(full, lastStockDate()).forEach((t) => {
      if (!vis.has(t.date)) return;
      const xx = x(toT(t.date)), peak = t.k === "P";
      el("line", { x1: xx.toFixed(1), x2: xx.toFixed(1), y1: y1, y2: y2, class: peak ? "turn-hi" : "turn-lo" }, g);
      // Keep the label out from under the top-right pill + trend; skip if it would overlap the previous one
      let lx = xx, ly = y1 + 9, anchor = "middle";
      if (lx > W - 200) { lx = W - 200; anchor = "end"; }
      else if (lx < 40) anchor = "start";
      else if (lx > W - 40) anchor = "end";
      if (Math.abs(lx - lastLabX) < 36) return;
      lastLabX = lx;
      const lab = el("text", { x: lx.toFixed(1), y: ly, "text-anchor": anchor, class: "turn-mark " + (peak ? "hi" : "lo") }, g);
      lab.textContent = fmtNum(full.close[t.i], full.decimals, full.unit, full.prefix);
    });
  }
  function addGuides(svg, m, x, ts, dates, W, H, yTop, yBot, tipHTML) {
    const hover = el("line", { x1: 0, x2: 0, y1: yTop, y2: yBot, class: "hover-guide", visibility: "hidden", "pointer-events": "none" }, svg);
    const pin = el("line", { x1: 0, x2: 0, y1: yTop, y2: yBot, class: "pin-guide", visibility: "hidden", "pointer-events": "none" }, svg);
    const pinLab = el("text", { x: 0, y: 11, class: "pin-label", visibility: "hidden", "text-anchor": "middle", "pointer-events": "none" }, svg);
    const wrap = svg.parentNode;
    let tip = wrap.querySelector(".tip");
    if (!tip) { tip = document.createElement("div"); tip.className = "tip"; wrap.appendChild(tip); }
    tip.hidden = true;
    const xs = ts.map((t) => x(t));
    const atPx = (px) => {
      let lo2 = 0, hi2 = xs.length - 1;
      while (hi2 - lo2 > 1) { const mid = (lo2 + hi2) >> 1; if (xs[mid] <= px) lo2 = mid; else hi2 = mid; }
      return Math.abs(xs[lo2] - px) <= Math.abs(xs[hi2] - px) ? lo2 : hi2;
    };
    const evX = (ev) => {
      const r = svg.getBoundingClientRect();
      return ((ev.clientX - r.left) / r.width) * W;
    };
    const showPin = () => {
      const d = PINS[m.id];
      if (!d) { pin.setAttribute("visibility", "hidden"); pinLab.setAttribute("visibility", "hidden"); return; }
      const t = toT(d);
      if (t < ts[0] || t > ts[ts.length - 1]) { pin.setAttribute("visibility", "hidden"); pinLab.setAttribute("visibility", "hidden"); return; }
      const xx = x(t);
      pin.setAttribute("x1", xx); pin.setAttribute("x2", xx); pin.setAttribute("visibility", "visible");
      pinLab.textContent = new Date(t).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
      const edge = pinLab.textContent.length * 3;
      pinLab.setAttribute("x", Math.min(Math.max(xx, edge), W - edge));
      pinLab.setAttribute("visibility", "visible");
    };
    showPin();
    const showHover = (ev) => {
      const i = atPx(evX(ev)), xx = xs[i];
      hover.setAttribute("x1", xx); hover.setAttribute("x2", xx); hover.setAttribute("visibility", "visible");
      tip.innerHTML = tipHTML(i);
      tip.hidden = false;
      const r = svg.getBoundingClientRect(), pr = (tip.offsetParent || wrap).getBoundingClientRect();
      const tw = tip.offsetWidth;
      tip.style.left = Math.min(Math.max(r.left - pr.left + (xx / W) * r.width - tw / 2, 4), pr.width - tw - 4) + "px";
      tip.style.top = Math.max(4, r.top - pr.top + 8) + "px";
    };
    let hideTimer = null;
    const hideHover = () => { hover.setAttribute("visibility", "hidden"); tip.hidden = true; };
    // Root cause (live v1.17): drawChart/addGuides is also called on the same <svg> when a panel is
    // expanded (or Expand all), and it added a new pointerdown/move/leave listener each time without
    // removing the old one. A later click then toggled the pin twice (on, then immediately off), so
    // only the hover dash was visible — and that disappears when the mouse moves. Abort prior listeners.
    if (svg._fmGuides) svg._fmGuides.abort();
    const ac = new AbortController();
    svg._fmGuides = ac;
    const on = { signal: ac.signal };
    svg.addEventListener("pointermove", (ev) => { if (ev.pointerType === "mouse") { showHover(ev); showPin(); } }, on);
    svg.addEventListener("pointerdown", (ev) => {
      if (ev.button && ev.button !== 0) return;
      const d = dates[atPx(evX(ev))];
      if (PINS[m.id] === d) delete PINS[m.id]; else PINS[m.id] = d;
      savePins();
      showPin();
      showHover(ev);
      clearTimeout(hideTimer);
      if (ev.pointerType !== "mouse") hideTimer = setTimeout(hideHover, 3500);
    }, on);
    svg.addEventListener("pointerleave", (ev) => { if (ev.pointerType === "mouse") hideHover(); }, on);
  }
  function quantile(arr, p) { // linear interpolation between order statistics (inclusive)
    const a = [...arr].sort((x, y) => x - y), k = (a.length - 1) * p, f = Math.floor(k), c = Math.min(f + 1, a.length - 1);
    return a[f] + (a[c] - a[f]) * (k - f);
  }
  function swingFor(m, lastStockDate) {
    const turns = cycleTurns(m, lastStockDate);
    if (turns.length < 2) return null;
    let n = m.dates.length;
    while (n > 0 && m.dates[n - 1] > lastStockDate) n--;
    const last = turns[turns.length - 1], rising = last.k === "T";
    const lens = []; // same kind of swing as the current one: trough->peak if rising, peak->trough if falling
    for (let j = 1; j < turns.length; j++) if (turns[j - 1].k === last.k) lens.push(turns[j].i - turns[j - 1].i);
    if (!lens.length) return null;
    const med = quantile(lens, 0.5), p25 = quantile(lens, 0.25), p75 = quantile(lens, 0.75);
    const start = last.date, age = n - 1 - last.i;
    const Pcur = (m.close[n - 1] / m.sma150[n - 1] - 1) * 100;
    // status vs the usual length (middle half of past swings, rounded as shown): young / typical / past it
    return { rising, start, age, pct: Pcur, samples: lens.length, med, p25, p75,
      lo: Math.round(p25), hi: Math.round(p75), few: lens.length < 10 };
  }
  let swingCacheFor = null;
  function renderSwings() {
    if (!data || swingCacheFor === data) return; // once per data load; previous rows stay until new data arrives
    const box = $("olSwing"); if (!box) return;
    const byId = Object.fromEntries(data.markets.map((m) => [m.id, m]));
    const st = byId.stocks; if (!st) return;
    const lastStock = st.dates[st.dates.length - 1];
    const md = (iso) => new Date(iso + "T00:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
    const statusCell = (s) => {
      if (s.age > s.hi) return `<span class="sw-due">Day ${s.age}, past the usual ${s.lo}–${s.hi}</span>`;
      if (s.age < s.lo) return `Young: day ${s.age} of a usual ${s.lo}–${s.hi}`;
      return `Typical: day ${s.age} of a usual ${s.lo}–${s.hi}`;
    };
    const rows = ORDER.map((id) => {
      const m = byId[id]; if (!m || m.spread) return "";
      const s = swingFor(m, lastStock);
      const name = RULES[id] ? RULES[id].label : m.name;
      if (!s) return `<tr><th scope="row">${esc(name)}</th><td colspan="6" class="muted">not enough swings yet</td></tr>`;
      const tags = (s.age > s.hi ? ` <span class="sw-tag od">Overdue</span>` : "") + (s.few ? ` <span class="sw-tag few">Few swings</span>` : "");
      return `<tr><th scope="row">${esc(name)}</th>` +
        `<td class="${s.rising ? "up" : "down"}">${s.rising ? "▲ Rising since trough" : "▼ Falling since peak"}</td>` +
        `<td>${md(s.start)}</td><td class="num">${s.age}d</td>` +
        `<td class="num ${s.pct > 0 ? "pct-pos" : s.pct < 0 ? "pct-neg" : ""}">${s.pct >= 0 ? "+" : "−"}${Math.abs(s.pct).toFixed(1)}%</td>` +
        `<td class="num">${s.lo}–${s.hi}d</td>` +
        `<td>${statusCell(s)}${tags}</td></tr>`;
    }).join("");
    box.innerHTML = `<div class="sw-title">Swing report <span class="muted">· cycles between 150 SMA crosses</span></div>
      <div class="sw-wrap"><table class="sw-table"><thead><tr><th>Market</th><th>Swing</th><th>Since</th><th class="num">Age</th>
      <th class="num">% from SMA</th><th class="num">Usual length</th><th>Status</th></tr></thead><tbody>${rows}</tbody></table></div>
      <div class="sw-note">A cycle changes only after price crosses the 150 SMA and holds 10 trading days. Usual length is the middle half of past cycles (last 3 years), not a forecast.</div>`;
    box.hidden = false;
    swingCacheFor = data;
  }

  // ---------- data loading ----------
  function setStatus(msg, isErr) { statusEl.textContent = msg; statusEl.classList.toggle("err", !!isErr); }

  function load() {
    if (inflight) return inflight;
    btn.disabled = true;
    if (data) setStatus("Refreshing…");
    inflight = fetch(`${DATA_URL}?t=${Date.now()}`, { cache: "no-store" })
      .then((r) => { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
      .then((j) => {
        if (!j || !Array.isArray(j.markets) || !j.markets.length) throw new Error("bad data");
        data = j; render(); setStatus(statusText()); checkVersion();
      })
      .catch((e) => {
        setStatus(`Couldn't refresh (${e.message}). Showing last good data.`, true);
        if (!data) setStatus(`Couldn't load data (${e.message}). Will retry.`, true);
      })
      .finally(() => { inflight = null; btn.disabled = false; });
    return inflight;
  }

  // ---------- auto-update ----------
  function periodMinutes() {
    if (sel.value === "custom") {
      const v = Math.round(+custom.value);
      return v >= 1 && v <= 1440 ? v : 5;
    }
    return +sel.value;
  }
  function statusText() { return ""; } // v1.7: no page-check or next-update time shown; only "Data as of"
  function schedule() {
    clearInterval(timer); timer = null;
    if (toggle.checked) {
      const ms = periodMinutes() * 60000;
      timer = setInterval(load, ms);
    }
    if (data) setStatus(statusText());
  }
  function save() {
    store.set(LS_ON, toggle.checked ? "1" : "0");
    store.set(LS_PERIOD, sel.value);
    if (custom.value) store.set(LS_CUSTOM, custom.value);
  }

  // restore settings
  try {
    toggle.checked = store.get(LS_ON) === "1";
    const p = store.get(LS_PERIOD);
    if (p && [...sel.options].some((o) => o.value === p)) sel.value = p; else sel.value = "5";
    custom.value = store.get(LS_CUSTOM) || "10";
  } catch (_) { sel.value = "5"; }
  custom.hidden = sel.value !== "custom";

  toggle.addEventListener("change", () => { save(); schedule(); if (toggle.checked) load(); });
  sel.addEventListener("change", () => { custom.hidden = sel.value !== "custom"; save(); schedule(); });
  custom.addEventListener("change", () => { save(); schedule(); });
  btn.addEventListener("click", () => load());
  let rt; window.addEventListener("resize", () => { clearTimeout(rt); rt = setTimeout(render, 120); });

  // chart view toggle (Price / % from SMA); re-render swaps fully built panels, so nothing blanks
  const viewBtns = [...document.querySelectorAll(".seg button[data-view]")];
  function syncView() {
    viewBtns.forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.view === VIEW)));
    document.body.classList.toggle("view-pct", VIEW === "pct");
  }
  viewBtns.forEach((b) => b.addEventListener("click", () => {
    if (VIEW === b.dataset.view) return;
    VIEW = b.dataset.view;
    store.set(LS_VIEW, VIEW);
    syncView(); render();
  }));
  const rangeSel = $("rangeSelect");
  if (rangeSel) {
    rangeSel.value = String(RANGE);
    rangeSel.addEventListener("change", () => {
      const r = parseInt(rangeSel.value, 10); if (!RANGES.includes(r)) return;
      RANGE = r; store.set(LS_RANGE, r); render(); // re-slice in place: panels are rebuilt off-screen, never blank
    });
  }
  syncView();

  // ---------- collapsible panels (v1.10) ----------
  function syncAllCollapsed() {
    const cards = [...panelsEl.querySelectorAll(".card[data-id]")];
    document.body.classList.toggle("all-collapsed", cards.length > 0 && cards.every(c => c.classList.contains("collapsed")));
  }
  function saveCollapsed() { syncAllCollapsed(); store.set(LS_COLLAPSED, JSON.stringify([...collapsed])); }
  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  function animateHeight(box, mutate) {
    const h0 = box.offsetHeight; mutate(); const h1 = box.offsetHeight;
    if (reduceMotion || !box.animate || h0 === h1) return;
    box.style.overflow = "hidden";
    const a = box.animate([{ height: h0 + "px" }, { height: h1 + "px" }], { duration: 200, easing: "cubic-bezier(.2,.7,.3,1)" });
    a.onfinish = a.oncancel = () => { box.style.overflow = ""; };
  }
  function setPanel(id, collapse, animate = true) {
    if (collapse) collapsed.add(id); else collapsed.delete(id);
    const box = id === "outlook" ? $("outlook") : panelsEl.querySelector(`.card[data-id="${id}"]`);
    if (!box) return;
    const apply = () => {
      box.classList.toggle("collapsed", collapse);
      const head = box.querySelector(".head"); if (head) head.setAttribute("aria-expanded", String(!collapse));
      if (!collapse && id !== "outlook" && lastMs) {
        const m = lastMs.find((x) => x.id === id);
        if (m) drawChart(box.querySelector(".chart svg"), m, lastDom);
      }
    };
    animate ? animateHeight(box, apply) : apply();
  }
  function togglePanel(id) { setPanel(id, !collapsed.has(id)); saveCollapsed(); }
  document.addEventListener("click", (ev) => {
    const head = ev.target.closest(".head[data-panel]");
    if (head) { togglePanel(head.dataset.panel); return; }
    const bulk = ev.target.closest("[data-bulk]");
    if (bulk) {
      const c = bulk.dataset.bulk === "collapse";
      ["outlook", ...ORDER].forEach((id) => setPanel(id, c));
      saveCollapsed();
    }
  });
  document.addEventListener("keydown", (ev) => {
    const head = ev.target.closest && ev.target.closest(".head[data-panel]");
    if (head && (ev.key === "Enter" || ev.key === " " || ev.key === "Spacebar")) { ev.preventDefault(); togglePanel(head.dataset.panel); }
  });
  if (collapsed.has("outlook")) setPanel("outlook", true, false);

  // ---------- pinned top bar: compact title appears once the big title scrolls away ----------
  if ("IntersectionObserver" in window) {
    new IntersectionObserver(([e]) => document.body.classList.toggle("scrolled", !e.isIntersecting), { threshold: 0 })
      .observe(document.querySelector("h1"));
  }

  renderSkeleton();
  load().then(schedule);
})();
