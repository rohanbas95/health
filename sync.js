"use strict";
/* ============================================================
   Google sign-in + Google Drive sync (same approach as Money Manager)

   - Sign-in uses Google Identity Services in the browser; there's no server.
   - Data is saved as one JSON file in the hidden Drive "app data" folder.
     Only this app can see that folder, and it doesn't appear in your normal Drive.
   - Google's access token lasts about an hour. After that, sync pauses until you
     tap "Sign in again" (browsers only allow Google's window to open on a tap).
     Everything keeps working locally meanwhile.

   To use your own Google Cloud project instead, create a Web OAuth client
   (APIs & Services → Credentials), add your site's origin (e.g. https://<user>.github.io
   and http://localhost:8000) as an Authorized JavaScript origin, turn on the
   Google Drive API, and paste the client ID below.
   ============================================================ */
const GOOGLE_CLIENT_ID = "732150426782-hnhcitluu47ilcadctl8slpnksihlot5.apps.googleusercontent.com";
const GOOGLE_SCOPE = "https://www.googleapis.com/auth/drive.appdata";
const DRIVE_API = "https://www.googleapis.com/drive/v3";
const DRIVE_UPLOAD = "https://www.googleapis.com/upload/drive/v3";
const DRIVE_FILE = "fitness-age-lab.json";
const SYNC_KEY = "fitness-age-lab-sync-v1";

let syncConfig = (() => {
  try { return JSON.parse(localStorage.getItem(SYNC_KEY) || "null"); } catch (_) { return null; }
})();
let googleClient = null;
let googleLoading = null;
let syncing = false;
let syncAgain = false;
let syncTimer = null;

const saveSyncConfig = () => {
  if (syncConfig) localStorage.setItem(SYNC_KEY, JSON.stringify(syncConfig));
  else localStorage.removeItem(SYNC_KEY);
};

/* ---------- UI ---------- */
function setSyncStatus(state, message) {
  const on = !!syncConfig;
  const valid = googleTokenValid();
  const who = syncConfig && syncConfig.email ? ` as ${syncConfig.email}` : "";
  const defaults = {
    off: "Sign in to save your data and history to your own Google Drive.",
    syncing: `Syncing${who}…`,
    ok: `Synced${who}` + (syncConfig && syncConfig.lastSync ? ` · ${new Date(syncConfig.lastSync).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}` : ""),
    signin: "Google sign-in expired. Your data is safe on this device; sign in again to sync.",
    offline: "Offline. Will sync when you're back online.",
    error: "Sync failed.",
  };
  const st = on ? state : "off";
  $("syncInfo").textContent = message || defaults[st] || "";
  $("syncBar").dataset.state = st;
  $("signInBtn").hidden = on && valid;
  $("signInBtn").textContent = on ? "Sign in again" : "Sign in with Google";
  $("signInBtn").disabled = !GOOGLE_CLIENT_ID;
  $("syncNowBtn").hidden = !(on && valid) || state === "syncing";
  $("signOutBtn").hidden = !on;
}

/* ---------- Google sign-in ---------- */
function loadGoogle() {
  if (!GOOGLE_CLIENT_ID) return Promise.reject(new Error("Google sign-in is not set up."));
  return googleLoading || (googleLoading = new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://accounts.google.com/gsi/client";
    script.async = true;
    script.onload = () => {
      googleClient = google.accounts.oauth2.initTokenClient({
        client_id: GOOGLE_CLIENT_ID,
        scope: GOOGLE_SCOPE + " email",
        callback: onGoogleToken,
        error_callback: onGoogleError,
      });
      resolve();
    };
    script.onerror = () => {
      googleLoading = null;
      script.remove();
      reject(new Error("Could not load Google sign-in. Check your internet connection."));
    };
    document.head.appendChild(script);
  }));
}

// Must run straight from a tap, or the browser blocks Google's window
function googleSignIn() {
  if (!googleClient) {
    loadGoogle().then(() => setSyncStatus("off", 'Google sign-in is ready. Tap "Sign in with Google" again.'),
      (err) => setSyncStatus("error", err.message));
    return;
  }
  const known = syncConfig && syncConfig.email;
  googleClient.requestAccessToken(known ? { prompt: "", login_hint: syncConfig.email } : { prompt: "select_account" });
}

