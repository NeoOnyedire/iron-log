const { runSync } = require('../../../lib/sync');

export default async function handler(req, res) {
  try {
    const result = await runSync();
    res.status(200).json(result);
  } catch (e) {
    res.status(500).json({ ok: false, error: String((e && e.message) || e) });
  }
}
