"use strict";
/* ============================================================
   Chest strap over Web Bluetooth (Chrome on Android / desktop, or Bluefy on iPhone).

   Uses the standard Bluetooth "Heart Rate" service (0x180D) that all Bluetooth
   chest straps implement, including Decathlon's. Each notification carries the
   heart rate and, on most straps, the exact time between beats (RR intervals),
   which is what HRV (RMSSD) is calculated from.

   Nothing leaves the phone: the page talks to the strap directly.
   ============================================================ */
const HRM = {
  device: null,
  char: null,
  hr: null,
  peak: null,
  lastBeat: 0,
  listeners: new Set(),
  manualDisconnect: false,
};

const bluetoothSupported = () => !!(navigator.bluetooth && navigator.bluetooth.requestDevice);

/** Parses a Heart Rate Measurement (0x2A37) notification. */
function parseHeartRate(dv) {
  const flags = dv.getUint8(0);
  let i = 1;
  const hr = flags & 0x01 ? dv.getUint16(i, true) : dv.getUint8(i);
  i += flags & 0x01 ? 2 : 1;
  const contactSupported = !!(flags & 0x04);
  const contact = contactSupported ? !!(flags & 0x02) : null;
  if (flags & 0x08) i += 2; // energy expended
  const rr = [];
  if (flags & 0x10) {
    for (; i + 1 < dv.byteLength; i += 2) rr.push((dv.getUint16(i, true) / 1024) * 1000); // 1/1024 s → ms
  }
  return { hr, rr, contact };
}

function onHrNotification(ev) {
  const m = parseHeartRate(ev.target.value);
  if (!m.hr) return;
  HRM.hr = m.hr;
  HRM.lastBeat = Date.now();
  if (m.contact !== false) HRM.peak = Math.max(HRM.peak || 0, m.hr);
  HRM.listeners.forEach((fn) => fn(m));
  updatePill();
}

const BAND_NAME_PREFIXES = ["Mi Smart Band", "Mi Band", "Xiaomi Smart Band", "Smart Band", "Redmi"];

async function connectStrap() {
  if (HRM.char && HRM.device && HRM.device.gatt.connected) return;
  if (!bluetoothSupported()) {
    throw new Error("This browser can't use Bluetooth. Open the site in Chrome on Android or on a computer (or the Bluefy app on iPhone).");
  }
  if (!HRM.device) {
    // Shows Chrome's device picker. Straps announce the heart-rate service; Mi / Xiaomi bands
    // usually don't (even with heart rate sharing on), so they are also matched by name.
    HRM.device = await navigator.bluetooth.requestDevice({
      filters: [{ services: ["heart_rate"] }, ...BAND_NAME_PREFIXES.map((namePrefix) => ({ namePrefix }))],
      optionalServices: ["heart_rate"],
    });
    HRM.device.addEventListener("gattserverdisconnected", onStrapDisconnected);
  }
  HRM.manualDisconnect = false;
  const server = await HRM.device.gatt.connect();
  let svc;
  try { svc = await server.getPrimaryService("heart_rate"); } catch (e) {
    const name = HRM.device.name || "This device";
    HRM.device.gatt.disconnect();
    HRM.device = null;
    throw new Error(`${name} connected but isn't sharing heart rate. On the band, turn on heart rate sharing (on some bands it only works during a workout: start one, e.g. "Freestyle"), then try again.`);
  }
  HRM.char = await svc.getCharacteristic("heart_rate_measurement");
  HRM.char.addEventListener("characteristicvaluechanged", onHrNotification);
  await HRM.char.startNotifications();
  updatePill();
}

async function onStrapDisconnected() {
  HRM.char = null;
  HRM.hr = null;
  updatePill();
  if (HRM.manualDisconnect || !HRM.device) return;
  // Brief dropouts are common (phone sleeps, strap moves): try to reconnect a few times
  for (let attempt = 0; attempt < 3 && !HRM.manualDisconnect; attempt++) {
    await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
    try { await connectStrap(); return; } catch (_) { /* retry */ }
  }
  HRM.listeners.forEach((fn) => fn({ disconnected: true }));
}

