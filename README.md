# Savings Tracker — v1

A private app that shows how much you've kept by not gambling.
Your entries are stored **only on your iPhone**. Nothing is sent anywhere unless you back it up.

## What's in this folder

| File | What it does |
|---|---|
| `index.html` | The screens (Home, Add savings, Log an urge, Sweat the urge, I placed a bet, I spent money, You won, Devotional, Diary, Your data) |
| `styles.css` | The look: lilac-mist background, dark scoreboard total, built-in iPhone fonts |
| `app.js` | Saving entries, the total, the chart, backup and restore |
| `sw.js` | Lets the app open without internet |
| `manifest.webmanifest` + `icons/` | The Home Screen name and icon |
| `_headers` | Security settings for Cloudflare (blocks outside scripts, framing, tracking) |
| `robots.txt` | Asks search engines not to list your app |

## Put it online (Cloudflare Pages, free, ~10 minutes)

1. Unzip the download so you have a folder called `savings-app`.
2. Go to **dash.cloudflare.com** and create a free account.
3. Open **Workers & Pages** → **Create** → choose **Pages** → **Upload assets** (direct upload).
4. Name the project (e.g. `jay-savings`). This becomes your address: `jay-savings.pages.dev`.
5. Drag the **contents** of the `savings-app` folder into the upload box → **Deploy**.
6. Open the address it gives you to check it loads.

Cloudflare's screens change from time to time. If they don't match these steps, describe what you see and I'll guide you.

## Install on your iPhone

1. Open your address in **Safari**.
2. Tap **Share** (square with an up arrow) → **Add to Home Screen** → **Add**.
3. From now on, **only open it from the Home Screen icon**. (Safari tabs keep a separate copy and may clear it after 7 days unused.)

## Backups

- Tap the download icon (top right) → **Back up now** → choose **Gmail** → send to yourself.
- The app reminds you after 7 days. A weekly iPhone Reminder helps too.
- To restore: save the file from your email to Files, then **Import a backup file**.

## Layout

Three tabs at the bottom: **Home** (total, buttons, pep talk, open bets, and Backup & restore + version at the bottom), **Activity** (chart, recent entries) and **Diary** (devotionals). `…/#/activity` opens Activity.

## Devotionals & diary

- A **daily devotional** is ready every night at **9 PM** (your phone's time), and a **weekly** one at 9 PM on **Sunday**.
- Each shows what you kept and lost in that period, a short reading, a mood check, and a few questions. Answers are saved in the **Diary** tab.
- The app can't send notifications on its own (that would need a server). Instead, the devotional opens automatically the first time you open the app after 9 PM. For the nudge, add two repeating iPhone Reminders: "Daily devotional" at 9 PM daily and "Weekly devotional" at 9 PM on Sundays.
- Diary entries are included in backups.

## Shortcuts

- `https://YOUR-ADDRESS.pages.dev/#/urge` opens "Log an urge" directly.
- `https://YOUR-ADDRESS.pages.dev/#/add` opens "Add savings" directly.
- `https://YOUR-ADDRESS.pages.dev/#/gambled` opens "I placed a bet" directly.
- `https://YOUR-ADDRESS.pages.dev/#/spent` opens "I spent money" directly.

- `…/#/diary` opens the Diary; `…/#/reflect/daily` and `…/#/reflect/weekly` open a devotional.

These work in the iPhone Shortcuts app (e.g. a "Log an urge" Siri shortcut).

## Updating the app later

Upload the new files to the same Cloudflare project (**Create new deployment**). Your entries are not affected; they live on your phone, not on Cloudflare.
