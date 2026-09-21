const { saveTokens } = require('../../../../lib/google');

export default async function handler(req, res) {
  const { code, error } = req.query;
  if (error) {
    res.writeHead(302, { Location: '/?google_error=' + encodeURIComponent(String(error)) });
    return res.end();
  }
  if (!code) return res.status(400).send('Missing code');

  const host = req.headers['x-forwarded-host'] || req.headers.host;
  const proto = req.headers['x-forwarded-proto'] || 'https';
  const redirectUri = `${proto}://${host}/api/auth/google/callback`;

  try {
    const params = new URLSearchParams({
      client_id: process.env.GOOGLE_CLIENT_ID,
      client_secret: process.env.GOOGLE_CLIENT_SECRET,
      code: String(code),
      grant_type: 'authorization_code',
      redirect_uri: redirectUri,
    });
    const r = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: params.toString(),
    });
    const data = await r.json();
    if (!r.ok) throw new Error(JSON.stringify(data));
    await saveTokens({
      access_token: data.access_token,
      refresh_token: data.refresh_token,
      expiry_date: Date.now() + data.expires_in * 1000,
    });
    res.writeHead(302, { Location: '/?google_connected=1' });
    res.end();
  } catch (e) {
    res.writeHead(302, { Location: '/?google_error=' + encodeURIComponent(String((e && e.message) || e)) });
    res.end();
  }
}
