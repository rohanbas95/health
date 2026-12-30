"use strict";
/* ============================================================
   Tracker: tabs, History tables, Trends charts and the summary rings.
   ============================================================ */

/* ---------- Tabs ---------- */
const TABS = ["today", "results", "trends", "history", "profile"];
let currentTab = "today";

function showTab(name, push = true) {
  if (!TABS.includes(name)) name = "today";
  currentTab = name;
  TABS.forEach((t) => {
    $("tab-" + t).hidden = t !== name;
    const b = document.querySelector(`.tabs [data-tab="${t}"]`);
    b.classList.toggle("on", t === name);
    b.setAttribute("aria-selected", t === name);
  });
  if (push) window.history.replaceState(null, "", "#" + name);
  if (name === "trends") renderTrends();
  if (name === "history") renderHistoryTables();
}
document.querySelectorAll(".tabs [data-tab]").forEach((b) => b.addEventListener("click", () => showTab(b.dataset.tab)));
window.addEventListener("hashchange", () => showTab(location.hash.slice(1), false));

/* ---------- History tables ---------- */
function liveEntries(map) {
  return Object.entries(map || {}).filter(([, e]) => e && !e.deleted).sort((a, b) => (a[0] < b[0] ? 1 : -1));
}
const fmtDay = (k) => new Date(k + "T00:00:00").toLocaleDateString(undefined,
  { weekday: "short", day: "numeric", month: "short", ...(k.slice(0, 4) === dayKey().slice(0, 4) ? {} : { year: "numeric" }) });

function renderHistoryTables() {
  const m = loadMeta();
  const v = (x, suffix = "") => (x === null || x === undefined || x === "" ? "—" : `${x}${suffix}`);

  // Daily log: one row per day, morning + evening side by side
  const keys = [...new Set([...liveEntries(m.daily), ...liveEntries(m.evening)].map(([k]) => k))].sort().reverse();
  $("dailyEmpty").hidden = keys.length > 0;
  $("dailyTable").querySelector("tbody").innerHTML = keys.slice(0, 180).map((k) => {
    const mo = m.daily[k] && !m.daily[k].deleted ? m.daily[k] : null;
    const ev = m.evening[k] && !m.evening[k].deleted ? m.evening[k] : {};
    const z = mo ? readyZone(mo.score) : null;
    const cardio = ev.zLow !== undefined || ev.zHigh !== undefined ? `${v(ev.zLow)} / ${v(ev.zHigh)} min` : "—";
    return `<tr>
      <td class="nowrap">${esc(fmtDay(k))}</td>
      <td class="num">${mo ? `<span class="status-dot" style="background:${z.color}"></span>${mo.score} <small class="muted">${z.name}</small>` : "—"}</td>
      <td class="num">${v(mo && mo.rhr)}</td><td class="num">${v(mo && mo.hrv)}</td><td class="num">${v(mo && mo.sleep, " h")}</td>
      <td class="num">${cardio}</td><td class="num">${v(ev.strength, " min")}</td>
      <td class="num">${Number.isFinite(ev.steps) ? fmtNum(ev.steps) : "—"}</td><td class="num">${v(ev.weight, " kg")}</td>
      <td class="row-actions"><button type="button" class="link" data-openday="${k}">Open</button>
        <button type="button" class="link danger" data-delday="${k}" title="Delete this day">✕</button></td></tr>`;
  }).join("");

  // Weekly check-ins saved by the earlier version of the app
  const weeks = liveEntries(m.history);
  $("legacyCard").hidden = !weeks.length;
  $("historyTable").querySelector("tbody").innerHTML = weeks.map(([k, e]) => `<tr>
      <td>${esc(fmtWeek(k))}</td>
      <td class="num">${v(e.vo2)}</td><td class="num">${v(e.fitnessAge)}</td><td class="num">${v(e.bodyAge)}</td>
      <td class="num">${v(e.rhr)}</td><td class="num">${v(e.hrv)}</td><td class="num">${v(e.weight, " kg")}</td>
      <td class="row-actions"><button type="button" class="link danger" data-delweek="${k}" title="Delete this week">✕</button></td></tr>`).join("");
}

