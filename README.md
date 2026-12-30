# Fitness Age Lab

A static web page (HTML + CSS + JavaScript, no build step, no server) that estimates:

- **VO₂max**: a weighted average of up to 6 published methods
- **Fitness Age**: inspired by Garmin
- **Body Age**: inspired by Whoop Age

Your data stays in your browser's `localStorage` and is never uploaded anywhere.

## Tabs

At the very top, four rings show your current Readiness, VO₂max, Fitness Age and Body Age. The ▲/▼ shows the change over the last 7 days. Tap a ring to open its tab.

| Tab | What it's for |
|---|---|
| **Today** | Your daily log, in two parts for the same day. **Morning:** resting HR, HRV (camera, chest strap or typed in), bed and wake time (sleep hours fill in automatically), and how you feel. Saving it gives a Whoop-style readiness score from 1 to 99 (green 67+, yellow 34–66, red 0–33) with a training suggestion. **Evening:** today's easy/hard cardio minutes, strength minutes, steps, weight (optional), how hard the day was, and alcohol. The next morning's "yesterday's training" and "alcohol" fill in from it. Use ‹ › to go back and fill in or fix a past day. |
| **Results** | VO₂max, Fitness Age and Body Age, worked out automatically from your profile plus the daily log, with full breakdowns and the "years younger" targets. |
| **Trends** | Fitness and Body Age against your real age, VO₂max and weekly training minutes; plus daily readiness, HRV, resting HR, sleep, steps and weight. Shows the last 12 weeks, 6 months, 1 year or everything. |
| **History** | One row per day (morning and evening together). Open a day to edit it, or delete it; deletes sync to your other devices. Weekly check-ins from the earlier version are listed below. |
| **Profile** | Folded away, because it rarely changes: date of birth, sex, height, usual weight, waist, body fat, max HR, smoking, and your fitness tests (run, race, Cooper, walk). **Settings** chooses how ages are calculated. |

**4 weeks or latest day (Profile → Settings):**
- *Last 4 weeks* (default) averages resting HR, HRV and sleep over the past 28 days. Activity is turned into a weekly figure: minutes per logged day × 7, so days you didn't log don't count as zero. Results show "still calibrating" until there are 21 days.
- *Latest day* uses your most recent morning, with activity from the last 7 days.
- Sleep consistency comes from how much your bedtimes vary, once there are 3 or more nights.

**Readiness score:** compares this morning with *your own* average over the last 30 days. HRV vs your normal counts 40% (on a log scale), resting HR vs your normal 20%, sleep vs sleep need 25%, and how you feel 15%. Sleep need is 8 h, plus up to 45 min after hard training. Without HRV, the weights become 35% resting HR, 40% sleep and 25% how you feel. Alcohol subtracts points, and feeling ill caps the score at 25. Until you have 3 days of history, typical values for your age are used as the baseline. Saving an evening re-scores the next morning if it was already entered.

## Run locally

Open `index.html` in a browser, or run:

```bash
python3 -m http.server 8000   # then visit http://localhost:8000
```

## Host on GitHub Pages

1. Create a new GitHub repository and push all the files (`index.html`, `style.css`, `app.js`, `charts.js`, `readiness.js`, `tracker.js`, `hrm.js`, `camera.js`, `sync.js`) to the `main` branch.
2. In the repo, go to **Settings → Pages**.
3. Under **Build and deployment**, set **Source: Deploy from a branch**, pick **Branch: main** and **folder: / (root)**, then click Save.
4. After about a minute the site is live at `https://<your-username>.github.io/<repo-name>/`.

## Chest strap (Web Bluetooth)

The site can connect directly to any standard Bluetooth chest strap, including Decathlon's, using the standard Heart Rate service (0x180D). There's no app and no server. This needs **Chrome on Android or on a computer** (on iPhone, use the Bluefy browser) and the https site (GitHub Pages is fine).

- **Morning reading** (Daily readiness → "Measure with chest strap"): 15 s to settle, then a 1–3 min recording. Resting HR comes from the clean beat-to-beat intervals. HRV (RMSSD) is calculated after removing irregular beats (anything outside 300–2000 ms or more than 20% from the local median). Both are filled in for you.
- **Beat-timing check**: some straps (apparently including some Decathlon models) send accurate heart rate but smoothed beat-to-beat timing, which gives a falsely low HRV. Each reading is checked for coarse values (steps over 5 ms instead of about 1 ms), many repeated values (over 10%), or RMSSD under 12 ms while SDNN is more than 3× larger. If any check fails, only resting HR is filled in, with an explanation and a "Use it anyway" button. The **Details** section shows all the numbers, including an app-style 0–100 score (ln(RMSSD) × 100/6.5) that matches Elite HRV's headline "HRV", plus a raw CSV download.
- **Live badge**: shows current HR, zone (from your resting and max HR) and the session peak on every tab. If the peak is above your entered max HR, the Heart section offers to use it.
- **Rockport walk test**: a guided timer that fills in the walk time and your average HR over the last 5 s as the finish HR.
- The screen is kept on during readings (Wake Lock). Close Strava and Decathlon Coach first, because a strap can only connect to one app at a time.

## Camera HRV (phone camera + flash)

Daily readiness → "Measure HRV with phone camera". This uses photoplethysmography, the same method as HRV4Training and Welltory. Each pulse of blood slightly darkens a fingertip lit by the flash.

