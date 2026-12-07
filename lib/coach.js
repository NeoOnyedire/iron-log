'use strict';
/**
 * Iron Log coach engine.
 *
 * Pure functions only (no database, no network), so every rule can be unit-tested.
 * It reads the same per-day workout records the app already stores
 * ({ 'YYYY-MM-DD': { category, exercises: [{ name, sets, reps, weight, ... }] } })
 * and turns them into:
 *   - a recommended weight + rep target for every exercise in the next session
 *   - an explanation of *why* (the user can read the reasoning)
 *   - PRs, progressing / plateau / declining lifts, consistency and muscle-group history
 *
 * Progression model: "double progression". Stay at a weight until every set reaches the top
 * of the rep range, then add load. Struggle twice in a row -> reduce. Long layoff -> come back lighter.
 */

const PROGRAM = require('../training-program.json').program;

/* ------------------------------------------------------------------ catalogue */

const SESSION_ORDER = PROGRAM.sessions.map((s) => s.key);
const SESSIONS = Object.fromEntries(
  PROGRAM.sessions.map((s) => [s.key, { key: s.key, name: s.name, emoji: s.emoji, focus: s.focus, exerciseIds: s.exercise_ids }])
);

function parseRange(label) {
  const m = String(label).match(/(\d+)(?:\s*-\s*(\d+))?/);
  if (!m) return { min: 8, max: 12 };
  const min = Number(m[1]);
  return { min, max: m[2] ? Number(m[2]) : min };
}

// Primary muscle first, then helpers. Used for volume-by-muscle and injury matching.
const MUSCLES = {
  P01: ['chest', 'triceps', 'shoulders'], P02: ['chest', 'shoulders', 'triceps'], P03: ['shoulders', 'triceps'],
  P04: ['shoulders'], P05: ['triceps', 'chest'], P06: ['triceps'],
  PU01: ['back', 'hamstrings', 'glutes'], PU02: ['back', 'biceps'], PU03: ['back', 'biceps'],
  PU04: ['back', 'biceps'], PU05: ['shoulders', 'back'], PU06: ['biceps'],
  L01: ['quads', 'glutes'], L02: ['hamstrings', 'glutes', 'back'], L03: ['quads', 'glutes'],
  L04: ['quads', 'glutes', 'hamstrings'], L05: ['hamstrings'], L06: ['calves'],
  U01: ['chest', 'shoulders', 'triceps'], U02: ['back', 'biceps'], U03: ['chest', 'triceps', 'shoulders'],
  U04: ['back', 'biceps'], U05: ['shoulders'], U06: ['triceps'], U07: ['biceps'],
  LO01: ['quads', 'glutes'], LO02: ['glutes', 'hamstrings'], LO03: ['quads', 'glutes'],
  LO04: ['hamstrings'], LO05: ['calves'], LO06: ['core'],
};
const MUSCLE_LIST = ['chest', 'back', 'shoulders', 'biceps', 'triceps', 'quads', 'hamstrings', 'glutes', 'calves', 'core'];

// Body areas the user can flag. An area matches an exercise by muscle (primary or helper) or by exact id.
const AREAS = {
  shoulder: { label: 'Shoulder', muscles: ['shoulders'] },
  chest: { label: 'Chest', muscles: ['chest'] },
  'upper back': { label: 'Upper back', muscles: ['back'] },
  'lower back': { label: 'Lower back', ids: ['PU01', 'PU03', 'U04', 'L01', 'L02', 'LO01', 'LO02'] },
  elbow: { label: 'Elbow', muscles: ['triceps', 'biceps'] },
  knee: { label: 'Knee', muscles: ['quads'] },
  hip: { label: 'Hip / glute', muscles: ['glutes'] },
  hamstring: { label: 'Hamstring', muscles: ['hamstrings'] },
  calf: { label: 'Calf', muscles: ['calves'] },
  core: { label: 'Core', muscles: ['core'] },
};

// Load jumps. `inc` = what we add when you've earned it, `step` = what the weights physically come in.
const LOAD = {
  heavy: { inc: { kg: 5, lb: 10 }, step: { kg: 2.5, lb: 5 } },
  barbell: { inc: { kg: 2.5, lb: 5 }, step: { kg: 2.5, lb: 5 } },
  dumbbell: { inc: { kg: 2, lb: 5 }, step: { kg: 2, lb: 5 } },
  small_db: { inc: { kg: 1, lb: 2.5 }, step: { kg: 1, lb: 2.5 } },
  stack: { inc: { kg: 2.5, lb: 5 }, step: { kg: 2.5, lb: 5 } },
  bodyweight: { inc: { kg: 2.5, lb: 5 }, step: { kg: 2.5, lb: 5 } },
};
const LOAD_CLASS = {
  PU01: 'heavy', L01: 'heavy', L02: 'heavy', L03: 'heavy', LO01: 'heavy', LO02: 'heavy',
  P01: 'barbell', P03: 'barbell', PU03: 'barbell', U01: 'barbell',
  P02: 'dumbbell', U03: 'dumbbell', L04: 'dumbbell', LO03: 'dumbbell', PU06: 'dumbbell', U07: 'dumbbell',
  P04: 'small_db', U05: 'small_db',
  P06: 'stack', PU04: 'stack', PU05: 'stack', L05: 'stack', L06: 'stack', LO04: 'stack', LO05: 'stack', U04: 'stack', U06: 'stack',
  P05: 'bodyweight', PU02: 'bodyweight', U02: 'bodyweight', LO06: 'bodyweight',
};

