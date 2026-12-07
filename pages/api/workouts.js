const { loadWorkouts, saveDays } = require('../../lib/workouts');

export const config = { api: { bodyParser: { sizeLimit: '4mb' } } };

export default async function handler(req, res) {
  try {
    if (req.method === 'GET') {
      res.setHeader('Cache-Control', 'no-store');
      return res.status(200).json({ workouts: await loadWorkouts() });
    }
    if (req.method === 'POST') {
      const days = req.body && req.body.days;
      if (!days || typeof days !== 'object') return res.status(400).json({ error: 'days required' });
      await saveDays(days);
      return res.status(200).json({ ok: true });
    }
    res.status(405).end();
  } catch (e) {
    res.status(e.status || 500).json({ error: String((e && e.message) || e) });
  }
}
