"use strict";
/* ============================================================
   HRV from the phone camera (photoplethysmography, PPG).

   A fingertip over the rear camera, lit by the flash, gets slightly darker each time
   a pulse of blood arrives. We average the colour of every video frame, find each pulse,
   and measure the time between pulses (the same RR intervals a chest strap sends).

   Timing precision: cameras deliver ~30 frames/s (one every 33 ms), too coarse for HRV.
   Like HRV4Training, we interpolate the signal (Catmull-Rom spline to 100 Hz) and place
   each beat at the steepest point of the pulse upstroke, refined between samples with a
   parabola. This gives timing accurate to a few milliseconds when the signal is clean.

   Not a validated medical method; the quality checks decide whether HRV is filled in.
   ============================================================ */
const cameraSupported = () => !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);

const CAM_SETTLE_S = 5;       // after the finger is detected, let exposure and blood flow settle
const CAM_FS = 100;           // resampling rate for analysis (Hz)
// The raw precision estimate assumes independent noise per sample; resampled camera noise isn't,
// so the true timing error is larger. Calibrated on simulated finger signals (30/60 fps, varied noise).
const CAM_SIGMA_CAL = 4.3;
const CAM_MAX_CORRECTION = 0.3; // trust HRV only if noise accounts for ≤ 30% of the raw RMSSD
const CAM_MAX_SIGMA = 15;       // ...and beat timing is within ±15 ms
const CAM_MIN_FINISH_S = 45;    // "Finish now" becomes available after this much clean signal
const FLASH_KEY = "fitness-age-lab-camflash";
let cam = null;

/* ---------- Signal processing ---------- */
/** Catmull-Rom spline resampling of irregular samples onto a uniform grid. */
function resampleSpline(times, vals, fs) {
  const n = Math.floor(((times[times.length - 1] - times[0]) / 1000) * fs);
  const out = new Float64Array(Math.max(0, n));
  let j = 0;
  for (let i = 0; i < n; i++) {
    const t = times[0] + (i * 1000) / fs;
    while (j < times.length - 2 && times[j + 1] < t) j++;
    const p0 = vals[Math.max(0, j - 1)], p1 = vals[j], p2 = vals[j + 1], p3 = vals[Math.min(vals.length - 1, j + 2)];
    const u = (t - times[j]) / (times[j + 1] - times[j] || 1);
    out[i] = 0.5 * (2 * p1 + (-p0 + p2) * u + (2 * p0 - 5 * p1 + 4 * p2 - p3) * u * u + (-p0 + 3 * p1 - 3 * p2 + p3) * u * u * u);
  }
  return out;
}

/** Centered moving average (window w samples). */
function movAvg(x, w) {
  const n = x.length, out = new Float64Array(n), half = Math.max(1, Math.floor(w / 2));
  const pre = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) pre[i + 1] = pre[i] + x[i];
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - half), b = Math.min(n, i + half + 1);
    out[i] = (pre[b] - pre[a]) / (b - a);
  }
  return out;
}

