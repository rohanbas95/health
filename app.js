"use strict";

/* ============================================================
   Helpers
   ============================================================ */
const $ = (id) => document.getElementById(id);
const num = (id) => {
  const v = parseFloat($(id).value);
  return Number.isFinite(v) ? v : null;
};
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const round1 = (x) => Math.round(x * 10) / 10;
const fmtSigned = (x) => (x > 0 ? "+" : x < 0 ? "−" : "±") + Math.abs(round1(x)).toFixed(1);

/** "25:30" -> 1530 s, "1:05:30" -> 3930 s, "25" -> 1500 s (minutes) */
function parseDuration(str) {
  if (!str) return null;
  const s = String(str).trim();
  if (!s) return null;
  const parts = s.split(":").map(Number);
  if (parts.some((p) => !Number.isFinite(p) || p < 0)) return null;
  let sec = 0;
  for (const p of parts) sec = sec * 60 + p;
  if (parts.length === 1) sec = parts[0] * 60;
  return sec > 0 ? sec : null;
}

/** Piecewise-linear interpolation, clamped at the ends. pts sorted by x. */
function interpClamp(x, pts) {
  if (x <= pts[0][0]) return pts[0][1];
  for (let i = 1; i < pts.length; i++) {
    if (x <= pts[i][0]) {
      const [x0, y0] = pts[i - 1];
      const [x1, y1] = pts[i];
      return y0 + ((x - x0) / (x1 - x0)) * (y1 - y0);
    }
  }
  return pts[pts.length - 1][1];
}

/** Piecewise-linear interpolation with linear extrapolation at the ends. */
function interpExtrap(x, pts) {
  let i = 1;
  while (i < pts.length - 1 && x > pts[i][0]) i++;
  const [x0, y0] = pts[i - 1];
  const [x1, y1] = pts[i];
  return y0 + ((x - x0) / (x1 - x0)) * (y1 - y0);
}

/* ============================================================
   Reference data
   ============================================================ */

/* Approximate population-average VO2max (ml/kg/min) by age.
   Blended from FRIEND registry and HUNT fitness study medians. */
const VO2_NORMS = {
  male:   [[20, 50], [30, 46], [40, 42], [50, 38], [60, 34], [70, 30], [80, 26]],
  female: [[20, 42], [30, 38], [40, 35], [50, 31], [60, 28], [70, 25], [80, 22]],
};

const vo2Norm = (age, sex) => interpExtrap(age, VO2_NORMS[sex]);

/** Age at which `vo2` would be exactly average for this sex. */
function ageForVo2(vo2, sex) {
  const inv = VO2_NORMS[sex].map(([a, v]) => [v, a]).reverse(); // ascending VO2
  return interpExtrap(vo2, inv);
}

const VO2_CATEGORIES = [
  { name: "Poor",      maxRatio: 0.85, color: "#f0605d" },
  { name: "Fair",      maxRatio: 0.95, color: "#f2b84b" },
  { name: "Good",      maxRatio: 1.10, color: "#9ccc65" },
  { name: "Excellent", maxRatio: 1.25, color: "#34c77b" },
  { name: "Superior",  maxRatio: Infinity, color: "#3ea6ff" },
];

/* ============================================================
   Input gathering
   ============================================================ */
function ageFromDob(str, at = Date.now()) {
  if (!str) return null;
  const dob = new Date(str + "T00:00:00");
  if (isNaN(dob)) return null;
  const yrs = (at - dob) / (365.2425 * 864e5);
  return yrs > 0 ? yrs : null;
}

/** Local date key YYYY-MM-DD. */
const dateKeyOf = (d = new Date()) => d.toLocaleDateString("en-CA");

/**
 * Combines the daily log into the values the age models need, for the period ending on `atKey`.
 *  basis "4w":  averages over the last 28 days
 *  basis "day": latest morning values (within 7 days); activity from the last 7 days
 * Days without an entry are treated as "not logged", not as zero.
 */
function aggregateDaily(atKey, basis, m = loadMeta()) {
  const windowDays = basis === "day" ? 7 : 28;
  const start = new Date(atKey + "T00:00:00");
  start.setDate(start.getDate() - (windowDays - 1));
  const startKey = dateKeyOf(start);
  const inWin = (map) => Object.entries(map || {})
    .filter(([k, e]) => e && !e.deleted && k >= startKey && k <= atKey)
    .sort((a, b) => (a[0] < b[0] ? -1 : 1));
  const mornings = inWin(m.daily), evenings = inWin(m.evening);
  const pick = (rows, f, allowZero) => rows.map(([, e]) => e[f]).filter((v) => Number.isFinite(v) && (allowZero ? v >= 0 : v > 0));
  const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
  const last = (a) => (a.length ? a[a.length - 1] : null);
  const phys = (f) => (basis === "day" ? last(pick(mornings, f)) : mean(pick(mornings, f)));
  const perWeek = (f) => { const a = pick(evenings, f, true); return a.length ? Math.round(mean(a) * 7) : null; };
  const r = (v, step) => (v === null ? null : +(Math.round(v / step) * step).toFixed(step < 1 ? 1 : 0));

  // Sleep consistency = spread (SD) of bedtimes, in minutes; needs at least 3 nights
  const beds = mornings.map(([, e]) => e.bed).filter((t) => /^\d{1,2}:\d{2}$/.test(t || ""))
    .map((t) => { const [h, mi] = t.split(":").map(Number); return (h * 60 + mi + 720) % 1440; }); // minutes after noon
  let sleepVar = null;
  if (beds.length >= 3) { const mu = mean(beds); sleepVar = Math.round(Math.sqrt(mean(beds.map((b) => (b - mu) ** 2)))); }

  const weights = pick(evenings, "weight");
  return {
    basis, windowDays, startKey,
    rhr: r(phys("rhr"), 0.1), hrv: r(phys("hrv"), 1), sleep: r(phys("sleep"), 0.1), sleepVar,
    zLow: perWeek("zLow"), zHigh: perWeek("zHigh"), strength: perWeek("strength"),
    steps: r(mean(pick(evenings, "steps", true)), 10),
    weight: r(basis === "day" ? last(weights) : mean(weights), 0.1),
    nMorning: mornings.length, nEvening: evenings.length, nBeds: beds.length,
    lastMorning: mornings.length ? mornings[mornings.length - 1][0] : null,
  };
}

