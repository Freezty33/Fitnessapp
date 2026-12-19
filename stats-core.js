// ============================================================
// stats-core.js — Pure logic for bilan auto-completion and the Stats tab
// (no DOM, no Supabase), unit-tested with `node --test tests/`.
// Loaded after sync-core.js (uses chargeNum) and exercise-groups.js, before app.js.
// ============================================================

const _chargeNum = (typeof chargeNum === 'function') ? chargeNum
  : (typeof require === 'function' ? require('./sync-core.js').chargeNum : null);
const _groupOf = (typeof muscleGroupOf === 'function') ? muscleGroupOf
  : (typeof require === 'function' ? require('./exercise-groups.js').muscleGroupOf : null);
const _isBodyweight = (typeof isBodyweightName === 'function') ? isBodyweightName
  : (typeof require === 'function' ? require('./exercise-groups.js').isBodyweightName : null);

const _filled = v => String(v == null ? '' : v).trim() !== '' && String(v).trim() !== '—';

// "3x10", "3×10", "4 x 8-10" -> { series: 3, reps: 10 } (lower bound of a range); null otherwise.
function statsParseDone(v) {
  const m = String(v == null ? '' : v).toLowerCase().replace(',', '.').match(/(\d+)\s*[x×*]\s*(\d+(?:\.\d+)?)/);
  return m ? { series: parseInt(m[1], 10), reps: parseFloat(m[2]) } : null;
}

// Rep target -> number for volume: "10-12" -> 10, "12+" -> 12, "max" -> 10.
function statsRepsNum(r) {
  const s = String(r == null ? '' : r).trim().toLowerCase();
  if (s === 'max') return 10;
  return parseFloat(s.split('-')[0].split('+')[0].replace(',', '.')) || 0;
}

// ---- Bilan auto-completion -------------------------------------------------
// Given one plan week of one exercise ({series, reps, charge, done}) and the last
// real charge of the student (or ''), returns what to FILL (never overwrites a
// non-empty value). `patch` only contains fields that change; `filled` lists them.
function autoFillWeek(week, prevCharge) {
  const w = week || {};
  const patch = {};
  if (!_filled(w.done)) {
    const s = String(w.series == null ? '' : w.series).trim();
    const r = String(w.reps == null ? '' : w.reps).trim();
    if (_filled(s) && _filled(r)) {
      patch.done = r.toLowerCase() === 'max' ? s + 'x max' : s + 'x' + String(statsRepsNum(r) || r);
    } else {
      patch.done = '✓';           // no target to copy: still mark the exercise as done
    }
  }
  if (!_filled(w.charge) && _filled(prevCharge)) patch.charge = String(prevCharge).trim();
  return { patch, filled: Object.keys(patch) };
}

// ---- Stat entries ---------------------------------------------------------
// Unified "what the student actually did" rows, from exercise_logs (primary) and
// from the plan's `done` values (fallback when no log exists for that slot).
// log: {exercise_name, day_number, week_number, series_done, reps_done, charge_kg,
//       done_value, completed, notes, logged_date}
// planDays: trainingData.days
function buildStatEntries(logs, planDays, weekCount) {
  const out = new Map();
  const key = (d, w, n) => d + '|' + w + '|' + n;
  (logs || []).forEach(l => {
    if (!l || !l.exercise_name || !l.week_number || l.week_number > weekCount) return;
    const charge = _chargeNum(l.charge_kg);
    const parsed = statsParseDone(l.done_value);
    const series = parsed ? parsed.series : (parseFloat(l.series_done) || 0);
    const reps = parsed ? parsed.reps : statsRepsNum(l.reps_done);
    if (!(charge > 0) && !l.completed) return;       // empty log: nothing performed
    out.set(key(l.day_number, l.week_number, l.exercise_name), {
      day: l.day_number, week: l.week_number, name: l.exercise_name,
      charge: charge > 0 ? charge : null, series, reps,
      completed: !!l.completed, auto: /^(auto-bilan|backfill)$/.test(l.notes || ''),
      date: l.logged_date || null,
    });
  });
  Object.entries(planDays || {}).forEach(([d, day]) => {
    (day.exercises || []).forEach(ex => {
      (ex.weeks || []).forEach((w, i) => {
        if (i >= weekCount || !_filled(w.done)) return;
        const k = key(Number(d), i + 1, ex.name);
        if (out.has(k)) return;
        const charge = _chargeNum(w.charge);
        const parsed = statsParseDone(w.done);
        out.set(k, {
          day: Number(d), week: i + 1, name: ex.name,
          charge: charge > 0 ? charge : null,
          series: parsed ? parsed.series : (parseFloat(w.series) || 0),
          reps: parsed ? parsed.reps : statsRepsNum(w.reps),
          completed: true, auto: false, date: null,
        });
      });
    });
  });
  return [...out.values()];
}

