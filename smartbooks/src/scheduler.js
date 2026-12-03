// Cloud scheduler. Runs on Cloudflare Cron Triggers (see wrangler.jsonc),
// completely independent of the user's browser or phone.

import { uid } from './util.js';
import { generateCaption } from './ai.js';
import { publishToPage, friendlyError, isAuthError } from './facebook.js';

const TARGET_FUTURE = 6; // how many upcoming slots we keep queued per user

/** Build the next `count` allowed posting slots after `startTs`. */
export function computeSlots(settings, startTs, count, lastPublishedTs) {
  const hours = String(settings.posting_hours || '')
    .split(',')
    .map(Number)
    .filter((h) => Number.isInteger(h) && h >= 0 && h <= 23)
    .sort((a, b) => a - b);
  const days = new Set(
    String(settings.posting_days || '')
      .split(',')
      .map(Number)
      .filter((d) => Number.isInteger(d) && d >= 0 && d <= 6)
  );
  const offset = (settings.timezone_offset || 0) * 60000;
  const intervalMs = Math.max(1, settings.interval_hours || 24) * 3600000;
  const out = [];
  if (!hours.length || !days.size) return out;

  const localNow = new Date(startTs + offset);
  let cursor = lastPublishedTs || 0;

  for (let d = 0; d < 90 && out.length < count; d++) {
    const day = new Date(
      Date.UTC(localNow.getUTCFullYear(), localNow.getUTCMonth(), localNow.getUTCDate() + d)
    );
    if (!days.has(day.getUTCDay())) continue;
    for (const h of hours) {
      const ts =
        Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), h, 0, 0) - offset;
      if (ts <= startTs) continue;
      if (cursor && ts - cursor < intervalMs) continue;
      out.push(ts);
      cursor = ts;
      if (out.length >= count) break;
    }
  }
  return out;
}

/** Keep the queue topped up, rotating fairly across all active books. */
export async function ensureSchedule(env, userId) {
  const settings = await env.DB.prepare('SELECT * FROM settings WHERE user_id = ?').bind(userId).first();
  if (!settings || !settings.auto_promote) return 0;

  const books = (
    await env.DB.prepare("SELECT * FROM books WHERE user_id = ? AND status = 'active'").bind(userId).all()
  ).results;
  if (!books.length) return 0;

  const now = Date.now();
  const future = (
    await env.DB.prepare(
      "SELECT * FROM posts WHERE user_id = ? AND status = 'scheduled' AND scheduled_for > ? ORDER BY scheduled_for ASC"
    )
      .bind(userId, now)
      .all()
  ).results;

  const need = TARGET_FUTURE - future.length;
  if (need <= 0) return 0;

  const lastPublished = await env.DB.prepare(
    "SELECT MAX(published_at) AS t FROM posts WHERE user_id = ? AND status = 'published'"
  )
    .bind(userId)
    .first();

  const startFrom = future.length ? future[future.length - 1].scheduled_for : now;
  const slots = computeSlots(settings, startFrom, need, lastPublished?.t || 0);
  if (!slots.length) return 0;

  const counts = new Map();
  for (const p of future) counts.set(p.book_id, (counts.get(p.book_id) || 0) + 1);

  // Oldest-promoted first, so rotation is fair.
  const order = [...books].sort((a, b) => (a.last_promoted_at || 0) - (b.last_promoted_at || 0));

  const stmts = [];
  for (const ts of slots) {
    let best = order[0];
    let bestCount = Infinity;
    for (const b of order) {
      const c = counts.get(b.id) || 0;
      if (c < bestCount) {
        bestCount = c;
        best = b;
      }
    }
    counts.set(best.id, bestCount + 1);
    stmts.push(
      env.DB.prepare(
        `INSERT INTO posts (id, user_id, book_id, book_title, caption, angle, scheduled_for, status, created_at)
         VALUES (?, ?, ?, ?, '', NULL, ?, 'scheduled', ?)`
      ).bind(uid(), userId, best.id, best.title, ts, Date.now())
    );
  }
  if (stmts.length) await env.DB.batch(stmts);
  return stmts.length;
}

