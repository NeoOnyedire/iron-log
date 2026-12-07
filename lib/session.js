// Signed-cookie session. Uses Web Crypto so it runs in both the Edge
// middleware and Node API routes.
export const COOKIE = 'il_session';
export const STATE_COOKIE = 'il_state';
const DAYS = 30;
const enc = new TextEncoder();

function toB64u(bytes) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function fromB64u(str) {
  const b = atob(str.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
}
async function sign(data, secret) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return toB64u(new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(data))));
}
function same(a, b) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

export function secretOk() {
  return (process.env.SESSION_SECRET || '').length >= 16;
}
export function allowedEmails() {
  return (process.env.ALLOWED_EMAIL || '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean);
}

export async function createSession(email) {
  const payload = toB64u(enc.encode(JSON.stringify({ email, exp: Date.now() + DAYS * 864e5 })));
  return `${payload}.${await sign(payload, process.env.SESSION_SECRET)}`;
}

export async function verifySession(token) {
  if (!token || !secretOk()) return null;
  const [payload, sig] = token.split('.');
  if (!payload || !sig) return null;
  if (!same(sig, await sign(payload, process.env.SESSION_SECRET))) return null;
  try {
    const data = JSON.parse(new TextDecoder().decode(fromB64u(payload)));
    if (!data.exp || data.exp < Date.now()) return null;
    if (!allowedEmails().includes(String(data.email).toLowerCase())) return null; // removing an email revokes access
    return data;
  } catch {
    return null;
  }
}

export function cookieString(name, value, { maxAge, secure }) {
  return `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
}
export const SESSION_MAX_AGE = DAYS * 86400;