function disconnectStrap() {
  HRM.manualDisconnect = true;
  if (HRM.device && HRM.device.gatt.connected) HRM.device.gatt.disconnect();
  HRM.char = null;
  HRM.hr = null;
  updatePill();
}

function strapErrorMessage(err) {
  if (!err) return "";
  if (err.name === "NotFoundError") return ""; // user closed the device picker
  if (err.name === "SecurityError") return "Bluetooth needs the secure (https) version of the site.";
  if (err.name === "NetworkError") return "Couldn't connect. For a chest strap: wet the pads and close Strava / Decathlon Coach. For a Mi Band: keep heart rate sharing on and the band close to the phone, then try again.";
  return err.message || "Couldn't connect to the strap.";
}

/* ---------- Keep the screen on during readings ---------- */
let wakeLock = null;
async function keepScreenOn(on) {
  try {
    if (on && "wakeLock" in navigator && !wakeLock) {
      wakeLock = await navigator.wakeLock.request("screen");
      wakeLock.addEventListener("release", () => { wakeLock = null; });
    } else if (!on && wakeLock) {
      await wakeLock.release();
      wakeLock = null;
    }
  } catch (_) { /* not critical */ }
}

/* ---------- Live badge: HR, zone and session peak ---------- */
function strapZones() {
  const w = weeklyInputs();
  const age = ageFromDob(w.dob) || 35;
  const rhr = parseFloat(w.rhr) || 60;
  const max = parseFloat(w.hrmax) || 208 - 0.7 * age;
  return { rhr, max };
}
function zoneFor(hr) {
  const { rhr, max } = strapZones();
  const p = (hr - rhr) / (max - rhr);
  if (p < 0.5) return "Resting / very easy";
  if (p < 0.6) return "Zone 1";
  if (p < 0.7) return "Zone 2";
  if (p < 0.8) return "Zone 3";
  if (p < 0.9) return "Zone 4";
  return "Zone 5";
}

function updatePill() {
  const connected = !!(HRM.char && HRM.device && HRM.device.gatt.connected);
  $("hrPill").hidden = !connected;
  if (!connected) return;
  $("pillHr").textContent = HRM.hr || "--";
  $("pillZone").textContent = HRM.hr ? zoneFor(HRM.hr) : "waiting for signal…";
  $("pillPeak").textContent = HRM.peak ? `peak ${HRM.peak}` : "";
  updatePeakHint();
}
$("pillClose").addEventListener("click", () => {
  if (confirm("Disconnect the chest strap?")) disconnectStrap();
});

/** Offers the session peak as max HR when it's higher than what's entered. */
function updatePeakHint() {
  const hint = $("peakHint");
  const current = num("hrmax");
  if (!HRM.peak || HRM.peak < 140 || (current && HRM.peak <= current)) { hint.hidden = true; return; }
  hint.hidden = false;
  hint.innerHTML = `Highest HR from your strap this session: <strong>${HRM.peak} bpm</strong>. <button type="button" class="link" id="usePeakBtn">Use as max HR</button>`;
  $("usePeakBtn").onclick = () => {
    $("hrmax").value = HRM.peak;
    save();
    hint.hidden = true;
  };
}