// The same movement appears on two days (Lateral Raises on Push and Upper): share one history.
const SAME_LIFT = { U05: 'P04' };

const CATALOG = PROGRAM.exercise_catalog.map(([id, name, session, sets, reps, equipment]) => {
  const range = parseRange(reps);
  return {
    id, name, session, sets, repMin: range.min, repMax: range.max,
    perSide: /each_leg/.test(reps), equipment,
    liftKey: SAME_LIFT[id] || id,
    loadClass: LOAD_CLASS[id] || 'stack',
    muscles: MUSCLES[id] || [],
  };
});
const BY_ID = Object.fromEntries(CATALOG.map((e) => [e.id, e]));

/* ------------------------------------------------------------------ name matching */

function norm(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[-_/]/g, ' ')
    .replace(/[^a-z0-9 ]/g, '')
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w))
    .join(' ');
}

const ALIASES = {
  P01: ['bench', 'bench press', 'flat bench', 'flat bench press', 'barbell bench', 'bb bench press'],
  P02: ['incline db press', 'incline dumbbell bench', 'incline dumbbell bench press', 'incline press dumbbell'],
  P03: ['overhead press', 'shoulder press', 'ohp', 'military press', 'barbell overhead press', 'dumbbell shoulder press'],
  P04: ['lateral raise', 'side raise', 'side lateral raise', 'db lateral raise', 'cable lateral raise'],
  P05: ['dip', 'tricep dip', 'triceps dip', 'assisted dip', 'chest dip'],
  P06: ['tricep pushdown', 'triceps pushdown', 'cable pushdown', 'pushdown', 'tricep pressdown', 'rope pushdown'],
  PU01: ['deadlift', 'conventional deadlift', 'barbell deadlift'],
  PU02: ['pull up', 'pullup', 'chin up', 'chinup', 'assisted pull up'],
  PU03: ['barbell row', 'bent over row', 'bent over barbell row', 'bb row', 'row'],
  PU04: ['seated cable row', 'cable row', 'seated row'],
  PU05: ['face pull', 'rope face pull'],
  PU06: ['curl', 'barbell curl', 'dumbbell curl', 'bicep curl', 'biceps curl', 'db curl', 'ez bar curl'],
  L01: ['squat', 'back squat', 'barbell back squat'],
  L02: ['rdl', 'romanian deadlift', 'stiff leg deadlift'],
  L03: ['leg press', 'seated leg press', '45 leg press'],
  L04: ['walking lunge', 'lunge', 'dumbbell walking lunge'],
  L05: ['hamstring curl', 'lying hamstring curl', 'seated hamstring curl', 'lying leg curl'],
  L06: ['standing calf raise', 'calf raise'],
  U01: ['incline bench', 'incline bench press', 'incline barbell bench', 'incline barbell bench press'],
  U02: ['weighted pull up', 'weighted pullup', 'weighted chin up'],
  U03: ['dumbbell bench press', 'db chest press', 'dumbbell press', 'db bench press', 'dumbbell bench'],
  U04: ['t bar row', 'tbar row', 'machine row', 'chest supported row', 'seated machine row'],
  U05: ['lateral raise', 'side raise'],
  U06: ['skull crusher', 'skullcrusher', 'lying tricep extension', 'ez bar skull crusher'],
  U07: ['hammer curl', 'dumbbell hammer curl'],
  LO01: ['front squat', 'hack squat', 'machine hack squat'],
  LO02: ['hip thrust', 'barbell hip thrust', 'glute bridge', 'machine hip thrust'],
  LO03: ['bulgarian split squat', 'split squat', 'rear foot elevated split squat'],
  LO04: ['leg curl', 'seated leg curl', 'machine leg curl'],
  LO05: ['seated calf raise'],
  LO06: ['hanging leg raise', 'cable crunch', 'leg raise', 'hanging knee raise'],
};

const NAME_INDEX = (() => {
  const idx = new Map();
  const add = (alias, id) => {
    const k = norm(alias);
    // An alias shared by two catalogue entries goes to the first one, except lateral raises
    // where both ids share a lift key anyway.
    if (k && !idx.has(k)) idx.set(k, id);
  };
  CATALOG.forEach((e) => add(e.name, e.id));
  Object.entries(ALIASES).forEach(([id, list]) => list.forEach((a) => add(a, id)));
  return idx;
})();

/** Catalogue exercise for a free-text name, or null when it is not one of the programme lifts. */
function matchCatalog(name) {
  const id = NAME_INDEX.get(norm(name));
  return id ? BY_ID[id] : null;
}

/* ------------------------------------------------------------------ parsing helpers */

const LB_PER_KG = 2.20462;