/** All inputs for the age models: profile and fitness tests from the Profile tab, plus the daily log. */
function readInputs(atKey = dateKeyOf(), meta) {
  const basis = $("ageBasis").value || "4w";
  const agg = aggregateDaily(atKey, basis, meta);
  const d = {
    age: ageFromDob($("dob").value, new Date(atKey + "T12:00:00")),
    sex: $("sex").value,
    height: num("height"),
    weight: agg.weight ?? num("weight"),
    waist: num("waist"),
    bodyfat: num("bodyfat"),
    rhr: agg.rhr,
    hrmaxInput: num("hrmax"),
    hrv: agg.hrv,
    runDist: num("runDist"),
    runTime: parseDuration($("runTime").value),
    runHr: num("runHr"),
    runElev: num("runElev"),
    raceDist: num("raceDist"),
    raceTime: parseDuration($("raceTime").value),
    cooper: num("cooper"),
    walkTime: parseDuration($("walkTime").value),
    walkHr: num("walkHr"),
    par: 3, // general activity level for the non-exercise VO2max formula; set from logged minutes below
    parAuto: true,
    zLow: agg.zLow,
    zHigh: agg.zHigh,
    strength: agg.strength,
    steps: agg.steps,
    sleep: agg.sleep,
    sleepVar: agg.sleepVar ?? num("sleepVar"),
    smoke: $("smoke").value,
    agg, basis, atKey,
  };

  const missing = [];
  if (!d.age) missing.push("date of birth");
  if (!d.height) missing.push("height");
  if (!d.weight) missing.push("weight");
  if (missing.length) throw Object.assign(new Error("Fill in your profile in the Profile tab: " + missing.join(", ") + "."), { profile: true });
  if (d.age < 10 || d.age > 100) throw new Error("Please check your date of birth (age must be 10–100).");
  if (!d.rhr) throw Object.assign(new Error("Do a morning check-in (resting heart rate) in the Today tab to see your results."), { noData: true });

  if (d.waist && $("waistUnit").value === "in") d.waist *= 2.54;
  if (d.waist && d.waist < 50) {
    throw new Error(`A waist of ${round1(d.waist)} cm looks too small. If you measured in inches, switch the waist unit to "inches".`);
  }
  return deriveInputs(d);
}

/** Fills in values computed from the raw inputs. Re-run after changing any input. */
function deriveInputs(d) {
  d.bmi = d.weight / Math.pow(d.height / 100, 2);
  d.whtr = d.waist ? d.waist / d.height : null;
  d.hrmaxMeasured = !!d.hrmaxInput;
  d.hrmax = d.hrmaxInput || 208 - 0.7 * d.age; // Tanaka et al. 2001
  if (d.hrmax <= d.rhr + 20) throw new Error("Max HR must be well above resting HR — please check both values.");
  if (d.parAuto && (d.zLow !== null || d.zHigh !== null)) {
    d.par = parFromMinutes(d.zLow || 0, d.zHigh || 0, d.steps);
  }
  return d;
}

/* ============================================================
   VO2max estimation
   ============================================================ */
/* Single-test formulas (also used in reverse to compute targets) */
function runVo2(d, sec) {
  const v = (d.runDist * 1000) / (sec / 60); // m/min
  const grade = d.runElev ? (d.runElev / (d.runDist * 1000)) * 0.5 : 0; // net cost of climbing ≈ half
  const vo2Run = 3.5 + 0.2 * v + 0.9 * v * grade;
  const hrr = (d.runHr - d.rhr) / (d.hrmax - d.rhr);
  return (vo2Run - 3.5) / hrr + 3.5;
}
function raceVo2(dist, sec) {
  const t = sec / 60;              // minutes
  const v = (dist * 1000) / t;     // m/min
  const vo2 = -4.6 + 0.182258 * v + 0.000104 * v * v;
  const pct = 0.8 + 0.1894393 * Math.exp(-0.012778 * t) + 0.2989558 * Math.exp(-0.1932605 * t);
  return vo2 / pct;
}
const cooperVo2 = (m) => (m - 504.9) / 44.73;
function walkVo2(d, sec) {
  const lb = d.weight * 2.20462;
  return 132.853 - 0.0769 * lb - 0.3877 * d.age + 6.315 * (d.sex === "male" ? 1 : 0) - 3.2649 * (sec / 60) - 0.1565 * d.walkHr;
}

/** Bisection: find x in [lo, hi] where monotone f(x) = target. */
function solveMonotone(f, target, lo, hi) {
  const up = f(hi) > f(lo);
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if ((f(mid) < target) === up) lo = mid; else hi = mid;
  }
  return (lo + hi) / 2;
}

