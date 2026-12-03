// Meta Graph API integration.
// Official publishing permissions only: pages_show_list, pages_read_engagement,
// pages_manage_posts. Nothing here bypasses Meta review or restrictions.

const SCOPES = ['pages_show_list', 'pages_read_engagement', 'pages_manage_posts'].join(',');

function graph(env) {
  return `https://graph.facebook.com/${env.FB_API_VERSION || 'v23.0'}`;
}

export function authUrl(env, state) {
  const redirect = `${env.APP_URL.replace(/\/$/, '')}/api/fb/callback`;
  const p = new URLSearchParams({
    client_id: env.FB_APP_ID,
    redirect_uri: redirect,
    state,
    response_type: 'code',
    scope: SCOPES,
  });
  return `https://www.facebook.com/${env.FB_API_VERSION || 'v23.0'}/dialog/oauth?${p}`;
}

async function fbJson(res) {
  let body = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  if (!res.ok || body?.error) {
    const e = body?.error || {};
    const msg = e.message || `Facebook returned HTTP ${res.status}`;
    const err = new Error(msg);
    err.code = e.code;
    err.subcode = e.error_subcode;
    err.type = e.type;
    err.fbtrace = e.fbtrace_id;
    throw err;
  }
  return body;
}

export async function exchangeCode(env, code) {
  const redirect = `${env.APP_URL.replace(/\/$/, '')}/api/fb/callback`;
  const p = new URLSearchParams({
    client_id: env.FB_APP_ID,
    client_secret: env.FB_APP_SECRET,
    redirect_uri: redirect,
    code,
  });
  const res = await fetch(`${graph(env)}/oauth/access_token?${p}`);
  return fbJson(res);
}

export async function longLivedToken(env, shortToken) {
  const p = new URLSearchParams({
    grant_type: 'fb_exchange_token',
    client_id: env.FB_APP_ID,
    client_secret: env.FB_APP_SECRET,
    fb_exchange_token: shortToken,
  });
  const res = await fetch(`${graph(env)}/oauth/access_token?${p}`);
  return fbJson(res);
}

export async function listPages(env, userToken) {
  const p = new URLSearchParams({
    fields: 'id,name,access_token,tasks',
    limit: '100',
    access_token: userToken,
  });
  const res = await fetch(`${graph(env)}/me/accounts?${p}`);
  const body = await fbJson(res);
  return (body.data || []).map((pg) => ({
    id: pg.id,
    name: pg.name,
    hasToken: Boolean(pg.access_token),
    canPost: !pg.tasks || pg.tasks.includes('CREATE_CONTENT') || pg.tasks.includes('MANAGE'),
  }));
}

export async function getPageToken(env, userToken, pageId) {
  const p = new URLSearchParams({ fields: 'id,name,access_token', access_token: userToken });
  const res = await fetch(`${graph(env)}/${pageId}?${p}`);
  const body = await fbJson(res);
  if (!body.access_token) throw new Error('Facebook did not return a Page access token. Make sure you granted access to this Page.');
  return { id: body.id, name: body.name, token: body.access_token };
}

export async function verifyPage(env, pageId, pageToken) {
  const p = new URLSearchParams({ fields: 'id,name', access_token: pageToken });
  const res = await fetch(`${graph(env)}/${pageId}?${p}`);
  return fbJson(res);
}

/**
 * Publish to a Page. Uploads the cover image directly (multipart) so Facebook
 * does not have to fetch anything from us. Returns { id } on success and throws
 * on any rejection — we never report a fake success.
 */
export async function publishToPage(env, { pageId, pageToken, caption, image, imageType }) {
  if (!pageId || !pageToken) throw new Error('No Facebook Page is connected.');

  if (image && image.byteLength > 0) {
    const form = new FormData();
    form.append('caption', caption);
    form.append('access_token', pageToken);
    form.append('published', 'true');
    form.append('source', new Blob([image], { type: imageType || 'image/jpeg' }), 'cover.jpg');
    const res = await fetch(`${graph(env)}/${pageId}/photos`, { method: 'POST', body: form });
    const body = await fbJson(res);
    return { id: body.id || body.post_id, kind: 'photo' };
  }

  const res = await fetch(`${graph(env)}/${pageId}/feed`, {
    method: 'POST',
    body: new URLSearchParams({ message: caption, access_token: pageToken }),
  });
  const body = await fbJson(res);
  return { id: body.id, kind: 'feed' };
}

export function isAuthError(err) {
  return err?.code === 190 || err?.code === 102 || err?.code === 10 || err?.code === 200;
}

export function friendlyError(err) {
  if (!err) return 'Unknown error';
  if (isAuthError(err)) {
    return 'Facebook permissions expired or were revoked. Reconnect your Facebook Page in Settings.';
  }
  if (err.code === 368) return 'Facebook temporarily blocked posting from this Page. Try again later.';
  if (err.code === 4 || err.code === 32 || err.code === 613) return 'Facebook rate limit reached. The post will be retried on the next run.';
  return err.message || String(err);
}