/* ---------- HRV maths ---------- */
/** Removes missed/extra beats: anything outside 300–2000 ms or >20% away from the local median. */
function cleanRR(rr) {
  const ok = rr.map((x, i) => {
    if (x < 300 || x > 2000) return false;
    const win = rr.slice(Math.max(0, i - 5), i + 6).filter((v) => v >= 300 && v <= 2000).sort((a, b) => a - b);
    const med = win[Math.floor(win.length / 2)];
    return Math.abs(x - med) / med <= 0.2;
  });
  return { ok, kept: rr.filter((_, i) => ok[i]) };
}
/** RMSSD using only pairs of neighbouring beats that both passed cleaning. */
function rmssd(rr, ok) {
  const sq = [];
  for (let i = 1; i < rr.length; i++) if (ok[i] && ok[i - 1]) sq.push(Math.pow(rr[i] - rr[i - 1], 2));
  return sq.length >= 20 ? Math.sqrt(sq.reduce((a, b) => a + b, 0) / sq.length) : null;
}

/* ---------- Morning reading (Daily readiness) ---------- */
const SETTLE_SECONDS = 15;
let measure = null;

function stopMeasure() {
  if (!measure) return;
  clearInterval(measure.timer);
  HRM.listeners.delete(measure.listener);
  keepScreenOn(false);
  measure = null;
}

async function startMeasure() {
  $("measurePanel").hidden = false;
  $("measureBtn").disabled = true;
  $("measureStats").textContent = "";
  $("measurePhase").textContent = "Connecting to your strap…";
  $("measureBar").style.width = "0%";
  try {
    await connectStrap();
  } catch (err) {
    const msg = strapErrorMessage(err);
    $("measurePanel").hidden = !msg;
    $("measurePhase").textContent = msg;
    $("measureBtn").disabled = false;
    return;
  }
  keepScreenOn(true);
  const length = Number($("measureLen").value) || 120;
  measure = { start: Date.now(), length, rr: [], hrs: [], packets: [], noContact: 0, hidden: false };
  measure.listener = (m) => {
    if (m.disconnected) { finishMeasure("The strap disconnected. Check it's snug and the pads are wet, then try again."); return; }
    $("measureHr").textContent = m.hr;
    if (!measure || (Date.now() - measure.start) / 1000 < SETTLE_SECONDS) return;
    measure.packets.push({ t: Date.now() - measure.start, hr: m.hr, rr: m.rr, contact: m.contact });
    if (m.contact === false) { measure.noContact++; return; }
    measure.hrs.push(m.hr);
    measure.rr.push(...m.rr);
  };
  HRM.listeners.add(measure.listener);
  measure.timer = setInterval(() => {
    if (!measure) return;
    if (document.hidden) measure.hidden = true;
    const t = (Date.now() - measure.start) / 1000;
    if (t < SETTLE_SECONDS) {
      $("measurePhase").textContent = `Settling… lie still and breathe normally (${Math.ceil(SETTLE_SECONDS - t)} s)`;
      $("measureBar").style.width = "0%";
      return;
    }
    const rec = t - SETTLE_SECONDS;
    const left = Math.max(0, Math.ceil(measure.length - rec));
    $("measurePhase").textContent = `Measuring… ${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")} left. Stay still.`;
    $("measureBar").style.width = Math.min(100, (rec / measure.length) * 100) + "%";
    $("measureStats").textContent = `${measure.rr.length} beats recorded${measure.noContact ? " · poor skin contact detected, wet the pads" : ""}`;
    if (rec >= measure.length) finishMeasure();
  }, 250);
}

