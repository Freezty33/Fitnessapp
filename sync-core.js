// ============================================================
// sync-core.js — Pure sync logic (no DOM, no Supabase), unit-tested
// with `node --test tests/`. Loaded before app.js.
// ============================================================

// Serial, latest-wins save queue for the coach's plan.
//  - queue(sid, snapshot): debounce, keep only the newest snapshot per student
//  - one save in flight at a time (older request can never land after a newer one)
//  - a failed save stays queued (dirty) and is retried with backoff
//  - isDirty(sid): true from the first edit until the save succeeded
function createPlanSaveQueue({
  save,                                   // async (sid, snapshot) => false | anything else = success
  onStatus = () => {},                    // 'dirty' | 'saving' | 'saved' | 'error'
  debounceMs = 800,
  retryDelays = [3000, 10000, 30000],
  setTimer = setTimeout,
  clearTimer = clearTimeout,
} = {}) {
  const pending = new Map();              // sid -> newest snapshot not yet saved
  let debounceTimer = null;
  let retryTimer = null;
  let savingSid = null;
  let draining = null;
  let retryCount = 0;

  function queue(sid, snapshot) {
    pending.set(sid, snapshot);
    clearTimer(debounceTimer);
    debounceTimer = setTimer(flush, debounceMs);
    onStatus('dirty');
  }

  function flush() {
    clearTimer(debounceTimer); debounceTimer = null;
    clearTimer(retryTimer);    retryTimer = null;
    return drain();
  }

  function drain() {
    if (draining) return draining;
    if (!pending.size) return Promise.resolve();   // nothing to save: leave state untouched
    draining = (async () => {
      let failed = false;
      while (pending.size) {
        const [sid, snap] = pending.entries().next().value;
        pending.delete(sid);
        savingSid = sid;
        onStatus('saving');
        let ok = false;
        try { ok = (await save(sid, snap)) !== false; } catch (e) { ok = false; }
        savingSid = null;
        if (!ok) {
          if (!pending.has(sid)) pending.set(sid, snap);   // keep dirty unless a newer edit exists
          failed = true;
          break;
        }
      }
      draining = null;
      if (failed) {
        const delay = retryDelays[Math.min(retryCount, retryDelays.length - 1)];
        retryCount++;
        retryTimer = setTimer(() => { retryTimer = null; drain(); }, delay);
        onStatus('error');
      } else {
        retryCount = 0;
        onStatus('saved');
      }
    })();
    return draining;
  }

  return {
    queue,
    flush,
    isDirty: sid => pending.has(sid) || savingSid === sid,
    hasWork: () => pending.size > 0 || savingSid !== null,
  };
}

// Numeric reference of a free-text load: first number found ("25-35" -> 25,
// "45/40" -> 45, "17,5" -> 17.5). null when there is none. Used for the DB
// (charge_kg), progression chart and volume; the text itself stays as typed.
function chargeNum(c) {
  if (typeof c === 'number') return isFinite(c) ? c : null;
  const m = String(c == null ? '' : c).replace(',', '.').match(/\d+(?:\.\d+)?/);
  return m ? parseFloat(m[0]) : null;
}

// Merge a student's exercise_log into a plan week.
// The student's own view shows what they logged; the coach's plan must keep
// the TARGET series/reps/charge (only the "réalisé" value is shown), otherwise
// the next coach save would write realised values back as targets.
function applyLogToWeek(week, log, coach) {
  if (!coach) {
    if (log.series_done) week.series = log.series_done;
    if (log.reps_done)   week.reps   = log.reps_done;
    // Keep a range / multi-value target ("25-35") when its reference value
    // already matches what was logged; only replace it if the load differs.
    if (log.charge_kg != null && chargeNum(week.charge) !== Number(log.charge_kg)) { week.charge = log.charge_kg; delete week.chargeCarried; }
  }
  week.done = log.completed ? (log.done_value || week.done || '') : '';
  return week;
}

// Log plus ancien que la dernière sauvegarde du plan : on ne touche ni aux cibles ni à une valeur
// existante, on se contente de COMBLER un « réalisé » vide (l'historique ne doit pas disparaître
// parce que le coach a retouché le plan). Retourne true si la semaine a été modifiée.
function applyOldLogToWeek(week, log, fillCharge) {
  if (!week || !log) return false;
  let changed = false;
  // Student view only: an OLD log's charge fills an EMPTY plan charge (never a coach target),
  // so carryOverCharge can start from it.
  if (fillCharge && log.charge_kg != null && Number(log.charge_kg) > 0
      && String(week.charge == null ? '' : week.charge).trim() === '') {
    week.charge = log.charge_kg; changed = true;
  }
  if (!log.completed) return changed;
  const v = String(log.done_value == null ? '' : log.done_value).trim();
  if (!v || String(week.done == null ? '' : week.done).trim()) return changed;
  week.done = v;
  return true;
}

// Student view: a week whose charge target is EMPTY inherits the last non-empty charge of an
// earlier week (typed by the student or set by the coach). A week that has a charge is never
// touched. Inherited values are flagged `chargeCarried` (display only; never saved to the plan)
// and recomputed on every call, so they follow later edits. Idempotent.
function carryOverCharge(weeks) {
  if (!Array.isArray(weeks)) return weeks;
  const empty = c => { const t = String(c == null ? '' : c).trim(); return t === '' || t === '—'; };
  let last = '';
  weeks.forEach(w => {
    if (!w) return;
    if (w.chargeCarried) { w.charge = ''; delete w.chargeCarried; }
    if (empty(w.charge)) {
      if (last !== '') { w.charge = last; w.chargeCarried = true; }
    } else last = w.charge;
  });
  return weeks;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { createPlanSaveQueue, applyLogToWeek, applyOldLogToWeek, chargeNum, carryOverCharge };
}