function estimateVo2(d) {
  const methods = [];
  const male = d.sex === "male";

  // A. Steady run + HR  (ACSM running equation + %HRR ≈ %VO2R, Swain & Leutholtz)
  if (d.runDist && d.runTime && d.runHr) {
    const hrr = (d.runHr - d.rhr) / (d.hrmax - d.rhr);
    const notes = [];
    let weight = 3;
    if (hrr <= 0.3 || hrr >= 1) {
      notes.push("Average HR is outside a usable range — check resting/max HR.");
      weight = 0;
    } else {
      if (hrr < 0.55) { notes.push("Effort was very easy; estimate is less reliable."); weight = 1.5; }
      if (hrr > 0.92) { notes.push("Effort was near max; estimate may be low."); weight = 1.5; }
      if (!d.hrmaxMeasured) { notes.push("Uses age-estimated max HR — enter a real max HR for accuracy."); weight *= 0.7; }
    }
    if (weight > 0) {
      const pace = d.runTime / d.runDist;
      notes.unshift(`Pace ${Math.floor(pace / 60)}:${String(Math.round(pace % 60)).padStart(2, "0")}/km at ${Math.round(hrr * 100)}% HR reserve.`);
      methods.push({ name: "A. Steady run + heart rate", value: runVo2(d, d.runTime), weight, notes });
    }
  }

  // B. Race result — Jack Daniels' VDOT
  if (d.raceDist && d.raceTime) {
    const t = d.raceTime / 60;
    const notes = ["Daniels VDOT. Assumes a true all-out effort."];
    let weight = 3;
    if (t < 3.5 || t > 300) { notes.push("Race duration outside the formula's ideal range."); weight = 1.5; }
    methods.push({ name: "B. Race / time trial (VDOT)", value: raceVo2(d.raceDist, d.raceTime), weight, notes });
  }

  // C. Cooper 12-min
  if (d.cooper) {
    methods.push({
      name: "C. Cooper 12-minute test",
      value: cooperVo2(d.cooper),
      weight: 2.5,
      notes: ["Assumes maximal effort for the full 12 minutes."],
    });
  }

  // D. Rockport walk (Kline et al. 1987)
  if (d.walkTime && d.walkHr) {
    methods.push({ name: "D. Rockport 1-mile walk", value: walkVo2(d, d.walkTime), weight: 2, notes: ["Best suited to less-trained people; underestimates fit runners."] });
  }

  // E. HR ratio (Uth–Sørensen 2004)
  methods.push({
    name: "E. Heart-rate ratio (Uth–Sørensen)",
    value: 15.3 * (d.hrmax / d.rhr),
    weight: d.hrmaxMeasured ? 1 : 0.5,
    notes: [d.hrmaxMeasured ? "Uses your measured max HR." : "Uses age-estimated max HR (208 − 0.7 × age) — rough."],
  });

  // F. Non-exercise model (Jackson et al. 1990, BMI version)
  if (d.par !== null) {
    methods.push({
      name: "F. Non-exercise model (Jackson)",
      value: 56.363 + 1.921 * d.par - 0.381 * d.age - 0.754 * d.bmi + 10.987 * (male ? 1 : 0),
      weight: 1,
      notes: ["From age, BMI, sex and activity level only."],
    });
  }

  methods.forEach((m) => (m.value = clamp(m.value, 10, 95)));
  const wSum = methods.reduce((s, m) => s + m.weight, 0);
  const vo2 = methods.reduce((s, m) => s + m.value * m.weight, 0) / wSum;
  const hasPerformance = methods.some((m) => /^[A-D]\./.test(m.name));
  return { vo2, methods, wSum, hasPerformance };
}

/* ============================================================
   Garmin-style Fitness Age
   ============================================================ */
function fitnessAge(d, vo2) {
  const base = ageForVo2(vo2, d.sex);
  const adj = [];

  // Body composition
  if (d.bodyfat) {
    const thr = d.sex === "male" ? 20 : 28;
    adj.push({
      name: "Body fat", detail: `${round1(d.bodyfat)}%`,
      delta: d.bodyfat > thr ? clamp((d.bodyfat - thr) * 0.3, 0, 5) : 0,
      tip: d.bodyfat > thr ? `Each % body fat above ${thr}% adds ~0.3 years.` : "Within a healthy range.",
    });
  } else {
    adj.push({
      name: "BMI", detail: round1(d.bmi).toFixed(1),
      delta: d.bmi > 25 ? clamp((d.bmi - 25) * 0.6, 0, 5) : d.bmi < 18.5 ? 1 : 0,
      tip: d.bmi > 25 ? "Each BMI point above 25 adds ~0.6 years. Enter body fat % for a fairer result if you are muscular."
                      : d.bmi < 18.5 ? "Underweight — small penalty." : "Within a healthy range.",
    });
  }

  // Resting HR
  adj.push({
    name: "Resting heart rate", detail: `${d.rhr} bpm`,
    delta: clamp((d.rhr - 60) * 0.15, -3, 4),
    tip: "Each bpm away from 60 shifts ~0.15 years.",
  });

  // Weekly intensity minutes (moderate + 2× vigorous, like Garmin)
  if (d.zLow !== null || d.zHigh !== null) {
    const im = 0.7 * (d.zLow || 0) + 2 * (d.zHigh || 0);
    adj.push({
      name: "Intensity minutes", detail: `${Math.round(im)} /week`,
      delta: interpClamp(im, [[0, 2], [75, 1], [150, 0], [300, -1.5], [600, -2.5]]),
      tip: "Garmin-style: moderate minutes + 2× vigorous. Target ≥150/week, ideally 300.",
    });
  }

  const total = clamp(base + adj.reduce((s, a) => s + a.delta, 0), 20, 95);
  return { base, adj, total };
}

/* ============================================================
   Whoop-style Body Age
   ============================================================ */
function hrvNorm(age) {
  return Math.max(18, 65 - 0.75 * age); // rough population median morning RMSSD
}

