const { kvGet } = require('./kv');
const { getValidAccessToken, listEvents, patchEvent } = require('./google');

const GYM_DAYS = ['mon', 'tue', 'thu', 'fri', 'sat'];
const MARKER = '\n\n\u2014 Iron Log plan \u2014\n';

function startOfWeekMonday(d) {
  const date = new Date(d);
  date.setHours(0, 0, 0, 0);
  const dow = date.getDay();
  const diff = dow === 0 ? -6 : 1 - dow;
  date.setDate(date.getDate() + diff);
  return date;
}

function addDays(d, n) {
  const r = new Date(d);
  r.setDate(r.getDate() + n);
  return r;
}

function ymd(d) {
  return d.toISOString().slice(0, 10);
}

async function runSync() {
  const accessToken = await getValidAccessToken();
  if (!accessToken) return { ok: false, error: 'not_connected' };

  const plan = (await kvGet('plan')) || {};
  const now = new Date();
  const monday = startOfWeekMonday(now);
  const weekKey = ymd(monday);
  const stateKey = 'weekstate:' + weekKey;
  const weekState = (await kvGet(stateKey)) || {};

  const dayDate = {
    mon: monday,
    tue: addDays(monday, 1),
    wed: addDays(monday, 2),
    thu: addDays(monday, 3),
    fri: addDays(monday, 4),
    sat: addDays(monday, 5),
    sun: addDays(monday, 6),
  };

  const timeMin = monday.toISOString();
  const timeMax = addDays(monday, 7).toISOString();
  const events = await listEvents(accessToken, timeMin, timeMax);

  const today0 = new Date(now);
  today0.setHours(0, 0, 0, 0);

  const results = [];
  let carry = [];

  for (const day of GYM_DAYS) {
    const date = dayDate[day];
    const date0 = new Date(date);
    date0.setHours(0, 0, 0, 0);
    const planned = plan[day] || [];
    const state = weekState[day] || {};
    const undone = planned.filter((ex) => !state[ex.id]);
    const isPast = date0.getTime() < today0.getTime();

    const match = events.find((ev) => {
      const s = ev.start && (ev.start.dateTime || ev.start.date);
      if (!s) return false;
      const sd = new Date(s);
      return (
        sd.getFullYear() === date0.getFullYear() &&
        sd.getMonth() === date0.getMonth() &&
        sd.getDate() === date0.getDate()
      );
    });

    if (isPast) {
      carry = carry.concat(undone.map((ex) => ({ ...ex, fromDay: day })));
      results.push({ day, date: ymd(date0), matched: !!match, skipped: 'already passed' });
      continue;
    }

    const finalList = [...carry, ...undone.map((ex) => ({ ...ex, fromDay: day }))];
    carry = [];

    if (match) {
      const checklist =
        finalList
          .map((ex) => {
            const box = state[ex.id] ? '[x]' : '[ ]';
            const bits = [ex.sets && `${ex.sets}x${ex.reps || '?'}`, ex.weight && `@ ${ex.weight}`]
              .filter(Boolean)
              .join(' ');
            const missedNote = ex.fromDay && ex.fromDay !== day ? ` (carried from ${ex.fromDay})` : '';
            return `${box} ${ex.name}${bits ? ' \u2014 ' + bits : ''}${missedNote}`;
          })
          .join('\n') || '(nothing planned)';
      const baseDescription = (match.description || '').split(MARKER)[0].trimEnd();
      const newDescription = `${baseDescription}${MARKER}${checklist}`;
      await patchEvent(accessToken, match.id, { description: newDescription });
      results.push({ day, date: ymd(date0), matched: true, items: finalList.length });
    } else {
      results.push({ day, date: ymd(date0), matched: false, items: finalList.length });
    }
  }

  return { ok: true, weekKey, syncedAt: new Date().toISOString(), results };
}

module.exports = { runSync };