function parseWeightField(raw, unit) {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  const s = String(raw).trim().toLowerCase();
  if (!s) return null;
  if (/^(bw|bodyweight|body weight)$/.test(s)) return 0;
  const m = s.match(/-?\d+(?:[.,]\d+)?/);
  if (!m) return /bw|bodyweight/.test(s) ? 0 : null;
  let value = parseFloat(m[0].replace(',', '.'));
  const hasLb = /\blbs?\b|pounds?/.test(s) || /\d\s*lbs?\b/.test(s);
  const hasKg = /\bkgs?\b|kilo/.test(s) || /\d\s*kgs?\b/.test(s);
  if (hasLb && unit === 'kg') value = value / LB_PER_KG;
  else if (hasKg && unit === 'lb') value = value * LB_PER_KG;
  return round2(value);
}

function parseRepsField(raw) {
  if (raw === null || raw === undefined || raw === '') return [];
  if (Array.isArray(raw)) return raw.map(Number).filter((n) => Number.isFinite(n) && n >= 0);
  const out = [];
  for (const tok of String(raw).split(/[\s,;/]+/)) {
    const m = tok.match(/^(\d+)(?:-(\d+))?$/);
    if (m) out.push(Number(m[1])); // a range like "6-8" counts as the lower number: be conservative
  }
  return out;
}

function round2(n) { return Math.round(n * 100) / 100; }
function roundTo(n, step) { return round2(Math.round(n / step) * step); }
function fmtNum(n) { return String(round2(n)).replace(/\.0+$/, ''); }
function fmtW(w, unit) { return w === 0 ? 'bodyweight' : `${fmtNum(w)} ${unit}`; }

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function fmtDate(ymd) { const [, m, d] = ymd.split('-').map(Number); return `${MONTHS[m - 1]} ${d}`; }
function utc(ymd) { const [y, m, d] = ymd.split('-').map(Number); return Date.UTC(y, m - 1, d); }
function daysBetween(a, b) { return Math.round((utc(b) - utc(a)) / 86400000); }
function addDays(ymd, n) { return new Date(utc(ymd) + n * 86400000).toISOString().slice(0, 10); }
function mondayOf(ymd) { const dow = new Date(utc(ymd)).getUTCDay(); return addDays(ymd, dow === 0 ? -6 : 1 - dow); }
const e1rm = (w, reps) => w * (1 + Math.min(reps, 12) / 30);

/** One logged exercise entry -> [{reps, weight}] */
function entrySets(entry, unit) {
  if (Array.isArray(entry.setLog) && entry.setLog.length) {
    return entry.setLog
      .map((s) => ({ reps: Number(s.reps), weight: parseWeightField(s.weight, unit) }))
      .filter((s) => Number.isFinite(s.reps) && s.reps > 0)
      .map((s) => ({ reps: s.reps, weight: s.weight === null ? 0 : s.weight }));
  }
  const weight = parseWeightField(entry.weight, unit);
  const reps = parseRepsField(entry.reps);
  if (!reps.length) return [];
  const declared = parseInt(entry.sets, 10);
  let list = reps;
  if (reps.length === 1 && declared > 1) list = Array(declared).fill(reps[0]); // "4 sets, 8 reps"
  return list.map((r) => ({ reps: r, weight: weight === null ? 0 : weight }));
}

/* ------------------------------------------------------------------ history */

function isTrainingDay(day) {
  if (!day || typeof day !== 'object') return false;
  if (day.category === 'rest') return false;
  return (Array.isArray(day.exercises) && day.exercises.length > 0) || (!!day.category && day.category !== 'rest');
}

function pickWorking(sets) {
  if (!sets.length) return { weight: null, sets: [] };
  const byWeight = new Map();
  sets.forEach((s) => byWeight.set(s.weight, (byWeight.get(s.weight) || 0) + 1));
  const weights = [...byWeight.keys()].sort((a, b) => b - a);
  const working = weights.find((w) => byWeight.get(w) >= 2) ?? weights[0];
  return { weight: working, sets: sets.filter((s) => s.weight === working) };
}

/**
 * workouts -> Map(liftKey -> sessions[]) oldest first.
 * session = { date, name, exerciseId, sets, workingWeight, workingSets: [reps], pain, feel, session }
 */
function buildHistory(workouts, unit) {
  const lifts = new Map();
  const dates = Object.keys(workouts || {}).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort();
  for (const date of dates) {
    const day = workouts[date];
    if (!day || !Array.isArray(day.exercises)) continue;
    const perLift = new Map();
    for (const entry of day.exercises) {
      if (!entry || !entry.name) continue;
      const cat = (entry.exerciseId && BY_ID[entry.exerciseId]) || matchCatalog(entry.name);
      const key = cat ? cat.liftKey : `custom:${norm(entry.name)}`;
      if (!perLift.has(key)) {
        perLift.set(key, { date, name: cat ? cat.name : String(entry.name).trim(), exerciseId: cat ? cat.id : null, sets: [], pain: false, feel: '', session: entry.session || null, coach: null, custom: !cat });
      }
      const s = perLift.get(key);
      s.sets.push(...entrySets(entry, unit));
      if (entry.pain) s.pain = true;
      if (entry.feel) s.feel = entry.feel;
      if (entry.coach) s.coach = entry.coach;
    }
    for (const [key, s] of perLift) {
      const w = pickWorking(s.sets);
      s.workingWeight = w.weight;
      s.workingSets = w.sets.map((x) => x.reps);
      s.best = bestOf(s.sets);
      if (!lifts.has(key)) lifts.set(key, []);
      lifts.get(key).push(s);
    }
  }
  return lifts;
}

