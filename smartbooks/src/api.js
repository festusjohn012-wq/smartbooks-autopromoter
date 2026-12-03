import { json, bad, uid, parseCookies, cookie, isEmail, str, isHttpUrl, csvInts } from './util.js';
import { hashPassword, verifyPassword, createSession, destroySession, userFromRequest, ensureSettings } from './auth.js';
import { generateCaption, ANGLES } from './ai.js';
import { authUrl, exchangeCode, longLivedToken, listPages, getPageToken, verifyPage } from './facebook.js';
import { ensureSchedule, publishPost, computeSlots } from './scheduler.js';

const SESSION_COOKIE = 'sb_session';
const STATE_COOKIE = 'sb_oauth_state';
const MAX_COVER_BYTES = 8 * 1024 * 1024;
const ALLOWED_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];

/* ------------------------------------------------------------------ helpers */

function publicSettings(s) {
  return {
    auto_promote: !!s.auto_promote,
    interval_hours: s.interval_hours,
    posting_hours: s.posting_hours,
    posting_days: s.posting_days,
    timezone_offset: s.timezone_offset,
    ai_model: s.ai_model,
    fb_page_id: s.fb_page_id,
    fb_page_name: s.fb_page_name,
    fb_connected: Boolean(s.fb_page_id && s.fb_token),
    fb_needs_reconnect: !!s.fb_needs_reconnect,
    fb_connected_at: s.fb_connected_at,
  };
}

function publicBook(b) {
  return {
    id: b.id,
    title: b.title,
    description: b.description,
    audience: b.audience,
    category: b.category,
    amazon_url: b.amazon_url,
    cover_url: b.cover_key ? `/api/covers/${b.id}` : null,
    status: b.status,
    last_promoted_at: b.last_promoted_at,
    promote_count: b.promote_count,
    created_at: b.created_at,
  };
}

function publicPost(p) {
  return {
    id: p.id,
    book_id: p.book_id,
    book_title: p.book_title,
    caption: p.caption,
    angle: p.angle,
    scheduled_for: p.scheduled_for,
    status: p.status,
    fb_post_id: p.fb_post_id,
    error: p.error,
    published_at: p.published_at,
  };
}

async function readJson(request) {
  try {
    return await request.json();
  } catch {
    return {};
  }
}

async function saveCover(env, userId, bookId, file) {
  if (!file || typeof file === 'string') return null;
  if (!ALLOWED_TYPES.includes(file.type)) {
    throw new Error('Cover must be a JPG, PNG, WEBP or GIF image.');
  }
  if (file.size > MAX_COVER_BYTES) {
    throw new Error('Cover image must be smaller than 8 MB.');
  }
  const ext = file.type.split('/')[1].replace('jpeg', 'jpg');
  const key = `covers/${userId}/${bookId}.${ext}`;
  await env.MEDIA.put(key, await file.arrayBuffer(), {
    httpMetadata: { contentType: file.type, cacheControl: 'public, max-age=31536000' },
  });
  return { key, type: file.type };
}

/* ------------------------------------------------------------------- router */

const routes = [];
const route = (method, pattern, handler, { auth = true } = {}) => {
  routes.push({ method, pattern, handler, auth });
};

/* ---- auth ---- */

route(
  'GET',
  /^\/setup-status$/,
  async ({ env }) => {
    const row = await env.DB.prepare('SELECT COUNT(*) AS n FROM users').first();
    return json({ needsSetup: (row?.n || 0) === 0 });
  },
  { auth: false }
);

route(
  'POST',
  /^\/setup$/,
  async ({ env, request }) => {
    const existing = await env.DB.prepare('SELECT COUNT(*) AS n FROM users').first();
    if ((existing?.n || 0) > 0) return bad('This app is already set up. Please sign in.', 409);
    const body = await readJson(request);
    const email = str(body.email, 200).toLowerCase();
    const password = str(body.password, 200);
    if (!isEmail(email)) return bad('Enter a valid email address.');
    if (password.length < 8) return bad('Password must be at least 8 characters.');
    const { hash, salt } = await hashPassword(password);
    const id = uid();
    await env.DB.prepare(
      'INSERT INTO users (id, email, password_hash, password_salt, created_at) VALUES (?, ?, ?, ?, ?)'
    )
      .bind(id, email, hash, salt, Date.now())
      .run();
    await ensureSettings(env, id);
    const session = await createSession(env, id);
    return json(
      { ok: true, user: { id, email } },
      200,
      { 'set-cookie': cookie(SESSION_COOKIE, session.id, { maxAge: 60 * 60 * 24 * 30 }) }
    );
  },
  { auth: false }
);

