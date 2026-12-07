const { kvGet, kvSet, kvDelete, kvGetPrefix } = require('./kv');

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const PREFIX = 'workouts:';

// One database row per day, so edits to different days do not overwrite each other.
async function loadWorkouts() {
  const rows = await kvGetPrefix(PREFIX);
  const result = {};
  for (const row of rows) {
    const date = row.key.slice(PREFIX.length);
    if (DATE.test(date) && row.value && typeof row.value === 'object') result[date] = row.value;
  }

  // One-time migration of the old single-blob `workouts` key.
  const legacy = await kvGet('workouts');
  if (legacy && typeof legacy === 'object' && !Array.isArray(legacy)) {
    const missing = Object.entries(legacy).filter(([date, value]) =>
      DATE.test(date) && value && typeof value === 'object' && !(date in result)
    );
    for (const [date, value] of missing) {
      await kvSet(PREFIX + date, value);
      result[date] = value;
    }
    await kvSet('workouts_backup', legacy);
    await kvDelete('workouts');
  }
  return result;
}

// days: { 'YYYY-MM-DD': entry | null }. null deletes the day.
async function saveDays(days) {
  const entries = Object.entries(days);
  if (entries.length > 500) throw Object.assign(new Error('too many days'), { status: 400 });
  for (const [date, value] of entries) {
    if (!DATE.test(date)) throw Object.assign(new Error('bad date'), { status: 400 });
    if (value === null) {
      await kvDelete(PREFIX + date);
      continue;
    }
    if (typeof value !== 'object' || Array.isArray(value) || !Array.isArray(value.exercises)) {
      throw Object.assign(new Error('bad entry'), { status: 400 });
    }
    await kvSet(PREFIX + date, value);
  }
}

module.exports = { loadWorkouts, saveDays };