$("tab-history").addEventListener("click", (ev) => {
  const ds = ev.target.dataset || {};
  if (ds.delweek || ds.delday) {
    const label = ds.delweek ? fmtWeek(ds.delweek) : `${fmtDay(ds.delday)} (morning and evening)`;
    if (!confirm(`Delete ${label}? This also removes it from your other signed-in devices.`)) return;
    const m = loadMeta();
    const gone = { deleted: true, updatedAt: Date.now() };
    if (ds.delweek) m.history[ds.delweek] = gone;
    else {
      if (m.daily[ds.delday]) m.daily[ds.delday] = gone;
      if (m.evening[ds.delday]) m.evening[ds.delday] = { ...gone };
    }
    saveMeta(m);
    if (ds.delday && $("dDate").value === ds.delday) showDailyFor(ds.delday);
    refreshViews();
    notifyChange();
  } else if (ds.openday) {
    goToDay(ds.openday);
    showTab("today");
    window.scrollTo({ top: 0 });
  }
});

/* ---------- Trends ---------- */
let trendRange = 12; // weeks; 0 = all
document.querySelectorAll("#rangeSeg [data-range]").forEach((b) => b.addEventListener("click", () => {
  trendRange = Number(b.dataset.range);
  document.querySelectorAll("#rangeSeg [data-range]").forEach((x) => x.classList.toggle("on", x === b));
  renderTrends();
}));

function changeInfo(first, last, { dec = 0, unit = "", lowerIsBetter = false, neutral = false, since }) {
  if (!first || !last || first === last || !Number.isFinite(first.y) || !Number.isFinite(last.y)) return {};
  const d = last.y - first.y;
  if (Math.abs(d) < Math.pow(10, -dec) / 2) return { change: `no change since ${fmtShortDate(since)}` };
  const txt = `${d > 0 ? "+" : "−"}${Math.abs(d).toFixed(dec)}${unit ? " " + unit : ""} since ${fmtShortDate(since)}`;
  return { change: txt, changeGood: neutral ? undefined : lowerIsBetter ? d < 0 : d > 0 };
}

function seriesFrom(rows, key, toT) {
  return rows.filter(([, e]) => Number.isFinite(e[key])).map(([k, e]) => ({ t: toT(k), y: e[key] }));
}

function addLineCard(container, { title, key, rows, toT, unit, dec = 0, lowerIsBetter, neutral, color = VIZ.s1, note }) {
  const pts = seriesFrom(rows, key, toT);
  if (!pts.length) return;
  const last = pts[pts.length - 1];
  const plot = chartCard(container, {
    title, value: fmtNum(last.y, dec), unit,
    ...changeInfo(pts[0], last, { dec, unit, lowerIsBetter, neutral, since: pts[0].t }),
    note: pts.length < 2 ? "Add more check-ins to see a trend." : note,
  });
  lineChart(plot, { series: [{ name: title, color, points: pts }], dec, unit });
}

function seriesFrom(rows, key, toT) {
  return rows.filter(([, e]) => Number.isFinite(e[key])).map(([k, e]) => ({ t: toT(k), y: e[key] }));
}

function addLineCard(container, { title, key, rows, toT, unit, dec = 0, lowerIsBetter, neutral, color = VIZ.s1, note }) {
  const pts = seriesFrom(rows, key, toT);
  if (!pts.length) return;
  const last = pts[pts.length - 1];
  const plot = chartCard(container, {
    title, value: fmtNum(last.y, dec), unit,
    ...changeInfo(pts[0], last, { dec, unit, lowerIsBetter, neutral, since: pts[0].t }),
    note: pts.length < 2 ? "Log more days to see a trend." : note,
  });
  lineChart(plot, { series: [{ name: title, color, points: pts }], dec, unit });
}