function bodyAge(d, vo2) {
  const f = [];
  const add = (name, detail, delta, tip) => f.push({ name, detail, delta, tip, missing: delta === null });

  // Cardio fitness
  const vo2Age = ageForVo2(vo2, d.sex);
  add("VO₂max", `${round1(vo2)} ml/kg/min`, clamp((vo2Age - d.age) * 0.35, -4, 5),
      "The strongest single predictor of longevity. Improve it with zone 2 base + 1–2 interval sessions a week.");

  add("Resting heart rate", `${d.rhr} bpm`,
      interpClamp(d.rhr, [[45, -2], [55, -1], [62, 0], [70, 1], [80, 2.5], [90, 4]]),
      "Drops with aerobic training, good sleep and less alcohol.");

  if (d.hrv) {
    const ratio = d.hrv / hrvNorm(d.age);
    add("HRV (RMSSD)", `${d.hrv} ms (typical ≈ ${Math.round(hrvNorm(d.age))})`,
        interpClamp(ratio, [[0.5, 2], [0.75, 1], [1, 0], [1.3, -1], [1.6, -1.5]]),
        "Higher HRV for your age reflects better recovery and nervous-system balance.");
  } else add("HRV (RMSSD)", "not entered", null, "");

  if (d.sleep) {
    add("Sleep duration", `${d.sleep} h/night`,
        interpClamp(d.sleep, [[5, 3], [6, 1.5], [7, 0], [7.5, -0.5], [8.5, -0.5], [9, 0], [10, 1.5]]),
        "7–9 hours is the sweet spot.");
  } else add("Sleep duration", "not entered", null, "");

  if (d.sleepVar) {
    add("Sleep consistency", `±${d.sleepVar} min bedtime`,
        interpClamp(d.sleepVar, [[20, -1], [45, 0], [75, 1], [120, 2]]),
        "Going to bed and waking at the same time daily matters nearly as much as duration.");
  } else add("Sleep consistency", "not entered", null, "");

  if (d.zLow !== null) {
    add("Easy cardio (zones 1–3)", `${d.zLow} min/week`,
        interpClamp(d.zLow, [[0, 2.5], [75, 1], [150, 0], [300, -1.5], [450, -2]]),
        "Aim for 150–300 min/week of conversational-pace activity.");
  } else add("Easy cardio (zones 1–3)", "not entered", null, "");

  if (d.zHigh !== null) {
    add("Hard cardio (zones 4–5)", `${d.zHigh} min/week`,
        interpClamp(d.zHigh, [[0, 1], [20, 0.3], [40, 0], [75, -1], [150, -1.5]]),
        "30–75 min/week of hard efforts (intervals, tempo) gives big returns.");
  } else add("Hard cardio (zones 4–5)", "not entered", null, "");

  if (d.strength !== null) {
    add("Strength training", `${d.strength} min/week`,
        interpClamp(d.strength, [[0, 1.5], [30, 0.5], [60, 0], [120, -1], [180, -1.2]]),
        "2–3 sessions per week preserve muscle mass and bone density.");
  } else add("Strength training", "not entered", null, "");

  if (d.steps !== null) {
    add("Daily steps", `${Math.round(d.steps).toLocaleString()} /day`,
        interpClamp(d.steps, [[2000, 3], [4000, 1.5], [7000, 0], [10000, -1], [12000, -1.5]]),
        "Benefits keep rising up to ~10–12k steps/day.");
  } else add("Daily steps", "not entered", null, "");

  // Body composition — best available measure
  if (d.bodyfat) {
    const pts = d.sex === "male"
      ? [[8, 0], [15, -0.5], [20, 0], [25, 1], [30, 2], [40, 4]]
      : [[15, 0], [22, -0.5], [28, 0], [33, 1], [38, 2], [48, 4]];
    add("Body composition", `${d.bodyfat}% body fat`, interpClamp(d.bodyfat, pts),
        "Lean mass protects metabolic health; strength training + protein help most.");
  } else if (d.whtr) {
    add("Body composition", `waist/height ${d.whtr.toFixed(2)}`,
        interpClamp(d.whtr, [[0.4, -0.5], [0.45, -0.5], [0.5, 0], [0.55, 1], [0.6, 2], [0.7, 4]]),
        "Keep your waist under half your height.");
  } else {
    add("Body composition", `BMI ${d.bmi.toFixed(1)}`,
        interpClamp(d.bmi, [[17, 1], [18.5, 0], [22, -0.5], [25, 0], [30, 2], [35, 4]]),
        "Add waist or body-fat % for a more accurate score.");
  }

  add("Smoking", d.smoke === "current" ? "current" : d.smoke === "former" ? "former" : "never",
      d.smoke === "current" ? 5 : d.smoke === "former" ? 1 : 0,
      d.smoke === "current" ? "Quitting is the single biggest thing you can do." : "");

  const sum = f.reduce((s, x) => s + (x.delta || 0), 0);
  const total = clamp(d.age + sum, Math.max(16, d.age - 15), d.age + 20);
  const entered = f.filter((x) => !x.missing).length;
  return { factors: f, total, entered };
}

/* ============================================================
   Rendering
   ============================================================ */
function ageClass(diff) {
  if (diff <= -1) return "younger";
  if (diff >= 1) return "older";
  return "same";
}
function ageText(diff) {
  const a = Math.abs(diff);
  if (a < 0.5) return "same as your calendar age";
  return `${a.toFixed(1)} years ${diff < 0 ? "younger" : "older"} than your age`;
}

function barRow({ name, detail, delta, tip, missing }) {
  const row = document.createElement("div");
  row.className = "bar-row";
  const w = missing ? 0 : (Math.min(Math.abs(delta), 5) / 5) * 50;
  row.innerHTML = `
    <div class="bar-name">${name}<small>${detail}</small></div>
    <div class="bar-track">${missing || !delta ? "" : `<div class="bar-fill ${delta < 0 ? "neg" : "pos"}" style="width:${w}%"></div>`}</div>
    <div class="bar-val ${missing ? "" : ageClass(delta * 2)}">${missing ? "—" : fmtSigned(delta) + " y"}</div>
    ${tip && !missing ? `<div class="bar-tip">${tip}</div>` : ""}`;
  return row;
}

