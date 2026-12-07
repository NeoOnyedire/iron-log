import { allowedEmails, secretOk, STATE_COOKIE, cookieString } from '../../../../lib/session';

export default function handler(req, res) {
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  const proto = req.headers['x-forwarded-proto'] || 'https';
  const back = (code) => { res.writeHead(302, { Location: '/login?error=' + code }); res.end(); };

  if (!process.env.GOOGLE_CLIENT_ID || !process.env.GOOGLE_CLIENT_SECRET || !secretOk() || allowedEmails().length === 0) {
    return back('setup');
  }
  const state = crypto.randomUUID();
  const params = new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID,
    redirect_uri: `${proto}://${host}/api/auth/google/callback`,
    response_type: 'code',
    access_type: 'offline',
    prompt: 'consent',
    state,
    scope: 'openid email https://www.googleapis.com/auth/calendar',
  });
  res.setHeader('Set-Cookie', cookieString(STATE_COOKIE, state, { maxAge: 600, secure: proto === 'https' }));
  res.writeHead(302, { Location: `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}` });
  res.end();
}