function bestOf(sets) {
  let top = null;
  for (const s of sets) {
    const score = s.weight > 0 ? e1rm(s.weight, s.reps) : s.reps;
    if (!top || score > top.score) top = { weight: s.weight, reps: s.reps, score };
  }
  return top;
}

function sessionScore(s) {
  if (!s.workingSets.length) return null;
  if (s.workingWeight > 0) return s.workingSets.reduce((a, r) => a + e1rm(s.workingWeight, r), 0) / s.workingSets.length; // average, so gains on later sets count
  return s.workingSets.reduce((a, b) => a + b, 0);
}

/** Overall: days since you trained at all (any exercise). */
function lastTrainingDate(workouts) {
  const d = Object.keys(workouts || {}).filter((k) => isTrainingDay(workouts[k])).sort();
  return d.length ? d[d.length - 1] : null;
}

/* ------------------------------------------------------------------ the recommendation */

function increments(ex, unit) {
  const cls = LOAD[ex.loadClass] || LOAD.stack;
  return { inc: cls.inc[unit] || cls.inc.kg, step: cls.step[unit] || cls.step.kg };
}

function lighter(weight, pct, step) {
  if (weight <= 0) return 0;
  const target = roundTo(weight * (1 - pct), step);
  return Math.max(0, Math.min(target, round2(weight - step))); // always at least one step lighter
}

function evaluate(session, ex) {
  const reps = session.workingSets;
  const n = reps.length;
  const min = n ? Math.min(...reps) : 0;
  const under = reps.filter((r) => r < ex.repMin).length;
  return {
    n, min, under,
    setsOK: n >= ex.sets,
    allTop: n > 0 && reps.every((r) => r >= ex.repMax),
    overshoot: n > 0 && reps.every((r) => r >= ex.repMax + 2),
    allAtLeastMin: n > 0 && under === 0,
    struggled: under > 0,
    severe: under >= 2 || (n > 0 && min < ex.repMin - 2),
  };
}

function repsText(reps) {
  if (!reps.length) return 'no reps';
  return reps.every((r) => r === reps[0]) ? `${reps.length} × ${reps[0]}` : reps.join(', ');
}

function rangeLabel(ex) {
  const r = ex.repMin === ex.repMax ? `${ex.repMin}` : `${ex.repMin}–${ex.repMax}`;
  return `${r} reps${ex.perSide ? ' each side' : ''}`;
}

/** How many sessions in a row (most recent first) stayed at ~the same weight without doing more total reps. */
function stallRun(sessions) {
  const last = sessions[sessions.length - 1];
  if (!last || !last.workingSets.length || last.workingWeight === null) return { sameWeight: 0, stalls: 0 };
  let sameWeight = 1;
  let stalls = 0;
  let stalling = true;
  for (let i = sessions.length - 2; i >= 0; i--) {
    const cur = sessions[i + 1];
    const prev = sessions[i];
    if (!prev.workingSets.length || prev.workingWeight !== last.workingWeight) break;
    sameWeight++;
    const total = (s) => s.workingSets.reduce((a, b) => a + b, 0);
    if (stalling && total(cur) <= total(prev)) stalls++;
    else stalling = false;
  }
  return { sameWeight, stalls };
}

function liftStatus(sessions) {
  const scored = sessions.map(sessionScore).filter((x) => x !== null);
  if (scored.length < 2) return 'new';
  const win = scored.slice(-4);
  const first = win[0];
  const last = win[win.length - 1];
  const pct = first > 0 ? (last - first) / first : 0;
  if (pct >= 0.015) return 'progressing';
  if (pct <= -0.03) return 'declining';
  return win.length >= 3 ? 'plateau' : 'steady';
}

function injuryFor(ex, injuries) {
  return (injuries || []).filter((i) => i && i.active).find((i) => {
    const area = AREAS[i.area];
    if (!area) return false;
    if (area.ids && area.ids.includes(ex.id)) return true;
    return !!(area.muscles && ex.muscles.some((m) => area.muscles.includes(m)));
  }) || null;
}

function recentlyRecovered(ex, injuries, today) {
  return (injuries || []).find((i) => {
    if (!i || i.active || !i.resolvedAt) return false;
    const area = AREAS[i.area];
    if (!area) return false;
    const hit = (area.ids && area.ids.includes(ex.id)) || (area.muscles && ex.muscles.some((m) => area.muscles.includes(m)));
    return hit && daysBetween(i.resolvedAt, today) <= 42 && daysBetween(i.resolvedAt, today) >= 0;
  }) || null;
}

/**
 * Recommend what to do for one exercise next time.
 * ctx = { ex, sessions (oldest first), today, layoffDays, unit, injuries }
 */