function render(d, v, fa, ba, scroll = true) {
  $("results").hidden = false;

  // KPIs
  const ratio = v.vo2 / vo2Norm(d.age, d.sex);
  const cat = VO2_CATEGORIES.find((c) => ratio < c.maxRatio);
  $("kVo2").textContent = round1(v.vo2).toFixed(1);
  $("kVo2Sub").innerHTML = `ml/kg/min · <span style="color:${cat.color}">${cat.name}</span> for a ${Math.floor(d.age)}-year-old ${d.sex}` +
    (v.hasPerformance ? "" : `<br><span class="warnnote">Add a run or test (Profile → Fitness tests) for a much better estimate.</span>`);

  const fDiff = fa.total - d.age;
  $("kFit").textContent = Math.round(fa.total);
  $("kFit").className = "kpi-value " + ageClass(fDiff);
  $("kFitSub").textContent = ageText(fDiff);

  const bDiff = ba.total - d.age;
  $("kBody").textContent = round1(ba.total).toFixed(1);
  $("kBody").className = "kpi-value " + ageClass(bDiff);
  const missingNames = ba.factors.filter((x) => x.missing).map((x) => x.name);
  $("kBodySub").textContent = ageText(bDiff) + ` · ${ba.entered}/${ba.factors.length} factors entered` +
    (missingNames.length ? ` (missing: ${missingNames.join(", ")})` : "");

  // VO2 table
  const tb = $("vo2Table").querySelector("tbody");
  tb.innerHTML = "";
  v.methods.forEach((m) => {
    const tr = document.createElement("tr");
    tr.innerHTML = `<td>${m.name}</td><td class="num">${m.value.toFixed(1)}</td>
      <td class="num">${Math.round((m.weight / v.wSum) * 100)}%</td><td>${m.notes.join(" ")}</td>`;
    tb.appendChild(tr);
  });

  // VO2 scale
  const lo = 0.65, hi = 1.45;
  const pos = clamp((ratio - lo) / (hi - lo), 0, 1) * 100;
  const bounds = [lo, 0.85, 0.95, 1.10, 1.25, hi];
  const norm = vo2Norm(d.age, d.sex);
  $("vo2Scale").innerHTML = `
    <div class="scale-wrap">
      <div class="scale-bar">${VO2_CATEGORIES.map((c, i) =>
        `<span style="background:${c.color};flex:${bounds[i + 1] - bounds[i]}"></span>`).join("")}</div>
      <div class="scale-marker" style="left:${pos}%"></div>
    </div>
    <div class="scale-labels">${VO2_CATEGORIES.map((c, i) =>
      `<span style="flex:${bounds[i + 1] - bounds[i]}">${c.name}<br>${i === 0 ? "&lt;" + (norm * 0.85).toFixed(0)
        : i === 4 ? "&gt;" + (norm * 1.25).toFixed(0)
        : (norm * bounds[i]).toFixed(0) + "–" + (norm * bounds[i + 1]).toFixed(0)}</span>`).join("")}</div>`;

  // Fitness age breakdown
  const fb = $("fitBreakdown");
  fb.innerHTML = "";
  const baseRow = document.createElement("div");
  baseRow.className = "bar-row base";
  baseRow.innerHTML = `<div class="bar-name">Starting point<small>age where VO₂max ${round1(v.vo2)} is average</small></div>
    <div></div><div class="bar-val">${Math.round(clamp(fa.base, 10, 99))} y</div>`;
  fb.appendChild(baseRow);
  fa.adj.forEach((a) => fb.appendChild(barRow(a)));
  if (d.zLow === null && d.zHigh === null) {
    fb.appendChild(barRow({ name: "Intensity minutes", detail: "not entered", missing: true }));
  }

  // Body age breakdown (largest impact first, missing last)
  const bb = $("bodyBreakdown");
  bb.innerHTML = "";
  [...ba.factors]
    .sort((a, b) => (a.missing - b.missing) || Math.abs(b.delta || 0) - Math.abs(a.delta || 0))
    .forEach((x) => bb.appendChild(barRow(x)));

  // HR zones (Karvonen)
  const hrr = d.hrmax - d.rhr;
  const zones = [
    ["Zone 1", "Recovery, warm-up", 0.5, 0.6],
    ["Zone 2", "Aerobic base — most of your training", 0.6, 0.7],
    ["Zone 3", "Tempo / marathon effort", 0.7, 0.8],
    ["Zone 4", "Threshold", 0.8, 0.9],
    ["Zone 5", "VO₂max intervals", 0.9, 1.0],
  ];
  $("zRhr").textContent = `(${d.rhr} bpm)`;
  $("zMax").textContent = `(${Math.round(d.hrmax)} bpm${d.hrmaxMeasured ? "" : ", estimated"})`;
  const zb = $("zoneTable").querySelector("tbody");
  zb.innerHTML = zones.map(([z, p, a, b]) =>
    `<tr><td>${z}</td><td>${p}</td><td class="num">${Math.round(d.rhr + a * hrr)}–${Math.round(d.rhr + b * hrr)} bpm</td></tr>`).join("");

  if (scroll) $("results").scrollIntoView({ behavior: "smooth", block: "start" });
}

/* ============================================================
   Persistence (localStorage only — nothing leaves the browser)
   ============================================================ */
const STORE_KEY = "fitness-age-lab-v1";
const fields = () => [...document.querySelectorAll("#form input:not(.nosave), #form select:not(.nosave)")];

/* Meta: { inputsUpdatedAt, history: { "2026-W52": weekly entry }, daily: { "2026-12-28": readiness entry } }
   Every entry has updatedAt; deleted entries stay as { deleted: true, updatedAt } so deletes sync. */
const META_KEY = "fitness-age-lab-meta-v1";

/** ISO-8601 week key, e.g. "2026-W52" (weeks start on Monday). */
function weekKey(date = new Date()) {
  const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day);
  const y = d.getUTCFullYear();
  const wk = Math.ceil(((d - Date.UTC(y, 0, 1)) / 864e5 + 1) / 7);
  return `${y}-W${String(wk).padStart(2, "0")}`;
}
/** Monday of an ISO week, as a local Date at midnight. */
function weekMonday(key) {
  const [y, w] = key.split("-W").map(Number);
  const jan4 = new Date(y, 0, 4);
  const day = jan4.getDay() || 7;
  return new Date(y, 0, 4 - day + 1 + (w - 1) * 7);
}
const fmtWeek = (key) => "Week of " + weekMonday(key).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });

/** Older versions saved one history entry per day; fold those into weeks (latest wins). */
function migrateHistory(h) {
  const out = {};
  for (const [k, e] of Object.entries(h || {})) {
    let key = k;
    if (/^\d{4}-\d{2}-\d{2}$/.test(k)) {
      if (e.deleted) continue;
      key = weekKey(new Date(k + "T00:00:00"));
    }
    if (!out[key] || (e.updatedAt || 0) > (out[key].updatedAt || 0)) out[key] = e;
  }
  return out;
}

