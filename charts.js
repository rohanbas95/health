"use strict";
/* ============================================================
   Tiny SVG chart helpers (no library) for the Trends tab.
   - Line charts: 2px lines, 8px markers with a surface ring, crosshair + tooltip on hover/touch.
   - Bar charts: stacked or single, 2px gaps between segments, rounded top, per-bar tooltip.
   - One y-axis per chart (different measures get their own chart).
   Palette: validated categorical slots for the dark surface (#182029), plus fixed status colours.
   ============================================================ */
const VIZ = {
  surface: "#182029",
  grid: "#26313b",
  axis: "#3d4a56",
  ink: "#e6edf3",
  ink2: "#9ba7b4",
  s1: "#338ced",   // blue
  s2: "#e76624",   // orange
  s3: "#00a888",   // aqua
  ref: "#7d8a97",  // reference line (e.g. calendar age)
  good: "#0aac23",
  warn: "#fbb315",
  crit: "#dc3c3d",
};

const SVGNS = "http://www.w3.org/2000/svg";
function svgEl(tag, attrs = {}, parent) {
  const el = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  if (parent) parent.appendChild(el);
  return el;
}
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

function niceTicks(min, max, count = 4) {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return { lo: 0, hi: 1, ticks: [0, 1] };
  if (min === max) { min -= 1; max += 1; }
  const step0 = (max - min) / count;
  const mag = Math.pow(10, Math.floor(Math.log10(step0)));
  const n = step0 / mag;
  const step = (n < 1.5 ? 1 : n < 3 ? 2 : n < 7 ? 5 : 10) * mag;
  const lo = Math.floor(min / step) * step;
  const hi = Math.ceil(max / step) * step;
  const ticks = [];
  for (let v = lo; v <= hi + step / 2; v += step) ticks.push(+v.toFixed(10));
  return { lo, hi, ticks };
}

const fmtNum = (v, dec = 0) => (v === null || v === undefined || !Number.isFinite(v) ? "—"
  : Math.abs(v) >= 1000 ? Number(v).toLocaleString(undefined, { maximumFractionDigits: dec }) : Number(v).toFixed(dec));
const fmtShortDate = (t) => t.toLocaleDateString(undefined, { day: "numeric", month: "short" });

/** Builds a chart card: title, headline value, change, legend slot and plot area. Returns the plot element. */
function chartCard(container, { title, value, unit, change, changeGood, note, legend }) {
  const card = document.createElement("section");
  card.className = "card chart-card";
  const changeHtml = change
    ? `<span class="chart-change ${changeGood === true ? "younger" : changeGood === false ? "older" : ""}">${esc(change)}</span>` : "";
  card.innerHTML = `
    <div class="chart-head">
      <h3>${esc(title)}</h3>
      <div class="chart-value">${value !== undefined ? `<strong>${esc(value)}</strong> <span>${esc(unit || "")}</span>` : ""} ${changeHtml}</div>
    </div>
    ${legend && legend.length ? `<div class="legend">${legend.map((l) =>
      `<span class="legend-item"><span class="swatch ${l.dashed ? "dashed" : ""}" style="--c:${l.color}"></span>${esc(l.name)}</span>`).join("")}</div>` : ""}
    <div class="plot"></div>
    ${note ? `<p class="chart-note">${esc(note)}</p>` : ""}`;
  container.appendChild(card);
  return card.querySelector(".plot");
}

function plotFrame(plot, height, marginRight) {
  plot.innerHTML = "";
  const W = Math.max(260, plot.clientWidth || 320);
  const H = height;
  const m = { l: 38, r: marginRight, t: 10, b: 24 };
  const svg = svgEl("svg", { width: W, height: H, viewBox: `0 0 ${W} ${H}`, role: "img" }, plot);
  const tip = document.createElement("div");
  tip.className = "chart-tip";
  tip.hidden = true;
  plot.appendChild(tip);
  return { svg, tip, W, H, m, pw: W - m.l - m.r, ph: H - m.t - m.b };
}

function drawYAxis(f, yt, y, dec) {
  const big = Math.max(...yt.ticks.map(Math.abs)) >= 10000;
  yt.ticks.forEach((v) => {
    svgEl("line", { x1: f.m.l, x2: f.W - f.m.r, y1: y(v), y2: y(v), stroke: VIZ.grid, "stroke-width": 1 }, f.svg);
    const t = svgEl("text", { x: f.m.l - 6, y: y(v) + 4, "text-anchor": "end", fill: VIZ.ink2, "font-size": 11 }, f.svg);
    // Large values (e.g. steps) as "12k" so they fit the left margin
    t.textContent = big ? (v === 0 ? "0" : fmtNum(v / 1000, v % 1000 ? 1 : 0) + "k") : fmtNum(v, dec);
  });
  svgEl("line", { x1: f.m.l, x2: f.W - f.m.r, y1: f.m.t + f.ph, y2: f.m.t + f.ph, stroke: VIZ.axis, "stroke-width": 1 }, f.svg);
}