route(
  'POST',
  /^\/login$/,
  async ({ env, request }) => {
    const body = await readJson(request);
    const email = str(body.email, 200).toLowerCase();
    const password = str(body.password, 200);
    const user = await env.DB.prepare('SELECT * FROM users WHERE email = ?').bind(email).first();
    if (!user || !(await verifyPassword(password, user.password_hash, user.password_salt))) {
      return bad('Incorrect email or password.', 401);
    }
    await ensureSettings(env, user.id);
    const session = await createSession(env, user.id);
    return json(
      { ok: true, user: { id: user.id, email: user.email } },
      200,
      { 'set-cookie': cookie(SESSION_COOKIE, session.id, { maxAge: 60 * 60 * 24 * 30 }) }
    );
  },
  { auth: false }
);

route('POST', /^\/logout$/, async ({ env, user }) => {
  await destroySession(env, user.sessionId);
  return json({ ok: true }, 200, { 'set-cookie': cookie(SESSION_COOKIE, '', { maxAge: -1 }) });
});

route('GET', /^\/me$/, async ({ user }) => json({ user: { id: user.id, email: user.email } }));

/* ---- dashboard ---- */

route('GET', /^\/dashboard$/, async ({ env, user }) => {
  const settings = await ensureSettings(env, user.id);
  const now = Date.now();

  const counts = await env.DB.prepare(
    `SELECT
       (SELECT COUNT(*) FROM books WHERE user_id = ?) AS total_books,
       (SELECT COUNT(*) FROM books WHERE user_id = ? AND status = 'active') AS active_books,
       (SELECT COUNT(*) FROM posts WHERE user_id = ? AND status = 'published') AS published,
       (SELECT COUNT(*) FROM posts WHERE user_id = ? AND status = 'failed') AS failed,
       (SELECT COUNT(*) FROM posts WHERE user_id = ? AND status = 'scheduled' AND scheduled_for > ?) AS upcoming`
  )
    .bind(user.id, user.id, user.id, user.id, user.id, now)
    .first();

  const next = await env.DB.prepare(
    "SELECT * FROM posts WHERE user_id = ? AND status = 'scheduled' ORDER BY scheduled_for ASC LIMIT 1"
  )
    .bind(user.id)
    .first();

  const recent = (
    await env.DB.prepare(
      "SELECT * FROM posts WHERE user_id = ? AND status IN ('published','failed') ORDER BY COALESCE(published_at, scheduled_for) DESC LIMIT 6"
    )
      .bind(user.id)
      .all()
  ).results;

  const books = (
    await env.DB.prepare('SELECT * FROM books WHERE user_id = ? ORDER BY created_at DESC LIMIT 6')
      .bind(user.id)
      .all()
  ).results;

  return json({
    stats: {
      total_books: counts?.total_books || 0,
      active_books: counts?.active_books || 0,
      published: counts?.published || 0,
      failed: counts?.failed || 0,
      upcoming: counts?.upcoming || 0,
    },
    settings: publicSettings(settings),
    next_post: next ? publicPost(next) : null,
    recent: recent.map(publicPost),
    books: books.map(publicBook),
  });
});

/* ---- books ---- */

route('GET', /^\/books$/, async ({ env, user }) => {
  const rows = (
    await env.DB.prepare('SELECT * FROM books WHERE user_id = ? ORDER BY created_at DESC').bind(user.id).all()
  ).results;
  return json({ books: rows.map(publicBook) });
});

