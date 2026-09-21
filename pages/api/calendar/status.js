const { getTokens } = require('../../../lib/google');

export default async function handler(req, res) {
  try {
    const t = await getTokens();
    res.status(200).json({ connected: !!(t && t.refresh_token) });
  } catch (e) {
    res.status(200).json({ connected: false, error: String((e && e.message) || e) });
  }
}
