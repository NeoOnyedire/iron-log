const { saveTokens, getTokens } = require('../../../../lib/google');
import { allowedEmails, createSession, secretOk, COOKIE, STATE_COOKIE, cookieString, SESSION_MAX_AGE } from '../../../../lib/session';

function readCookie(req, name) {
  const m = (req.headers.cookie || '').match(new RegExp('(?:^|; )' + name + '=([^;]*)'));
  return m ? m[1] : null;
}

export default async function handler(req, res) {
  const proto = req.headers['x-forwarded-proto'] || 'https';
  const secure = proto === 'https';
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  const clearState = cookieString(STATE_COOKIE, '', { maxAge: 0, secure });
  const back = (code, extra = []) => {
    res.setHeader('Set-Cookie', [clearState, ...extra]);
    res.writeHead(302, { Location: '/login?error=' + code });
    res.end();
  };

  const { code, error, state } = req.query;
  if (error) return back('denied');
  if (!code || !state || state !== readCookie(req, STATE_COOKIE)) return back('state');
  if (!secretOk() || allowedEmails().length === 0) return back('setup');

  try {
    const r = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: process.env.GOOGLE_CLIENT_ID,
        client_secret: process.env.GOOGLE_CLIENT_SECRET,
        code: String(code),
        grant_type: 'authorization_code',
        redirect_uri: `${proto}://${host}/api/auth/google/callback`,
      }).toString(),
    });
    const data = await r.json();
    if (!r.ok) throw new Error(JSON.stringify(data));

    const u = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
      headers: { Authorization: `Bearer ${data.access_token}` },
    });
    const info = await u.json();
    const email = String(info.email || '').toLowerCase();
    if (!u.ok || !email || info.email_verified === false) throw new Error('no verified email');
    if (!allowedEmails().includes(email)) return back('not_allowed');

    const existing = await getTokens();
    const refresh_token = data.refresh_token || (existing && existing.refresh_token);
    if (refresh_token) {
      await saveTokens({ access_token: data.access_token, refresh_token, expiry_date: Date.now() + data.expires_in * 1000 });
    }
    const session = await createSession(email);
    res.setHeader('Set-Cookie', [clearState, cookieString(COOKIE, session, { maxAge: SESSION_MAX_AGE, secure })]);
    res.writeHead(302, { Location: '/?google_connected=1' });
    res.end();
  } catch (e) {
    console.error('google callback failed', e);
    back('failed');
  }
}