route('POST', /^\/books$/, async ({ env, user, request }) => {
  const form = await request.formData();
  const title = str(form.get('title'), 200);
  const description = str(form.get('description'), 4000);
  const audience = str(form.get('audience'), 300);
  const category = str(form.get('category'), 120);
  const amazon_url = str(form.get('amazon_url'), 1000);

  if (title.length < 2) return bad('Book title is required.');
  if (description.length < 20) return bad('Please add a description of at least 20 characters.');
  if (!isHttpUrl(amazon_url)) return bad('Enter a valid purchase link (starting with https://).');

  const id = uid();
  let cover = null;
  try {
    cover = await saveCover(env, user.id, id, form.get('cover'));
  } catch (e) {
    return bad(e.message);
  }

  const now = Date.now();
  await env.DB.prepare(
    `INSERT INTO books (id, user_id, title, description, audience, category, amazon_url, cover_key, cover_type, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)`
  )
    .bind(id, user.id, title, description, audience, category, amazon_url, cover?.key || null, cover?.type || null, now, now)
    .run();

  await ensureSchedule(env, user.id);
  const book = await env.DB.prepare('SELECT * FROM books WHERE id = ?').bind(id).first();
  return json({ book: publicBook(book) }, 201);
});

route('PUT', /^\/books\/([^/]+)$/, async ({ env, user, request, params }) => {
  const book = await env.DB.prepare('SELECT * FROM books WHERE id = ? AND user_id = ?')
    .bind(params[0], user.id)
    .first();
  if (!book) return bad('Book not found.', 404);

  const ct = request.headers.get('content-type') || '';
  let title = book.title;
  let description = book.description;
  let audience = book.audience;
  let category = book.category;
  let amazon_url = book.amazon_url;
  let cover = null;

  if (ct.includes('multipart/form-data')) {
    const form = await request.formData();
    title = str(form.get('title'), 200) || title;
    description = str(form.get('description'), 4000) || description;
    audience = str(form.get('audience'), 300);
    category = str(form.get('category'), 120);
    amazon_url = str(form.get('amazon_url'), 1000) || amazon_url;
    try {
      cover = await saveCover(env, user.id, book.id, form.get('cover'));
    } catch (e) {
      return bad(e.message);
    }
  } else {
    const body = await readJson(request);
    if (body.title !== undefined) title = str(body.title, 200);
    if (body.description !== undefined) description = str(body.description, 4000);
    if (body.audience !== undefined) audience = str(body.audience, 300);
    if (body.category !== undefined) category = str(body.category, 120);
    if (body.amazon_url !== undefined) amazon_url = str(body.amazon_url, 1000);
  }

  if (title.length < 2) return bad('Book title is required.');
  if (description.length < 20) return bad('Please add a description of at least 20 characters.');
  if (!isHttpUrl(amazon_url)) return bad('Enter a valid purchase link (starting with https://).');

  await env.DB.prepare(
    `UPDATE books SET title = ?, description = ?, audience = ?, category = ?, amazon_url = ?,
       cover_key = COALESCE(?, cover_key), cover_type = COALESCE(?, cover_type), updated_at = ?
     WHERE id = ? AND user_id = ?`
  )
    .bind(title, description, audience, category, amazon_url, cover?.key || null, cover?.type || null, Date.now(), book.id, user.id)
    .run();

  // keep queued post titles in sync
  await env.DB.prepare("UPDATE posts SET book_title = ? WHERE book_id = ? AND status = 'scheduled'")
    .bind(title, book.id)
    .run();

  const updated = await env.DB.prepare('SELECT * FROM books WHERE id = ?').bind(book.id).first();
  return json({ book: publicBook(updated) });
});

route('POST', /^\/books\/([^/]+)\/status$/, async ({ env, user, request, params }) => {
  const body = await readJson(request);
  const status = body.status === 'paused' ? 'paused' : 'active';
  const book = await env.DB.prepare('SELECT * FROM books WHERE id = ? AND user_id = ?')
    .bind(params[0], user.id)
    .first();
  if (!book) return bad('Book not found.', 404);

  await env.DB.prepare('UPDATE books SET status = ?, updated_at = ? WHERE id = ?')
    .bind(status, Date.now(), book.id)
    .run();

  if (status === 'paused') {
    await env.DB.prepare(
      "UPDATE posts SET status = 'cancelled', error = 'Book paused' WHERE book_id = ? AND status = 'scheduled'"
    )
      .bind(book.id)
      .run();
  }
  await ensureSchedule(env, user.id);
  return json({ ok: true, status });
});

