// Liquidity Cycle tab (v1.23): 5-year weekly 52-week changes + SOFR / 10Y levels with Fed policy shading,
// and a correlation grid of weekly changes. Reads data/macro/liquidity.json.
(() => {
  const NS = "http://www.w3.org/2000/svg";
  const MUTED = "#93a0b5";
  const GRID = "rgba(226,232,240,0.10)";
  const COLORS = { SPX: "#4aa3ff", QQQ: "#8fd0ff", TLT: "#b07cff", DXY: "#ff9f4a", Gold: "#f5d142", GlobalLiq: "#3ddc97", SOFR: "#ff6b6b", UST10Y: "#4aa3ff" };
  const NAMES = { SPX: "S&P 500", QQQ: "QQQ", TLT: "Bonds (TLT)", DXY: "U.S. dollar (DXY)", Gold: "Gold", GlobalLiq: "Global liquidity", SOFR: "SOFR", UST10Y: "10-year yield" };
  const DRAW = ["GlobalLiq", "SPX", "QQQ", "TLT", "DXY", "Gold"];
  const BAND = { hike: "rgba(232,80,91,0.17)", cut: "rgba(61,220,151,0.15)" };
  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

  let doc = null;
  let loading = false;
  const panelVisible = () => document.body.classList.contains("tab-liquidity");

  function el(name, attrs, text) {
    const n = document.createElementNS(NS, name);
    for (const [k, v] of Object.entries(attrs || {})) n.setAttribute(k, v);
    if (text != null) n.textContent = text;
    return n;
  }
  const day = (iso) => Math.round(Date.parse(`${iso}T00:00:00Z`) / 86400000);
  const pretty = (iso) => { const [y, m, d] = iso.split("-").map(Number); return `${d} ${MONTHS[m - 1]} ${y}`; };
  const short = (iso) => { const [, m, d] = iso.split("-").map(Number); return `${MONTHS[m - 1]} ${d}`; };
  const long = (iso) => { const [y, m, d] = iso.split("-").map(Number); return `${MONTHS[m - 1]} ${d}, ${y}`; };
  const monYear = (iso) => { const [y, m] = iso.split("-").map(Number); return `${MONTHS[m - 1]} ${y}`; };
  const minus = (s) => s.replace("-", "−");
  const pctTxt = (v) => minus(`${v > 0 ? "+" : ""}${v.toFixed(1)}%`);
  const zoom = () => (window.fmZoom ? window.fmZoom() : 1);

  function niceStep(span, ticks) {
    const rough = span / ticks;
    const pow = 10 ** Math.floor(Math.log10(rough));
    const n = rough / pow;
    return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * pow;
  }
  function ticksFor(lo, hi, count) {
    const step = niceStep(hi - lo, count);
    const out = [];
    for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) out.push(Math.round(v * 1e6) / 1e6);
    return out;
  }

  // keep end labels at least `gap` px apart, inside [top, bottom]
  function spread(items, gap, top, bottom) {
    items.sort((a, b) => a.y - b.y);
    items.forEach((it, i) => { it.ly = i && it.y < items[i - 1].ly + gap ? items[i - 1].ly + gap : it.y; });
    const over = items.length ? items.at(-1).ly - bottom : 0;
    if (over > 0) {
      items.forEach((it) => { it.ly -= over; });
      for (let i = 1; i < items.length; i++) if (items[i].ly < items[i - 1].ly + gap) items[i].ly = items[i - 1].ly + gap;
    }
    if (items.length && items[0].ly < top) items.forEach((it) => { it.ly += top - items[0].ly; });
  }

  function showTip(event, text) {
    const tip = document.getElementById("gmTip");
    if (!tip) return;
    const z = zoom();
    tip.style.display = "block";
    tip.style.left = `${event.clientX / z + 14}px`;
    tip.style.top = `${event.clientY / z + 14}px`;
    tip.textContent = text;
  }
  const hideTip = () => { const t = document.getElementById("gmTip"); if (t) t.style.display = "none"; };

  function lastOnOrBefore(pairs, iso) {
    let lo = 0, hi = pairs.length - 1, ans = null;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (pairs[mid][0] <= iso) { ans = pairs[mid]; lo = mid + 1; } else hi = mid - 1;
    }
    return ans;
  }

  function drawMain() {
    const host = document.getElementById("liq-chart");
    if (!host || !doc) return;
    const W = Math.floor(host.clientWidth);
    if (W < 320) return;
    const narrow = W < 640;
    const padL = 52, padR = narrow ? 118 : 176, topH = narrow ? 260 : 350, botH = narrow ? 150 : 200, gapH = 16, axisH = 28;
    const H = 8 + topH + gapH + botH + axisH;
    const plotW = W - padL - padR;
    const x0 = day(doc.view.start), x1 = day(doc.view.end);
    const xOf = (iso) => padL + ((day(iso) - x0) / (x1 - x0)) * plotW;
    const svg = el("svg", { viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: "img" });
    svg.style.display = "block";
    svg.setAttribute("aria-label", "Liquidity cycle: 5-year view");

    const topY0 = 8, botY0 = 8 + topH + gapH;
    const all = DRAW.flatMap((k) => doc.yoy[k].filter((v) => v != null));
    const tLo = Math.min(...all) - 4, tHi = Math.max(...all) + 14;
    const yTop = (v) => topY0 + ((tHi - v) / (tHi - tLo)) * topH;
    const rateVals = [...doc.rates.SOFR, ...doc.rates.UST10Y].map((p) => p[1]);
    const bLo = Math.max(-0.15, Math.min(...rateVals) - 0.35), bHi = Math.max(...rateVals) + 0.85;
    const yBot = (v) => botY0 + ((bHi - v) / (bHi - bLo)) * botH;

    // policy shading, both panels
    const endIso = doc.view.end;
    const bands = doc.policy.map((b) => ({ ...b, to: b.to || endIso })).filter((b) => b.to > doc.view.start);
    for (const [y0, h] of [[topY0, topH], [botY0, botH]]) {
      for (const b of bands) {
        const a = Math.max(xOf(b.from), padL), z = Math.min(xOf(b.to), padL + plotW);
        svg.appendChild(el("rect", { x: a, y: y0, width: Math.max(0, z - a), height: h, fill: BAND[b.kind] }));
      }
    }
    // grids and axes
    const drawGrid = (ticks, yOf, fmt) => ticks.forEach((t) => {
      svg.appendChild(el("line", { x1: padL, x2: padL + plotW, y1: yOf(t), y2: yOf(t), stroke: GRID }));
      svg.appendChild(el("text", { x: padL - 8, y: yOf(t) + 4, fill: MUTED, "font-size": 12, "text-anchor": "end" }, fmt(t)));
    });
    drawGrid(ticksFor(tLo, tHi - 8, narrow ? 5 : 8), yTop, (t) => minus(String(t)));
    drawGrid(ticksFor(bLo, bHi, 6).filter((t) => Number.isInteger(t)), yBot, (t) => String(t));
    svg.appendChild(el("line", { x1: padL, x2: padL + plotW, y1: yTop(0), y2: yTop(0), stroke: "rgba(226,232,240,0.38)" }));
    svg.appendChild(el("text", { x: 14, y: topY0 + topH / 2, fill: MUTED, "font-size": 12, "font-weight": 600, "text-anchor": "middle", transform: `rotate(-90 14 ${topY0 + topH / 2})` }, "Year-over-year change, %"));
    svg.appendChild(el("text", { x: 14, y: botY0 + botH / 2, fill: MUTED, "font-size": 12, "font-weight": 600, "text-anchor": "middle", transform: `rotate(-90 14 ${botY0 + botH / 2})` }, "Rate, %"));
    // year ticks
    const y0 = Number(doc.view.start.slice(0, 4)), y1 = Number(doc.view.end.slice(0, 4));
    for (let y = y0; y <= y1 + 1; y++) {
      const iso = `${y}-01-01`;
      if (iso < doc.view.start || iso > doc.view.end) continue;
      svg.appendChild(el("line", { x1: xOf(iso), x2: xOf(iso), y1: botY0 + botH, y2: botY0 + botH + 4, stroke: MUTED }));
      svg.appendChild(el("text", { x: xOf(iso), y: botY0 + botH + 19, fill: MUTED, "font-size": 12, "text-anchor": "middle" }, String(y)));
    }
    // band titles
    for (const b of bands) {
      const a = Math.max(xOf(b.from), padL), z = Math.min(xOf(b.to), padL + plotW);
      const sub = b.to === endIso && !doc.policy.find((p) => p.from === b.from).to ? `from ${monYear(b.from).replace(/ \d{4}/, "")} ${b.from.slice(0, 4)}` : `${monYear(b.from)}–${monYear(b.to)}`;
      const hw = Math.max(b.title.length, sub.length) * 3.1;
      const cx = Math.min(Math.max((a + z) / 2, padL + hw), padL + plotW - hw);
      const t = el("text", { x: cx, y: topY0 + 16, fill: "#c9d3e3", "font-size": 11.5, "font-weight": 600, "text-anchor": "middle" });
      t.appendChild(el("tspan", { x: cx }, b.title));
      t.appendChild(el("tspan", { x: cx, dy: 14, "font-weight": 400, fill: MUTED }, sub));
      svg.appendChild(t);
    }
    // lines
    const weekX = doc.weeks.map(xOf);
    for (const k of DRAW) {
      const d = doc.yoy[k].map((v, i) => (v == null ? null : `${weekX[i].toFixed(1)},${yTop(v).toFixed(1)}`)).filter(Boolean);
      svg.appendChild(el("path", { d: "M" + d.join("L"), fill: "none", stroke: COLORS[k], "stroke-width": k === "GlobalLiq" || k === "SPX" ? 2.2 : 1.8, "stroke-linejoin": "round", "stroke-linecap": "round" }));
    }
    for (const k of ["UST10Y", "SOFR"]) {
      const d = doc.rates[k].map(([dt, v]) => `${xOf(dt).toFixed(1)},${yBot(v).toFixed(1)}`);
      svg.appendChild(el("path", { d: "M" + d.join("L"), fill: "none", stroke: COLORS[k], "stroke-width": 2, "stroke-linejoin": "round" }));
    }
    // end labels
    const endLabels = (items, yOf, fmt, top, bottom) => {
      items.forEach((it) => { it.y = yOf(it.v); });
      spread(items, 16, top, bottom);
      for (const it of items) {
        const xr = padL + plotW;
        svg.appendChild(el("circle", { cx: xr, cy: it.y, r: 4.5, fill: COLORS[it.k] }));
        if (Math.abs(it.ly - it.y) > 3) svg.appendChild(el("line", { x1: xr, y1: it.y, x2: xr + 10, y2: it.ly, stroke: COLORS[it.k], "stroke-width": 0.8 }));
        svg.appendChild(el("text", { x: xr + 12, y: it.ly + 4, fill: COLORS[it.k], "font-size": 12, "font-weight": 600 }, `${narrow ? it.short : NAMES[it.k]}  ${fmt(it.v)}`));
      }
    };
    const shortName = { TLT: "TLT", DXY: "DXY", GlobalLiq: "Global liq.", SPX: "S&P 500", UST10Y: "10Y", SOFR: "SOFR" };
    endLabels(DRAW.map((k) => ({ k, v: doc.latest[k].value, short: shortName[k] || NAMES[k] })), yTop, pctTxt, topY0 + 8, topY0 + topH - 6);
    endLabels(["UST10Y", "SOFR"].map((k) => ({ k, v: doc.latest[k].value, short: shortName[k] })), yBot, (v) => `${v.toFixed(2)}%`, botY0 + 8, botY0 + botH - 6);

    // hover
    const cross = el("line", { y1: topY0, y2: botY0 + botH, stroke: "rgba(230,232,236,0.55)", "stroke-dasharray": "3 3", visibility: "hidden" });
    svg.appendChild(cross);
    const overlay = el("rect", { x: padL, y: topY0, width: plotW, height: botY0 + botH - topY0, fill: "transparent" });
    overlay.addEventListener("mousemove", (event) => {
      const rect = svg.getBoundingClientRect();
      const px = ((event.clientX - rect.left) / rect.width) * W;
      let best = 0;
      for (let i = 1; i < weekX.length; i++) if (Math.abs(weekX[i] - px) < Math.abs(weekX[best] - px)) best = i;
      cross.setAttribute("x1", weekX[best]); cross.setAttribute("x2", weekX[best]); cross.setAttribute("visibility", "visible");
      const date = doc.weeks[best];
      const rows = DRAW.filter((k) => doc.yoy[k][best] != null).sort((a, b) => doc.yoy[b][best] - doc.yoy[a][best])
        .map((k) => `${NAMES[k]}: ${pctTxt(doc.yoy[k][best])}`);
      const s = lastOnOrBefore(doc.rates.SOFR, date), t = lastOnOrBefore(doc.rates.UST10Y, date);
      showTip(event, `Week ending ${pretty(date)}\n52-week change\n${rows.join("\n")}\nRates\n10-year yield: ${t ? t[1].toFixed(2) : "—"}%\nSOFR: ${s ? s[1].toFixed(2) : "—"}%`);
    });
    overlay.addEventListener("mouseleave", () => { cross.setAttribute("visibility", "hidden"); hideTip(); });
    svg.appendChild(overlay);

    host.innerHTML = "";
    host.appendChild(svg);
  }

  // ColorBrewer RdBu, reversed (blue = negative, red = positive), same as the reference chart
  const STOPS = ["#a52f3a", "#25324f", "#2f9e5b"]; // dark-mode diverging: red at -1, dark slate at 0, green at +1
  function hexToRgb(h) { return [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)); }
  function scale(v) {
    const t = (Math.max(-1, Math.min(1, v)) + 1) / 2 * (STOPS.length - 1);
    const i = Math.min(STOPS.length - 2, Math.floor(t)), f = t - i;
    const a = hexToRgb(STOPS[i]), b = hexToRgb(STOPS[i + 1]);
    return `rgb(${a.map((c, j) => Math.round(c + (b[j] - c) * f)).join(",")})`;
  }

  function drawCorr() {
    const host = document.getElementById("liq-corr");
    if (!host || !doc) return;
    const { labels, matrix } = doc.corr;
    const cells = matrix.map((row, i) => row.map((v, j) =>
      j > i
        ? `<div class="liq-cell liq-blank"></div>`
        : i === j
        ? `<div class="liq-cell" data-i="${i}" data-j="${j}" style="background:#25324f;color:#fff">–</div>`
        : `<div class="liq-cell" data-i="${i}" data-j="${j}" style="background:${scale(v)};color:#fff">${minus(v.toFixed(2))}</div>`).join("")).join("");
    const rowLabels = labels.map((l) => `<div class="liq-rl">${l}</div>`).join("");
    const colLabels = labels.map((l) => `<div class="liq-cl">${l}</div>`).join("");
    const bar = [1, 0.75, 0.5, 0.25, 0, -0.25, -0.5, -0.75, -1].map((v) => `<span>${minus(v.toFixed(2))}</span>`).join("");
    host.innerHTML =
      `<div class="liq-corr-wrap"><div class="liq-corr-grid"><div class="liq-rls">${rowLabels}</div><div class="liq-cells">${cells}</div><div></div><div class="liq-cls">${colLabels}</div></div>` +
      `<div class="liq-bar"><div class="liq-bar-fill"></div><div class="liq-bar-ticks">${bar}</div><div class="liq-bar-title">Correlation</div></div></div>`;
    host.querySelectorAll(".liq-cell").forEach((c) => {
      const i = Number(c.dataset.i), j = Number(c.dataset.j);
      c.addEventListener("mousemove", (e) => showTip(e, `${labels[i]} vs ${labels[j]}\nCorrelation ${minus(matrix[i][j].toFixed(2))}`));
      c.addEventListener("mouseleave", hideTip);
    });
  }


  // Rolling 52-week correlations (v1.23 mockup)
  const ROLL = [
    { id: "SPX_10Y", label: "S&P 500 vs 10Y yield", color: "#4aa3ff" },
    { id: "DXY_GOLD", label: "Dollar (DXY) vs Gold", color: "#ff9f4a" },
  ];
  const corrTxt = (v) => minus(`${v > 0 ? "+" : ""}${v.toFixed(2)}`);
  function drawRolling() {
    const host = document.getElementById("liq-roll");
    if (!host || !doc) return;
    const W = Math.floor(host.clientWidth);
    if (W < 320) return;
    const pairs = ROLL.map((r) => ({ ...r, values: doc.rolling?.pairs?.find((p) => p.id === r.id)?.values }));
    if (pairs.some((p) => !p.values)) { host.innerHTML = `<div class="empty">Rolling correlations are not available yet</div>`; return; }
    const narrow = W < 640;
    const padL = 52, padR = narrow ? 118 : 176, top = 8, plotH = narrow ? 240 : 320, axisH = 28;
    const H = top + plotH + axisH, plotW = W - padL - padR;
    const x0 = day(doc.view.start), x1 = day(doc.view.end);
    const xOf = (iso) => padL + ((day(iso) - x0) / (x1 - x0)) * plotW;
    const yOf = (v) => top + ((1.08 - v) / 2.16) * plotH;
    const svg = el("svg", { viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: "img" });
    svg.style.display = "block";
    svg.setAttribute("aria-label", "Rolling 52-week correlations");
    const endIso = doc.view.end;
    for (const b of doc.policy.map((b) => ({ ...b, to: b.to || endIso })).filter((b) => b.to > doc.view.start)) {
      const a = Math.max(xOf(b.from), padL), z = Math.min(xOf(b.to), padL + plotW);
      svg.appendChild(el("rect", { x: a, y: top, width: Math.max(0, z - a), height: plotH, fill: BAND[b.kind] }));
    }
    for (const t of [-1, -0.5, 0, 0.5, 1]) {
      svg.appendChild(el("line", { x1: padL, x2: padL + plotW, y1: yOf(t), y2: yOf(t), stroke: GRID }));
      svg.appendChild(el("text", { x: padL - 8, y: yOf(t) + 4, fill: MUTED, "font-size": 12, "text-anchor": "end" }, minus(t.toFixed(1))));
    }
    svg.appendChild(el("line", { x1: padL, x2: padL + plotW, y1: yOf(0), y2: yOf(0), stroke: "rgba(226,232,236,0.38)" }));
    svg.appendChild(el("text", { x: 14, y: top + plotH / 2, fill: MUTED, "font-size": 12, "font-weight": 600, "text-anchor": "middle", transform: `rotate(-90 14 ${top + plotH / 2})` }, "Correlation"));
    for (let y = Number(doc.view.start.slice(0, 4)); y <= Number(doc.view.end.slice(0, 4)) + 1; y++) {
      const iso = `${y}-01-01`;
      if (iso < doc.view.start || iso > doc.view.end) continue;
      svg.appendChild(el("line", { x1: xOf(iso), x2: xOf(iso), y1: top + plotH, y2: top + plotH + 4, stroke: MUTED }));
      svg.appendChild(el("text", { x: xOf(iso), y: top + plotH + 19, fill: MUTED, "font-size": 12, "text-anchor": "middle" }, String(y)));
    }
    const weekX = doc.weeks.map(xOf);
    const ends = [];
    for (const p of pairs) {
      let d = "", pen = false;
      p.values.forEach((v, i) => {
        if (v == null) { pen = false; return; }
        d += `${pen ? "L" : "M"}${weekX[i].toFixed(1)},${yOf(v).toFixed(1)}`;
        pen = true;
      });
      svg.appendChild(el("path", { d, fill: "none", stroke: p.color, "stroke-width": 2, "stroke-linejoin": "round", "stroke-linecap": "round" }));
      const li = p.values.map((v, i) => (v == null ? -1 : i)).filter((i) => i >= 0).at(-1);
      ends.push({ p, v: p.values[li], i: li });
    }
    const items = ends.map((e) => ({ ...e, y: yOf(e.v) }));
    spread(items, 16, top + 8, top + plotH - 6);
    for (const it of items) {
      const xr = weekX[it.i];
      svg.appendChild(el("circle", { cx: xr, cy: it.y, r: 4.5, fill: it.p.color }));
      if (Math.abs(it.ly - it.y) > 3) svg.appendChild(el("line", { x1: xr, y1: it.y, x2: padL + plotW + 10, y2: it.ly, stroke: it.p.color, "stroke-width": 0.8 }));
      svg.appendChild(el("text", { x: padL + plotW + 12, y: it.ly + 4, fill: it.p.color, "font-size": 12, "font-weight": 600 }, `${it.p.label}  ${corrTxt(it.v)}`));
    }
    document.getElementById("liq-roll-sub").textContent = `${monYear(doc.view.start)} – ${long(doc.asOf)}`;
    const cross = el("line", { y1: top, y2: top + plotH, stroke: "rgba(230,232,236,0.55)", "stroke-dasharray": "3 3", visibility: "hidden" });
    svg.appendChild(cross);
    const overlay = el("rect", { x: padL, y: top, width: plotW, height: plotH, fill: "transparent" });
    overlay.addEventListener("mousemove", (event) => {
      const rect = svg.getBoundingClientRect();
      const px = ((event.clientX - rect.left) / rect.width) * W;
      let best = 0;
      for (let i = 1; i < weekX.length; i++) if (Math.abs(weekX[i] - px) < Math.abs(weekX[best] - px)) best = i;
      cross.setAttribute("x1", weekX[best]); cross.setAttribute("x2", weekX[best]); cross.setAttribute("visibility", "visible");
      const rows = pairs.map((p) => `${p.label}: ${p.values[best] == null ? "—" : corrTxt(p.values[best])}`);
      showTip(event, `Week ending ${pretty(doc.weeks[best])}\n${rows.join("\n")}`);
    });
    overlay.addEventListener("mouseleave", () => { cross.setAttribute("visibility", "hidden"); hideTip(); });
    svg.appendChild(overlay);
    host.innerHTML = "";
    host.appendChild(svg);
  }

  function groupedSources() {
    const s = doc.sources;
    const groups = new Map();
    for (const id of ["SOFR", "DGS10", "WALCL", "WTREGEN", "RRPONTSYD", "ECBASSETSW", "JPNASSETS"]) {
      if (!s[id]) continue;
      (groups.get(s[id]) || groups.set(s[id], []).get(s[id])).push(id);
    }
    return [...groups.entries()].map(([d, ids]) => `${ids.join(" and ")} (${short(d)})`).join("; ");
  }

  function drawText() {
    const asof = long(doc.asOf);
    const startTxt = monYear(doc.view.start);
    document.getElementById("liq-sub").textContent = `Weekly year-over-year changes (top) and policy-rate levels (bottom), ${startTxt} – ${asof}`;
    const bands = doc.policy.map((b) => (b.to ? `${b.kind === "cut" ? "cutting" : "hiking"} ${long(b.from).replace(/, \d{4}/, "")}, ${b.from.slice(0, 4)}–${long(b.to).replace(/, \d{4}/, "")}, ${b.to.slice(0, 4)}` : `hiking again from ${long(b.from)}`));
    const fx = doc.sources.DEXUSEU;
    document.getElementById("liq-notes").innerHTML =
      `<p>Global liquidity (USD billions) = U.S. net liquidity (WALCL − WTREGEN − RRPONTSYD: Fed total assets minus the Treasury General Account minus overnight reverse repos) plus ECB total assets in USD (ECBASSETSW ÷ 1,000 × DEXUSEU) plus Bank of Japan total assets in USD (JPNASSETS × 0.1 ÷ DEXJPUS). BoJ is monthly; FRED FX is carried forward from ${long(fx)}. Latest: $${(doc.globalLiquidity.value / 1000).toFixed(2)}T on ${long(doc.globalLiquidity.date)}.</p>` +
      `<p>Shaded bands follow SOFR steps around FOMC decisions: ${bands.join("; ")}.</p>` +
      `<p>Sources: Yahoo Finance (^GSPC, QQQ, TLT, DX-Y.NYB, GC=F) through ${asof}; QQQ and TLT use dividend-adjusted closes. FRED: ${groupedSources()}.</p>`;
    document.getElementById("liq-corr-sub").textContent = `${startTxt} – ${asof}  ·  n = ${doc.corr.n} weeks`;
    document.getElementById("liq-corr-notes").innerHTML =
      `<p>Asset series and global liquidity: weekly percent change. SOFR and the 10-year yield: weekly change in percentage points.</p>` +
      `<p>Global liquidity is a USD sum of U.S. net liquidity plus ECB and BoJ balance sheets, so the dollar’s role in the proxy is partly mechanical.</p>` +
      `<p>Sources: Yahoo Finance and FRED. As of ${asof}.</p>`;
    const stale = document.getElementById("liq-stale");
    stale.textContent = doc.status === "stale" ? "Showing the last good data; the latest refresh did not complete." : "";
  }

  function render() {
    if (!doc || !panelVisible()) return;
    drawText();
    drawMain();
    drawCorr();
    drawRolling();
  }

  async function load() {
    if (loading) return;
    loading = true;
    try {
      const res = await fetch("data/macro/liquidity.json", { cache: "no-cache" });
      if (!res.ok) throw new Error(String(res.status));
      doc = await res.json();
    } catch (err) {
      const host = document.getElementById("liq-chart");
      if (host && !doc) host.innerHTML = `<div class="empty">Liquidity data is not available yet</div>`;
    }
    loading = false;
    render();
  }

  let timer = 0;
  window.addEventListener("resize", () => { if (!panelVisible()) return; clearTimeout(timer); timer = setTimeout(render, 60); });
  window.addEventListener("fm-tab-change", () => { if (!panelVisible()) return; if (doc) render(); else load(); });
  if (panelVisible()) load();
})();
