// Policy vs Bonds tab (v1.24): policy rates against 2Y and 10Y yields for five economies, the 10Y-minus-policy gap,
// and 52-week changes in DXY, gold and Brent. Reads data/macro/policy-bonds.json.
(() => {
  const NS = "http://www.w3.org/2000/svg";
  const MUTED = "#93a0b5";
  const GRID = "rgba(226,232,240,0.10)";
  const C = { policy: "#f5d142", y2: "#3ddc97", y10: "#4aa3ff", hike: "rgba(232,80,91,0.50)", cut: "rgba(61,220,151,0.50)" };
  const CC = { US: "#4aa3ff", CA: "#e8505b", GB: "#b07cff", EA: "#f5d142", JP: "#e6e8ec" };
  const SHORT = { US: "US", CA: "Canada", GB: "UK", EA: "Euro area", JP: "Japan" };
  const MC = { DXY: "#ff9f4a", Gold: "#f5d142", Brent: "#3ddc97" };
  const MN = { DXY: "U.S. dollar (DXY)", Gold: "Gold", Brent: "Brent" };
  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  let doc = null, loading = false;
  const visible = () => document.body.classList.contains("tab-policybonds");

  const el = (name, attrs, text) => {
    const n = document.createElementNS(NS, name);
    for (const [k, v] of Object.entries(attrs || {})) n.setAttribute(k, v);
    if (text != null) n.textContent = text;
    return n;
  };
  const day = (iso) => Math.round(Date.parse(`${iso}T00:00:00Z`) / 86400000);
  const pretty = (iso) => { const [y, m, d] = iso.split("-").map(Number); return `${d} ${MONTHS[m - 1]} ${y}`; };
  const long = (iso) => { const [y, m, d] = iso.split("-").map(Number); return `${MONTHS[m - 1]} ${d}, ${y}`; };
  const monYear = (iso) => { const [y, m] = iso.split("-").map(Number); return `${MONTHS[m - 1]} ${y}`; };
  const minus = (s) => s.replace("-", "−");
  const pp = (v, d = 2) => minus(v.toFixed(d));
  const spp = (v, d = 2) => minus(`${v > 0 ? "+" : ""}${v.toFixed(d)}`);
  const zoom = () => (window.fmZoom ? window.fmZoom() : 1);

  function ticksFor(lo, hi, count) {
    const rough = (hi - lo) / count, pow = 10 ** Math.floor(Math.log10(rough)), n = rough / pow;
    const step = (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * pow, out = [];
    for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) out.push(Math.round(v * 1e6) / 1e6);
    return out;
  }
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
  function nearest(xs, px) {
    let lo = 0, hi = xs.length - 1;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (xs[mid] < px) lo = mid + 1; else hi = mid; }
    return lo > 0 && Math.abs(xs[lo - 1] - px) < Math.abs(xs[lo] - px) ? lo - 1 : lo;
  }
  // value in effect on `date` from step points [[date, v]]; null before the first point
  function stepAt(steps, date) {
    let v = null;
    for (const [d, x] of steps) { if (d <= date) v = x; else break; }
    return v;
  }
  // policy is known until the end of its last month for monthly series, otherwise until the chart end
  const policyEnd = (c) => (c.monthlyPolicy ? new Date(Date.parse(`${c.policy.at(-1)[0]}T00:00:00Z`) + 30 * 86400000).toISOString().slice(0, 10) : doc.view.end);

  // generic multi-line chart on a date x axis. spec: {host, H, padR, lines:[{pts:[[iso,v]], color, step?, width?, endIso?, label}], zero, markers:[{date,kind}], yFmt, hover(iso, px)->text}
  function chart(spec) {
    const W = Math.floor(spec.host.clientWidth);
    if (W < 200) return;
    const padL = spec.padL ?? 44, padR = spec.padR, top = 8, axisH = 24, H = spec.H, plotH = H - top - axisH, plotW = W - padL - padR;
    const x0 = day(doc.view.start), x1 = day(doc.view.end);
    const xOf = (iso) => padL + ((day(iso) - x0) / (x1 - x0)) * plotW;
    const vals = spec.lines.flatMap((l) => l.pts.map((p) => p[1])).filter((v) => v != null);
    let lo = Math.min(...vals), hi = Math.max(...vals);
    if (spec.zero) { lo = Math.min(lo, 0); hi = Math.max(hi, 0); }
    const padV = (hi - lo) * 0.08;
    lo -= padV; hi += padV;
    const yOf = (v) => top + ((hi - v) / (hi - lo)) * plotH;
    const svg = el("svg", { viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: "img" });
    svg.style.display = "block";
    for (const t of ticksFor(lo, hi, spec.ticks || 4)) {
      svg.appendChild(el("line", { x1: padL, x2: padL + plotW, y1: yOf(t), y2: yOf(t), stroke: GRID }));
      svg.appendChild(el("text", { x: padL - 6, y: yOf(t) + 4, fill: MUTED, "font-size": 11.5, "text-anchor": "end" }, spec.yFmt ? spec.yFmt(t) : minus(String(t))));
    }
    if (spec.zero) svg.appendChild(el("line", { x1: padL, x2: padL + plotW, y1: yOf(0), y2: yOf(0), stroke: "rgba(226,232,240,0.38)" }));
    for (const m of spec.markers || []) {
      if (m.date < doc.view.start || m.date > doc.view.end) continue;
      svg.appendChild(el("line", { x1: xOf(m.date), x2: xOf(m.date), y1: top, y2: top + plotH, stroke: C[m.kind], "stroke-width": 1 }));
    }
    for (let y = Number(doc.view.start.slice(0, 4)); y <= Number(doc.view.end.slice(0, 4)); y++) {
      const iso = `${y}-01-01`;
      if (iso < doc.view.start) continue;
      svg.appendChild(el("line", { x1: xOf(iso), x2: xOf(iso), y1: top + plotH, y2: top + plotH + 4, stroke: MUTED }));
      svg.appendChild(el("text", { x: xOf(iso), y: top + plotH + 17, fill: MUTED, "font-size": 11.5, "text-anchor": "middle" }, String(y)));
    }
    const ends = [];
    for (const l of spec.lines) {
      if (!l.pts.length) continue;
      let d;
      if (l.step) {
        const endX = xOf(l.endIso || doc.view.end);
        d = l.pts.map(([iso, v], i) => `${i ? `L${xOf(iso).toFixed(1)},${yOf(l.pts[i - 1][1]).toFixed(1)}L` : "M"}${xOf(iso).toFixed(1)},${yOf(v).toFixed(1)}`).join("") + `L${endX.toFixed(1)},${yOf(l.pts.at(-1)[1]).toFixed(1)}`;
      } else {
        d = "M" + l.pts.map(([iso, v]) => `${xOf(iso).toFixed(1)},${yOf(v).toFixed(1)}`).join("L");
      }
      svg.appendChild(el("path", { d, fill: "none", stroke: l.color, "stroke-width": l.width || 1.8, "stroke-linejoin": "round" }));
      const last = l.pts.at(-1);
      ends.push({ l, x: l.step ? xOf(l.endIso || doc.view.end) : xOf(last[0]), y: yOf(last[1]), v: last[1] });
    }
    spread(ends, 14, top + 8, top + plotH - 4);
    for (const e of ends) {
      svg.appendChild(el("circle", { cx: e.x, cy: e.y, r: 3.6, fill: e.l.color }));
      const xr = padL + plotW;
      if (Math.abs(e.ly - e.y) > 3 || e.x < xr - 2) svg.appendChild(el("line", { x1: e.x, y1: e.y, x2: xr + 8, y2: e.ly, stroke: e.l.color, "stroke-width": 0.7 }));
      svg.appendChild(el("text", { x: xr + 10, y: e.ly + 4, fill: e.l.color, "font-size": 11.5, "font-weight": 600 }, `${e.l.label}  ${spec.endFmt(e.v)}`));
    }
    const cross = el("line", { y1: top, y2: top + plotH, stroke: "rgba(230,232,236,0.55)", "stroke-dasharray": "3 3", visibility: "hidden" });
    svg.appendChild(cross);
    const overlay = el("rect", { x: padL, y: top, width: plotW, height: plotH, fill: "transparent" });
    overlay.addEventListener("mousemove", (event) => {
      const rect = svg.getBoundingClientRect();
      const px = ((event.clientX - rect.left) / rect.width) * W;
      const iso = spec.snap(px, xOf);
      if (!iso) return;
      cross.setAttribute("x1", xOf(iso)); cross.setAttribute("x2", xOf(iso)); cross.setAttribute("visibility", "visible");
      showTip(event, spec.hover(iso));
    });
    overlay.addEventListener("mouseleave", () => { cross.setAttribute("visibility", "hidden"); hideTip(); });
    svg.appendChild(overlay);
    spec.host.innerHTML = "";
    spec.host.appendChild(svg);
  }

  const markersOf = (c) => c.decisions.map((d) => ({ date: d.date, kind: d.to > d.from ? "hike" : "cut" }));

  function drawCountries() {
    const grid = document.getElementById("pb-grid");
    grid.innerHTML = doc.countries.map((c) => `<div class="pb-cell"><h3>${c.name}${c.status === "stale" ? " (last good data)" : ""}</h3><div class="pb-mini" id="pb-c-${c.code}"></div></div>`).join("");
    for (const c of doc.countries) {
      const host = document.getElementById(`pb-c-${c.code}`);
      const narrow = host.clientWidth < 420;
      const dates10 = c.y10.map((p) => p[0]);
      chart({
        host, H: 190, padR: narrow ? 92 : 108, ticks: 4, yFmt: (t) => minus(`${t}%`),
        endFmt: (v) => `${pp(v)}%`,
        markers: markersOf(c),
        lines: [
          { pts: c.y2, color: C.y2, label: "2Y" },
          { pts: c.y10, color: C.y10, label: "10Y" },
          { pts: c.policy, color: C.policy, step: true, width: 2.2, endIso: policyEnd(c), label: "Policy" },
        ],
        snap: (px, xOf) => {
          const xs = dates10.map(xOf);
          return dates10[nearest(xs, px)];
        },
        hover: (iso) => {
          const pol = stepAt(c.policy, iso), y2 = c.y2.find((p) => p[0] === iso)?.[1], y10 = c.y10.find((p) => p[0] === iso)?.[1];
          const polOk = pol != null && iso <= policyEnd(c);
          return `${c.name}\n${pretty(iso)}\n${c.policyName}: ${polOk ? pp(pol) + "%" : "—"}\n2Y yield: ${y2 != null ? pp(y2) + "%" : "—"}\n10Y yield: ${y10 != null ? pp(y10) + "%" : "—"}\n10Y − policy: ${polOk && y10 != null ? spp(y10 - pol) + " pp" : "—"}`;
        },
      });
    }
  }

  function drawGap() {
    const host = document.getElementById("pb-gap");
    const lines = doc.countries.map((c) => {
      const end = policyEnd(c);
      const pts = c.y10.filter(([d]) => d <= end).map(([d, v]) => { const p = stepAt(c.policy, d); return p == null ? null : [d, Math.round((v - p) * 1000) / 1000]; }).filter(Boolean);
      return { c, pts, color: CC[c.code], label: SHORT[c.code] };
    });
    const all = [...new Set(lines.flatMap((l) => l.pts.map((p) => p[0])))].sort();
    chart({
      host, H: 300, padR: 128, ticks: 6, zero: true, yFmt: (t) => minus(`${t}`), endFmt: (v) => spp(v),
      lines,
      snap: (px, xOf) => all[nearest(all.map(xOf), px)],
      hover: (iso) => `10Y yield minus policy rate (pp)\n${pretty(iso)}\n` + lines.map((l) => { const p = [...l.pts].reverse().find((q) => q[0] <= iso); return `${l.label}: ${p && day(iso) - day(p[0]) < 8 ? spp(p[1]) : "—"}`; }).join("\n"),
    });
  }

  function drawMacro() {
    const host = document.getElementById("pb-macro");
    const m = doc.macro;
    const lines = ["DXY", "Gold", "Brent"].map((k) => ({ color: MC[k], label: MN[k], pts: m.weeks.map((w, i) => (m.yoy[k][i] == null ? null : [w, m.yoy[k][i]])).filter(Boolean) }));
    chart({
      host, H: 300, padR: 150, ticks: 6, zero: true, yFmt: (t) => minus(`${t}%`), endFmt: (v) => minus(`${v > 0 ? "+" : ""}${v.toFixed(1)}%`),
      lines,
      snap: (px, xOf) => m.weeks[nearest(m.weeks.map(xOf), px)],
      hover: (iso) => `Week ending ${pretty(iso)}\n52-week change\n` + ["DXY", "Gold", "Brent"].map((k) => { const v = m.yoy[k][m.weeks.indexOf(iso)]; return `${MN[k]}: ${v == null ? "—" : minus(`${v > 0 ? "+" : ""}${v.toFixed(1)}%`)}`; }).join("\n"),
    });
  }

  function drawText() {
    const asof = long(doc.asOf), startTxt = monYear(doc.view.start);
    document.getElementById("pb-sub").textContent = `Policy rate (yellow step) against 2-year and 10-year government yields, ${startTxt} – ${asof}. Vertical lines mark rate changes: red = hike, green = cut.`;
    document.getElementById("pb-gap-sub").textContent = "10-year yield minus the policy rate in effect, percentage points. Above zero the curve pays more than the policy rate.";
    document.getElementById("pb-macro-sub").textContent = "Weekly 52-week % change, as on the Liquidity Cycle tab.";
    const rows = doc.countries.map((c) => {
      const l = c.latest;
      return `<tr><td>${c.name}</td><td>${pp(l.policy)}%${l.policyDate !== l.date ? ` (${monYear(l.policyDate)})` : ""}</td><td>${pp(l.y2)}%</td><td>${pp(l.y10)}%</td><td>${spp(l.gap)} pp</td><td>${pretty(l.date)}</td></tr>`;
    }).join("");
    document.getElementById("pb-latest").innerHTML = `<table class="pb-table"><thead><tr><th>Latest</th><th>Policy rate</th><th>2Y</th><th>10Y</th><th>10Y − policy</th><th>As of</th></tr></thead><tbody>${rows}</tbody></table>`;
    document.getElementById("pb-notes").innerHTML =
      doc.countries.map((c) => `<p><b>${c.name}</b>: ${c.sources.policy}; ${c.sources.y2}; ${c.sources.y10}.${c.flags.length ? " " + c.flags.join(" ") : ""}</p>`).join("") +
      `<p><b>DXY, gold, Brent</b>: ${doc.macro.sources.DXY}; ${doc.macro.sources.Gold}; ${doc.macro.sources.Brent} (as of ${pretty(doc.macro.latest.Brent.date)}). ${doc.macro.flags.join(" ")}</p>` +
      `<p>Policy rates and yields only; no rate futures or market-implied odds. Rate-change dates are read from changes in each policy-rate series.</p>`;
    const stale = doc.countries.filter((c) => c.status === "stale").map((c) => c.name);
    document.getElementById("pb-stale").textContent = doc.macro.status === "stale" || stale.length ? `Showing last good data for: ${[...stale, ...(doc.macro.status === "stale" ? ["DXY, gold, Brent"] : [])].join(", ")}.` : "";
  }

  function render() {
    if (!doc || !visible()) return;
    drawText(); drawCountries(); drawGap(); drawMacro();
  }
  async function load() {
    if (loading) return;
    loading = true;
    try {
      const res = await fetch("data/macro/policy-bonds.json", { cache: "no-cache" });
      if (!res.ok) throw new Error(String(res.status));
      doc = await res.json();
    } catch (_) {
      const g = document.getElementById("pb-grid");
      if (g && !doc) g.innerHTML = `<div class="empty">Policy and bond data is not available yet</div>`;
    }
    loading = false;
    render();
  }
  let timer = 0;
  window.addEventListener("resize", () => { if (!visible()) return; clearTimeout(timer); timer = setTimeout(render, 60); });
  window.addEventListener("fm-tab-change", () => { if (!visible()) return; if (doc) render(); else load(); });
  if (visible()) load();
})();