/** Results for every day with a morning check-in (cached until the data or settings change). */
let resultCache = { sig: "", rows: [] };
function dailyResults(m) {
  const sig = JSON.stringify([m.daily, m.evening, localStorage.getItem(STORE_KEY)]);
  if (sig === resultCache.sig) return resultCache.rows;
  const rows = [];
  liveEntries(m.daily).reverse().forEach(([k]) => {
    const r = resultsAt(k, m);
    if (r) rows.push([k, { vo2: round1(r.v.vo2), fitnessAge: Math.round(r.fa.total), bodyAge: round1(r.ba.total), age: round1(r.d.age) }]);
  });
  resultCache = { sig, rows };
  return rows;
}

function renderTrends() {
  if (currentTab !== "trends") return;
  const m = loadMeta();
  const now = new Date();
  const cutDay = trendRange ? dayKey(new Date(now.getTime() - 7 * trendRange * 864e5)) : "";
  const dT = (k) => new Date(k + "T00:00:00");
  const inRange = (rows) => rows.filter(([k]) => k > cutDay);

  // Age results: computed per day, plus weekly check-ins from the earlier version
  const legacy = liveEntries(m.history).reverse().map(([k, e]) => [dayKey(weekMonday(k)), e]);
  const computed = dailyResults(m);
  const computedDays = new Set(computed.map(([k]) => k));
  const results = inRange([...legacy.filter(([k]) => !computedDays.has(k)), ...computed]).sort((a, b) => (a[0] < b[0] ? -1 : 1));
  const days = inRange(liveEntries(m.daily).reverse());
  const evenings = inRange(liveEntries(m.evening).reverse());

  const wc = $("weeklyCharts"), dc = $("dailyCharts");
  wc.innerHTML = ""; dc.innerHTML = "";
  $("trendsEmpty").hidden = results.length + days.length + evenings.length > 0;
  $("weeklyTitle").hidden = !results.length && !evenings.length;
  $("dailyTitle").hidden = !days.length && !evenings.length;

  if (results.length) {
    // 1. Ages (same unit: years) with calendar age as a dashed reference
    const fa = seriesFrom(results, "fitnessAge", dT), ba = seriesFrom(results, "bodyAge", dT), ag = seriesFrom(results, "age", dT);
    const lastBa = ba[ba.length - 1], lastFa = fa[fa.length - 1];
    const plot = chartCard(wc, {
      title: "Fitness Age & Body Age",
      value: `${lastFa ? lastFa.y : "—"} / ${lastBa ? fmtNum(lastBa.y, 1) : "—"}`, unit: "fitness / body",
      ...changeInfo(ba[0], lastBa, { dec: 1, unit: "y body age", lowerIsBetter: true, since: ba[0] && ba[0].t }),
      legend: [
        { name: "Fitness Age", color: VIZ.s1 },
        { name: "Body Age", color: VIZ.s2 },
        { name: "Your age", color: VIZ.ref, dashed: true },
      ],
      note: fa.length < 2 ? "Log more days to see a trend." : "Below the dashed line = younger than your calendar age. Each point uses your Results setting (4-week average or latest day).",
    });
    lineChart(plot, {
      series: [
        { name: "Your age", color: VIZ.ref, points: ag, dashed: true, reference: true },
        { name: "Fitness Age", color: VIZ.s1, points: fa },
        { name: "Body Age", color: VIZ.s2, points: ba },
      ], dec: 0, tipDec: 1, unit: "y",
    });
    addLineCard(wc, { title: "VO₂max", key: "vo2", rows: results, toT: dT, unit: "ml/kg/min", dec: 1 });
  }

  // Weekly training minutes (summed from evening check-ins): stacked bars
  const weekly = {};
  evenings.forEach(([k, e]) => {
    if (![e.zLow, e.zHigh, e.strength].some(Number.isFinite)) return;
    const wk = weekKey(dT(k));
    const w = (weekly[wk] = weekly[wk] || [0, 0, 0]);
    w[0] += e.zLow || 0; w[1] += e.zHigh || 0; w[2] += e.strength || 0;
  });
  const wks = Object.keys(weekly).sort();
  if (wks.length) {
    const keys = [{ name: "Easy cardio", color: VIZ.s1 }, { name: "Hard cardio", color: VIZ.s2 }, { name: "Strength", color: VIZ.s3 }];
    const pts = wks.map((k) => ({ t: weekMonday(k), key: k, values: weekly[k] }));
    const last = pts[pts.length - 1];
    const plot = chartCard(wc, {
      title: "Weekly training", value: fmtNum(last.values.reduce((a, b) => a + b, 0)),
      unit: last.key === weekKey() ? "min this week" : "min, latest week", legend: keys,
    });
    barChart(plot, { keys, points: pts, unit: "min", tipLabel: (p) => fmtWeek(p.key) });
  }

  if (days.length) {
    const pts = days.map(([k, e]) => {
      const z = readyZone(e.score);
      return { t: dT(k), values: [e.score], color: z.color, label: `${z.name} · ${z.label}` };
    });
    const last = days[days.length - 1][1];
    const lz = readyZone(last.score);
    const avg7 = days.slice(-7).map(([, e]) => e.score);
    const plot = chartCard(dc, {
      title: "Readiness", value: String(last.score), unit: `${lz.name.toLowerCase()} · 7-day avg ${Math.round(avg7.reduce((a, b) => a + b, 0) / avg7.length)}`,
      legend: READY_ZONES.slice().reverse().map((z) => ({ name: `${z.name} ${z.min}${z.min === 67 ? "–99" : z.min === 34 ? "–66" : "–33"}`, color: z.color })),
    });
    barChart(plot, { keys: [{ name: "Readiness", color: VIZ.s1 }], points: pts, yMax: 100 });

    addLineCard(dc, { title: "Morning HRV", key: "hrv", rows: days, toT: dT, unit: "ms" });
    addLineCard(dc, { title: "Morning resting HR", key: "rhr", rows: days, toT: dT, unit: "bpm", lowerIsBetter: true });
    const sl = days.filter(([, e]) => Number.isFinite(e.sleep));
    if (sl.length) {
      const p2 = chartCard(dc, { title: "Sleep", value: fmtNum(sl[sl.length - 1][1].sleep, 1), unit: "h, latest night" });
      barChart(p2, { keys: [{ name: "Sleep", color: VIZ.s1 }], points: sl.map(([k, e]) => ({ t: dT(k), values: [e.sleep] })), dec: 1, unit: "h" });
    }
  }
  const st = evenings.filter(([, e]) => Number.isFinite(e.steps));
  if (st.length) {
    const p3 = chartCard(dc, { title: "Steps", value: fmtNum(st[st.length - 1][1].steps), unit: "steps, latest day" });
    barChart(p3, { keys: [{ name: "Steps", color: VIZ.s1 }], points: st.map(([k, e]) => ({ t: dT(k), values: [e.steps] })), unit: "steps" });
  }
  addLineCard(dc, { title: "Weight", key: "weight", rows: evenings, toT: dT, unit: "kg", dec: 1, neutral: true });
}

