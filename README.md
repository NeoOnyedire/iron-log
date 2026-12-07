# Iron Log

A gym tracker with a real backend: workout logging, templates, progress charts,
a weekly exercise plan, and two-way Google Calendar sync.

## What's in here

- `public/app.html` — the whole front-end (vanilla JS, no build step for the UI itself); served at `/` via a rewrite in `next.config.js`
- `public/` — mascot (`mascot*.svg`), favicon, PWA icons, `manifest.webmanifest`, `og-image.png`, `logo.svg`, `mark.svg` and self-hosted Barlow fonts (`fonts/`)
- `pages/api/storage.js` — Neon PostgreSQL storage backing the app. Only the app's own keys are allowed; the stored Google token cannot be read or written through it
- `pages/api/auth/*` — Google sign-in (login + Calendar consent), logout, and a public setup-status check used by the login page
- `middleware.js`, `lib/session.js` — signed-cookie session (30 days); everything except the login page, auth routes and cron is behind it
- `public/login.html` — sign-in page with a setup checklist
- `pages/api/calendar/*` — manual sync trigger + connection status
- `pages/api/cron/sync.js` — the same sync logic, triggered on a schedule
- `lib/` — shared helpers (Neon storage, Google API calls, sync logic)
- `vercel.json` — cron schedule (twice daily, tuned for SAST / UTC+2 — adjust if you're elsewhere)

## Setup

### 1. Deploy it somewhere
This is a Next.js app. The easiest path is Vercel:
```
npm i -g vercel
vercel --prod
```
(or connect the repo in the Vercel dashboard). Note the URL you get, e.g. `https://iron-log-yourname.vercel.app`.

### 2. Add storage (Neon PostgreSQL)
Create a project in [Neon](https://neon.tech/). In the Neon dashboard, open **Connect** and copy the pooled connection string. Add it to Vercel as `DATABASE_URL`. The app creates its `iron_log_kv` table automatically on first use. Keep this connection string private.

### 3. Create Google OAuth credentials
1. Go to [Google Cloud Console](https://console.cloud.google.com/) → create a project (or use an existing one).
2. **APIs & Services → Library** → enable the **Google Calendar API**.
3. **APIs & Services → OAuth consent screen** → User type "External" is fine for personal use.
   Add your own Google account as a test user.
4. **APIs & Services → Credentials → Create Credentials → OAuth client ID**, type "Web application".
5. Under **Authorized redirect URIs**, add:
   `https://YOUR-DEPLOYED-DOMAIN/api/auth/google/callback`
   (and `http://localhost:3000/api/auth/google/callback` for local dev). The login page shows the exact URI to copy.
6. Copy the generated **Client ID** and **Client Secret**.

### 4. Set environment variables
In Vercel → your project → **Settings → Environment Variables**, add:
- `DATABASE_URL` — pooled Neon PostgreSQL connection string
- `GOOGLE_CLIENT_ID` — from step 3
- `GOOGLE_CLIENT_SECRET` — from step 3
- `ALLOWED_EMAIL` — your Google address. Only listed accounts can sign in (comma-separate for more than one)
- `SESSION_SECRET` — 32+ random characters that sign the login cookie: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`
- `APP_TIMEZONE` — optional, e.g. `Europe/London`. Decides which day a calendar event counts as. Defaults to `Africa/Johannesburg`
- `CRON_SECRET` — any random string you make up. The cron endpoint refuses to run without it

Redeploy after adding these so they take effect.

### 5. Sign in and set your plan
1. Open the deployed site and choose **Sign in with Google**. If a step is missing, the login page lists it. One consent screen both logs you in and connects Calendar.
2. Go to the **Plan** tab and enter what you want to do on Monday/Tuesday/Thursday/Friday/Saturday.
3. Click **Sync now** once to confirm it finds your existing gym events and writes the checklist
   into their descriptions.

From then on, the cron job (see `vercel.json`) re-runs the sync automatically, so unchecked
exercises get carried onto your next gym day without you opening the app.

## Data storage
Workouts are stored one PostgreSQL row per day (`workouts:YYYY-MM-DD` in `iron_log_kv`), so two devices only clash if they edit the same day.
The app re-loads when you come back to the tab after 30 seconds away. An older single-blob `workouts` record is migrated automatically on first load, and kept as `workouts_backup`.

## How the sync logic works
- It looks for a calendar event on each Mon/Tue/Thu/Fri/Sat (days are judged in `APP_TIMEZONE`, not UTC) and matches it purely by date
  (whatever event already exists that day) — so keep one obvious gym event per gym day.
- Anything in your weekly plan not checked off by the time its day has passed gets carried
  onto the next upcoming gym day's checklist, flagged as "(carried from X)".
- The checklist is written into the event's **description**, under a `— Iron Log plan —` marker,
  so anything you'd already written there is preserved above it.

## Theme
Colours are CSS variables at the top of `public/app.html` (`--sidebar`, `--btn`, `--accent`, `--cat-*`).
Brand colours: red `#D92B2B`, bone `#F3EFE6`, ink `#141112`.

## Local development
```
npm install
vercel env pull .env.local   # or copy .env.example to .env.local and fill it in   # pulls the env vars you set in the dashboard
npm run dev
```


## Five-day adaptive training programme

The project includes `training-program.json` with the Push / Pull / Legs / Upper / Lower exercise catalogue and weekday-only scheduling rules. `GET /api/training-plan` returns the programme and persisted schedule. `POST /api/training-plan` supports `{ action: "initialize", startDate: "YYYY-MM-DD", startTime: "17:00", durationMinutes: 60 }` and `{ action: "adjust", sessionId, adjustment: "complete|missed|recovery|reschedule|skip|injury", details: {} }`. Schedule state is persisted in Neon through the existing storage adapter. Saturday and Sunday are excluded.

**Calendar note:** This package prepares and persists the three-month training schedule and adjustment state. It does not yet create/update Google Calendar events for every generated session; that requires wiring the schedule records to the Google Calendar events API and retaining event IDs for idempotent updates. The existing Google Calendar sync flow remains intact.


## Iron Log 2.0: Coach

The **Coach** tab replaces what a personal trainer tracks. It reads your logged history and tells you what to lift next, and why.

- **Engine:** `lib/coach.js` (pure functions, tested with `npm test`). API: `GET /api/coach` (recommendations + dashboard), `POST /api/coach` (injuries and notes, stored under `coach_state` in Neon).
- **Double progression:** hit the top of the rep range on every set -> add weight (a bigger jump if every set is 2+ reps over). Inside the range -> same weight, aim for more reps. Under the minimum once -> repeat; badly under, or twice in a row -> lower the weight. Four stuck sessions -> reset 10% lighter.
- **Time off:** under 14 days changes nothing; 14-27 days -5%, 28-55 days -10%, 56+ days -15%. Skipping only one lift while still training just repeats its weight.
- **Pain / fatigue:** tick *Pain* when logging and the next target drops ~10%; *Felt too hard* blocks a progression. Flag an injury area under Recovery & injuries and lifts using it go on hold; after you mark it recovered the coach restarts at ~80% and holds for two sessions.
- **Logging:** log per set on the Coach tab (stored as `setLog` on the normal day record, so existing logs and the old Log tab keep working). Old entries like `4 sets, 8 reps, 40 kg` are understood. Rep lists such as `8, 8, 7, 6` work in the Log tab too.
- **Calendar:** the sync also writes the next sessions' coach targets into your gym events under `— Iron Log coach —`.
- **Units:** the coach uses the unit in Settings (defaults to kg unless Settings says lb). Load jumps are constants at the top of `lib/coach.js`.