function drawXLabels(f, times, x) {
  const n = times.length;
  const maxLabels = Math.max(2, Math.floor(f.pw / 70));
  const every = Math.max(1, Math.ceil(n / maxLabels));
  times.forEach((t, i) => {
    if (i % every !== 0 && i !== n - 1) return;
    if (i !== n - 1 && n - 1 - i < every * 0.6) return; // keep the last label clear of its neighbour
    const px = x(i, t);
    // Keep edge labels inside the chart instead of clipping them
    const anchor = px + 24 > f.W ? "end" : px - 24 < 0 ? "start" : "middle";
    const lbl = svgEl("text", { x: anchor === "end" ? Math.min(px + 6, f.W - 2) : px, y: f.H - 6, "text-anchor": anchor, fill: VIZ.ink2, "font-size": 11 }, f.svg);
    lbl.textContent = fmtShortDate(t);
  });
}

function placeTip(f, tip, px, html) {
  tip.innerHTML = html;
  tip.hidden = false;
  const tw = tip.offsetWidth;
  let left = px + 12;
  if (left + tw > f.W) left = px - tw - 12;
  tip.style.left = Math.max(0, left) + "px";
  tip.style.top = "4px";
}

/**
 * Line chart.
 * series: [{ name, color, points: [{ t: Date, y: number }], dashed, reference }]
 * Reference series (e.g. calendar age) are drawn dashed, without markers.
 */
function lineChart(plot, { series, dec = 0, unit = "", height = 190, tipDec }) {
  const live = series.filter((s) => s.points.length);
  if (!live.length) return;
  const multi = live.length > 1;
  const f = plotFrame(plot, height, multi ? 78 : 14);

  // x positions follow real dates so gaps between check-ins show as gaps in time
  const allT = [...new Set(live.flatMap((s) => s.points.map((p) => +p.t)))].sort((a, b) => a - b);
  const t0 = allT[0], t1 = allT[allT.length - 1];
  const xt = (t) => (t1 === t0 ? f.m.l + f.pw / 2 : f.m.l + ((t - t0) / (t1 - t0)) * f.pw);
  const ys = live.flatMap((s) => s.points.map((p) => p.y));
  const pad = (Math.max(...ys) - Math.min(...ys)) * 0.12 || 1;
  const yt = niceTicks(Math.min(...ys) - pad, Math.max(...ys) + pad, 4);
  const y = (v) => f.m.t + f.ph - ((v - yt.lo) / (yt.hi - yt.lo)) * f.ph;

  drawYAxis(f, yt, y, dec);
  drawXLabels(f, allT.map((t) => new Date(t)), (i, t) => xt(+t));

  const ends = [];
  live.forEach((s) => {
    const pts = [...s.points].sort((a, b) => a.t - b.t);
    const d = pts.map((p, i) => `${i ? "L" : "M"}${xt(+p.t).toFixed(1)},${y(p.y).toFixed(1)}`).join("");
    svgEl("path", {
      d, fill: "none", stroke: s.color, "stroke-width": 2, "stroke-linejoin": "round", "stroke-linecap": "round",
      ...(s.dashed ? { "stroke-dasharray": "5 4" } : {}),
    }, f.svg);
    if (!s.reference) {
      const showAll = pts.length <= 26;
      pts.forEach((p, i) => {
        if (!showAll && i !== pts.length - 1) return;
        svgEl("circle", { cx: xt(+p.t), cy: y(p.y), r: 4, fill: s.color, stroke: VIZ.surface, "stroke-width": 2 }, f.svg);
      });
    }
    const last = pts[pts.length - 1];
    ends.push({ s, x: xt(+last.t), y: y(last.y) });
  });

  // Direct labels at line ends (names in text ink; the line colour sits beside them)
  if (multi) {
    ends.sort((a, b) => a.y - b.y);
    for (let i = 1; i < ends.length; i++) if (ends[i].y - ends[i - 1].y < 14) ends[i].y = ends[i - 1].y + 14;
    ends.forEach((e) => {
      const t = svgEl("text", { x: f.W - f.m.r + 8, y: e.y + 4, fill: VIZ.ink2, "font-size": 11 }, f.svg);
      t.textContent = e.s.name;
    });
  }

  // Hover / touch: crosshair + tooltip for the nearest date
  const cross = svgEl("line", { y1: f.m.t, y2: f.m.t + f.ph, stroke: VIZ.ink2, "stroke-width": 1, visibility: "hidden" }, f.svg);
  const hi = live.map((s) => svgEl("circle", { r: 5, fill: s.color, stroke: VIZ.surface, "stroke-width": 2, visibility: "hidden" }, f.svg));
  const hit = svgEl("rect", { x: f.m.l - 10, y: 0, width: f.pw + 20, height: f.H, fill: "transparent" }, f.svg);
  const move = (ev) => {
    const r = f.svg.getBoundingClientRect();
    const px = ev.clientX - r.left;
    let best = allT[0];
    for (const t of allT) if (Math.abs(xt(t) - px) < Math.abs(xt(best) - px)) best = t;
    const cx = xt(best);
    cross.setAttribute("x1", cx); cross.setAttribute("x2", cx); cross.setAttribute("visibility", "visible");
    const rows = [];
    live.forEach((s, i) => {
      const p = s.points.find((q) => +q.t === best);
      if (p) {
        hi[i].setAttribute("cx", cx); hi[i].setAttribute("cy", y(p.y)); hi[i].setAttribute("visibility", s.reference ? "hidden" : "visible");
        rows.push(`<div><span class="swatch ${s.dashed ? "dashed" : ""}" style="--c:${s.color}"></span>${esc(s.name)} <strong>${fmtNum(p.y, tipDec ?? dec)}</strong> ${esc(unit)}</div>`);
      } else hi[i].setAttribute("visibility", "hidden");
    });
    placeTip(f, f.tip, cx, `<div class="tip-date">${esc(new Date(best).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short", year: "numeric" }))}</div>${rows.join("")}`);
  };
  const leave = () => { cross.setAttribute("visibility", "hidden"); hi.forEach((h) => h.setAttribute("visibility", "hidden")); f.tip.hidden = true; };
  hit.addEventListener("pointermove", move);
  hit.addEventListener("pointerdown", move);
  hit.addEventListener("pointerleave", leave);
}

