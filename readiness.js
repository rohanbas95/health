"use strict";
/* ============================================================
   Daily readiness (Whoop-style "recovery"), 1–99.

   Compares this morning with YOUR OWN normal (last 30 days of check-ins):
     HRV vs baseline ......... 40%   (log-scale z-score; the strongest recovery signal)
     Resting HR vs baseline .. 20%
     Sleep vs sleep need ..... 25%   (need = 8 h, +15–45 min after hard training; quality adjusts)
     How you feel ............ 15%   (soreness, stress, energy)
   Without HRV: resting HR 35%, sleep 40%, feel 25%.
   Alcohol subtracts points; feeling ill caps the score at 25.
   Until there are 3 days of history, the baseline comes from the weekly check-in values
   (or typical values for your age).
   ============================================================ */
const READY_ZONES = [
  { min: 67, key: "green", name: "Green", label: "Ready to perform", color: VIZ.good,
    advice: "Good day to go hard: intervals, a tempo run, race pace or heavy strength work." },
  { min: 34, key: "yellow", name: "Yellow", label: "Moderately recovered", color: VIZ.warn,
    advice: "Train, but keep it steady: zone 2 cardio or moderate strength. Save max efforts for a green day." },
  { min: 0, key: "red", name: "Red", label: "Needs recovery", color: VIZ.crit,
    advice: "Prioritise recovery: rest, an easy walk, mobility or stretching, plenty of water and an early night." },
];
const readyZone = (score) => READY_ZONES.find((z) => score >= z.min) || READY_ZONES[READY_ZONES.length - 1];

const avg = (a) => a.reduce((s, x) => s + x, 0) / a.length;
const sdev = (a) => { const m = avg(a); return Math.sqrt(avg(a.map((x) => (x - m) * (x - m)))); };
const dayKey = (date = new Date()) => date.toLocaleDateString("en-CA"); // YYYY-MM-DD local
const LOAD_LABELS = ["Rest", "Light", "Moderate", "Hard", "Very hard"];

function weeklyInputs() {
  try { return JSON.parse(localStorage.getItem(STORE_KEY) || "{}") || {}; } catch (_) { return {}; }
}

/** Personal baseline from up to 30 days of check-ins before `key`. */
function readinessBaseline(daily, key) {
  const end = new Date(key + "T00:00:00");
  const start = new Date(end); start.setDate(start.getDate() - 30);
  const prior = Object.entries(daily)
    .filter(([k, e]) => !e.deleted && k < key && new Date(k + "T00:00:00") >= start)
    .map(([, e]) => e);
  const rhrs = prior.map((e) => e.rhr).filter(Number.isFinite);
  const hrvs = prior.map((e) => e.hrv).filter((v) => Number.isFinite(v) && v > 0);

  const w = weeklyInputs();
  const age = ageFromDob(w.dob) || 35;
  const rhr = rhrs.length >= 3
    ? { mean: avg(rhrs), sd: Math.max(2, sdev(rhrs)), n: rhrs.length, personal: true }
    : { mean: parseFloat(w.rhr) || 62, sd: 3, n: rhrs.length, personal: false };
  const lns = hrvs.map(Math.log);
  const hrv = hrvs.length >= 3
    ? { meanLn: avg(lns), sdLn: Math.max(0.08, sdev(lns)), n: hrvs.length, personal: true }
    : { meanLn: Math.log(parseFloat(w.hrv) || hrvNorm(age)), sdLn: 0.15, n: hrvs.length, personal: false };
  hrv.mean = Math.exp(hrv.meanLn);
  return { rhr, hrv };
}