/** Finds beat times (ms) in one continuous stretch of samples. */
function detectBeats(times, vals) {
  if (times.length < 30 || (times[times.length - 1] - times[0]) < 5000) return [];
  const x = resampleSpline(times, vals, CAM_FS);
  // Band-pass: light smoothing (~40 ms) minus a 0.8 s baseline; inverted so a pulse arrival goes up
  const lp = movAvg(x, 4), base = movAvg(x, Math.round(0.8 * CAM_FS));
  const y = new Float64Array(x.length);
  for (let i = 0; i < x.length; i++) y[i] = -(lp[i] - base[i]);

  // Dominant pulse period from autocorrelation (lags 0.33–1.5 s, i.e. 40–180 bpm)
  let best = 0, period = CAM_FS;
  for (let lag = Math.round(0.33 * CAM_FS); lag <= Math.round(1.5 * CAM_FS); lag++) {
    let s = 0;
    for (let i = 0; i + lag < y.length; i++) s += y[i] * y[i + lag];
    s /= (y.length - lag);
    if (s > best) { best = s; period = lag; }
  }

  // Beat = steepest upstroke: peaks of the derivative, at least ~0.45 periods apart
  const d = new Float64Array(y.length);
  for (let i = 1; i < y.length - 1; i++) d[i] = (y[i + 1] - y[i - 1]) / 2;
  const w = Math.max(5, Math.round(0.45 * period));
  const cand = [];
  for (let i = w; i < d.length - w; i++) {
    if (d[i] <= 0) continue;
    let isMax = true;
    for (let k = i - w; k <= i + w; k++) if (d[k] > d[i]) { isMax = false; break; }
    if (isMax) cand.push(i);
  }
  if (!cand.length) return [];
  const amps = cand.map((i) => d[i]).sort((a, b) => a - b);
  const thr = 0.35 * amps[Math.floor(amps.length / 2)];
  const beats = cand.filter((i) => d[i] > thr);

  // Precise timing by template matching: average all pulses into one template, then slide it over
  // each pulse and take the best-matching shift (refined between samples with a parabola).
  // Using the whole pulse shape is far less sensitive to noise than timing a single upstroke point.
  const pre = Math.round(Math.min(0.25 * CAM_FS, 0.35 * period));
  const post = Math.round(Math.min(0.45 * CAM_FS, 0.6 * period));
  const S = Math.round(0.08 * CAM_FS);
  const full = beats.filter((i) => i - pre - S >= 0 && i + post + S < y.length);
  if (full.length < 5) return beats.map((i) => times[0] + (i * 1000) / CAM_FS);
  const L = pre + post + 1;
  const tpl = new Float64Array(L);
  full.forEach((i) => { for (let k = 0; k < L; k++) tpl[k] += y[i - pre + k]; });
  let tm = 0;
  for (let k = 0; k < L; k++) { tpl[k] /= full.length; tm += tpl[k]; }
  tm /= L;
  for (let k = 0; k < L; k++) tpl[k] -= tm;
  // Timing precision estimate: residual noise left after fitting the template to each pulse,
  // divided by how steep the template is (a steeper pulse pins its timing down more tightly).
  let resid = 0, nres = 0, E = 0;
  for (let k = 1; k < L - 1; k++) E += ((tpl[k + 1] - tpl[k - 1]) / 2) ** 2;
  const tplE = tpl.reduce((a, v) => a + v * v, 0);
  const out = full.map((i) => {
    const c = [];
    for (let s = -S; s <= S; s++) {
      let acc = 0;
      for (let k = 0; k < L; k++) acc += y[i - pre + s + k] * tpl[k];
      c.push(acc);
    }
    let b = 0;
    for (let k = 1; k < c.length; k++) if (c[k] > c[b]) b = k;
    let off = 0;
    if (b > 0 && b < c.length - 1) {
      const den = c[b - 1] - 2 * c[b] + c[b + 1];
      off = den ? clamp((0.5 * (c[b - 1] - c[b + 1])) / den, -0.5, 0.5) : 0;
    }
    // residual for this pulse at the best integer shift
    const st = i - pre + (b - S);
    let m = 0;
    for (let k = 0; k < L; k++) m += y[st + k];
    m /= L;
    let dot = 0;
    for (let k = 0; k < L; k++) dot += (y[st + k] - m) * tpl[k];
    const a = dot / tplE;
    for (let k = 0; k < L; k++) { resid += (y[st + k] - m - a * tpl[k]) ** 2; nres++; }
    return times[0] + ((i + (b - S) + off) * 1000) / CAM_FS;
  });
  out.sigmaMs = E > 0 ? (Math.sqrt(resid / nres / E) * 1000) / CAM_FS : NaN;
  return out;
}

/** Splits recorded samples into continuous finger-on stretches (no gaps > 250 ms). */
function camSegments(samples) {
  const segs = [];
  let cur = [];
  for (const s of samples) {
    if (!s.rec) { if (cur.length) { segs.push(cur); cur = []; } continue; }
    if (cur.length && s.t - cur[cur.length - 1].t > 250) { segs.push(cur); cur = []; }
    cur.push(s);
  }
  if (cur.length) segs.push(cur);
  return segs.filter((g) => g.length && g[g.length - 1].t - g[0].t >= 6000);
}

