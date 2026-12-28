"use strict";
/* ============================================================
   Tracker: tabs, week picker, History tables and Trends charts.
   ============================================================ */

/* ---------- Tabs ---------- */
const TABS = ["checkin", "readiness", "trends", "history"];
let currentTab = "checkin";

function showTab(name, push = true) {
  if (!TABS.includes(name)) name = "checkin";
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

/* ---------- Week picker for the weekly check-in ---------- */
function fillWeekPicker() {
  const sel = $("checkinWeek");
  const keep = sel.value;
  const opts = [];
  const d = new Date();
  for (let i = 0; i < 12; i++) {
    const k = weekKey(d);
    const tag = i === 0 ? "This week" : i === 1 ? "Last week" : `${i} weeks ago`;
    const has = loadMeta().history[k];
    opts.push(`<option value="${k}">${tag} (${fmtWeek(k).replace("Week of ", "")})${has && !has.deleted ? " ✓ saved" : ""}</option>`);
    d.setDate(d.getDate() - 7);
  }
  sel.innerHTML = opts.join("");
  if (keep && [...sel.options].some((o) => o.value === keep)) sel.value = keep;
}

function updateDailyFill() {
  const a = weekDailyAverages($("checkinWeek").value || weekKey());
  const box = $("dailyFill");
  if (!a.n || (a.rhr === null && a.hrv === null && a.sleep === null)) { box.hidden = true; return; }
  const parts = [];
  if (a.rhr !== null) parts.push(`resting HR ${a.rhr} bpm`);
  if (a.hrv !== null) parts.push(`HRV ${a.hrv} ms`);
  if (a.sleep !== null) parts.push(`sleep ${a.sleep} h`);
  $("dailyFillText").textContent = `From your ${a.n} daily check-in${a.n === 1 ? "" : "s"} this week, your averages are ${parts.join(", ")}.`;
  box.hidden = false;
}
$("checkinWeek").addEventListener("change", updateDailyFill);
$("dailyFillBtn").addEventListener("click", () => {
  const a = weekDailyAverages($("checkinWeek").value || weekKey());
  if (a.rhr !== null) $("rhr").value = a.rhr;
  if (a.hrv !== null) $("hrv").value = a.hrv;
  if (a.sleep !== null) $("sleep").value = a.sleep;
  save();
  $("dailyFillText").textContent = "Filled in. Press Calculate to save this week.";
});

/* ---------- History tables ---------- */
function liveEntries(map) {
  return Object.entries(map).filter(([, e]) => e && !e.deleted).sort((a, b) => (a[0] < b[0] ? 1 : -1));
}

function renderHistoryTables() {
  const m = loadMeta();
  const weeks = liveEntries(m.history);
  $("historyEmpty").hidden = weeks.length > 0;
  const arrow = (now, before, lowerIsBetter) => {
    if (!Number.isFinite(now) || !Number.isFinite(before) || now === before) return "";
    const better = lowerIsBetter ? now < before : now > before;
    return ` <span class="${better ? "younger" : "older"}" title="${better ? "better" : "worse"} than the week before">${now > before ? "▲" : "▼"}</span>`;
  };
  const v = (x, suffix = "") => (x === null || x === undefined || x === "" ? "—" : `${x}${suffix}`);
  $("historyTable").querySelector("tbody").innerHTML = weeks.map(([k, e], i) => {
    const p = weeks[i + 1] ? weeks[i + 1][1] : {};
    return `<tr>
      <td>${esc(fmtWeek(k))}</td>
      <td class="num">${v(e.vo2)}${arrow(e.vo2, p.vo2, false)}</td>
      <td class="num">${v(e.fitnessAge)}${arrow(e.fitnessAge, p.fitnessAge, true)}</td>
      <td class="num">${v(e.bodyAge)}${arrow(e.bodyAge, p.bodyAge, true)}</td>
      <td class="num">${v(e.rhr)}${arrow(e.rhr, p.rhr, true)}</td>
      <td class="num">${v(e.hrv)}${arrow(e.hrv, p.hrv, false)}</td>
      <td class="num">${v(e.weight, " kg")}</td>
      <td class="num">${v(e.zLow)} / ${v(e.zHigh)} min</td>
      <td class="num">${v(e.sleep, " h")}</td>
      <td class="row-actions">${e.inputs ? `<button type="button" class="link" data-load="${k}" title="Load this week's values into the check-in form">Load</button>` : ""}
        <button type="button" class="link danger" data-delweek="${k}" title="Delete this week">✕</button></td></tr>`;
  }).join("");

  const days = liveEntries(m.daily);
  $("dailyEmpty").hidden = days.length > 0;
  $("dailyTable").querySelector("tbody").innerHTML = days.slice(0, 120).map(([k, e]) => {
    const z = readyZone(e.score);
    return `<tr>
      <td>${esc(new Date(k + "T00:00:00").toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short", year: "numeric" }))}</td>
      <td class="num"><span class="status-dot" style="background:${z.color}"></span>${e.score} <small class="muted">${z.name}</small></td>
      <td class="num">${v(e.rhr)}</td><td class="num">${v(e.hrv)}</td><td class="num">${v(e.sleep, " h")}</td>
      <td>${LOAD_LABELS[e.load] || "—"}</td>
      <td class="row-actions"><button type="button" class="link" data-openday="${k}">Open</button>
        <button type="button" class="link danger" data-delday="${k}" title="Delete this day">✕</button></td></tr>`;
  }).join("");
}

$("tab-history").addEventListener("click", (ev) => {
  const ds = ev.target.dataset || {};
  if (ds.delweek || ds.delday) {
    const isWeek = !!ds.delweek;
    const key = ds.delweek || ds.delday;
    if (!confirm(`Delete ${isWeek ? fmtWeek(key) : key}? This also removes it from your other signed-in devices.`)) return;
    const m = loadMeta();
    m[isWeek ? "history" : "daily"][key] = { deleted: true, updatedAt: Date.now() };
    saveMeta(m);
    refreshViews();
    notifyChange();
  } else if (ds.load) {
    const e = loadMeta().history[ds.load];
    if (!e || !e.inputs || !confirm(`Replace the check-in form with your values from ${fmtWeek(ds.load).toLowerCase()}?`)) return;
    $("form").reset();
    fields().forEach((el) => { if (e.inputs[el.id] !== undefined) el.value = e.inputs[el.id]; });
    syncActivityLevel();
    showAge();
    save();
    fillWeekPicker();
    if ([...$("checkinWeek").options].some((o) => o.value === ds.load)) $("checkinWeek").value = ds.load;
    showTab("checkin");
    calculate();
  } else if (ds.openday) {
    $("dDate").value = ds.openday;
    showDailyFor(ds.openday);
    showTab("readiness");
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

function renderTrends() {
  if (currentTab !== "trends") return;
  const m = loadMeta();
  const now = new Date();

  // Weekly rows in range, oldest first
  let weeks = liveEntries(m.history).reverse();
  if (trendRange) {
    const cutoff = new Date(now); cutoff.setDate(cutoff.getDate() - 7 * trendRange);
    weeks = weeks.filter(([k]) => weekMonday(k) >= weekMonday(weekKey(cutoff)));
  }
  let days = liveEntries(m.daily).reverse();
  if (trendRange) {
    const cutoff = dayKey(new Date(now.getTime() - 7 * trendRange * 864e5));
    days = days.filter(([k]) => k > cutoff);
  }

  const wc = $("weeklyCharts"), dc = $("dailyCharts");
  wc.innerHTML = ""; dc.innerHTML = "";
  $("trendsEmpty").hidden = weeks.length + days.length > 0;
  $("weeklyTitle").hidden = !weeks.length;
  $("dailyTitle").hidden = !days.length;
  const wT = (k) => weekMonday(k);
  const dT = (k) => new Date(k + "T00:00:00");

  if (weeks.length) {
    // 1. Ages (same unit: years) with calendar age as a dashed reference
    const fa = seriesFrom(weeks, "fitnessAge", wT), ba = seriesFrom(weeks, "bodyAge", wT), ag = seriesFrom(weeks, "age", wT);
    if (fa.length || ba.length) {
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
        note: fa.length < 2 ? "Add more weekly check-ins to see a trend." : "Below the dashed line = younger than your calendar age.",
      });
      lineChart(plot, {
        series: [
          { name: "Your age", color: VIZ.ref, points: ag, dashed: true, reference: true },
          { name: "Fitness Age", color: VIZ.s1, points: fa },
          { name: "Body Age", color: VIZ.s2, points: ba },
        ], dec: 0, tipDec: 1, unit: "y",
      });
    }
    addLineCard(wc, { title: "VO₂max", key: "vo2", rows: weeks, toT: wT, unit: "ml/kg/min", dec: 1 });
    addLineCard(wc, { title: "Resting heart rate", key: "rhr", rows: weeks, toT: wT, unit: "bpm", lowerIsBetter: true });
    addLineCard(wc, { title: "HRV (RMSSD)", key: "hrv", rows: weeks, toT: wT, unit: "ms" });
    addLineCard(wc, { title: "Weight", key: "weight", rows: weeks, toT: wT, unit: "kg", dec: 1, neutral: true });

    // Weekly training minutes: stacked bars
    const act = weeks.filter(([, e]) => [e.zLow, e.zHigh, e.strength].some(Number.isFinite));
    if (act.length) {
      const keys = [{ name: "Easy cardio", color: VIZ.s1 }, { name: "Hard cardio", color: VIZ.s2 }, { name: "Strength", color: VIZ.s3 }];
      const pts = act.map(([k, e]) => ({ t: wT(k), key: k, values: [e.zLow || 0, e.zHigh || 0, e.strength || 0] }));
      const last = pts[pts.length - 1];
      const plot = chartCard(wc, {
        title: "Weekly training", value: fmtNum(last.values.reduce((a, b) => a + b, 0)), unit: "min this week",
        legend: keys,
      });
      barChart(plot, { keys, points: pts, unit: "min", tipLabel: (p) => fmtWeek(p.key) });
    }
    addLineCard(wc, { title: "Sleep (weekly average)", key: "sleep", rows: weeks, toT: wT, unit: "h", dec: 1, neutral: true });
    addLineCard(wc, { title: "Daily steps (average)", key: "steps", rows: weeks, toT: wT, unit: "steps" });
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
      const p2 = chartCard(dc, { title: "Sleep", value: fmtNum(sl[sl.length - 1][1].sleep, 1), unit: "h last night" });
      barChart(p2, { keys: [{ name: "Sleep", color: VIZ.s1 }], points: sl.map(([k, e]) => ({ t: dT(k), values: [e.sleep] })), dec: 1, unit: "h" });
    }
  }
}

let resizeTimer = null;
window.addEventListener("resize", () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(renderTrends, 150);
});