let resizeTimer = null;
window.addEventListener("resize", () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(renderTrends, 150);
});

/* ---------- Summary rings at the top (current results + latest readiness) ---------- */
function relDay(key) {
  const diff = Math.round((new Date(dayKey() + "T00:00:00") - new Date(key + "T00:00:00")) / 864e5);
  return diff === 0 ? "today" : diff === 1 ? "yesterday" : fmtShortDate(new Date(key + "T00:00:00"));
}
function deltaHtml(now, before, dec, lowerIsBetter) {
  if (!Number.isFinite(now) || !Number.isFinite(before)) return "";
  const d = now - before;
  if (Math.abs(d) < Math.pow(10, -dec) / 2) return `<span class="muted" title="same as 7 days ago">=7d</span>`;
  const good = lowerIsBetter ? d < 0 : d > 0;
  return `<span class="${good ? "younger" : "older"}" title="change over the last 7 days">${d > 0 ? "▲" : "▼"}${Math.abs(d).toFixed(dec)}</span>`;
}

function ringHtml({ id, label, value, fill, color, line1, line2, tab, empty }) {
  return `<button type="button" class="sum-item${empty ? " empty" : ""}" data-goto="${tab}" aria-label="${esc(label)}: ${esc(empty ? "no data yet" : value)}">
    <span class="sum-ring" style="--p:${empty ? 0 : clamp(fill, 3, 100)};--c:${color}">
      <span class="sum-value">${esc(empty ? "—" : value)}</span>
    </span>
    <span class="sum-label">${esc(label)}</span>
    <span class="sum-line">${line1 || ""}</span>
    <span class="sum-line muted">${line2 || ""}</span>
  </button>`;
}