route('DELETE', /^\/books\/([^/]+)$/, async ({ env, user, params }) => {
  const book = await env.DB.prepare('SELECT * FROM books WHERE id = ? AND user_id = ?')
    .bind(params[0], user.id)
    .first();
  if (!book) return bad('Book not found.', 404);
  if (book.cover_key) {
    try {
      await env.MEDIA.delete(book.cover_key);
    } catch {}
  }
  await env.DB.prepare("UPDATE posts SET status = 'cancelled', error = 'Book deleted' WHERE book_id = ? AND status = 'scheduled'")
    .bind(book.id)
    .run();
  await env.DB.prepare('DELETE FROM books WHERE id = ? AND user_id = ?').bind(book.id, user.id).run();
  await ensureSchedule(env, user.id);
  return json({ ok: true });
});

/* ---- covers (public so Facebook can fetch them) ---- */

route(
  'GET',
  /^\/covers\/([^/]+)$/,
  async ({ env, params }) => {
    const book = await env.DB.prepare('SELECT cover_key, cover_type FROM books WHERE id = ?')
      .bind(params[0])
      .first();
    if (!book?.cover_key) return new Response('Not found', { status: 404 });
    const obj = await env.MEDIA.get(book.cover_key);
    if (!obj) return new Response('Not found', { status: 404 });
    return new Response(obj.body, {
      headers: {
        'content-type': obj.httpMetadata?.contentType || book.cover_type || 'image/jpeg',
        'cache-control': 'public, max-age=31536000, immutable',
      },
    });
  },
  { auth: false }
);

/* ---- AI preview ---- */

route('POST', /^\/ai\/preview$/, async ({ env, user, request }) => {
  const body = await readJson(request);
  const book = await env.DB.prepare('SELECT * FROM books WHERE id = ? AND user_id = ?')
    .bind(str(body.bookId, 100), user.id)
    .first();
  if (!book) return bad('Book not found.', 404);
  const settings = await ensureSettings(env, user.id);
  const result = await generateCaption(env, book, settings, []);
  return json(result);
});

route('GET', /^\/ai\/angles$/, async () => json({ angles: ANGLES }));

/* ---- posts ---- */

route('GET', /^\/posts$/, async ({ env, user, url }) => {
  const status = url.searchParams.get('status');
  const from = Number(url.searchParams.get('from') || 0);
  const to = Number(url.searchParams.get('to') || 0);
  const limit = Math.min(Number(url.searchParams.get('limit') || 100), 300);

  let sql = 'SELECT * FROM posts WHERE user_id = ?';
  const binds = [user.id];
  if (status && status !== 'all') {
    sql += ' AND status = ?';
    binds.push(status);
  }
  if (from) {
    sql += ' AND scheduled_for >= ?';
    binds.push(from);
  }
  if (to) {
    sql += ' AND scheduled_for <= ?';
    binds.push(to);
  }
  sql += ' ORDER BY scheduled_for DESC LIMIT ?';
  binds.push(limit);

  const rows = (await env.DB.prepare(sql).bind(...binds).all()).results;
  return json({ posts: rows.map(publicPost) });
});

route('POST', /^\/posts\/([^/]+)\/cancel$/, async ({ env, user, params }) => {
  const post = await env.DB.prepare('SELECT * FROM posts WHERE id = ? AND user_id = ?')
    .bind(params[0], user.id)
    .first();
  if (!post) return bad('Post not found.', 404);
  if (post.status !== 'scheduled') return bad('Only scheduled posts can be cancelled.');
  await env.DB.prepare("UPDATE posts SET status = 'cancelled', error = 'Cancelled by you' WHERE id = ?")
    .bind(post.id)
    .run();
  return json({ ok: true });
});

