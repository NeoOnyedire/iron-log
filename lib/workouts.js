const { kvGet, kvCommand, kvPipeline, parse } = require('./kv');

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const PREFIX = 'workouts:';
const CHUNK = 200;

function chunks(arr, n) {
  const out = [];
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
}

// One KV key per day, so two devices editing different days never overwrite each other.
async function loadWorkouts() {
  const keys = ((await kvCommand(['KEYS', PREFIX + '*'])) || []).filter((k) => DATE.test(k.slice(PREFIX.length)));
  const result = {};
  for (const part of chunks(keys, CHUNK)) {
    const values = await kvCommand(['MGET', ...part]);
    part.forEach((k, i) => {
      const v = parse(values[i]);
      if (v && typeof v === 'object') result[k.slice(PREFIX.length)] = v;
    });
  }

  // One-time migration of the old single-blob `workouts` key.
  const legacy = await kvGet('workouts');
  if (legacy && typeof legacy === 'object') {
    const missing = Object.entries(legacy).filter(([d, v]) => DATE.test(d) && v && typeof v === 'object' && !(d in result));
    for (const part of chunks(missing, CHUNK)) {
      await kvPipeline(part.map(([d, v]) => ['SET', PREFIX + d, JSON.stringify(v)]));
    }
    missing.forEach(([d, v]) => { result[d] = v; });
    await kvPipeline([['SET', 'workouts_backup', JSON.stringify(legacy)], ['DEL', 'workouts']]);
  }
  return result;
}

// days: { 'YYYY-MM-DD': entry | null }. null deletes the day.
async function saveDays(days) {
  const entries = Object.entries(days);
  if (entries.length > 500) throw Object.assign(new Error('too many days'), { status: 400 });
  const cmds = entries.map(([d, v]) => {
    if (!DATE.test(d)) throw Object.assign(new Error('bad date'), { status: 400 });
    if (v === null) return ['DEL', PREFIX + d];
    if (typeof v !== 'object' || !Array.isArray(v.exercises)) throw Object.assign(new Error('bad entry'), { status: 400 });
    return ['SET', PREFIX + d, JSON.stringify(v)];
  });
  for (const part of chunks(cmds, CHUNK)) await kvPipeline(part);
}

module.exports = { loadWorkouts, saveDays };