function renderSummary() {
  const m = loadMeta();
  const days = liveEntries(m.daily);
  const [dKey, d] = days[0] || [];
  const rings = [];

  if (d) {
    const z = readyZone(d.score);
    rings.push({ label: "Readiness", value: String(d.score), fill: d.score, color: z.color, tab: "today",
      line1: `<span class="status-dot" style="background:${z.color}"></span>${z.name}`, line2: relDay(dKey) });
  } else {
    rings.push({ label: "Readiness", empty: true, color: VIZ.ref, tab: "today", line2: "Do a morning check-in" });
  }

  const r = lastResult;
  if (r) {
    const prev = resultsAt(dayKey(new Date(Date.now() - 7 * 864e5)), m);
    const sex = r.d.sex === "female" ? "female" : "male";
    const ratio = r.v.vo2 / vo2Norm(r.d.age, sex);
    const cat = VO2_CATEGORIES.find((c) => ratio < c.maxRatio) || VO2_CATEGORIES[VO2_CATEGORIES.length - 1];
    const basisTxt = r.d.basis === "day" ? "latest day" : "4-week avg";
    rings.push({ label: "VO₂max", value: fmtNum(r.v.vo2, 1), fill: ((ratio - 0.6) / 0.8) * 100, color: cat.color, tab: "results",
      line1: `${cat.name} ${prev ? deltaHtml(round1(r.v.vo2), round1(prev.v.vo2), 1, false) : ""}`, line2: basisTxt });
    const ageRing = (label, val, dec, prevVal) => {
      const diff = val - r.d.age;
      const color = diff <= -1 ? VIZ.good : diff >= 1 ? VIZ.crit : VIZ.warn;
      const txt = Math.abs(diff) < 0.5 ? "= your age" : `${Math.abs(diff).toFixed(dec ? 1 : 0)} y ${diff < 0 ? "younger" : "older"}`;
      return { label, value: fmtNum(val, dec), fill: 50 - diff * 5, color, tab: "results",
        line1: `${txt} ${deltaHtml(val, prevVal, dec, true)}`, line2: basisTxt };
    };
    rings.push(ageRing("Fitness Age", Math.round(r.fa.total), 0, prev ? Math.round(prev.fa.total) : null));
    rings.push(ageRing("Body Age", round1(r.ba.total), 1, prev ? round1(prev.ba.total) : null));
  } else {
    const hint = $("dob").value && num("height") && num("weight") ? "Do a morning check-in" : "Fill in your profile";
    const tab = hint === "Fill in your profile" ? "profile" : "today";
    ["VO₂max", "Fitness Age", "Body Age"].forEach((label) => rings.push({ label, empty: true, color: VIZ.ref, tab, line2: hint }));
  }
  $("summary").innerHTML = rings.map(ringHtml).join("");
}
$("summary").addEventListener("click", (ev) => {
  const b = ev.target.closest("[data-goto]");
  if (b) showTab(b.dataset.goto);
});

/** Called by app.js / sync.js / readiness.js after data changes. */
function refreshTracker() {
  calculate(false);
  renderSummary();
  if (currentTab === "trends") renderTrends();
  if (currentTab === "history") renderHistoryTables();
}

showTab(location.hash.slice(1) || "today", false);
// A tab name in the URL (#results) also matches an element id; don't let the browser jump down to it
window.addEventListener("load", () => { if (TABS.includes(location.hash.slice(1))) window.scrollTo(0, 0); });
refreshTracker();