/** Full analysis for one colour channel: RR intervals per segment, cleaned, RMSSD, SDNN. */
function analyzeChannel(segs, ch) {
  let all = 0, kept = [], sq = [], sigW = 0, sigN = 0;
  for (const g of segs) {
    const beats = detectBeats(g.map((s) => s.t), g.map((s) => s[ch]));
    if (Number.isFinite(beats.sigmaMs)) { sigW += beats.sigmaMs ** 2 * beats.length; sigN += beats.length; }
    const rr = [];
    for (let i = 1; i < beats.length; i++) rr.push(beats[i] - beats[i - 1]);
    if (rr.length < 3) continue;
    const c = cleanRR(rr);
    all += rr.length;
    kept = kept.concat(c.kept);
    for (let i = 1; i < rr.length; i++) if (c.ok[i] && c.ok[i - 1]) sq.push((rr[i] - rr[i - 1]) ** 2);
  }
  const meanRR = kept.length ? kept.reduce((a, b) => a + b, 0) / kept.length : NaN;
  const sdnn = kept.length > 1 ? Math.sqrt(kept.reduce((a, x) => a + (x - meanRR) ** 2, 0) / (kept.length - 1)) : NaN;
  const rawRmssd = sq.length >= 20 ? Math.sqrt(sq.reduce((a, b) => a + b, 0) / sq.length) : null;
  // Each beat's timing error adds to both neighbouring intervals, inflating RMSSD² by about 2σ²: remove it
  const sigmaMs = sigN ? CAM_SIGMA_CAL * Math.sqrt(sigW / sigN) : NaN;
  const rmssd = rawRmssd && Number.isFinite(sigmaMs) ? Math.sqrt(Math.max(0, rawRmssd ** 2 - 2 * sigmaMs ** 2)) : rawRmssd;
  return {
    ch, all, kept: kept.length, keptFrac: all ? kept.length / all : 0,
    meanRR, hr: meanRR ? 60000 / meanRR : NaN, sdnn, rawRmssd, sigmaMs,
    rmssd: rmssd || null,
    correction: rawRmssd && rmssd ? (rawRmssd - rmssd) / rawRmssd : rawRmssd ? 1 : 0,
  };
}

/* ---------- Camera + frame loop ---------- */
async function openCamera(useFlash) {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { facingMode: { ideal: "environment" }, width: { ideal: 320 }, height: { ideal: 240 }, frameRate: { ideal: 60 } },
  });
  const track = stream.getVideoTracks()[0];
  const video = $("camVideo");
  video.srcObject = stream;
  await video.play();
  let torch = false;
  try {
    const caps = track.getCapabilities ? track.getCapabilities() : {};
    if (useFlash && caps.torch) {
      await track.applyConstraints({ advanced: [{ torch: true }] });
      torch = true;
    }
  } catch (_) { /* no flash control */ }
  return { stream, track, video, torch };
}

function closeCamera() {
  if (!cam) return;
  cam.running = false;
  try { cam.track.applyConstraints({ advanced: [{ torch: false }] }); } catch (_) { /* ignore */ }
  cam.stream.getTracks().forEach((t) => t.stop());
  cam.video.srcObject = null;
  if (cam.strapListener) HRM.listeners.delete(cam.strapListener);
  clearInterval(cam.hrTimer);
  keepScreenOn(false);
}

function camFrame(now, meta) {
  if (!cam || !cam.running) return;
  const t = meta && meta.captureTime ? meta.captureTime : meta && meta.mediaTime ? meta.mediaTime * 1000 : performance.now();
  const ctx = cam.ctx;
  ctx.drawImage(cam.video, 0, 0, 160, 120);
  const px = ctx.getImageData(0, 0, 160, 120).data; // average many pixels: less sensor noise
  let r = 0, g = 0, b = 0;
  for (let i = 0; i < px.length; i += 4) { r += px[i]; g += px[i + 1]; b += px[i + 2]; }
  const n = px.length / 4;
  r /= n; g /= n; b /= n;
  const last = cam.samples[cam.samples.length - 1];
  if (!last || t > last.t + 1) { // skip repeated frames (when frame callbacks aren't available)
    camSample(t, r, g, b);
  }
  if (cam && cam.running) scheduleCamFrame(); // the reading may have just finished
}
function scheduleCamFrame() {
  if (cam.video.requestVideoFrameCallback) cam.video.requestVideoFrameCallback(camFrame);
  else requestAnimationFrame((ts) => camFrame(ts, null));
}