function loadMeta() {
  try {
    const m = JSON.parse(localStorage.getItem(META_KEY) || "null");
    if (m && typeof m === "object") {
      return { inputsUpdatedAt: m.inputsUpdatedAt || 0, history: migrateHistory(m.history), daily: m.daily || {}, evening: m.evening || {} };
    }
  } catch (_) { /* ignore */ }
  return { inputsUpdatedAt: 0, history: {}, daily: {}, evening: {} };
}
function saveMeta(m) {
  try { localStorage.setItem(META_KEY, JSON.stringify(m)); } catch (_) { /* ignore */ }
}
/** Tells Google sync (sync.js) that something changed. */
function notifyChange() {
  if (typeof scheduleSync === "function") scheduleSync();
}
/** Re-draws History / Trends (tracker.js) after data changes. */
function refreshViews() {
  if (typeof refreshTracker === "function") refreshTracker();
}

function save() {
  const data = {};
  fields().forEach((el) => (data[el.id] = el.value));
  const json = JSON.stringify(data);
  if (json === localStorage.getItem(STORE_KEY)) return; // nothing changed
  try { localStorage.setItem(STORE_KEY, json); } catch (_) { /* ignore */ }
  const m = loadMeta();
  m.inputsUpdatedAt = Date.now();
  saveMeta(m);
  notifyChange();
  refreshViews();
}
function restore() {
  try {
    const data = JSON.parse(localStorage.getItem(STORE_KEY) || "null");
    if (!data) return false;
    fields().forEach((el) => { if (data[el.id] !== undefined) el.value = data[el.id]; });
    return true;
  } catch (_) { return false; }
}

/* ============================================================
   Wire-up
   ============================================================ */
function computeAll(d) {
  const v = estimateVo2(d);
  return { v, fa: fitnessAge(d, v.vo2), ba: bodyAge(d, v.vo2) };
}

let lastResult = null;

/** VO2max / Fitness Age / Body Age as they stood on a given day (null if not enough data). */
function resultsAt(key, meta) {
  try {
    const d = readInputs(key, meta);
    return { d, ...computeAll(d) };
  } catch (_) { return null; }
}

function basisText(a) {
  const since = new Date(a.startKey + "T00:00:00").toLocaleDateString(undefined, { day: "numeric", month: "short" });
  if (a.basis === "day") {
    const lm = a.lastMorning ? new Date(a.lastMorning + "T00:00:00").toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" }) : "—";
    return `Based on your <strong>latest morning</strong> (${lm}) and activity from the <strong>last 7 days</strong> (${a.nEvening} evening${a.nEvening === 1 ? "" : "s"} logged). Change this in Profile → Settings.`;
  }
  const days = Math.max(a.nMorning, a.nEvening);
  let t = `Based on the <strong>last 4 weeks</strong> (since ${since}): ${a.nMorning} morning and ${a.nEvening} evening check-in${a.nEvening === 1 ? "" : "s"}.`;
  if (days < 21) t += ` <span class="warnnote">Still calibrating (${days}/28 days). Results get steadier as you log more days.</span>`;
  return t + " Change this in Profile → Settings.";
}

function calculate(scroll = false) {
  $("error").textContent = "";
  $("targetCard").hidden = true;
  try {
    const d = readInputs();
    const r = computeAll(d);
    render(d, r.v, r.fa, r.ba, scroll);
    $("basisInfo").innerHTML = basisText(d.agg);
    lastResult = { d, ...r };
    return lastResult;
  } catch (e) {
    $("error").textContent = e.message;
    $("basisInfo").textContent = "";
    $("results").hidden = true;
    lastResult = null;
    return null;
  }
}

/* ============================================================
   Targets: what your inputs would need to be for
   Fitness Age and Body Age to be 2 years below your real age
   ============================================================ */
const MAX_YEARS_YOUNGER = 10; // upper limit offered in the "years younger" picker
const SLEEPVAR_LABELS = { 20: "Very consistent (±30 min)", 45: "Mostly consistent (±30–60 min)", 75: "Variable (±1–1.5 h)", 120: "Very irregular (> ±1.5 h)" };

function fmtDuration(sec) {
  sec = Math.round(sec);
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s2 = sec % 60;
  const ss = String(s2).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}
const fmtPace = (secPerKm) => fmtDuration(secPerKm) + "/km";
const ceilTo = (v, step) => Math.ceil(v / step - 1e-9) * step;
const floorTo = (v, step) => Math.floor(v / step + 1e-9) * step;
const waistInInches = () => $("waistUnit").value === "in";

/* Each field: ideal(d) = the "excellent" value to move toward (null = already fine),
   round(v, d) rounds in the improving direction, fmt(v, d) displays it,
   toForm(v) is the string written back into the form input. */