function finishMeasure(errorMsg) {
  const m = measure;
  stopMeasure();
  $("measureBtn").disabled = false;
  if (!m) return;
  if (errorMsg) { $("measurePhase").textContent = errorMsg; return; }
  $("measureBar").style.width = "100%";
  lastReading = m;

  const { ok, kept } = cleanRR(m.rr);
  let rhr = null, hrv = null;
  if (kept.length >= 30) {
    rhr = Math.round(60000 / (kept.reduce((a, b) => a + b, 0) / kept.length));
    hrv = rmssd(m.rr, ok);
  } else if (m.hrs.length) {
    rhr = Math.round(m.hrs.reduce((a, b) => a + b, 0) / m.hrs.length);
  }
  if (!rhr) { $("measurePhase").textContent = "No heart rate came through. Wet the pads, check the strap is snug, and try again."; return; }

  const q = rrQuality(m, ok, kept, hrv);
  const trusted = hrv && !q.flags.length;
  $("dRhr").value = rhr;
  $("dHrv").value = trusted ? Math.round(hrv) : "";
  $("measureHr").textContent = rhr;

  let msg = `<strong>Done.</strong> Resting HR <strong>${rhr} bpm</strong>`;
  if (trusted) {
    msg += `, HRV (RMSSD) <strong>${Math.round(hrv)} ms</strong> <span class="muted">(≈ ${appScore(hrv)} on the 0–100 scale apps like Elite HRV show)</span>. Both filled in below.`;
  } else {
    msg += " filled in below.";
  }
  msg += " Add your sleep and how you feel, then press <strong>Save &amp; get readiness</strong>.";
  $("measurePhase").innerHTML = msg;

  const notes = [];
  const quality = m.rr.length ? Math.round((kept.length / m.rr.length) * 100) : 0;
  if (!m.rr.length) notes.push("Your strap didn't send beat-to-beat timing, so HRV couldn't be measured. Resting HR is the average over the reading.");
  else if (!hrv) notes.push("Not enough clean beats for HRV. Try again lying completely still.");
  else if (trusted) {
    notes.push(`${kept.length} clean beats (${quality}% usable).`);
    if (quality < 85) notes.push("Quite a few irregular beats were removed (movement or poor contact). The HRV value may be less reliable.");
  }
  if (m.hidden) notes.push("The screen was switched off or the app was left during the reading, so there may be gaps.");
  $("measureStats").textContent = notes.join(" ");

  // Untrusted HRV: explain why and let the user decide
  const warn = $("hrvWarn");
  if (hrv && !trusted) {
    warn.hidden = false;
    warn.innerHTML = `<strong>HRV not filled in.</strong> Your strap's beat-to-beat timing looks smoothed, so the HRV it gives (${Math.round(hrv)} ms) is probably far too low and would wrongly pull your readiness down:
      <ul>${q.flags.map((f) => `<li>${esc(f)}</li>`).join("")}</ul>
      Resting HR is still accurate. Your readiness score will use resting HR, sleep and how you feel instead.
      For real HRV, use HRV4Training's camera reading or a strap with precise beat timing (e.g. Polar H10).
      <div class="actions"><button type="button" class="secondary small" id="useHrvAnyway">Use ${Math.round(hrv)} ms anyway</button></div>`;
    $("useHrvAnyway").onclick = () => {
      $("dHrv").value = Math.round(hrv);
      warn.innerHTML = `HRV ${Math.round(hrv)} ms filled in at your request. It may be unreliable.`;
    };
  } else {
    warn.hidden = true;
  }
  renderDiagnostics(m, kept, hrv, q);
}

/* ---------- Beat-timing quality checks and diagnostics ---------- */
let lastReading = null;

/** 0–100 "HRV score" on a log scale, like the headline number in Elite HRV: ln(RMSSD) × 100/6.5.
    (Checked against Elite HRV: RMSSD 5.02 ms → ln 1.61 → score 25.) */
const appScore = (rmssdMs) => Math.round(Math.log(rmssdMs) * (100 / 6.5));

/**
 * Looks for signs that the strap smooths or rounds beat timing instead of sending each exact beat.
 * Such straps give accurate heart rate but a falsely low HRV.
 */