function recommendLift(ctx) {
  const { ex, sessions = [], today, unit = 'kg', injuries = [] } = ctx;
  const layoffDays = ctx.layoffDays || 0;
  const { inc, step } = increments(ex, unit);
  const last = sessions[sessions.length - 1] || null;
  const prev = sessions.length > 1 ? sessions[sessions.length - 2] : null;
  const name = ex.name;

  const base = {
    exerciseId: ex.id, name, session: ex.session, sets: ex.sets, repMin: ex.repMin, repMax: ex.repMax,
    repLabel: rangeLabel(ex), perSide: ex.perSide, equipment: ex.equipment, unit,
    target: `${ex.sets} × ${rangeLabel(ex)}`,
    weight: null, action: 'start', tone: 'new', headline: '', reason: '', aim: null, flags: [],
    status: liftStatus(sessions),
    last: last ? { date: last.date, weight: last.workingWeight, reps: last.workingSets, daysAgo: Math.max(0, daysBetween(last.date, today)), pain: last.pain } : null,
    sessionsLogged: sessions.length,
  };
  const out = (patch) => {
    const r = { ...base, ...patch };
    r.weightLabel = r.weight === null ? null : fmtW(r.weight, unit);
    return r;
  };

  // 1. Active injury on this movement
  const hurt = injuryFor(ex, injuries);
  if (hurt) {
    const w = last && last.workingWeight > 0 ? lighter(last.workingWeight, 0.4, step) : null;
    return out({
      action: 'reassess', tone: 'care', weight: w,
      headline: 'Reassess before lifting',
      reason: `You've flagged your ${AREAS[hurt.area].label.toLowerCase()}${hurt.note ? ` (“${hurt.note}”)` : ''}. ${name} loads that area, so there's no progression until you mark it recovered.`
        + (w !== null ? ` If you test it, keep it light (about ${fmtW(w, unit)}, roughly 60% of your last working weight), stop at the first sign of pain, or swap in a movement that doesn't use that area.` : ' Test it with a very light weight or swap in a movement that doesn\'t use that area.'),
      flags: ['injury'],
    });
  }

  // 2. Never done it
  if (!last) {
    return out({
      action: 'start', tone: 'new', weight: null,
      headline: 'Find your starting weight',
      reason: `No history for ${name} yet. Pick a weight you could lift for about ${ex.repMax + 2} reps (2–3 reps left in the tank) and do ${ex.sets} sets. Log it and the coach will take it from there.`,
    });
  }
  if (!last.workingSets.length || last.workingWeight === null) {
    return out({
      action: 'hold', tone: 'hold', weight: last.workingWeight,
      headline: 'Log your reps',
      reason: `On ${fmtDate(last.date)} ${name} was logged without reps, so there's nothing to judge. Log the reps for each set this time and the coach can start progressing it.`,
    });
  }

  const lw = last.workingWeight;
  const ev = evaluate(last, ex);
  const did = `${repsText(last.workingSets)} at ${fmtW(lw, unit)}`;
  const when = fmtDate(last.date);
  const exGap = Math.max(0, daysBetween(last.date, today));

  // 3. Pain on the last session
  if (last.pain) {
    const w = lighter(lw, 0.1, step);
    return out({
      action: 'reduce', tone: 'down', weight: lw > 0 ? w : 0, flags: ['pain'],
      headline: lw > 0 ? `Drop to ${fmtW(w, unit)}` : 'Keep it easy',
      reason: `You flagged pain on ${name} on ${when}. We're taking the load down about 10% (${fmtW(lw, unit)} → ${fmtW(w, unit)}) and holding off on progression. Keep it pain-free, and if it keeps hurting, mark the area under Recovery & injuries.`,
    });
  }

  // 4. Long layoff: come back lighter
  if (layoffDays >= 14 && lw > 0) {
    const pct = layoffDays >= 56 ? 0.15 : layoffDays >= 28 ? 0.1 : 0.05;
    const w = lighter(lw, pct, step);
    const weeks = Math.round(layoffDays / 7);
    return out({
      action: 'return', tone: 'down', weight: w, flags: ['layoff'],
      headline: `Ease back in at ${fmtW(w, unit)}`,
      reason: `It's been ${layoffDays} days (about ${weeks} week${weeks === 1 ? '' : 's'}) since you last trained. Your last working weight was ${fmtW(lw, unit)}; coming back about ${Math.round(pct * 100)}% lighter (${fmtW(w, unit)}) lets you rebuild safely. If it feels easy, the normal progression picks up again next session.`,
      aim: null,
    });
  }

  // 5. Returning from a recent injury
  const recovered = recentlyRecovered(ex, injuries, today);
  const afterRecovery = recovered ? sessions.filter((s) => s.date > recovered.resolvedAt).length : 0;
  if (recovered && afterRecovery === 0 && lw > 0) {
    const w = lighter(lw, 0.2, step);
    return out({
      action: 'return', tone: 'care', weight: w, flags: ['recovering'],
      headline: `Return at ${fmtW(w, unit)}`,
      reason: `Your ${AREAS[recovered.area].label.toLowerCase()} is marked recovered. Restart ${name} at about 80% of your last working weight (${fmtW(w, unit)}) and don't push the load until you've had two clean sessions.`,
    });
  }
  const noProgressYet = recovered && afterRecovery < 2;

  // helpers for the "hold" family
  const gapNote = exGap >= 21 ? ` It's been ${Math.round(exGap / 7)} weeks since you did this lift, so repeat the weight before adding more.` : '';
  const missedNote = layoffDays >= 8 && layoffDays < 14 ? ` You missed a few days, but a short break doesn't change the plan.` : '';
  const hold = (headline, reason, extra = {}) => out({ action: 'hold', tone: 'hold', weight: lw, headline, reason, ...extra });
  const aimFor = () => Array.from({ length: ex.sets }, (_, i) => Math.min(ex.repMax, (last.workingSets[i] ?? ex.repMin - 1) + 1));

  // 6. Struggled (below the bottom of the rep range)
  if (ev.struggled) {
    const priorStruggle = prev && prev.workingSets.length && prev.workingWeight !== null && prev.workingWeight >= lw * 0.97 && evaluate(prev, ex).struggled;
    if (priorStruggle && lw > 0) {
      const w = lighter(lw, 0.1, step);
      return out({
        action: 'reduce', tone: 'down', weight: w, flags: ['struggling'],
        headline: `Drop to ${fmtW(w, unit)}`,
        reason: `You fell short of ${ex.repMin} reps on ${name} twice in a row (${fmtDate(prev.date)}: ${repsText(prev.workingSets)}; ${when}: ${repsText(last.workingSets)}). That's a sign the load is too heavy right now. Dropping about 10% to ${fmtW(w, unit)} lets you get clean reps and build back up.`,
      });
    }
    if (ev.severe && lw > 0) {
      const w = lighter(lw, 0.05, step);
      return out({
        action: 'reduce', tone: 'down', weight: w, flags: ['struggling'],
        headline: `Back off to ${fmtW(w, unit)}`,
        reason: `On ${when} you did ${did}, which is well below the ${ex.repMin}-rep minimum. Take one small step down to ${fmtW(w, unit)} and aim for ${ex.sets} sets of ${rangeLabel(ex)}.`,
      });
    }
    return hold(`Repeat ${fmtW(lw, unit)}`,
      `On ${when} you did ${did}. The last set${ev.under > 1 ? 's' : ''} dipped under ${ex.repMin} reps, so stay at ${fmtW(lw, unit)} and aim for ${ex.repMin}+ on every set. Miss the minimum again and the coach will lower the weight.${gapNote}`,
      { aim: aimFor() });
  }

  // 7. Fewer sets than planned
  if (!ev.setsOK) {
    return hold(`Repeat ${fmtW(lw, unit)}`,
      `On ${when} you got through ${ev.n} of ${ex.sets} sets (${repsText(last.workingSets)} at ${fmtW(lw, unit)}). Finish all ${ex.sets} sets at this weight before progressing.${gapNote}`,
      { aim: aimFor() });
  }

  // 8. Earned a jump
  if (ev.allTop) {
    if (last.feel === 'hard') {
      return hold(`Repeat ${fmtW(lw, unit)}`,
        `You hit the top of the range on ${when} (${did}) but marked it as hard. Repeat ${fmtW(lw, unit)} once more and move up when it feels solid.`, { flags: ['fatigue'] });
    }
    if (noProgressYet) {
      return hold(`Repeat ${fmtW(lw, unit)}`,
        `You hit the top of the range on ${when} (${did}). Because you're coming back from an injury, hold this weight for ${2 - afterRecovery} more clean session${2 - afterRecovery === 1 ? '' : 's'} before adding load.`, { flags: ['recovering'] });
    }
    if (exGap >= 21) {
      return hold(`Repeat ${fmtW(lw, unit)}`,
        `On ${when} you did ${did} and earned a jump, but it's been ${Math.round(exGap / 7)} weeks since you last did this lift. Repeat ${fmtW(lw, unit)} first, then progress.`);
    }
    const jumps = ev.overshoot ? 2 : 1;
    const w = round2(lw + inc * jumps);
    const label = lw === 0 ? `Add ${fmtW(w, unit)}` : `Increase to ${fmtW(w, unit)}`;
    const why = ev.overshoot
      ? `You did ${did}: every set was ${ex.repMax + 2}+ reps, so ${fmtW(lw, unit)} is too light for the ${rangeLabel(ex)} target. Making a bigger jump to ${fmtW(w, unit)}.`
      : `On ${when} you did ${did}, hitting the top of the ${rangeLabel(ex)} range on every set. You've met your progression target, so ${name} goes ${lw === 0 ? 'to adding' : `from ${fmtW(lw, unit)} to`} ${fmtW(w, unit)}.`;
    return out({
      action: ev.overshoot ? 'jump' : 'progress', tone: 'up', weight: w, headline: label,
      reason: `${why} Expect your reps to drop a little at the new weight, and aim for at least ${ex.repMin} per set.${missedNote}`,
    });
  }

  // 9. Built a base, not at the top yet: stay and add reps. Detect long stalls.
  const stall = stallRun(sessions);
  if (stall.sameWeight >= 4 && stall.stalls >= 3 && lw > 0) {
    const w = lighter(lw, 0.1, step);
    return out({
      action: 'reset', tone: 'down', weight: w, flags: ['plateau'],
      headline: `Reset at ${fmtW(w, unit)}`,
      reason: `You've been at ${fmtW(lw, unit)} for ${stall.sameWeight} sessions without adding reps. Take a step back to ${fmtW(w, unit)} (about 10% lighter), get fresh, crisp reps in the ${rangeLabel(ex)} range, then build back up. It usually breaks plateaus.`,
    });
  }
  const aim = aimFor();
  const plateauTip = stall.sameWeight >= 3 && stall.stalls >= 2 ? ` You've sat at ${fmtW(lw, unit)} for ${stall.sameWeight} sessions, so try to beat your reps. A bigger rest between sets or better sleep helps too.` : '';
  return hold(`Stay at ${fmtW(lw, unit)}, add reps`,
    `On ${when} you did ${did}. You're inside the ${rangeLabel(ex)} range but not at the top on every set yet. Keep ${fmtW(lw, unit)} and try for ${aim.join(', ')} to earn the next jump.${plateauTip}${missedNote}${gapNote}`,
    { aim, flags: plateauTip ? ['plateau'] : [] });
}