route('POST', /^\/books\/([^/]+)\/promote-now$/, async ({ env, user, params }) => {
  const settings = await ensureSettings(env, user.id);
  if (!settings.fb_page_id || !settings.fb_token) {
    return bad('Connect a Facebook Page in Settings first.', 400);
  }
  const book = await env.DB.prepare('SELECT * FROM books WHERE id = ? AND user_id = ?')
    .bind(params[0], user.id)
    .first();
  if (!book) return bad('Book not found.', 404);

  const id = uid();
  await env.DB.prepare(
    `INSERT INTO posts (id, user_id, book_id, book_title, caption, angle, scheduled_for, status, created_at)
     VALUES (?, ?, ?, ?, '', NULL, ?, 'publishing', ?)`
  )
    .bind(id, user.id, book.id, book.title, Date.now(), Date.now())
    .run();

  const post = await env.DB.prepare('SELECT * FROM posts WHERE id = ?').bind(id).first();
  const result = await publishPost(env, post);
  const saved = await env.DB.prepare('SELECT * FROM posts WHERE id = ?').bind(id).first();
  if (!result.ok) return json({ ok: false, error: result.error, post: publicPost(saved) }, 502);
  return json({ ok: true, post: publicPost(saved) });
});

/* ---- settings ---- */

route('GET', /^\/settings$/, async ({ env, user }) => {
  const s = await ensureSettings(env, user.id);
  return json({ settings: publicSettings(s) });
});

route('PUT', /^\/settings$/, async ({ env, user, request }) => {
  const body = await readJson(request);
  const s = await ensureSettings(env, user.id);

  const auto = body.auto_promote === undefined ? s.auto_promote : body.auto_promote ? 1 : 0;
  const interval = Math.min(Math.max(Number(body.interval_hours ?? s.interval_hours) || 24, 1), 720);
  const hours = csvInts(body.posting_hours ?? s.posting_hours, 0, 23, '9,13,18');
  const days = csvInts(body.posting_days ?? s.posting_days, 0, 6, '1,2,3,4,5,6,0');
  const tz = Math.min(Math.max(Number(body.timezone_offset ?? s.timezone_offset) || 0, -720), 840);
  const model = str(body.ai_model ?? s.ai_model, 120) || s.ai_model;

  if (auto && !(s.fb_page_id && s.fb_token)) {
    return bad('Connect a Facebook Page before turning on automatic promotion.');
  }

  await env.DB.prepare(
    `UPDATE settings SET auto_promote = ?, interval_hours = ?, posting_hours = ?, posting_days = ?,
       timezone_offset = ?, ai_model = ?, updated_at = ? WHERE user_id = ?`
  )
    .bind(auto, interval, hours, days, tz, model, Date.now(), user.id)
    .run();

  if (!auto) {
    await env.DB.prepare("UPDATE posts SET status = 'cancelled', error = 'Automatic promotion turned off' WHERE user_id = ? AND status = 'scheduled'")
      .bind(user.id)
      .run();
  } else {
    // rebuild the queue with the new rules
    await env.DB.prepare("DELETE FROM posts WHERE user_id = ? AND status = 'scheduled'").bind(user.id).run();
    await ensureSchedule(env, user.id);
  }

  const updated = await env.DB.prepare('SELECT * FROM settings WHERE user_id = ?').bind(user.id).first();
  return json({ settings: publicSettings(updated) });
});

route('GET', /^\/schedule\/preview$/, async ({ env, user }) => {
  const s = await ensureSettings(env, user.id);
  const last = await env.DB.prepare(
    "SELECT MAX(published_at) AS t FROM posts WHERE user_id = ? AND status = 'published'"
  )
    .bind(user.id)
    .first();
  const slots = computeSlots(s, Date.now(), 5, last?.t || 0);
  return json({ slots });
});

/* ---- facebook oauth ---- */

route('GET', /^\/fb\/start$/, async ({ env, user }) => {
  if (!env.FB_APP_ID || !env.FB_APP_SECRET) {
    return bad('Facebook is not configured on the server yet (FB_APP_ID / FB_APP_SECRET secrets are missing).', 500);
  }
  // Bind the OAuth state to the signed-in user so the callback knows who to attach the Page to.
  const state = `${uid()}.${user.id}`;
  return json({ url: authUrl(env, state) }, 200, {
    'set-cookie': cookie(STATE_COOKIE, state, { maxAge: 600 }),
  });
});

