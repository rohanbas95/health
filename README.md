# Fitness Age Lab

A static web page (HTML + CSS + JavaScript, no build step, no server) that estimates:

- **VO₂max**: a weighted average of up to 6 published methods
- **Fitness Age**: inspired by Garmin
- **Body Age**: inspired by Whoop Age

Your data stays in your browser's `localStorage` and is never uploaded anywhere.

## Run locally

Open `index.html` in a browser, or run:

```bash
python3 -m http.server 8000   # then visit http://localhost:8000
```

## Host on GitHub Pages

1. Create a new GitHub repository and push these files (`index.html`, `style.css`, `app.js`, `sync.js`) to the `main` branch.
2. In the repo, go to **Settings → Pages**.
3. Under **Build and deployment**, set **Source: Deploy from a branch**, pick **Branch: main** and **folder: / (root)**, then click Save.
4. After about a minute the site is live at `https://<your-username>.github.io/<repo-name>/`.

## Google sign-in & sync

Signing in with Google saves your form values and progress history to `fitness-age-lab.json` in the hidden **app data folder** of your own Google Drive (`drive.appdata` scope). This works the same way as Money Manager. There's no server: the browser talks to Google directly. Only this app can see the file, and it doesn't appear in your normal Drive.

- When two devices have edited the form, the most recent edit wins. History is merged day by day.
- Google's access token lasts about an hour. After that, the bar asks you to tap "Sign in again", while everything keeps working locally.
- `sync.js` currently uses Money Manager's OAuth client ID. For sign-in to work, the site's origin must be listed under **Authorized JavaScript origins** for that client in Google Cloud Console (APIs & Services → Credentials). If both apps are hosted on the same `https://<username>.github.io`, it's already covered. For local testing, add `http://localhost:8000`.
- To keep this app separate, create its own OAuth client in a new project, enable the Google Drive API, and replace `GOOGLE_CLIENT_ID` in `sync.js`.

## Where to find each input

| Input | Where to get it |
|---|---|
| Resting HR | Wear the Decathlon strap lying still for 3–5 min right after waking and take the lowest steady value. |
| Max HR | The highest HR in a hard race or hill sprint (Strava → activity → Heart Rate graph). |
| Steady run (distance / time / avg HR) | Any Strava or Decathlon Coach run summary. Pick a flat, steady 20–60 min run. |
| Race time | Your best recent 5K/10K/parkrun. |
| Time in zones | Strava activity → "Heart Rate" zone breakdown (summed per week). |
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

**Targets (2 years younger):** the "Show targets" button works out what your inputs would need to be for both ages to be 2 years below your real age. Every metric that isn't already excellent moves the same share of the way toward an excellent value. The page searches for the smallest share that reaches the goal. Race, run and test targets are recalculated using your improved resting HR and weight. "Load these targets into the form" tries them out, and "Restore my values" brings your real numbers back.

All weightings live in `app.js` (`VO2_NORMS`, `fitnessAge()`, `bodyAge()`), so you can tune them.

*Not medical advice.*