const LIFESTYLE_TARGETS = [
  { key: "rhr", label: "Resting heart rate", ideal: (d) => (d.rhr > 52 ? 52 : null),
    round: (v) => Math.floor(v), fmt: (v) => `${v} bpm` },
  { key: "hrv", label: "HRV (RMSSD)", ideal: (d) => (d.hrv && d.hrv < 1.3 * hrvNorm(d.age) ? 1.3 * hrvNorm(d.age) : null),
    round: (v) => Math.ceil(v), fmt: (v) => `${v} ms` },
  { key: "zLow", label: "Easy cardio (zones 1–3)", ideal: (d) => (d.zLow !== null && d.zLow < 300 ? 300 : null),
    round: (v) => ceilTo(v, 5), fmt: (v) => `${v} min/week` },
  { key: "zHigh", label: "Hard cardio (zones 4–5)", ideal: (d) => (d.zHigh !== null && d.zHigh < 75 ? 75 : null),
    round: (v) => ceilTo(v, 5), fmt: (v) => `${v} min/week` },
  { key: "strength", label: "Strength training", ideal: (d) => (d.strength !== null && d.strength < 120 ? 120 : null),
    round: (v) => ceilTo(v, 5), fmt: (v) => `${v} min/week` },
  { key: "steps", label: "Daily steps", ideal: (d) => (d.steps !== null && d.steps < 10000 ? 10000 : null),
    round: (v) => ceilTo(v, 500), fmt: (v) => `${Math.round(v).toLocaleString()} /day` },
  { key: "sleep", label: "Sleep per night", ideal: (d) => (d.sleep && (d.sleep < 7.5 || d.sleep > 8.5) ? 8 : null),
    round: (v, d) => (d.sleep < 8 ? ceilTo(v, 0.25) : floorTo(v, 0.25)), fmt: (v) => `${v} h` },
  { key: "sleepVar", label: "Bedtime consistency", ideal: (d) => (d.sleepVar && d.sleepVar > 20 ? 20 : null),
    round: (v) => [120, 75, 45, 20].find((o) => o <= v + 1e-9) ?? 20, fmt: (v) => SLEEPVAR_LABELS[v] || `±${Math.round(v)} min` },
  { key: "bodyfat", label: "Body fat", ideal: (d) => { const t = d.sex === "male" ? 15 : 23; return d.bodyfat && d.bodyfat > t ? t : null; },
    round: (v) => floorTo(v, 0.5), fmt: (v) => `${v}%` },
  { key: "waist", label: "Waist", ideal: (d) => (d.waist && d.whtr > 0.47 ? 0.47 * d.height : null),
    round: (v) => (waistInInches() ? floorTo(v / 2.54, 0.5) * 2.54 : floorTo(v, 0.5)),
    fmt: (v) => (waistInInches() ? `${round1(v / 2.54)} in` : `${round1(v)} cm`),
    toForm: (v) => String(waistInInches() ? round1(v / 2.54) : round1(v)) },
  { key: "weight", label: "Weight", ideal: (d) => (d.bmi > 24 ? 24 * Math.pow(d.height / 100, 2) : null),
    round: (v) => floorTo(v, 0.5), fmt: (v, d) => `${v} kg (BMI ${(v / Math.pow(d.height / 100, 2)).toFixed(1)})` },
];

/* Test results that drive VO2max. Ideal = the result that would give an "excellent" VO2max
   (average for someone 15 years younger). Computed on the adjusted profile (new resting HR, weight). */
const vo2Goal = (d) => vo2Norm(d.age - 15, d.sex);
const TEST_TARGETS = [
  { key: "raceTime", label: "Race time",
    ideal: (d) => (d.raceDist && d.raceTime && raceVo2(d.raceDist, d.raceTime) < vo2Goal(d)
      ? solveMonotone((s) => raceVo2(d.raceDist, s), vo2Goal(d), 60, 8 * 3600) : null),
    round: (v) => Math.floor(v), fmt: (v, d) => `${fmtDuration(v)} for ${d.raceDist} km (${fmtPace(v / d.raceDist)})`, toForm: fmtDuration },
  { key: "runTime", label: "Steady run",
    ideal: (d) => (d.runDist && d.runTime && d.runHr && runVo2(d, d.runTime) < vo2Goal(d) && d.runHr > d.rhr
      ? solveMonotone((s) => runVo2(d, s), vo2Goal(d), 60, 8 * 3600) : null),
    round: (v) => Math.floor(v), fmt: (v, d) => `${fmtDuration(v)} for ${d.runDist} km at ${d.runHr} bpm (${fmtPace(v / d.runDist)})`, toForm: fmtDuration },
  { key: "cooper", label: "Cooper 12-min distance",
    ideal: (d) => (d.cooper && cooperVo2(d.cooper) < vo2Goal(d) ? vo2Goal(d) * 44.73 + 504.9 : null),
    round: (v) => ceilTo(v, 10), fmt: (v) => `${Math.round(v)} m` },
  { key: "walkTime", label: "Rockport 1.6 km walk",
    ideal: (d) => (d.walkTime && d.walkHr && walkVo2(d, d.walkTime) < vo2Goal(d)
      ? solveMonotone((s) => walkVo2(d, s), vo2Goal(d), 300, 3600) : null),
    round: (v) => Math.floor(v), fmt: (v) => fmtDuration(v), toForm: fmtDuration },
];

/** Moves every improvable input a fraction t (0..1) of the way to its ideal value. */
function applyTargets(orig, t, doRound) {
  const d = { ...orig };
  const step = (f, base) => {
    const ideal = f.ideal(base);
    if (ideal === null || !Number.isFinite(ideal)) return;
    const v = orig[f.key] + t * (ideal - orig[f.key]);
    d[f.key] = doRound ? f.round(v, orig) : v;
  };
  LIFESTYLE_TARGETS.forEach((f) => step(f, orig));
  if (orig.smoke === "current" && t > 0) d.smoke = "former";
  deriveInputs(d);
  // Test targets are worked out against the improved profile, then applied.
  const base = { ...d };
  TEST_TARGETS.forEach((f) => step(f, base));
  return deriveInputs(d);
}

function findTargets(orig, years) {
  const goalFit = Math.max(20, orig.age - years);
  const goalBody = orig.age - years;
  const gap = (d) => { const r = computeAll(d); return Math.max(r.fa.total - goalFit, r.ba.total - goalBody); };

  let status, t;
  if (gap(orig) <= 0) { status = "already"; t = 0; }
  else if (gap(applyTargets(orig, 1, false)) > 0) { status = "unreachable"; t = 1; }
  else {
    status = "ok";
    let lo = 0, hi = 1;
    for (let i = 0; i < 40; i++) {
      const mid = (lo + hi) / 2;
      if (gap(applyTargets(orig, mid, false)) > 0) lo = mid; else hi = mid;
    }
    t = hi;
  }
  const target = applyTargets(orig, t, true);
  // The most years younger reachable if everything entered were at "excellent" levels
  const best = computeAll(applyTargets(orig, 1, false));
  const fitRoom = best.fa.total <= 20 ? Infinity : orig.age - best.fa.total;
  const maxYears = clamp(Math.floor(Math.min(fitRoom, orig.age - best.ba.total) + 1e-9), 0, MAX_YEARS_YOUNGER);
  return { status, years, goalFit, goalBody, target, maxYears, now: computeAll(orig), after: computeAll(target) };
}