/* ------------------------------------------------------------------ session + dashboard */

function detectSession(day) {
  if (!day || !Array.isArray(day.exercises) || !day.exercises.length) {
    return ['push', 'pull', 'legs'].includes(day && day.category) ? day.category : null;
  }
  const votes = {};
  for (const e of day.exercises) {
    if (e.session && SESSIONS[e.session]) { votes[e.session] = (votes[e.session] || 0) + 2; continue; }
    const cat = (e.exerciseId && BY_ID[e.exerciseId]) || matchCatalog(e.name);
    if (cat) votes[cat.session] = (votes[cat.session] || 0) + 1;
  }
  const best = Object.entries(votes).sort((a, b) => b[1] - a[1])[0];
  if (best) return best[0];
  return ['push', 'pull', 'legs'].includes(day.category) ? day.category : null;
}

/** Which session is up next: the schedule if one exists, otherwise the next one in the Push/Pull/Legs/Upper/Lower rotation. */
function nextSession(workouts, today, schedule) {
  if (schedule && Array.isArray(schedule.sessions)) {
    const up = schedule.sessions
      .filter((s) => (s.status === 'scheduled' || s.status === 'rescheduled') && s.date >= today)
      .sort((a, b) => a.date.localeCompare(b.date))[0];
    if (up && SESSIONS[up.sessionKey]) return { key: up.sessionKey, source: 'schedule', date: up.date };
  }
  const dates = Object.keys(workouts || {}).filter((d) => isTrainingDay(workouts[d])).sort().reverse();
  for (const d of dates) {
    const k = detectSession(workouts[d]);
    if (k) return { key: SESSION_ORDER[(SESSION_ORDER.indexOf(k) + 1) % SESSION_ORDER.length], source: 'rotation', after: d };
  }
  return { key: SESSION_ORDER[0], source: 'rotation', after: null };
}