function computeReadiness(e, base) {
  // Fill in defaults for anything missing (e.g. entries from older versions)
  e = { sleepQ: 3, load: 2, sore: 1, stress: 1, energy: 1, alcohol: 0, ill: 0, ...e };
  for (const k of ["sleepQ", "load", "sore", "stress", "energy", "alcohol", "ill"]) if (!Number.isFinite(e[k])) e[k] = { sleepQ: 3, load: 2, sore: 1, stress: 1, energy: 1 }[k] ?? 0;
  if (!Number.isFinite(e.sleep)) e.sleep = 7;
  const comps = [];
  const hasHrv = Number.isFinite(e.hrv) && e.hrv > 0;

  if (hasHrv) {
    const z = (Math.log(e.hrv) - base.hrv.meanLn) / base.hrv.sdLn;
    comps.push({ key: "hrv", name: "HRV", weight: 0.40, score: clamp(65 + 22 * z, 0, 100),
      detail: `${e.hrv} ms vs your normal ${Math.round(base.hrv.mean)} ms` });
  }
  const zr = -(e.rhr - base.rhr.mean) / base.rhr.sd;
  const diff = Math.round(e.rhr - base.rhr.mean);
  comps.push({ key: "rhr", name: "Resting heart rate", weight: hasHrv ? 0.20 : 0.35, score: clamp(65 + 20 * zr, 0, 100),
    detail: `${e.rhr} bpm (${diff === 0 ? "same as" : `${Math.abs(diff)} bpm ${diff > 0 ? "above" : "below"}`} your normal ${Math.round(base.rhr.mean)})` });

  const need = 8 + [0, 0, 0.25, 0.5, 0.75][e.load || 0];
  const perf = e.sleep / need;
  const sleepScore = clamp(100 * (perf - 0.55) / 0.45 + ((e.sleepQ || 3) - 3) * 7, 0, 100);
  comps.push({ key: "sleep", name: "Sleep", weight: hasHrv ? 0.25 : 0.40, score: sleepScore,
    detail: `${e.sleep} h of ~${need} h needed (${Math.round(perf * 100)}%), quality ${["", "very poor", "poor", "OK", "good", "excellent"][e.sleepQ || 3]}` });

  const feel = avg([[100, 75, 45, 15][e.sore], [100, 80, 45, 20][e.stress], [100, 80, 55, 25][e.energy]]);
  comps.push({ key: "feel", name: "How you feel", weight: hasHrv ? 0.15 : 0.25, score: feel,
    detail: `soreness ${["none", "mild", "moderate", "severe"][e.sore]}, stress ${["low", "normal", "high", "very high"][e.stress]}, energy ${["great", "good", "OK", "low"][e.energy]}` });

  let score = comps.reduce((s, c) => s + c.score * c.weight, 0) / comps.reduce((s, c) => s + c.weight, 0);
  const adjustments = [];
  const alc = [0, -5, -12][e.alcohol || 0];
  if (alc) { score += alc; adjustments.push({ name: "Alcohol yesterday", points: alc }); }
  if (e.ill && score > 25) { adjustments.push({ name: "Feeling ill (score capped at 25)", points: 25 - score }); score = 25; }
  return { score: clamp(Math.round(score), 1, 99), comps, adjustments, hasHrv };
}

function readinessTips(res, e, base) {
  const tips = [];
  const low = [...res.comps].sort((a, b) => a.score - b.score)[0];
  if (low && low.score < 55) {
    tips.push({
      hrv: "HRV is below your normal, a sign your body is still recovering (hard training, stress, alcohol, poor sleep or an oncoming illness).",
      rhr: "Resting HR is above your normal, often from fatigue, dehydration, heat, alcohol or an oncoming illness.",
      sleep: "Short or poor sleep is holding you back. Aim for a consistent bedtime and 7.5–9 h tonight.",
      feel: "You're feeling run down. Listen to that: an easy day now usually means a better week.",
    }[low.key]);
  }
  if (!res.hasHrv) tips.push("Add a morning HRV reading for a more accurate score.");
  if (!base.rhr.personal) tips.push(`Your personal baseline builds after 3 daily check-ins (${base.rhr.n}/3 so far). Until then, today is compared with typical values.`);
  return tips;
}

/* ---------- UI ---------- */
const DAILY_FIELDS = { dRhr: "rhr", dHrv: "hrv", dSleep: "sleep", dSleepQ: "sleepQ", dLoad: "load", dSore: "sore", dStress: "stress", dEnergy: "energy", dAlcohol: "alcohol", dIll: "ill" };
const DAILY_DEFAULTS = { dSleepQ: "3", dLoad: "2", dSore: "1", dStress: "1", dEnergy: "1", dAlcohol: "0", dIll: "0" };