async function onGoogleToken(resp) {
  if (resp.error) return setSyncStatus("error", `Google sign-in failed (${resp.error}).`);
  if (!google.accounts.oauth2.hasGrantedAllScopes(resp, GOOGLE_SCOPE)) {
    return setSyncStatus("error", 'Google sign-in needs the "See, create and delete its own configuration data in your Google Drive" permission. Sign in again and tick it.');
  }
  let email = "";
  try {
    const res = await fetch("https://www.googleapis.com/oauth2/v3/userinfo", { headers: { Authorization: `Bearer ${resp.access_token}` } });
    if (res.ok) email = (await res.json()).email || "";
  } catch (_) { /* ignore */ }
  const sameAccount = syncConfig && (!email || !syncConfig.email || email === syncConfig.email);
  syncConfig = {
    email: email || (sameAccount ? syncConfig.email : ""),
    token: resp.access_token,
    tokenExpiry: Date.now() + (Number(resp.expires_in) || 3600) * 1000,
    lastSync: sameAccount ? syncConfig.lastSync : null,
  };
  saveSyncConfig();
  await syncNow();
}

function onGoogleError(err) {
  const messages = {
    popup_closed: "Google sign-in was closed before it finished.",
    popup_failed_to_open: "Your browser blocked the Google sign-in window. Allow pop-ups for this site and try again.",
  };
  setSyncStatus(syncConfig ? "signin" : "off", messages[err && err.type] || "Google sign-in did not finish.");
}

function googleTokenValid() {
  return !!(syncConfig && syncConfig.token && syncConfig.tokenExpiry - 60000 > Date.now());
}

function signOut() {
  if (!confirm("Sign out of Google? Your data stays on this device and in your Google Drive.")) return;
  if (syncConfig && syncConfig.token && window.google && google.accounts) {
    try { google.accounts.oauth2.revoke(syncConfig.token, () => {}); } catch (_) { /* ignore */ }
  }
  syncConfig = null;
  saveSyncConfig();
  setSyncStatus("off");
}

/* ---------- Google Drive ---------- */
const signInNeeded = () => Object.assign(new Error(), { signIn: true, message: "" });

async function driveFetch(url, opts = {}) {
  if (!googleTokenValid()) throw signInNeeded();
  let res;
  try {
    res = await fetch(url, { ...opts, cache: "no-store", headers: { Authorization: `Bearer ${syncConfig.token}`, ...opts.headers } });
  } catch (_) {
    throw Object.assign(new Error("No internet connection. Will sync when you're back online."), { offline: true });
  }
  if (res.status === 401) {
    syncConfig.token = null;
    saveSyncConfig();
    throw signInNeeded();
  }
  if (res.status === 403) throw Object.assign(new Error("Google Drive refused access. Check that the Google Drive API is turned on for this app in Google Cloud Console."), { status: 403 });
  if (!res.ok) throw Object.assign(new Error(`Google Drive error ${res.status}.`), { status: res.status });
  return res;
}

function parseRemote(text) {
  let data;
  try { data = JSON.parse(text); } catch (_) { data = null; }
  if (!data || data.app !== "fitness-age-lab") throw new Error(`"${DRIVE_FILE}" in your Google Drive is not Fitness Age Lab data.`);
  return data;
}

// Returns { text, data, id } or null if there's no file yet. If two devices created the file at
// the same moment there can be two: the oldest is kept and the others are merged into it.
async function driveRead() {
  const q = encodeURIComponent(`name='${DRIVE_FILE}' and trashed=false`);
  const { files = [] } = await (await driveFetch(`${DRIVE_API}/files?spaces=appDataFolder&orderBy=createdTime&fields=files(id)&q=${q}`)).json();
  if (!files.length) return null;
  const read = async (id) => {
    const text = await (await driveFetch(`${DRIVE_API}/files/${id}?alt=media`)).text();
    return { text, data: parseRemote(text), id };
  };
  const [main, ...extras] = await Promise.all(files.map((f) => read(f.id)));
  for (const extra of extras) {
    main.data = mergeDocs(main.data, extra.data);
    main.text = null; // force a write of the merged result
    await driveFetch(`${DRIVE_API}/files/${extra.id}`, { method: "DELETE" });
  }
  return main;
}