/* ---------- Summary rings at the top (latest saved data) ---------- */
function relDay(key) {
  const diff = Math.round((new Date(dayKey() + "T00:00:00") - new Date(key + "T00:00:00")) / 864e5);
  return diff === 0 ? "today" : diff === 1 ? "yesterday" : fmtShortDate(new Date(key + "T00:00:00"));
}
function relWeek(key) {
  const diff = Math.round((weekMonday(weekKey()) - weekMonday(key)) / (7 * 864e5));
  return diff === 0 ? "this week" : diff === 1 ? "last week" : "wk of " + fmtShortDate(weekMonday(key));
}
function deltaHtml(now, before, dec, lowerIsBetter) {
  if (!Number.isFinite(now) || !Number.isFinite(before)) return "";
  const d = now - before;
  if (Math.abs(d) < Math.pow(10, -dec) / 2) return `<span class="muted">= last wk</span>`;
  const good = lowerIsBetter ? d < 0 : d > 0;
  return `<span class="${good ? "younger" : "older"}">${d > 0 ? "▲" : "▼"}${Math.abs(d).toFixed(dec)}</span>`;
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
  const weeks = liveEntries(m.history);
  const days = liveEntries(m.daily);
  const [wKey, w] = weeks[0] || [];
  const prev = weeks[1] ? weeks[1][1] : {};
  const [dKey, d] = days[0] || [];
  const sex = weeklyInputs().sex === "female" ? "female" : "male";
  const rings = [];

  if (d) {
    const z = readyZone(d.score);
    rings.push({ label: "Readiness", value: String(d.score), fill: d.score, color: z.color, tab: "readiness",
      line1: `<span class="status-dot" style="background:${z.color}"></span>${z.name}`, line2: relDay(dKey) });
  } else {
    rings.push({ label: "Readiness", empty: true, color: VIZ.ref, tab: "readiness", line2: "Do a morning check-in" });
  }

  if (w) {
    const ratio = w.vo2 / vo2Norm(w.age, sex);
    const cat = VO2_CATEGORIES.find((c) => ratio < c.maxRatio);
    rings.push({ label: "VO₂max", value: fmtNum(w.vo2, 1), fill: ((ratio - 0.6) / 0.8) * 100, color: cat.color, tab: "trends",
      line1: `${cat.name} ${deltaHtml(w.vo2, prev.vo2, 1, false)}`, line2: relWeek(wKey) });
    const ageRing = (label, val, dec, prevVal) => {
      const diff = val - w.age;
      const color = diff <= -1 ? VIZ.good : diff >= 1 ? VIZ.crit : VIZ.warn;
      const txt = Math.abs(diff) < 0.5 ? "= your age" : `${Math.abs(diff).toFixed(dec ? 1 : 0)} y ${diff < 0 ? "younger" : "older"}`;
      return { label, value: fmtNum(val, dec), fill: 50 - diff * 5, color, tab: "trends",
        line1: `${txt} ${deltaHtml(val, prevVal, dec, true)}`, line2: relWeek(wKey) };
    };
    rings.push(ageRing("Fitness Age", w.fitnessAge, 0, prev.fitnessAge));
    rings.push(ageRing("Body Age", w.bodyAge, 1, prev.bodyAge));
  } else {
    ["VO₂max", "Fitness Age", "Body Age"].forEach((label) =>
      rings.push({ label, empty: true, color: VIZ.ref, tab: "checkin", line2: "Press Calculate weekly" }));
  }
  $("summary").innerHTML = rings.map(ringHtml).join("");
}
$("summary").addEventListener("click", (ev) => {
  const b = ev.target.closest("[data-goto]");
  if (b) showTab(b.dataset.goto);
});

/** Called by app.js / sync.js / readiness.js after data changes. */
function refreshTracker() {
  renderSummary();
  fillWeekPicker();
  updateDailyFill();
  if (currentTab === "trends") renderTrends();
  if (currentTab === "history") renderHistoryTables();
}

renderSummary();
fillWeekPicker();
updateDailyFill();
showTab(location.hash.slice(1) || "checkin", false);