function camSample(t, r, g, b) {
  const on = r > 60 && r > 1.4 * g && r > 1.4 * b; // fingertip lit from behind looks strongly red
  const wall = performance.now();
  if (!cam.frameCount) cam.firstFrame = wall;
  cam.frameCount++;

  if (on && !cam.fingerSince) cam.fingerSince = wall;
  if (!on) cam.fingerSince = null;
  const settled = cam.fingerSince && (wall - cam.fingerSince) / 1000 >= CAM_SETTLE_S;
  const rec = !!(on && settled && cam.recordMs < cam.length * 1000);
  if (rec && cam.lastRecWall) cam.recordMs += Math.min(200, wall - cam.lastRecWall);
  cam.lastRecWall = rec ? wall : null;
  cam.samples.push({ t, r, g, on, rec });
  if (on) cam.onFrames++;

  // Live waveform: high-pass with a running average, inverted so pulses point up
  const ch = r < 245 ? r : g;
  cam.ema = cam.ema === null ? ch : cam.ema + 0.06 * (ch - cam.ema);
  cam.wave.push({ t: wall, v: on ? -(ch - cam.ema) : 0 });
  while (cam.wave.length && wall - cam.wave[0].t > 5000) cam.wave.shift();
  drawWave();

  // Status text and progress
  if (!on) {
    $("camPhase").textContent = cam.recordMs > 0
      ? "Finger moved: cover the camera and flash again to continue."
      : "Cover the rear camera and flash completely with your fingertip. Rest your hand; press lightly.";
  } else if (!settled) {
    $("camPhase").textContent = `Hold still… starting in ${Math.ceil(CAM_SETTLE_S - (wall - cam.fingerSince) / 1000)} s`;
  } else {
    const left = Math.max(0, Math.ceil(cam.length - cam.recordMs / 1000));
    $("camPhase").textContent = `Measuring… ${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")} left. Keep your finger still.`;
  }
  $("camBar").style.width = Math.min(100, (cam.recordMs / (cam.length * 1000)) * 100) + "%";
  if (cam.recordMs >= CAM_MIN_FINISH_S * 1000 && $("camFinish").hidden) $("camFinish").hidden = false;
  if (cam.recordMs >= cam.length * 1000) finishCamera();
}

function drawWave() {
  const c = $("camWave"), ctx = c.getContext("2d");
  const W = c.width, H = c.height;
  ctx.clearRect(0, 0, W, H);
  const pts = cam.wave;
  if (pts.length < 2) return;
  let lo = Infinity, hi = -Infinity;
  pts.forEach((p) => { lo = Math.min(lo, p.v); hi = Math.max(hi, p.v); });
  const span = hi - lo || 1;
  const t0 = pts[pts.length - 1].t - 5000;
  ctx.strokeStyle = VIZ.crit;
  ctx.lineWidth = 2;
  ctx.lineJoin = "round";
  ctx.beginPath();
  pts.forEach((p, i) => {
    const x = ((p.t - t0) / 5000) * W, y = H - 6 - ((p.v - lo) / span) * (H - 12);
    i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
  });
  ctx.stroke();
}

/** Live heart rate from the last ~10 s of finger-on samples. */
function updateLiveCamHr() {
  if (!cam) return;
  const recent = cam.samples.filter((s) => s.on && s.t > cam.samples[cam.samples.length - 1].t - 10000);
  if (recent.length < 60) { $("camHr").textContent = "--"; return; }
  const ch = recent[recent.length - 1].r < 245 ? "r" : "g";
  const beats = detectBeats(recent.map((s) => s.t), recent.map((s) => s[ch]));
  if (beats.length < 4) return;
  const rr = [];
  for (let i = 1; i < beats.length; i++) rr.push(beats[i] - beats[i - 1]);
  rr.sort((a, b) => a - b);
  $("camHr").textContent = Math.round(60000 / rr[Math.floor(rr.length / 2)]);
}

