const { kvGet, kvSet } = require('../../lib/kv');

// Only the keys the app itself uses. Anything else (notably `google_tokens`,
// which holds your Calendar refresh token) is refused.
const ALLOWED = /^(settings|templates|bodyweight|plan|weekstate:\d{4}-\d{2}-\d{2}|training_program_state)$/;

export const config = { api: { bodyParser: { sizeLimit: '2mb' } } };

export default async function handler(req, res) {
  try {
    const key = req.method === 'GET' ? req.query.key : (req.body || {}).key;
    if (!key) return res.status(400).json({ error: 'key required' });
    if (typeof key !== 'string' || !ALLOWED.test(key)) return res.status(403).json({ error: 'key not allowed' });

    if (req.method === 'GET') {
      return res.status(200).json({ value: await kvGet(key) });
    }
    if (req.method === 'POST') {
      await kvSet(key, req.body.value);
      return res.status(200).json({ ok: true });
    }
    res.status(405).end();
  } catch (e) {
    res.status(500).json({ error: String((e && e.message) || e) });
  }
}