/** Generate a caption and publish one post. Never fakes success. */
export async function publishPost(env, post) {
  const settings = await env.DB.prepare('SELECT * FROM settings WHERE user_id = ?').bind(post.user_id).first();
  const book = await env.DB.prepare('SELECT * FROM books WHERE id = ?').bind(post.book_id).first();

  const fail = async (message) => {
    await env.DB.prepare("UPDATE posts SET status = 'failed', error = ? WHERE id = ?")
      .bind(message, post.id)
      .run();
    return { ok: false, error: message };
  };

  if (!settings?.auto_promote) {
    await env.DB.prepare("UPDATE posts SET status = 'cancelled', error = 'Automatic promotion is off.' WHERE id = ?")
      .bind(post.id)
      .run();
    return { ok: false, error: 'Automatic promotion is off.' };
  }
  if (!book || book.status !== 'active') {
    await env.DB.prepare("UPDATE posts SET status = 'cancelled', error = 'Book is paused or deleted.' WHERE id = ?")
      .bind(post.id)
      .run();
    return { ok: false, error: 'Book is paused or deleted.' };
  }
  if (!settings.fb_page_id || !settings.fb_token) {
    return fail('No Facebook Page connected. Connect one in Settings.');
  }

  const prev = await env.DB.prepare(
    "SELECT angle FROM posts WHERE user_id = ? AND book_id = ? AND angle IS NOT NULL ORDER BY scheduled_for DESC LIMIT 3"
  )
    .bind(post.user_id, book.id)
    .all();

  const { caption, angle } = await generateCaption(
    env,
    book,
    settings,
    prev.results.map((r) => r.angle)
  );

  await env.DB.prepare('UPDATE posts SET caption = ?, angle = ? WHERE id = ?')
    .bind(caption, angle, post.id)
    .run();

  let image = null;
  let imageType = book.cover_type || 'image/jpeg';
  if (book.cover_key) {
    try {
      const obj = await env.MEDIA.get(book.cover_key);
      if (obj) {
        image = await obj.arrayBuffer();
        imageType = obj.httpMetadata?.contentType || imageType;
      }
    } catch {
      image = null;
    }
  }

  try {
    const res = await publishToPage(env, {
      pageId: settings.fb_page_id,
      pageToken: settings.fb_token,
      caption,
      image,
      imageType,
    });
    const now = Date.now();
    await env.DB.prepare(
      "UPDATE posts SET status = 'published', fb_post_id = ?, published_at = ?, error = NULL WHERE id = ?"
    )
      .bind(res.id, now, post.id)
      .run();
    await env.DB.prepare(
      'UPDATE books SET last_promoted_at = ?, promote_count = promote_count + 1 WHERE id = ?'
    )
      .bind(now, book.id)
      .run();
    return { ok: true, fbPostId: res.id, caption };
  } catch (err) {
    const message = friendlyError(err);
    if (isAuthError(err)) {
      await env.DB.prepare('UPDATE settings SET fb_needs_reconnect = 1 WHERE user_id = ?')
        .bind(post.user_id)
        .run();
    }
    return fail(message);
  }
}

/** Cron entry point. */
export async function runScheduler(env) {
  const now = Date.now();
  const due = (
    await env.DB.prepare(
      "SELECT * FROM posts WHERE status = 'scheduled' AND scheduled_for <= ? ORDER BY scheduled_for ASC LIMIT 10"
    )
      .bind(now)
      .all()
  ).results;

  for (const post of due) {
    // Atomic claim: guarantees a post is published at most once, even if two
    // cron invocations overlap.
    const claim = await env.DB.prepare("UPDATE posts SET status = 'publishing' WHERE id = ? AND status = 'scheduled'")
      .bind(post.id)
      .run();
    if (!claim.meta?.changes) continue;
    await publishPost(env, post);
  }

  const users = (
    await env.DB.prepare('SELECT user_id FROM settings WHERE auto_promote = 1').all()
  ).results;
  for (const u of users) {
    try {
      await ensureSchedule(env, u.user_id);
    } catch {
      // one user's failure must not stop the rest
    }
  }

  // housekeeping
  await env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(now).run();
}