// {exerciseName: [best charge of week 1, week 2, ...]} (null = no data)
function progressByExercise(entries, weekCount) {
  const map = {};
  (entries || []).forEach(e => {
    if (!(e.charge > 0)) return;
    if (!map[e.name]) map[e.name] = Array(weekCount).fill(null);
    const cur = map[e.name][e.week - 1];
    if (cur == null || e.charge > cur) map[e.name][e.week - 1] = e.charge;
  });
  return map;
}

// Volume per group per week: sum of charge x reps x series of what was actually done.
// groupOf(name) -> group label; bodyKg used for bodyweight movements without a load.
function volumeByGroup(entries, weekCount, bodyKg, groupOf, overrides) {
  const gf = groupOf || _groupOf;
  const res = {};
  (entries || []).forEach(e => {
    if (!e.completed && !(e.charge > 0)) return;
    const g = (overrides && overrides[e.day + '|' + e.name]) || gf(e.name);
    if (!res[g]) res[g] = Array(weekCount).fill(0);
    const load = e.charge > 0 ? e.charge : (_isBodyweight(e.name) ? (bodyKg || 75) : 0);
    res[g][e.week - 1] += load * (e.reps || 0) * (e.series || 0);
  });
  return res;
}

// ---- KPIs ------------------------------------------------------------------
// sessions: [{week, day, planned, done}] for ALL planned sessions, weeks in order.
// Counts only sessions of weeks <= currentWeek. A session is "completed" when all
// its planned exercises are done (or when `bilan` is true).
function attendanceStats(sessions, currentWeek) {
  const due = (sessions || []).filter(s => s.planned > 0 && s.week <= currentWeek)
    .sort((a, b) => a.week - b.week || a.day - b.day);
  const ok = s => !!s.bilan || s.done >= s.planned;
  const cw = due.filter(s => s.week === currentWeek);
  // Sessions of the current week not done yet are still "to do", not "missed".
  const past = due.filter(s => s.week < currentWeek || ok(s));
  const doneCount = past.filter(ok).length;
  let streak = 0;
  const seq = due.filter(s => s.week < currentWeek || ok(s));
  for (let i = seq.length - 1; i >= 0; i--) { if (ok(seq[i])) streak++; else break; }
  return {
    week: { done: cw.filter(ok).length, planned: cw.length },
    total: { done: doneCount, planned: past.length },
    pct: past.length ? Math.round(doneCount / past.length * 100) : null,
    streak,
  };
}

// Number of personal records: a charge strictly above every earlier week's best for
// that exercise. isRecent(entry) restricts which records are counted (e.g. last 30 days).
function recordsBeaten(entries, isRecent) {
  const byName = {};
  (entries || []).filter(e => e.charge > 0).forEach(e => { (byName[e.name] = byName[e.name] || []).push(e); });
  let count = 0; const list = [];
  Object.entries(byName).forEach(([name, es]) => {
    const bestOfWeek = {};
    es.forEach(e => { bestOfWeek[e.week] = Math.max(bestOfWeek[e.week] || 0, e.charge); });
    const weeks = Object.keys(bestOfWeek).map(Number).sort((a, b) => a - b);
    let max = 0;
    weeks.forEach((w, i) => {
      const v = bestOfWeek[w];
      if (i > 0 && v > max) {
        const entry = es.filter(e => e.week === w).sort((a, b) => b.charge - a.charge)[0];
        if (!isRecent || isRecent(entry)) { count++; list.push({ name, week: w, charge: v, prev: max }); }
      }
      max = Math.max(max, v);
    });
  });
  return { count, list };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { statsParseDone, statsRepsNum, autoFillWeek, buildStatEntries, progressByExercise, volumeByGroup, attendanceStats, recordsBeaten };
}