function recommendSession(sessionKey, history, opts) {
  const def = SESSIONS[sessionKey];
  return def.exerciseIds.map((id) => {
    const ex = BY_ID[id];
    return recommendLift({ ...opts, ex, sessions: history.get(ex.liftKey) || [] });
  });
}

/** Lifts you've logged that aren't in the programme catalogue (still get coaching with a generic 3 x 8-12 target). */
function recommendOthers(history, opts) {
  const out = [];
  for (const [key, sessions] of history) {
    if (!key.startsWith('custom:')) continue;
    const last = sessions[sessions.length - 1];
    if (daysBetween(last.date, opts.today) > 90) continue;
    const ex = { id: key, name: last.name, session: 'other', sets: 3, repMin: 8, repMax: 12, perSide: false, equipment: 'unknown', loadClass: 'stack', muscles: [] };
    out.push(recommendLift({ ...opts, ex, sessions }));
  }
  return out.sort((a, b) => (a.last ? a.last.daysAgo : 999) - (b.last ? b.last.daysAgo : 999));
}

function personalRecords(history, today) {
  const prs = [];
  for (const [key, sessions] of history) {
    let heaviest = null;
    let bestE = null;
    for (const s of sessions) {
      for (const set of s.sets) {
        if (set.weight > 0 && (!heaviest || set.weight > heaviest.weight || (set.weight === heaviest.weight && set.reps > heaviest.reps))) {
          heaviest = { weight: set.weight, reps: set.reps, date: s.date };
        }
        const score = set.weight > 0 ? e1rm(set.weight, set.reps) : null;
        if (score !== null && (!bestE || score > bestE.value)) bestE = { value: round2(score), weight: set.weight, reps: set.reps, date: s.date };
      }
    }
    const bestReps = sessions.reduce((m, s) => Math.max(m, ...s.workingSets, 0), 0);
    if (!heaviest && !bestReps) continue;
    const latest = sessions[sessions.length - 1];
    const newest = heaviest && heaviest.date === latest.date;
    prs.push({
      key, name: latest.name, heaviest, bestE1rm: bestE, bestReps: heaviest ? null : bestReps,
      isNew: !!newest && sessions.length > 1 && daysBetween(heaviest.date, today) <= 7,
    });
  }
  return prs.sort((a, b) => (b.heaviest ? b.heaviest.date : '').localeCompare(a.heaviest ? a.heaviest.date : ''));
}
function consistency(workouts, today, weeklyGoal) {
  const goal = weeklyGoal || 4;
  const days = Object.keys(workouts || {}).filter((d) => isTrainingDay(workouts[d])).sort();
  const thisMonday = mondayOf(today);
  const weeks = [];
  for (let i = 7; i >= 0; i--) {
    const start = addDays(thisMonday, -7 * i);
    const end = addDays(start, 6);
    weeks.push({ start, sessions: days.filter((d) => d >= start && d <= end).length, current: i === 0 });
  }
  const complete = weeks.slice(0, -1);
  const hit = complete.filter((w) => w.sessions >= goal).length;
  let streak = 0;
  for (let i = complete.length - 1; i >= 0 && complete[i].sessions >= goal; i--) streak++;
  const last = days.length ? days[days.length - 1] : null;
  const last28 = days.filter((d) => daysBetween(d, today) <= 27 && daysBetween(d, today) >= 0).length;
  return {
    goal, weeks, weeksHitGoal: hit, weekStreak: streak,
    daysSinceLast: last ? Math.max(0, daysBetween(last, today)) : null, lastDate: last,
    last28Days: last28, adherence28: Math.min(100, Math.round((last28 / (goal * 4)) * 100)),
    totalSessions: days.length,
  };
}