function readDailyForm() {
  const e = {};
  for (const [id, k] of Object.entries(DAILY_FIELDS)) {
    const v = parseFloat($(id).value);
    e[k] = Number.isFinite(v) ? v : null;
  }
  if (!$("dDate").value) throw new Error("Please pick a date.");
  if (!e.rhr) throw new Error("Please enter your morning resting heart rate.");
  if (e.sleep === null) throw new Error("Please enter how many hours you slept.");
  return e;
}

function fillDailyForm(entry) {
  for (const [id, k] of Object.entries(DAILY_FIELDS)) {
    $(id).value = entry && entry[k] !== null && entry[k] !== undefined ? String(entry[k]) : (DAILY_DEFAULTS[id] || "");
  }
}

function renderReadiness(key, e, res, base) {
  const z = readyZone(res.score);
  $("readinessCard").hidden = false;
  $("readyRing").style.setProperty("--p", res.score);
  $("readyRing").style.setProperty("--c", z.color);
  $("readyScore").textContent = res.score;
  const dateTxt = new Date(key + "T00:00:00").toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "short" });
  $("readyStatus").innerHTML = `<span class="status-dot" style="background:${z.color}"></span>${z.name} · ${z.label} <span class="muted">— ${esc(dateTxt)}</span>`;
  $("readyAdvice").textContent = z.advice;
  const tips = readinessTips(res, e, base);
  $("readyBaseline").innerHTML = tips.map(esc).join("<br>");

  const rows = res.comps.map((c) => {
    const cz = readyZone(c.score);
    return `<div class="meter-row">
      <div class="bar-name">${esc(c.name)} <small>${esc(c.detail)} · ${Math.round(c.weight * 100)}% of score</small></div>
      <div class="meter"><div class="meter-fill" style="width:${c.score}%;background:${cz.color}"></div></div>
      <div class="bar-val">${Math.round(c.score)}<small> ${cz.name.toLowerCase()}</small></div>
    </div>`;
  });
  res.adjustments.forEach((a) => rows.push(`<div class="meter-row">
      <div class="bar-name">${esc(a.name)}</div><div></div><div class="bar-val older">${Math.round(a.points)}</div></div>`));
  $("readyBreakdown").innerHTML = rows.join("");
}

function showDailyFor(key) {
  const entry = loadMeta().daily[key];
  if (entry && !entry.deleted) {
    fillDailyForm(entry);
    const base = readinessBaseline(loadMeta().daily, key);
    renderReadiness(key, entry, computeReadiness(entry, base), base);
  } else {
    // New day: carry over nothing except sensible defaults
    fillDailyForm(null);
    $("readinessCard").hidden = true;
  }
}

$("dailyForm").addEventListener("submit", (ev) => {
  ev.preventDefault();
  $("dError").textContent = "";
  try {
    const key = $("dDate").value;
    const e = readDailyForm();
    const m = loadMeta();
    const base = readinessBaseline(m.daily, key);
    const res = computeReadiness(e, base);
    m.daily[key] = { ...e, score: res.score, updatedAt: Date.now() };
    saveMeta(m);
    renderReadiness(key, e, res, base);
    refreshViews();
    notifyChange();
    $("readinessCard").scrollIntoView({ behavior: "smooth", block: "start" });
  } catch (err) {
    $("dError").textContent = err.message;
  }
});
$("dDate").addEventListener("change", () => { if ($("dDate").value) showDailyFor($("dDate").value); });

/** Averages of the daily check-ins inside an ISO week (used to pre-fill the weekly form). */
function weekDailyAverages(wk) {
  const days = Object.entries(loadMeta().daily).filter(([k, e]) => !e.deleted && weekKey(new Date(k + "T00:00:00")) === wk).map(([, e]) => e);
  const pick = (k) => days.map((e) => e[k]).filter((v) => Number.isFinite(v) && v > 0);
  const r = pick("rhr"), h = pick("hrv"), s = pick("sleep");
  return {
    n: days.length,
    rhr: r.length ? Math.round(avg(r)) : null,
    hrv: h.length ? Math.round(avg(h)) : null,
    sleep: s.length ? Math.round(avg(s) * 10) / 10 : null,
  };
}

function initReadiness() {
  $("dDate").max = dayKey();
  $("dDate").value = dayKey();
  showDailyFor(dayKey());
}
initReadiness();