function rrQuality(m, ok, kept, hrv) {
  const q = { flags: [] };
  if (!m.rr.length) return q;
  const inRange = m.rr.map((x) => x >= 300 && x <= 2000);
  q.rawRmssd = rmssd(m.rr, inRange);
  q.meanRR = kept.length ? kept.reduce((a, b) => a + b, 0) / kept.length : NaN;
  q.sdnn = kept.length > 1 ? Math.sqrt(kept.reduce((a, x) => a + (x - q.meanRR) ** 2, 0) / (kept.length - 1)) : NaN;
  q.repeats = 0;
  for (let i = 1; i < m.rr.length; i++) if (m.rr[i] === m.rr[i - 1]) q.repeats++;
  const steps = [...new Set(m.rr.map((x) => Math.round(x * 100) / 100))].sort((a, b) => a - b);
  q.minStep = Infinity;
  for (let i = 1; i < steps.length; i++) q.minStep = Math.min(q.minStep, steps[i] - steps[i - 1]);
  q.distinct = steps.length;
  q.withRR = m.packets.filter((p) => p.rr.length).length;

  if (m.rr.length < 30 || !hrv) return q;
  // 1. Coarse values: real beat timing comes in ~1 ms steps (1/1024 s); big steps mean rounding
  if (q.minStep > 5) q.flags.push(`Beat timings come in coarse steps of ${q.minStep.toFixed(1)} ms instead of about 1 ms, so the strap is rounding them.`);
  // 2. Repeats: the same exact value over and over means the strap resends old values
  if (q.repeats > m.rr.length * 0.1) q.flags.push(`${q.repeats} of ${m.rr.length} beats repeat the previous value exactly, so the strap is resending timings.`);
  // 3. Too smooth: beat-to-beat change (RMSSD) tiny while overall variation (SDNN) is normal
  if (hrv < 12 && q.sdnn / hrv > 3) q.flags.push(`Beat-to-beat change (RMSSD ${hrv.toFixed(1)} ms) is tiny compared with the overall variation (SDNN ${q.sdnn.toFixed(1)} ms). Real hearts rarely look like this; it's typical of a strap that averages beats together.`);
  return q;
}

function renderDiagnostics(m, kept, hrv, q) {
  const box = $("measureDiag");
  if (!m.rr.length) { box.hidden = true; return; }
  const f = (v, d = 1) => (Number.isFinite(v) ? v.toFixed(d) : "—");
  const rows = [
    ["Beat timing check", q.flags.length ? `⚠ looks smoothed (${q.flags.length} warning${q.flags.length > 1 ? "s" : ""})` : hrv ? "✓ looks precise" : "—"],
    ["Packets from strap", `${m.packets.length} (${q.withRR} with beat timing)`],
    ["Beats received", m.rr.length],
    ["Beats removed as irregular", `${m.rr.length - kept.length} (${f(((m.rr.length - kept.length) / m.rr.length) * 100, 0)}%)`],
    ["Identical back-to-back values", q.repeats],
    ["Smallest step between values", `${f(q.minStep, 2)} ms (${q.distinct} different values)`],
    ["Average beat interval", `${f(q.meanRR, 0)} ms (= ${f(60000 / q.meanRR, 0)} bpm)`],
    ["RMSSD after filtering", `${f(hrv)} ms`],
    ["RMSSD without filtering", `${f(q.rawRmssd)} ms`],
    ["SDNN", `${f(q.sdnn)} ms`],
    ["ln(RMSSD)", f(hrv ? Math.log(hrv) : NaN, 2)],
    ["App-style HRV score (0–100)", hrv ? appScore(hrv) : "—"],
  ];
  $("measureDiagTable").innerHTML = rows.map(([k, v]) => `<tr><td>${esc(k)}</td><td class="num">${esc(String(v))}</td></tr>`).join("");
  box.hidden = false;
}