function muscleHistory(history, today) {
  const rows = MUSCLE_LIST.map((m) => ({ muscle: m, setsLast7: 0, setsLast28: 0, lastDate: null }));
  const by = Object.fromEntries(rows.map((r) => [r.muscle, r]));
  for (const [, sessions] of history) {
    for (const s of sessions) {
      const cat = s.exerciseId ? BY_ID[s.exerciseId] : null;
      const row = cat && by[cat.muscles[0]]; // volume counts toward the primary muscle
      if (!row) continue;
      const age = daysBetween(s.date, today);
      if (age < 0) continue;
      if (!row.lastDate || s.date > row.lastDate) row.lastDate = s.date;
      if (age <= 27) row.setsLast28 += s.workingSets.length;
      if (age <= 6) row.setsLast7 += s.workingSets.length;
    }
  }
  rows.forEach((r) => {
    r.daysSince = r.lastDate ? daysBetween(r.lastDate, today) : null;
    r.weeklyAvg = Math.round((r.setsLast28 / 4) * 10) / 10;
  });
  return rows;
}

function dashboard(workouts, history, ctx) {
  const { today, unit, weeklyGoal, injuries = [], notes = [] } = ctx;
  const lifts = [];
  for (const [key, sessions] of history) {
    const last = sessions[sessions.length - 1];
    if (!last.workingSets.length) continue;
    lifts.push({
      key, name: last.name, status: liftStatus(sessions), sessions: sessions.length,
      lastDate: last.date, lastWeight: last.workingWeight,
      series: sessions.slice(-8).map((s) => ({ date: s.date, weight: s.workingWeight, topReps: Math.max(0, ...s.workingSets), totalReps: s.workingSets.reduce((a, b) => a + b, 0) })),
    });
  }
  const group = (st) => lifts.filter((l) => l.status === st).sort((a, b) => b.lastDate.localeCompare(a.lastDate));
  // Follow-through: when you logged a lift, did you match the coach's suggested weight?
  let asked = 0, followed = 0;
  for (const [, sessions] of history) for (const s of sessions) {
    if (s.coach && typeof s.coach.weight === 'number' && s.workingWeight !== null) { asked++; if (s.workingWeight >= s.coach.weight) followed++; }
  }
  return {
    unit,
    prs: personalRecords(history, today),
    progressing: group('progressing'), plateau: group('plateau'), declining: group('declining'),
    consistency: consistency(workouts, today, weeklyGoal),
    muscles: muscleHistory(history, today),
    injuries, notes,
    coachFollowThrough: asked ? { logged: asked, matchedOrBeat: followed } : null,
  };
}

/** Everything the Coach tab needs in one object. */
function buildCoach({ workouts = {}, unit = 'kg', today, weeklyGoal = 4, injuries = [], notes = [], schedule = null }) {
  const history = buildHistory(workouts, unit);
  const last = lastTrainingDate(workouts);
  const layoffDays = last ? Math.max(0, daysBetween(last, today)) : 0;
  const opts = { today, unit, injuries, layoffDays };
  const next = nextSession(workouts, today, schedule);
  const sessions = {};
  SESSION_ORDER.forEach((k) => { sessions[k] = { ...SESSIONS[k], exercises: recommendSession(k, history, opts) }; });
  return {
    today, unit, layoffDays, next,
    sessions,
    others: recommendOthers(history, opts),
    dashboard: dashboard(workouts, history, { today, unit, weeklyGoal, injuries, notes }),
    areas: Object.entries(AREAS).map(([key, v]) => ({ key, label: v.label })),
  };
}

/** Plain-text prescription for a session, used in Google Calendar event descriptions. */
function sessionToText(sessionRecs) {
  return sessionRecs.map((r) => {
    const w = r.weightLabel ? ` @ ${r.weightLabel}` : '';
    const tag = r.action === 'progress' || r.action === 'jump' ? ' ↑' : r.action === 'reduce' || r.action === 'return' || r.action === 'reset' ? ' ↓' : r.action === 'reassess' ? ' ⚠' : '';
    return `[ ] ${r.name} — ${r.target}${w}${tag}`;
  }).join('\n');
}

module.exports = {
  CATALOG, SESSIONS, SESSION_ORDER, AREAS, MUSCLE_LIST,
  matchCatalog, norm, parseWeightField, parseRepsField, entrySets,
  buildHistory, recommendLift, recommendSession, nextSession, detectSession,
  personalRecords, consistency, muscleHistory, liftStatus, buildCoach, sessionToText,
  daysBetween, addDays, mondayOf,
};
