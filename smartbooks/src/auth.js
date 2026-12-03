// Password hashing (PBKDF2-SHA256) + session cookies.
// NOTE: iteration count is kept moderate so the Worker stays inside the
// CPU budget of the Workers Free plan. Use a long, unique password.

import { bytesToB64, b64ToBytes, uid } from './util.js';

const ITERATIONS = 20000;
const enc = new TextEncoder();

export async function hashPassword(password, saltB64) {
  const salt = saltB64 ? b64ToBytes(saltB64) : crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt, iterations: ITERATIONS, hash: 'SHA-256' },
    key,
    256
  );
  return { hash: bytesToB64(new Uint8Array(bits)), salt: bytesToB64(salt) };
}

function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function verifyPassword(password, hash, salt) {
  const { hash: candidate } = await hashPassword(password, salt);
  return timingSafeEqual(candidate, hash);
}

export async function createSession(env, userId) {
  const id = uid();
  const now = Date.now();
  const expires = now + 1000 * 60 * 60 * 24 * 30; // 30 days
  await env.DB.prepare('INSERT INTO sessions (id, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)')
    .bind(id, userId, expires, now)
    .run();
  return { id, expires };
}

export async function destroySession(env, sessionId) {
  if (!sessionId) return;
  await env.DB.prepare('DELETE FROM sessions WHERE id = ?').bind(sessionId).run();
}

export async function userFromRequest(env, request, cookies) {
  const sid = cookies['sb_session'];
  if (!sid) return null;
  const row = await env.DB.prepare(
    'SELECT s.id AS sid, s.expires_at, u.id, u.email FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ?'
  )
    .bind(sid)
    .first();
  if (!row) return null;
  if (row.expires_at < Date.now()) {
    await destroySession(env, sid);
    return null;
  }
  return { id: row.id, email: row.email, sessionId: row.sid };
}

export async function ensureSettings(env, userId) {
  const existing = await env.DB.prepare('SELECT * FROM settings WHERE user_id = ?').bind(userId).first();
  if (existing) return existing;
  await env.DB.prepare('INSERT INTO settings (user_id, updated_at) VALUES (?, ?)').bind(userId, Date.now()).run();
  return env.DB.prepare('SELECT * FROM settings WHERE user_id = ?').bind(userId).first();
}
