import { COOKIE, cookieString } from '../../../lib/session';

export default function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).end();
  const secure = (req.headers['x-forwarded-proto'] || 'https') === 'https';
  res.setHeader('Set-Cookie', cookieString(COOKIE, '', { maxAge: 0, secure }));
  res.status(200).json({ ok: true });
}