function renderTargets(orig, res) {
  const { target, now, after } = res;
  const rows = [];
  const fields = [...TEST_TARGETS, ...LIFESTYLE_TARGETS];
  fields.forEach((f) => {
    if (orig[f.key] === null || orig[f.key] === undefined) return;
    const changed = Math.abs(target[f.key] - orig[f.key]) > 1e-6;
    rows.push(`<tr><td>${f.label}</td><td>${f.fmt(orig[f.key], orig)}</td>
      <td class="${changed ? "better" : "keep"}">${changed ? f.fmt(target[f.key], orig) : "keep as is ✓"}</td></tr>`);
  });
  if (orig.smoke !== "never") {
    rows.push(`<tr><td>Smoking</td><td>${orig.smoke}</td><td class="${orig.smoke === "current" ? "better" : "keep"}">${orig.smoke === "current" ? "quit" : "keep as is ✓"}</td></tr>`);
  }
  rows.push(`<tr><td><strong>VO₂max (result)</strong></td><td>${round1(now.v.vo2)}</td><td class="${after.v.vo2 > now.v.vo2 + 0.05 ? "better" : "keep"}">${round1(after.v.vo2)}</td></tr>`);
  rows.push(`<tr><td><strong>Fitness Age (result)</strong></td><td>${Math.round(now.fa.total)}</td><td class="better">${Math.round(after.fa.total)}</td></tr>`);
  rows.push(`<tr><td><strong>Body Age (result)</strong></td><td>${round1(now.ba.total)}</td><td class="better">${round1(after.ba.total)}</td></tr>`);
  $("targetTable").querySelector("tbody").innerHTML = rows.join("");

  $("targetTitle").textContent = `Targets to be ${res.years} year${res.years === 1 ? "" : "s"} younger`;
  const goalTxt = `Goal: Fitness Age ≤ <strong>${Math.round(res.goalFit)}</strong> and Body Age ≤ <strong>${round1(res.goalBody)}</strong> (your age is ${round1(orig.age)}).`;
  $("targetSummary").innerHTML = goalTxt + " " + ({
    already: "You're already there on both, so these are your current values. Keep it up!",
    ok: "These are the smallest balanced improvements that get you there: every metric that isn't already excellent moves the same share of the way toward excellent.",
    unreachable: "<span class='warnnote'>Even excellent values for everything you entered don't quite reach the goal. These targets are the best possible with the factors you filled in. Entering the missing factors (or a real max HR) gives more room.</span>",
  })[res.status];

  const notes = [];
  if (!now.v.hasPerformance) notes.push("Add a run, race or test in Profile → Fitness tests to get a pace/time target for VO₂max.");
  const missing = now.ba.factors.filter((x) => x.missing).map((x) => x.name);
  if (missing.length) notes.push(`Not included because they're empty: ${missing.join(", ")}.`);
  notes.push("Performance targets are worked out with your new resting HR and weight.");
  notes.push(res.maxYears > 0
    ? `With everything you entered at excellent levels, the most you could reach is about ${res.maxYears} year${res.maxYears === 1 ? "" : "s"} younger (the picker goes up to ${MAX_YEARS_YOUNGER}).`
    : "With the factors you entered, even excellent values don't get you below your calendar age yet; fill in more factors.");
  $("targetNotes").textContent = notes.join(" ");

  $("targetCard").hidden = false;
  $("targetCard").scrollIntoView({ behavior: "smooth", block: "start" });
}

let lastTargets = null;

$("targetBtn").addEventListener("click", () => {
  const r = calculate(false);
  if (!r) return;
  lastTargets = findTargets(r.d, Number($("targetYears").value) || 2);
  renderTargets(r.d, lastTargets);
  // Mark the options that are out of reach with the current values
  [...$("targetYears").options].forEach((o) => {
    const n = Number(o.value);
    o.textContent = `${n} year${n === 1 ? "" : "s"} younger` + (n === MAX_YEARS_YOUNGER ? " (max)" : "") +
      (n > lastTargets.maxYears ? " (out of reach)" : "");
  });
});

/* Activity level (Jackson PA-R 0–7) derived from weekly cardio minutes */
function parFromMinutes(easy, hard, steps) {
  if (hard > 180) return 7;
  if (hard >= 90) return 6;
  if (hard > 0) return 5;
  if (easy > 180) return 4;
  if (easy >= 60) return 3;
  if (easy > 0) return 2;
  return steps !== null && steps < 3000 ? 0 : 1;
}

/** Kept for older callers: the activity level is now always derived from the daily log. */
function syncActivityLevel() {}

function showAge() {
  const a = ageFromDob($("dob").value);
  $("ageInfo").textContent = a ? `You are ${a.toFixed(1)} years old.` : "Your age is calculated from this.";
}

function updateProfileSummary() {
  const a = ageFromDob($("dob").value);
  const parts = [];
  if (a) parts.push(`${Math.floor(a)} y`);
  if (num("height")) parts.push(`${num("height")} cm`);
  if (num("weight")) parts.push(`${num("weight")} kg`);
  $("profileSummary").textContent = parts.length ? parts.join(" · ") : "Fill this in first";
}

$("dob").addEventListener("input", showAge);
$("form").addEventListener("submit", (e) => e.preventDefault());
$("form").addEventListener("change", () => { save(); updateProfileSummary(); });
$("resetBtn").addEventListener("click", () => {
  if (!confirm("Clear your profile and fitness tests? (Your daily log is kept.)")) return;
  $("form").reset();
  save(); // saves the empty form, so a signed-in Google sync clears it on other devices too
  showAge();
  updateProfileSummary();
});

restore();
showAge();
updateProfileSummary();
// Open the profile section if it hasn't been filled in yet
if (!$("dob").value || !num("height") || !num("weight")) document.querySelector("#tab-profile details.fold").open = true;
