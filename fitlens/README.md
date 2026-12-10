# FitLens: calorie and weight tracker with AI food photos

Snap a photo of a meal and Claude identifies each food, estimates the portion, and fills in calories and macros. You review and adjust the numbers, then log the meal. FitLens also tracks your weight with a smoothed trend line and estimates when you'll reach your goal.

## Features

- **AI photo logging**: take a photo or pick one from the gallery. You get a list of foods with portion, grams, kcal, protein, carbs and fat, plus a confidence level and notes on what was assumed (for example cooking oil). Tap ½× to 2× to change a portion, edit any number, or add a correction ("only half eaten") and re-analyze.
- **Describe it**: type "2 eggs, toast with butter, oat latte" and AI estimates it.
- **Manual entry, quick-add calories, and one-tap re-logging** of recent foods.
- **Daily dashboard**: a calorie ring, protein/carb/fat bars, meals grouped as breakfast, lunch, dinner and snacks, and browsing to earlier days.
- **Personal goal**: calorie and macro targets from Mifflin-St Jeor BMR × activity level, with a pace for losing, keeping or gaining weight. The goal never drops below a safe minimum, and you can set your own number instead.
- **Weight tracking**: a smoothed trend that evens out daily water swings, a weekly rate (least-squares fit over 4 weeks), a goal-date estimate, BMI and a chart.
- **Progress**: 7, 14 or 30 days of calories against your goal, average macros, a logging streak, and days on target.
- kg/cm or lb/ft-in, dark mode, installable on a phone home screen and usable offline (service worker).
- **Private by default**: all tracking data stays in the browser (localStorage), with JSON export and import. Only the photo or text you choose to analyze goes to the server, which sends it to Claude and keeps nothing.

## Run locally

```bash
cd fitlens
npm install
export ANTHROPIC_API_KEY=sk-ant-...   # from console.anthropic.com
npm start                             # http://localhost:3000
npm test
```

Without `ANTHROPIC_API_KEY` the app still works for manual logging and weight tracking; only AI analysis is turned off.

## Deploy on Vercel

Create a Vercel project from this repository with **Root Directory = `fitlens`**, then add these environment variables:

| Variable | Required | Purpose |
|---|---|---|
| `ANTHROPIC_API_KEY` | yes (for AI) | Claude API key |
| `FITLENS_ACCESS_CODE` | no | When set, AI analysis needs this code (users enter it under Me). Keeps strangers from using your Claude credit. |
| `FITLENS_HOURLY_LIMIT` | no | Analyses per IP per hour (default 60) |
| `FITLENS_MODEL` | no | Claude model (default `claude-opus-5-5`) |

## Launch checklist

- [ ] Deploy with `ANTHROPIC_API_KEY` and analyze 10–20 real meal photos (accuracy, speed, no errors).
- [ ] Set `FITLENS_ACCESS_CODE` unless you're ready to pay for anyone's usage (the per-IP limit is per server instance, so it's weak protection on Vercel). Also set a monthly spend limit in the Anthropic Console.
- [ ] Try the camera on a real iPhone and a real Android phone.
- [ ] Read `public/privacy.html` and adjust it to your situation (your name or contact, your country's rules).
- [ ] For a public launch: consider accounts with cloud sync, because data lives only in the browser.

## How it's built

- `public/`: a no-build vanilla JS app (`app.js`), with the nutrition math in `nutrition.js` (shared with the tests).
- `src/analyze.js`: sends the photo to Claude with a dietitian-style system prompt and **structured JSON output**, so every reply has the same shape. Refusals fall back to another model automatically (server-side fallbacks). The reply is checked and cleaned before it is shown.
- `src/server.js`: serves the static files, `POST /api/analyze` and `GET /api/health`, with a body-size limit, an optional access code and a per-IP rate limit. `api/index.js` is the Vercel entry point.
- The browser shrinks photos to 1280 px JPEG before upload, and keeps a 160 px thumbnail for the log.

AI estimates can be off by 20% or more, especially for mixed dishes and hidden fats. FitLens is not medical advice.
