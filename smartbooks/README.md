# 📚 SmartBooks AutoPromoter

Upload a book once. SmartBooks writes a fresh Facebook caption with AI and publishes it to your
Facebook Page on a schedule that runs **in the cloud** — your phone can be off, your browser closed,
and posts still go out.

Built on Cloudflare Workers + D1 + R2 + Workers AI + Cron Triggers. No servers to manage.

---

## What it does

| Area | Behaviour |
|---|---|
| **Dashboard** | Books uploaded, books being promoted, posts published, upcoming posts, failures, next scheduled publication, ON/OFF switch |
| **My Books** | Cover image, title, description, audience, category, purchase link. Edit / delete / pause / resume / promote now / AI preview |
| **AI captions** | 5 rotating angles (storytelling, benefits, recommendation, question, special features). Uses **only** the details you typed — never invents facts. Falls back to a template if the AI quota is exhausted |
| **Facebook publishing** | Official Meta Graph API, `pages_manage_posts`. Uploads the cover image + caption. Records real success/failure — never fakes a post |
| **Scheduler** | Cloudflare Cron Trigger every 5 minutes. Fair rotation across all active books, respects interval + posting hours + days + timezone. Atomic claim prevents duplicate publishing |
| **Calendar** | Month view of scheduled / published / failed posts, with cancel |
| **History** | Every post with full caption, timestamp, status and the exact Facebook error when it fails |
| **Settings** | Page connection, AI model, interval, hours, days, timezone, auto-promotion switch |

---

## Architecture

```
public/                 static SPA (no build step)
  index.html
  styles.css
  app.js
src/
  index.js              Worker entry + cron handler
  api.js                REST API + router
  auth.js               PBKDF2 passwords, sessions
  ai.js                 Workers AI caption generation
  facebook.js           Meta Graph API (OAuth + publish)
  scheduler.js          slot computation, rotation, publishing, cron
migrations/0001_init.sql
wrangler.jsonc
```

**Security:** Facebook tokens and AI credentials live only in D1 / Worker secrets. The browser never
receives an access token. Passwords are PBKDF2-SHA256 hashed. Sessions are HttpOnly, SameSite=Lax cookies.

---

## Deploy — Path A: from your phone (no terminal)

You need: a free Cloudflare account, a GitHub account, and a Meta developer app.

### 1. Put the code on GitHub
1. Create a new **private** repository on github.com.
2. Upload every file from this project, keeping the folder structure (`src/`, `public/`, `migrations/`, `wrangler.jsonc`, `package.json`).

### 2. Create the database
1. Cloudflare dashboard → **Storage & Databases → D1 SQL Database → Create**.
2. Name it `smartbooks`. Copy the **Database ID**.
3. Open the database → **Console**, paste the whole contents of `migrations/0001_init.sql` and run it.

### 3. Create the image bucket
1. **Storage & Databases → R2 → Create bucket**, name it `smartbooks-covers`.

### 4. Create the Worker
1. **Workers & Pages → Create → Import a repository**, pick your repo.
2. Build command: leave empty. Deploy command: `npx wrangler deploy`.
3. Deploy. You get a URL like `https://smartbooks-autopromoter.you.workers.dev`.

### 5. Attach the bindings
Worker → **Settings → Bindings**:

| Type | Name | Value |
|---|---|---|
| D1 database | `DB` | `smartbooks` |
| R2 bucket | `MEDIA` | `smartbooks-covers` |
| Workers AI | `AI` | (no value needed) |

Then **Settings → Variables and Secrets**:

| Name | Type | Value |
|---|---|---|
| `APP_URL` | Text | `https://smartbooks-autopromoter.you.workers.dev` |
| `FB_API_VERSION` | Text | `v23.0` |
| `FB_APP_ID` | Secret | your Meta app ID |
| `FB_APP_SECRET` | Secret | your Meta app secret |

### 6. Turn on the scheduler
Worker → **Settings → Trigger Events → Cron Triggers → Add** → `*/5 * * * *`

Redeploy once so the new bindings and cron take effect.

---

## Deploy — Path B: from a computer (CLI)

```bash
npm install -g wrangler
wrangler login
cd smartbooks

wrangler d1 create smartbooks          # copy the database_id into wrangler.jsonc
wrangler r2 bucket create smartbooks-covers
wrangler d1 execute smartbooks --remote --file=./migrations/0001_init.sql

wrangler secret put FB_APP_ID
wrangler secret put FB_APP_SECRET

# set APP_URL in wrangler.jsonc to your workers.dev URL, then:
wrangler deploy
```

Local development: `npm run db:init:local && npm run dev`

---

## Connect Facebook (Meta app setup)

1. Go to **developers.facebook.com → My Apps → Create App → Business**.
2. Add the product **Facebook Login for Business**.
3. In *Facebook Login → Settings → Valid OAuth Redirect URIs* add exactly:
   `https://YOUR-WORKER-URL/api/fb/callback`
4. Permissions used: `pages_show_list`, `pages_read_engagement`, `pages_manage_posts`.
5. In the app dashboard, make sure you are an **Admin** of the Facebook Page you want to post to.
6. Open your app → **Settings**, then in SmartBooks go to **Settings → Connect Facebook Page**.

> **Important — Meta review:** while your Meta app is in **Development mode**, publishing works for
> Pages where *you* hold an admin/editor role. To let **other people** connect their Pages, the app
> must pass **App Review** for `pages_manage_posts` and be switched to **Live**. SmartBooks does not
> and cannot bypass that requirement.

---

## Free-tier limits (be aware)

| Service | Free allowance | Notes |
|---|---|---|
| Workers | 100,000 requests/day | Cron runs 288×/day |
| D1 | 5 GB storage, 5M row reads/day | Plenty for hundreds of books |
| R2 | 10 GB storage, 1M Class A ops/month | Covers are small |
| Workers AI | ~10,000 neurons/day | Roughly 100–300 captions/day on Llama 3.3 70B |
| Cron Triggers | Included | — |

Everything above fits the free plan for a single author. If you promote dozens of books daily with
the 70B model, you may hit the Workers AI daily neuron cap — switch to **Llama 3.1 8B** in Settings,
or move to the Workers Paid plan ($5/month).

---

## How the scheduler guarantees correctness

1. Cron fires every 5 minutes → `runScheduler()`.
2. It selects posts with `status = 'scheduled'` and `scheduled_for <= now`.
3. Each post is claimed with `UPDATE ... WHERE id = ? AND status = 'scheduled'` — if the row was
   already claimed (overlapping run), `changes === 0` and it is skipped. **No duplicate posts.**
4. A caption is generated fresh, the cover is loaded from R2, and the post is sent to the Graph API.
5. Success → `status = 'published'`, `fb_post_id` and `published_at` stored, book's
   `last_promoted_at` updated.
6. Failure → `status = 'failed'` with the real Facebook error message. Expired permissions set
   `fb_needs_reconnect` and the UI asks you to reconnect.
7. The queue is topped back up to 6 upcoming slots, always choosing the book promoted **least
   recently** so 20 books rotate evenly instead of one book repeating.

---

## Troubleshooting

| Symptom | Fix |
|---|---|
| "Facebook is not configured" | `FB_APP_ID` / `FB_APP_SECRET` secrets missing — add them and redeploy |
| Redirect URI error from Facebook | `APP_URL` must exactly match the deployed URL, and the same URL + `/api/fb/callback` must be in the Meta app |
| Posts stay `scheduled` | Cron trigger missing, or auto promotion is off |
| `permissions expired` in History | Click **Reconnect** in Settings |
| AI captions look templated | Workers AI daily quota reached — check the warning shown in the preview |
