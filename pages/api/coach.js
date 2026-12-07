const { kvGet, kvSet } = require('../../lib/kv');
const { loadWorkouts } = require('../../lib/workouts');
const { buildCoach, AREAS } = require('../../lib/coach');

const STATE_KEY = 'coach_state'; // { injuries: [...], notes: [...] }
const TZ = process.env.APP_TIMEZONE || 'Africa/Johannesburg';
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });

async function getState() {
  const s = (await kvGet(STATE_KEY)) || {};
  return { injuries: Array.isArray(s.injuries) ? s.injuries : [], notes: Array.isArray(s.notes) ? s.notes : [] };
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'no-store');
    const todayStr = fmt.format(new Date());

    if (req.method === 'GET') {
      const q = req.query.today;
      const today = typeof q === 'string' && DATE.test(q) ? q : todayStr;
      const [workouts, settings, state, schedule] = await Promise.all([
        loadWorkouts(), kvGet('settings'), getState(), kvGet('training_program_state'),
      ]);
      const unit = settings && settings.unit === 'lb' ? 'lb' : 'kg';
      const coach = buildCoach({
        workouts, unit, today, weeklyGoal: (settings && settings.weeklyGoal) || 4,
        injuries: state.injuries, notes: state.notes, schedule,
      });
      return res.status(200).json(coach);
    }

    if (req.method === 'POST') {
      const b = req.body || {};
      const state = await getState();
      const clean = (s, n) => String(s || '').trim().slice(0, n);
      if (b.action === 'addInjury') {
        if (!AREAS[b.area]) return res.status(400).json({ error: 'unknown area' });
        state.injuries.push({ id: Date.now().toString(36), area: b.area, note: clean(b.note, 200), since: todayStr, active: true });
      } else if (b.action === 'resolveInjury') {
        const i = state.injuries.find((x) => x.id === b.id);
        if (!i) return res.status(404).json({ error: 'not found' });
        i.active = false; i.resolvedAt = todayStr;
      } else if (b.action === 'removeInjury') {
        state.injuries = state.injuries.filter((x) => x.id !== b.id);
      } else if (b.action === 'addNote') {
        const text = clean(b.text, 300);
        if (!text) return res.status(400).json({ error: 'text required' });
        state.notes.unshift({ id: Date.now().toString(36), date: todayStr, text });
        state.notes = state.notes.slice(0, 30);
      } else if (b.action === 'removeNote') {
        state.notes = state.notes.filter((x) => x.id !== b.id);
      } else return res.status(400).json({ error: 'unknown action' });
      await kvSet(STATE_KEY, state);
      return res.status(200).json({ ok: true, injuries: state.injuries, notes: state.notes });
    }
    res.status(405).end();
  } catch (e) {
    res.status(e.status || 500).json({ error: String((e && e.message) || e) });
  }
}