/** SVG path for a bar segment; only the top segment gets rounded corners (data end), the base stays square. */
function barPath(x, yTop, w, h, rounded) {
  const r = rounded ? Math.min(4, w / 2, h) : 0;
  return `M${x},${yTop + h}V${yTop + r}${r ? `Q${x},${yTop} ${x + r},${yTop}` : ""}H${x + w - r}${r ? `Q${x + w},${yTop} ${x + w},${yTop + r}` : ""}V${yTop + h}Z`;
}

/**
 * Bar chart (stacked when there are several keys).
 * keys:   [{ name, color }]
 * points: [{ t: Date, values: [n per key], color?, label? }]   (color/label override for single-series status bars)
 */
function barChart(plot, { keys, points, dec = 0, unit = "", height = 190, yMax, tipLabel }) {
  if (!points.length) return;
  const f = plotFrame(plot, height, 14);
  const n = points.length;
  const band = f.pw / n;
  const bw = Math.max(4, Math.min(26, band * 0.62));
  const totals = points.map((p) => p.values.reduce((a, b) => a + (b || 0), 0));
  const yt = niceTicks(0, yMax ?? Math.max(...totals, 1), 4);
  const y = (v) => f.m.t + f.ph - ((v - yt.lo) / (yt.hi - yt.lo)) * f.ph;
  const cx = (i) => f.m.l + band * i + band / 2;

  drawYAxis(f, yt, y, dec);
  drawXLabels(f, points.map((p) => p.t), (i) => cx(i));

  const GAP = 2;
  points.forEach((p, i) => {
    let acc = 0;
    const segs = p.values.map((v, k) => ({ v: v || 0, k })).filter((s) => s.v > 0);
    segs.forEach((s, j) => {
      const yTop = y(acc + s.v);
      const yBot = y(acc) - (j > 0 ? GAP : 0); // 2px surface gap above the segment below
      const h = yBot - yTop;
      if (h > 0) svgEl("path", { d: barPath(cx(i) - bw / 2, yTop, bw, h, j === segs.length - 1), fill: p.color || keys[s.k].color }, f.svg);
      acc += s.v;
    });
  });

  // Per-bar hover targets (full band height, wider than the bar)
  points.forEach((p, i) => {
    const hit = svgEl("rect", { x: f.m.l + band * i, y: f.m.t, width: band, height: f.ph, fill: "transparent" }, f.svg);
    const show = () => {
      const rows = keys.length > 1
        ? keys.map((k, j) => `<div><span class="swatch" style="--c:${k.color}"></span>${esc(k.name)} <strong>${fmtNum(p.values[j] || 0, dec)}</strong> ${esc(unit)}</div>`).join("") +
          `<div class="tip-total">Total <strong>${fmtNum(totals[i], dec)}</strong> ${esc(unit)}</div>`
        : `<div><span class="swatch" style="--c:${p.color || keys[0].color}"></span>${esc(p.label || keys[0].name)} <strong>${fmtNum(p.values[0], dec)}</strong> ${esc(unit)}</div>`;
      placeTip(f, f.tip, cx(i), `<div class="tip-date">${esc(tipLabel ? tipLabel(p) : p.t.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" }))}</div>${rows}`);
      hit.setAttribute("fill", "rgba(255,255,255,0.04)");
    };
    hit.addEventListener("pointerenter", show);
    hit.addEventListener("pointerdown", show);
    hit.addEventListener("pointerleave", () => { f.tip.hidden = true; hit.setAttribute("fill", "transparent"); });
  });
}
