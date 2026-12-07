const { kvGet } = require('./kv');
const { getValidAccessToken, listEvents, patchEvent } = require('./google');

const GYM_DAYS = ['mon', 'tue', 'thu', 'fri', 'sat'];
const DAY_OFFSET = { mon: 0, tue: 1, wed: 2, thu: 3, fri: 4, sat: 5, sun: 6 };
const MARKER = '\n\n— Iron Log plan —\n';
const TZ = process.env.APP_TIMEZONE || 'Africa/Johannesburg';

// All "which day is it" decisions are made in TZ, not in the server's UTC.
const dayFmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });

function ymdInTz(instant) {
  return dayFmt.format(instant); // YYYY-MM-DD
}
function addDaysStr(ymd, n) {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}
function mondayOfStr(ymd) {
  const [y, m, d] = ymd.split('-').map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return addDaysStr(ymd, dow === 0 ? -6 : 1 - dow);
}
function eventDay(ev) {
  if (!ev.start) return null;
  if (ev.start.date) return ev.start.date; // all-day events are already a plain date
  return ev.start.dateTime ? ymdInTz(new Date(ev.start.dateTime)) : null;
}

async function runSync(now = new Date()) {
  const accessToken = await getValidAccessToken();
  if (!accessToken) return { ok: false, error: 'not_connected' };

  const plan = (await kvGet('plan')) || {};
  const todayStr = ymdInTz(now);
  const weekKey = mondayOfStr(todayStr);
  const weekState = (await kvGet('weekstate:' + weekKey)) || {};

  // Fetch a day either side so timezone edges never fall outside the window.
  const events = await listEvents(
    accessToken,
    new Date(addDaysStr(weekKey, -1) + 'T00:00:00Z').toISOString(),
    new Date(addDaysStr(weekKey, 8) + 'T00:00:00Z').toISOString()
  );

  const results = [];
  let carry = [];

  for (const day of GYM_DAYS) {
    const date = addDaysStr(weekKey, DAY_OFFSET[day]);
    const planned = plan[day] || [];
    const state = weekState[day] || {};
    const undone = planned.filter((ex) => !state[ex.id]);
    const match = events.find((ev) => ev.status !== 'cancelled' && eventDay(ev) === date);

    if (date < todayStr) {
      carry = carry.concat(undone.map((ex) => ({ ...ex, fromDay: day })));
      results.push({ day, date, matched: !!match, skipped: 'already passed' });
      continue;
    }

    const finalList = [...carry, ...undone.map((ex) => ({ ...ex, fromDay: day }))];
    carry = [];

    if (match) {
      const checklist =
        finalList
          .map((ex) => {
            const bits = [ex.sets && `${ex.sets}x${ex.reps || '?'}`, ex.weight && `@ ${ex.weight}`].filter(Boolean).join(' ');
            const missedNote = ex.fromDay && ex.fromDay !== day ? ` (carried from ${ex.fromDay})` : '';
            return `[ ] ${ex.name}${bits ? ' — ' + bits : ''}${missedNote}`;
          })
          .join('\n') || '(nothing planned)';
      const baseDescription = (match.description || '').split(MARKER)[0].trimEnd();
      await patchEvent(accessToken, match.id, { description: `${baseDescription}${MARKER}${checklist}` });
      results.push({ day, date, matched: true, items: finalList.length });
    } else {
      results.push({ day, date, matched: false, items: finalList.length });
    }
  }

  return { ok: true, weekKey, timezone: TZ, syncedAt: new Date().toISOString(), results };
}

module.exports = { runSync, _t: { ymdInTz, addDaysStr, mondayOfStr, eventDay } };