$("measureCsv").addEventListener("click", () => {
  if (!lastReading) return;
  const lines = ["time_ms,heart_rate_bpm,rr_ms,skin_contact"];
  lastReading.packets.forEach((p) => {
    const c = p.contact === null ? "" : p.contact ? "yes" : "no";
    if (!p.rr.length) lines.push(`${p.t},${p.hr},,${c}`);
    p.rr.forEach((r) => lines.push(`${p.t},${p.hr},${r.toFixed(2)},${c}`));
  });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([lines.join("\n")], { type: "text/csv" }));
  a.download = `hrv-reading-${dayKey()}-${new Date().toTimeString().slice(0, 5).replace(":", "")}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});

$("measureBtn").addEventListener("click", startMeasure);
$("measureCancel").addEventListener("click", () => {
  stopMeasure();
  $("measureBtn").disabled = false;
  $("measurePanel").hidden = true;
});

/* ---------- Guided Rockport walk test ---------- */
let walk = null;

async function openWalk() {
  $("walkPanel").hidden = false;
  $("walkMsg").textContent = "Connecting to your strap…";
  try {
    await connectStrap();
  } catch (err) {
    const msg = strapErrorMessage(err);
    $("walkPanel").hidden = !msg;
    $("walkMsg").textContent = msg;
    return;
  }
  $("walkMsg").textContent = "Measure 1.6 km first (4 laps of a 400 m track, or use a map). Tap Start as you begin walking and Finish when you reach 1.6 km.";
  $("walkStart").hidden = false;
  $("walkFinish").hidden = true;
  $("walkTimer").textContent = "0:00";
  walk = { start: null, recent: [] };
  walk.listener = (m) => {
    if (m.disconnected) { $("walkMsg").textContent = "The strap disconnected. Your timer is still running; reconnect by tapping the walk button again after the test."; return; }
    $("walkHrLive").textContent = m.hr;
    walk.recent.push({ t: Date.now(), hr: m.hr });
    walk.recent = walk.recent.filter((x) => Date.now() - x.t < 6000);
  };
  HRM.listeners.add(walk.listener);
}

function closeWalk() {
  if (walk) { clearInterval(walk.timer); HRM.listeners.delete(walk.listener); }
  walk = null;
  keepScreenOn(false);
}

$("walkStrapBtn").addEventListener("click", openWalk);
$("walkStart").addEventListener("click", () => {
  if (!walk) return;
  walk.start = Date.now();
  keepScreenOn(true);
  $("walkStart").hidden = true;
  $("walkFinish").hidden = false;
  $("walkMsg").textContent = "Walk as fast as you can without running. Tap Finish at 1.6 km.";
  walk.timer = setInterval(() => {
    const s = Math.floor((Date.now() - walk.start) / 1000);
    $("walkTimer").textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  }, 250);
});
$("walkFinish").addEventListener("click", () => {
  if (!walk || !walk.start) return;
  const secs = Math.round((Date.now() - walk.start) / 1000);
  const hrs = walk.recent.map((x) => x.hr);
  const finishHr = hrs.length ? Math.round(hrs.reduce((a, b) => a + b, 0) / hrs.length) : HRM.hr;
  closeWalk();
  $("walkTime").value = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}`;
  if (finishHr) $("walkHr").value = finishHr;
  save();
  $("walkStart").hidden = true;
  $("walkFinish").hidden = true;
  $("walkMsg").innerHTML = `<strong>Done:</strong> ${$("walkTime").value} with a finish HR of ${finishHr || "?"} bpm. Filled in below. Press <strong>Calculate</strong> to update your VO₂max.`;
});
$("walkCancel").addEventListener("click", () => { closeWalk(); $("walkPanel").hidden = true; });

/* ---------- Setup ---------- */
document.addEventListener("visibilitychange", () => {
  // The screen lock is dropped when the page is hidden; take it again on return during a reading
  if (document.visibilityState === "visible" && (measure || (walk && walk.start))) keepScreenOn(true);
});
$("hrmax").addEventListener("input", updatePeakHint);

if (!bluetoothSupported()) {
  document.querySelectorAll(".strap-only").forEach((b) => { b.disabled = true; });
  $("strapHint").textContent = "Measuring with your chest strap needs Chrome on Android or a computer (on iPhone, use the Bluefy browser app). You can still type the values in below.";
}
