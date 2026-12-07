import { allowedEmails, secretOk } from '../../../lib/session';

// Public. Reports which setup steps are done (booleans only, never values).
export default function handler(req, res) {
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  const proto = req.headers['x-forwarded-proto'] || 'https';
  res.setHeader('Cache-Control', 'no-store');
  res.status(200).json({
    kv: !!(process.env.KV_REST_API_URL && process.env.KV_REST_API_TOKEN),
    google: !!(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET),
    session: secretOk(),
    allowed: allowedEmails().length > 0,
    cron: !!process.env.CRON_SECRET,
    redirectUri: `${proto}://${host}/api/auth/google/callback`,
  });
}