async function driveWrite(text, remote) {
  if (remote) {
    await driveFetch(`${DRIVE_UPLOAD}/files/${remote.id}?uploadType=media`, {
      method: "PATCH", headers: { "Content-Type": "application/json" }, body: text,
    });
    return;
  }
  const boundary = "fal" + Date.now();
  const body = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n` +
    JSON.stringify({ name: DRIVE_FILE, parents: ["appDataFolder"] }) +
    `\r\n--${boundary}\r\nContent-Type: application/json\r\n\r\n${text}\r\n--${boundary}--`;
  await driveFetch(`${DRIVE_UPLOAD}/files?uploadType=multipart`, {
    method: "POST", headers: { "Content-Type": `multipart/related; boundary=${boundary}` }, body,
  });
}

/* ---------- Merge ----------
   Document: { app, version, inputs, inputsUpdatedAt,
               history: { "2026-W52": {..., updatedAt} },   weekly check-ins
               daily:   { "2026-12-28": {..., updatedAt} },   morning check-ins (readiness)
               evening: { "2026-12-28": {..., updatedAt} } }  evening check-ins (activity)
   Form inputs: the most recently edited copy wins.
   History and daily: merged entry by entry; for the same week/day the most recent entry wins. */
function localDoc() {
  const m = loadMeta();
  let inputs = {};
  try { inputs = JSON.parse(localStorage.getItem(STORE_KEY) || "{}") || {}; } catch (_) { /* ignore */ }
  return { app: "fitness-age-lab", version: 3, inputs, inputsUpdatedAt: m.inputsUpdatedAt || 0, history: m.history, daily: m.daily, evening: m.evening };
}

function mergeMaps(a, b) {
  const out = { ...(a || {}) };
  for (const [k, e] of Object.entries(b || {})) {
    if (!out[k] || (e.updatedAt || 0) > (out[k].updatedAt || 0)) out[k] = e;
  }
  return out;
}

function mergeDocs(a, b) {
  if (!b) return a;
  if (!a) return b;
  const newer = (b.inputsUpdatedAt || 0) > (a.inputsUpdatedAt || 0) ? b : a;
  return {
    app: "fitness-age-lab", version: 3,
    inputs: newer.inputs || {}, inputsUpdatedAt: newer.inputsUpdatedAt || 0,
    history: mergeMaps(migrateHistory(a.history), migrateHistory(b.history)), // v1 files kept daily keys
    daily: mergeMaps(a.daily, b.daily),
    evening: mergeMaps(a.evening, b.evening),
  };
}

/** Saves the merged document locally and refreshes the page if the form values changed. */
function applyDoc(doc, before) {
  saveMeta({ inputsUpdatedAt: doc.inputsUpdatedAt, history: doc.history, daily: doc.daily || {}, evening: doc.evening || {} });
  if (doc.inputsUpdatedAt !== before.inputsUpdatedAt) {
    localStorage.setItem(STORE_KEY, JSON.stringify(doc.inputs));
    $("form").reset();
    restore();
    showAge();
    if (typeof updateProfileSummary === "function") updateProfileSummary();
  }
  // Re-show the day on screen with any entries that came from another device
  if (JSON.stringify(doc.daily) !== JSON.stringify(before.daily) || JSON.stringify(doc.evening) !== JSON.stringify(before.evening)) {
    if ($("dDate").value) showDailyFor($("dDate").value);
  }
  refreshViews();
}

async function syncNow() {
  if (!syncConfig) return;
  if (syncing) { syncAgain = true; return; }
  clearTimeout(syncTimer);
  syncTimer = null;
  syncing = true;
  syncAgain = false;
  setSyncStatus("syncing");
  try {
    const remote = await driveRead();
    const before = localDoc();
    const merged = mergeDocs(before, remote && remote.data);
    applyDoc(merged, before);
    const text = JSON.stringify(merged);
    if (!remote || text !== remote.text) await driveWrite(text, remote);
    syncConfig.lastSync = Date.now();
    saveSyncConfig();
    setSyncStatus("ok");
  } catch (err) {
    setSyncStatus(err.offline ? "offline" : err.signIn ? "signin" : "error", err.message);
  } finally {
    syncing = false;
    if (syncAgain) scheduleSync(300);
  }
}

/** Called by app.js whenever local data changes. */
function scheduleSync(delay = 1500) {
  if (!syncConfig || !googleTokenValid()) {
    if (syncConfig) setSyncStatus("signin");
    return;
  }
  clearTimeout(syncTimer);
  syncTimer = setTimeout(syncNow, delay);
}

/* ---------- Wire-up ---------- */
$("signInBtn").addEventListener("click", googleSignIn);
$("syncNowBtn").addEventListener("click", syncNow);
$("signOutBtn").addEventListener("click", signOut);

// Pick up changes from other devices when the page is opened or brought back,
// and push pending changes right away when it's put in the background
document.addEventListener("visibilitychange", () => {
  if (!syncConfig || !googleTokenValid()) return;
  if (document.visibilityState === "visible" || syncTimer) syncNow();
});
window.addEventListener("online", () => syncNow());

setSyncStatus(syncConfig ? (googleTokenValid() ? "ok" : "signin") : "off");
loadGoogle().catch(() => {}); // preload so the first tap on "Sign in" opens Google's window straight away
if (googleTokenValid()) syncNow();