1. Each video frame (about 30–60 fps) is averaged to one colour value. Recording starts 5 s after a finger is detected, and only finger-on stretches are used.
2. The signal is resampled to 100 Hz with a Catmull-Rom spline and band-passed (40 ms smoothing minus a 0.8 s baseline). The pulse period is found by autocorrelation.
3. Beats are found at the steepest upstroke. Each beat's exact time is then set by **matching it against the average pulse shape** and refining between samples with a parabola. This gives millisecond-level timing from a 30 fps camera.
4. RR intervals go through the same cleaning as the strap, then RMSSD is calculated. The page estimates the timing noise from how well each pulse fits the template, and removes its contribution (RMSSD² − 2σ²). The calibration factor 4.3 comes from simulated finger signals.
5. HRV is filled in only if: the camera gives at least 20 fps, at least 80% of beats are usable, there are at least 40 clean beats, the noise correction is at most 30% and timing precision is ±15 ms or better, and (if the strap is connected at the same time) the camera's heart rate is within 4 bpm of the strap's. Otherwise you get the reasons and a "Use it anyway" button.

**Flash heat:** a 1-minute reading is enough, and "Finish now" appears after 45 s of clean signal. You can also untick "Use flash" and measure by pointing the camera at a bright lamp or window through your fingertip.

On simulated signals, clean readings come within about 0–6% of the true RMSSD. This is not a validated medical method. The best check is to connect the chest strap first, so every camera reading is compared against the strap's heart rate.

## Google sign-in & sync

Signing in with Google saves your profile and your whole daily log (morning and evening entries) to `fitness-age-lab.json` in the hidden **app data folder** of your own Google Drive (`drive.appdata` scope). This works the same way as Money Manager. There's no server: the browser talks to Google directly. Only this app can see the file, and it doesn't appear in your normal Drive.

- When two devices have edited the form, the most recent edit wins. Morning and evening entries are merged day by day; for the same day the latest save wins.
- Google's access token lasts about an hour. After that, the bar asks you to tap "Sign in again", while everything keeps working locally.
- `sync.js` currently uses Money Manager's OAuth client ID. For sign-in to work, the site's origin must be listed under **Authorized JavaScript origins** for that client in Google Cloud Console (APIs & Services → Credentials). If both apps are hosted on the same `https://<username>.github.io`, it's already covered. For local testing, add `http://localhost:8000`.
- To keep this app separate, create its own OAuth client in a new project, enable the Google Drive API, and replace `GOOGLE_CLIENT_ID` in `sync.js`.

## Where to find each input

| Input | Where to get it |
|---|---|
| Resting HR | Wear the Decathlon strap lying still for 3–5 min right after waking and take the lowest steady value. |
| Max HR | The highest HR in a hard race or hill sprint (Strava → activity → Heart Rate graph). |
| Steady run (distance / time / avg HR) | Any Strava or Decathlon Coach run summary. Pick a flat, steady 20–60 min run. **Average HR** is the "Avg heart rate" figure for the whole run, not the max. |
| Race time | Your best recent 5K/10K/parkrun. |
| Time in zones | Each Decathlon Coach (or Strava) activity's heart-rate zone breakdown. Enter each day's minutes in the evening check-in. |
| HRV (RMSSD) | Optional. Use an HRV app such as Elite HRV or HRV4Training with the chest strap. |

## Methods

**VO₂max**
| Method | Formula | Weight |
|---|---|---|
| A. Steady run + HR | ACSM running VO₂ (3.5 + 0.2·v + 0.9·v·grade), then extrapolated to max using %HR reserve ≈ %VO₂ reserve (Swain). This is the same idea Garmin/Firstbeat use. | 3 |
| B. Race (VDOT) | Jack Daniels & Gilbert oxygen-cost and time-to-exhaustion equations | 3 |
| C. Cooper 12-min | (distance − 504.9) / 44.73 | 2.5 |
| D. Rockport walk | Kline et al. 1987 | 2 |
| E. HR ratio | 15.3 × HRmax / HRrest (Uth–Sørensen 2004) | 1 (0.5 if max HR estimated) |
| F. Non-exercise | Jackson et al. 1990 (age, BMI, sex, activity level) | 1 |

Max HR defaults to Tanaka's 208 − 0.7 × age if you don't enter one.

**Fitness Age (Garmin-style):** the age at which your VO₂max equals the population average for your sex (an approximate table blended from the FRIEND and HUNT studies). It is then adjusted for BMI or body fat %, resting HR and weekly intensity minutes (moderate + 2× vigorous). It cannot go below 20.

**Body Age (Whoop-style):** your calendar age plus or minus years for each of these: VO₂max, resting HR, HRV, sleep duration, sleep consistency, easy cardio (zones 1–3), hard cardio (zones 4–5), strength training, daily steps, body composition and smoking. The year weightings are this project's own rough reading of longevity research. They are not Whoop's algorithm.

**Targets (1–10 years younger):** pick how many years younger you want and press "Show targets". The page works out what your inputs would need to be for both ages to reach that goal. The picker stops at 10 years, which is about the limit of what lifestyle changes can realistically buy in this model and in longevity research. The page also tells you the most you can reach with the values you've entered. Every metric that isn't already excellent moves the same share of the way toward an excellent value. The page searches for the smallest share that reaches the goal. Race, run and test targets are recalculated using your improved resting HR and weight. "Load these targets into the form" tries them out, and "Restore my values" brings your real numbers back.

All weightings live in `app.js` (`VO2_NORMS`, `fitnessAge()`, `bodyAge()`), so you can tune them.

*Not medical advice.*
