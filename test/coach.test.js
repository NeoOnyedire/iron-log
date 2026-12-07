const test = require('node:test');
const assert = require('node:assert');
const C = require('../lib/coach');

const day = (exs, extra = {}) => ({ category: 'push', exercises: exs, ...extra });
const bench = (date, reps, weight, extra = {}) => ({ [date]: day([{ name: 'Barbell Bench Press', setLog: reps.map((r) => ({ reps: r, weight })), ...extra }]) });
const merge = (...o) => Object.assign({}, ...o);
const rec = (workouts, today, o = {}) => {
  const unit = o.unit || 'kg';
  const history = C.buildHistory(workouts, unit);
  const last = Object.keys(workouts).sort().pop();
  const layoff = last ? C.daysBetween(last, today) : 0;
  return C.recommendSession('push', history, { today, unit, injuries: o.injuries || [], layoffDays: layoff })[0];
};

test('all sets at top of range -> +2.5 kg with explanation', () => {
  const r = rec(bench('2026-12-08', [8, 8, 8, 8], 40), '2026-12-09');
  assert.equal(r.action, 'progress'); assert.equal(r.weight, 42.5);
  assert.match(r.reason, /8/); assert.match(r.reason, /42.5 kg/);
});
test('inside range but not top -> hold and aim for more reps', () => {
  const r = rec(bench('2026-12-01', [8, 8, 7, 6], 40), '2026-12-03');
  assert.equal(r.action, 'hold'); assert.equal(r.weight, 40); assert.deepEqual(r.aim, [8, 8, 8, 7]);
});
test('far above range -> double jump', () => {
  const r = rec(bench('2026-12-01', [10, 10, 10, 10], 40), '2026-12-03');
  assert.equal(r.action, 'jump'); assert.equal(r.weight, 45);
});
test('one bad session holds; severe drops one step; two in a row drops ~10%', () => {
  assert.equal(rec(bench('2026-12-01', [8, 7, 6, 5], 40), '2026-12-03').action, 'hold');
  const sev = rec(bench('2026-12-01', [6, 5, 4, 4], 40), '2026-12-03');
  assert.equal(sev.action, 'reduce'); assert.equal(sev.weight, 37.5);
  const two = rec(merge(bench('2026-11-24', [6, 5, 4, 4], 40), bench('2026-12-01', [6, 5, 4, 4], 40)), '2026-12-03');
  assert.equal(two.action, 'reduce'); assert.equal(two.weight, 35);
});
test('missed sets (3 of 4) -> repeat weight', () => {
  const r = rec(bench('2026-12-01', [8, 8, 8], 40), '2026-12-03');
  assert.equal(r.action, 'hold'); assert.match(r.reason, /3 of 4/);
});
test('short break keeps the plan; 2+ weeks goes lighter; longer goes lighter still', () => {
  assert.equal(rec(bench('2026-12-01', [8, 8, 8, 8], 40), '2026-12-12').action, 'progress');
  const two = rec(bench('2026-12-01', [8, 8, 8, 8], 40), '2026-12-16');
  assert.equal(two.action, 'return'); assert.equal(two.weight, 37.5);
  const six = rec(bench('2026-10-01', [8, 8, 8, 8], 40), '2026-12-08');
  assert.equal(six.action, 'return'); assert.equal(six.weight, 35);
});
test('skipping only this lift while still training does not cut the weight', () => {
  const w = merge(bench('2026-11-10', [8, 8, 8, 8], 40), { '2026-12-07': day([{ name: 'Barbell Rows', sets: '3', reps: '10', weight: '50' }], { category: 'pull' }) });
  const r = rec(w, '2026-12-08');
  assert.equal(r.weight, 40); assert.equal(r.action, 'hold');
});
test('pain flag -> 10% lighter, no progression', () => {
  const r = rec(bench('2026-12-01', [8, 8, 8, 8], 40, { pain: true }), '2026-12-03');
  assert.equal(r.action, 'reduce'); assert.equal(r.weight, 35); // 10% = 36, rounded to the nearest 2.5 plate
});
test('"hard" at top reps holds instead of progressing', () => {
  assert.equal(rec(bench('2026-12-01', [8, 8, 8, 8], 40, { feel: 'hard' }), '2026-12-03').action, 'hold');
});
test('active injury -> reassess, recovered -> return at 80% then hold 2 sessions', () => {
  const w = bench('2026-12-01', [8, 8, 8, 8], 40);
  const hurt = rec(w, '2026-12-03', { injuries: [{ area: 'shoulder', active: true, note: 'pinch' }] });
  assert.equal(hurt.action, 'reassess'); assert.match(hurt.reason, /pinch/);
  const back = rec(w, '2026-12-10', { injuries: [{ area: 'shoulder', active: false, resolvedAt: '2026-12-08' }] });
  assert.equal(back.action, 'return'); assert.equal(back.weight, 32.5);
  const after = merge(w, bench('2026-12-10', [8, 8, 8, 8], 32.5));
  const r = rec(after, '2026-12-12', { injuries: [{ area: 'shoulder', active: false, resolvedAt: '2026-12-08' }] });
  assert.equal(r.action, 'hold');
});
test('no history -> start; no reps -> asks to log', () => {
  assert.equal(rec({}, '2026-12-08').action, 'start');
  const r = rec({ '2026-12-01': day([{ name: 'Bench press', weight: '40' }]) }, '2026-12-03');
  assert.match(r.headline, /Log your reps/);
});
test('four sessions stuck at same weight -> reset', () => {
  const w = merge(bench('2026-11-10', [8, 7, 6, 6], 40), bench('2026-11-17', [8, 7, 6, 6], 40), bench('2026-11-24', [8, 7, 6, 6], 40), bench('2026-12-01', [8, 7, 6, 6], 40));
  const r = rec(w, '2026-12-03');
  assert.equal(r.action, 'reset'); assert.equal(r.weight, 35);
});
test('legacy entries ("4" sets, "8" reps, "40 kg") and rep lists parse', () => {
  const w = { '2026-12-01': day([{ name: 'bench press', sets: '4', reps: '8', weight: '40 kg' }]) };
  assert.equal(rec(w, '2026-12-03').weight, 42.5);
  const l = { '2026-12-01': day([{ name: 'bench press', sets: '4', reps: '8, 8, 7, 6', weight: '40kg' }]) };
  assert.equal(rec(l, '2026-12-03').action, 'hold');
});
test('lb unit uses lb jumps and converts kg-labelled weights', () => {
  const r = rec(bench('2026-12-01', [8, 8, 8, 8], 100), '2026-12-03', { unit: 'lb' });
  assert.equal(r.weight, 105);
  assert.equal(C.parseWeightField('45 kg', 'lb'), 99.21);
});
test('lateral raises share history across Push and Upper', () => {
  const w = { '2026-12-01': day([{ name: 'Lateral Raises', setLog: [12, 12, 12, 12].map((r) => ({ reps: r, weight: 8 })) }]) };
  const h = C.buildHistory(w, 'kg');
  const upper = C.recommendSession('upper', h, { today: '2026-12-03', unit: 'kg', layoffDays: 2 });
  assert.equal(upper.find((x) => x.exerciseId === 'U05').last.weight, 8);
});
test('bodyweight pull-ups: top reps -> add load', () => {
  const w = { '2026-12-01': { category: 'pull', exercises: [{ name: 'Pull-ups', setLog: [10, 10, 10, 10].map((r) => ({ reps: r, weight: 0 })) }] } };
  const r = C.recommendSession('pull', C.buildHistory(w, 'kg'), { today: '2026-12-03', unit: 'kg', layoffDays: 2 }).find((x) => x.exerciseId === 'PU02');
  assert.equal(r.action, 'progress'); assert.equal(r.weight, 2.5);
});
test('next session rotates push -> pull -> ... -> lower -> push', () => {
  assert.equal(C.nextSession({}, '2026-12-08').key, 'push');
  assert.equal(C.nextSession({ '2026-12-07': day([], { category: 'pull' }) }, '2026-12-08').key, 'legs');
  assert.equal(C.nextSession({ '2026-12-07': day([{ name: 'Hip Thrusts' }], { category: 'legs' }) }, '2026-12-08').key, 'push');
});
test('buildCoach returns dashboard pieces', () => {
  const w = merge(bench('2026-11-24', [8, 7, 6, 6], 40), bench('2026-12-01', [8, 8, 7, 7], 42.5), bench('2026-12-08', [8, 8, 8, 8], 42.5));
  const c = C.buildCoach({ workouts: w, unit: 'kg', today: '2026-12-09' });
  assert.equal(c.next.key, 'pull');
  assert.equal(c.dashboard.prs[0].heaviest.weight, 42.5);
  assert.ok(c.dashboard.progressing.some((l) => l.name === 'Barbell Bench Press'));
  assert.equal(c.dashboard.consistency.totalSessions, 3);
  assert.match(C.sessionToText(c.sessions.push.exercises), /Barbell Bench Press — 4 × 6–8 reps @ 45 kg/);
});