route(
  'GET',
  /^\/fb\/callback$/,
  async ({ env, url, cookies }) => {
    const code = url.searchParams.get('code');
    const state = url.searchParams.get('state');
    const expected = cookies[STATE_COOKIE];
    const back = (msg) => Response.redirect(`${env.APP_URL}/?fb=${encodeURIComponent(msg)}#settings`, 302);

    if (!code) return back('denied');
    if (!state || !expected || state !== expected) return back('state_mismatch');

    const userId = state.split('.')[1];
    if (!userId) return back('state_mismatch');

    try {
      const short = await exchangeCode(env, code);
      const long = await longLivedToken(env, short.access_token);
      const pages = await listPages(env, long.access_token);

      // Store the long-lived user token so the user can pick a Page.
      await ensureSettings(env, userId);
      await env.DB.prepare('UPDATE settings SET fb_user_token = ?, updated_at = ? WHERE user_id = ?')
        .bind(long.access_token, Date.now(), userId)
        .run();

      if (pages.length === 1 && pages[0].hasToken) {
        const page = await getPageToken(env, long.access_token, pages[0].id);
        await env.DB.prepare(
          'UPDATE settings SET fb_page_id = ?, fb_page_name = ?, fb_token = ?, fb_needs_reconnect = 0, fb_connected_at = ? WHERE user_id = ?'
        )
          .bind(page.id, page.name, page.token, Date.now(), userId)
          .run();
        return back('connected');
      }
      return back('choose_page');
    } catch (e) {
      return back(`error:${encodeURIComponent(e.message || 'unknown')}`);
    }
  },
  { auth: false }
);

route('GET', /^\/fb\/pages$/, async ({ env, user }) => {
  const s = await ensureSettings(env, user.id);
  if (!s.fb_user_token) return bad('Start the Facebook connection first.', 400);
  const pages = await listPages(env, s.fb_user_token);
  return json({ pages });
});

route('POST', /^\/fb\/select-page$/, async ({ env, user, request }) => {
  const body = await readJson(request);
  const pageId = str(body.pageId, 100);
  const s = await ensureSettings(env, user.id);
  if (!s.fb_user_token) return bad('Start the Facebook connection first.', 400);
  if (!pageId) return bad('Choose a Page.');
  try {
    const page = await getPageToken(env, s.fb_user_token, pageId);
    await verifyPage(env, page.id, page.token);
    await env.DB.prepare(
      'UPDATE settings SET fb_page_id = ?, fb_page_name = ?, fb_token = ?, fb_needs_reconnect = 0, fb_connected_at = ? WHERE user_id = ?'
    )
      .bind(page.id, page.name, page.token, Date.now(), user.id)
      .run();
    return json({ ok: true, page: { id: page.id, name: page.name } });
  } catch (e) {
    return bad(e.message || 'Could not connect that Page.', 400);
  }
});

route('POST', /^\/fb\/disconnect$/, async ({ env, user }) => {
  await env.DB.prepare(
    'UPDATE settings SET fb_page_id = NULL, fb_page_name = NULL, fb_token = NULL, fb_user_token = NULL, auto_promote = 0, fb_needs_reconnect = 0 WHERE user_id = ?'
  )
    .bind(user.id)
    .run();
  await env.DB.prepare("UPDATE posts SET status = 'cancelled', error = 'Facebook disconnected' WHERE user_id = ? AND status = 'scheduled'")
    .bind(user.id)
    .run();
  return json({ ok: true });
});

/* --------------------------------------------------------------- dispatcher */

export async function handleApi(request, env) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/^\/api/, '') || '/';
  const cookies = parseCookies(request.headers.get('cookie'));

  for (const r of routes) {
    if (r.method !== request.method) continue;
    const m = path.match(r.pattern);
    if (!m) continue;

    let user = null;
    if (r.auth) {
      user = await userFromRequest(env, request, cookies);
      if (!user) return bad('Not signed in.', 401);
    }

    try {
      return await r.handler({ request, env, url, params: m.slice(1), user, cookies });
    } catch (err) {
      console.error('API error', path, err?.stack || err);
      return bad(err?.message || 'Something went wrong.', 500);
    }
  }
  return bad('Not found.', 404);
}