/* ---------- Start / finish ---------- */
async function startCamera() {
  $("camPanel").hidden = false;
  $("camBtn").disabled = true;
  $("camWarn").hidden = true;
  $("camDiag").hidden = true;
  $("camStats").textContent = "";
  $("camHr").textContent = "--";
  $("camPhase").textContent = "Opening the camera…";
  try {
    const useFlash = $("camFlash").checked;
    localStorage.setItem(FLASH_KEY, useFlash ? "1" : "0");
    const c = await openCamera(useFlash);
    const cv = document.createElement("canvas");
    cv.width = 160; cv.height = 120;
    cam = {
      ...c, running: true, ctx: cv.getContext("2d", { willReadFrequently: true }),
      length: Number($("measureLen").value) || 120,
      samples: [], wave: [], ema: null, frameCount: 0, onFrames: 0, recordMs: 0,
      fingerSince: null, lastRecWall: null, strapHrs: [],
    };
  } catch (err) {
    $("camBtn").disabled = false;
    $("camPhase").textContent = err && err.name === "NotAllowedError"
      ? "Camera permission was refused. Allow camera access for this site in Chrome's settings and try again."
      : `Couldn't open the camera (${(err && err.message) || "unknown error"}).`;
    return;
  }
  if (!$("camFlash").checked) $("camStats").textContent = "Flash off: point the camera at a bright lamp or window, with your fingertip over the lens so light shines through it.";
  else if (!cam.torch) $("camStats").textContent = "Couldn't turn on the flash from the browser. Point the camera at a bright lamp or window through your fingertip instead.";
  $("camFinish").hidden = true;
  // If the chest strap is connected, record its heart rate too, to cross-check the camera's beat detection
  if (HRM.char && HRM.device && HRM.device.gatt.connected) {
    cam.strapListener = (m) => { if (cam && cam.lastRecWall && m.hr) cam.strapHrs.push(m.hr); };
    HRM.listeners.add(cam.strapListener);
  }
  keepScreenOn(true);
  cam.hrTimer = setInterval(updateLiveCamHr, 1500);
  scheduleCamFrame();
}

function finishCamera() {
  const c = cam;
  $("camFinish").hidden = true;
  closeCamera();
  cam = null;
  $("camBtn").disabled = false;
  if (!c) return;
  $("camBar").style.width = "100%";

  const seconds = (performance.now() - c.firstFrame) / 1000;
  const fps = c.frameCount / Math.max(1, seconds);
  const segs = camSegments(c.samples);
  const results = ["r", "g"].map((ch) => analyzeChannel(segs, ch)).filter((a) => a.all);
  results.sort((a, b) => (b.keptFrac - a.keptFrac) || (b.kept - a.kept));
  const a = results[0];
  if (!a || !a.kept) {
    $("camPhase").textContent = "Couldn't find a clear pulse. Cover the camera and flash fully, press lightly, rest your hand on something and keep still.";
    return;
  }
  const strapHr = c.strapHrs.length ? c.strapHrs.reduce((x, y) => x + y, 0) / c.strapHrs.length : null;

  // Quality gates
  const issues = [];
  if (fps < 20) issues.push(`The camera only delivered ${fps.toFixed(0)} frames per second; at least 20 are needed for reliable beat timing.`);
  if (a.keptFrac < 0.8) issues.push(`${Math.round((1 - a.keptFrac) * 100)}% of beats were irregular and had to be removed (finger movement or pressure changes).`);
  if (a.kept < 40) issues.push(`Only ${a.kept} clean beats were found; at least 40 are needed.`);
  if (!a.rawRmssd) issues.push("Not enough clean beats in a row to calculate HRV.");
  else if (a.correction > CAM_MAX_CORRECTION || a.sigmaMs > CAM_MAX_SIGMA) issues.push(`The pulse signal was too noisy for precise beat timing (about ±${a.sigmaMs.toFixed(1)} ms per beat) compared with your HRV. Rest your hand on a table, press lightly and keep completely still.`);
  if (strapHr && Math.abs(strapHr - a.hr) > 4) issues.push(`The camera's heart rate (${Math.round(a.hr)} bpm) doesn't match your chest strap (${Math.round(strapHr)} bpm), so beats were missed or double-counted.`);
  const trusted = !issues.length;

  if (trusted) $("dHrv").value = Math.round(a.rmssd);
  if (!$("dRhr").value) $("dRhr").value = Math.round(strapHr || a.hr);
  $("camHr").textContent = Math.round(a.hr);
  $("camPhase").innerHTML = trusted
    ? `<strong>Done.</strong> HRV (RMSSD) <strong>${Math.round(a.rmssd)} ms</strong> <span class="muted">(≈ ${appScore(a.rmssd)} on the 0–100 scale apps like Elite HRV show)</span>, heart rate ${Math.round(a.hr)} bpm. Filled in below.`
    : "<strong>Done, but the reading wasn't clean enough to trust.</strong>";
  $("camStats").textContent = trusted
    ? `${a.kept} clean beats (${Math.round(a.keptFrac * 100)}% usable)` + (strapHr ? `. Your strap agreed: ${Math.round(strapHr)} bpm vs camera ${Math.round(a.hr)} bpm.` : ".")
    : "";

  const warn = $("camWarn");
  if (!trusted) {
    warn.hidden = false;
    warn.innerHTML = `<strong>HRV not filled in.</strong><ul>${issues.map((i) => `<li>${esc(i)}</li>`).join("")}</ul>
      Try again: rest your hand and phone on a table, cover the camera and flash with the pad of your finger, press lightly, and don't move or talk.` +
      (a.rmssd ? `<div class="actions"><button type="button" class="secondary small" id="camUseAnyway">Use ${Math.round(a.rmssd)} ms anyway</button></div>` : "");
    if (a.rmssd) $("camUseAnyway").onclick = () => {
      $("dHrv").value = Math.round(a.rmssd);
      warn.innerHTML = `HRV ${Math.round(a.rmssd)} ms filled in at your request. It may be unreliable.`;
    };
  } else {
    warn.hidden = true;
  }

  const f = (v, d = 1) => (Number.isFinite(v) ? v.toFixed(d) : "—");
  const rows = [
    ["Camera frame rate", `${f(fps, 0)} fps`],
    ["Flash", c.torch ? "on" : "not available"],
    ["Finger covering camera", `${f((c.onFrames / Math.max(1, c.frameCount)) * 100, 0)}% of frames`],
    ["Colour channel used", a.ch === "r" ? "red" : "green"],
    ["Beats detected", a.all],
    ["Beats removed as irregular", `${a.all - a.kept} (${f((1 - a.keptFrac) * 100, 0)}%)`],
    ["Average beat interval", `${f(a.meanRR, 0)} ms (= ${f(a.hr, 0)} bpm)`],
    ["Chest strap heart rate (same time)", strapHr ? `${f(strapHr, 0)} bpm` : "strap not connected"],
    ["Beat timing precision", `±${f(a.sigmaMs)} ms`],
    ["RMSSD measured", `${f(a.rawRmssd)} ms`],
    ["RMSSD after removing timing noise (used)", `${f(a.rmssd)} ms (${f(a.correction * 100, 0)}% correction)`],
    ["SDNN", `${f(a.sdnn)} ms`],
    ["ln(RMSSD)", f(a.rmssd ? Math.log(a.rmssd) : NaN, 2)],
    ["App-style HRV score (0–100)", a.rmssd ? appScore(a.rmssd) : "—"],
  ];
  $("camDiagTable").innerHTML = rows.map(([k, v]) => `<tr><td>${esc(k)}</td><td class="num">${esc(String(v))}</td></tr>`).join("");
  $("camDiag").hidden = false;
}

$("camBtn").addEventListener("click", startCamera);
$("camFinish").addEventListener("click", () => { if (cam) finishCamera(); });
$("camFlash").checked = localStorage.getItem(FLASH_KEY) !== "0";
$("camCancel").addEventListener("click", () => {
  $("camFinish").hidden = true;
  closeCamera();
  cam = null;
  $("camBtn").disabled = false;
  $("camPanel").hidden = true;
});
document.addEventListener("visibilitychange", () => {
  if (document.hidden && cam) {
    closeCamera();
    cam = null;
    $("camBtn").disabled = false;
    $("camPhase").textContent = "Stopped because the screen turned off or you left the page. Tap the button to start again.";
  }
});
if (!cameraSupported()) {
  $("camBtn").disabled = true;
  $("camBtn").title = "This browser can't use the camera";
}
