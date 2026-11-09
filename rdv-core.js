// ============================================================
// rdv-core.js — Pure booking-grid logic (no DOM, no Supabase),
// unit-tested with `node --test "tests/*.test.mjs"`. Loaded before app.js.
// Times are minutes since midnight (09:30 = 570).
// ============================================================

const RDV_STEP     = 30;   // start times every 30 min
const RDV_DURATION = 60;   // every session lasts exactly 1 h

// [a, a+dur) and [b, b+dur) intersect  <=>  starts are less than `dur` apart
function rdvOverlaps(a, b, dur = RDV_DURATION) {
  return Math.abs(a - b) < dur;
}

// Bookable start times for one day.
//  openMins:  open half-hours of the coach for that day
//  takenMins: start times already booked that day
// A start S is listed only if every half-hour of [S, S+dur) is open; it is
// `available` only if no booking overlaps it.
function rdvStartsForDay(openMins, takenMins = [], { step = RDV_STEP, dur = RDV_DURATION } = {}) {
  const open = new Set(openMins);
  const cells = dur / step;
  return [...open]
    .sort((a, b) => a - b)
    .filter(s => Array.from({ length: cells }, (_, i) => s + i * step).every(m => open.has(m)))
    .map(s => ({ start: s, end: s + dur, available: !takenMins.some(t => rdvOverlaps(s, t, dur)) }));
}

function rdvFmt(min) {
  return String(Math.floor(min / 60)).padStart(2, '0') + ':' + String(min % 60).padStart(2, '0');
}

function rdvLabel(start, dur = RDV_DURATION) {
  return `${rdvFmt(start)} – ${rdvFmt(start + dur)}`;
}

// Half-hours of the coach grid for the default "open week" (08:00 → 20:30 cells,
// i.e. last session 20:00–21:00)
function rdvDefaultCells(fromHour = 8, lastStartHour = 20) {
  const out = [];
  for (let m = fromHour * 60; m <= lastStartHour * 60 + RDV_STEP; m += RDV_STEP) out.push(m);
  return out;
}

// Map a Supabase/PostgREST error from book_rdv() to a user message
function rdvErrorMessage(error) {
  if (!error) return null;
  const code = error.code || '';
  const msg = error.message || '';
  if (code === '23P01' || code === '23505') return 'Ce créneau vient d\'être réservé. Veuillez en choisir un autre.';
  if (msg.includes('slot_closed')) return 'Ce créneau n\'est plus ouvert par le coach.';
  if (msg.includes('not_a_student')) return 'Seul un étudiant peut réserver un créneau.';
  return 'Réservation impossible : ' + msg;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { RDV_STEP, RDV_DURATION, rdvOverlaps, rdvStartsForDay, rdvFmt, rdvLabel, rdvDefaultCells, rdvErrorMessage };
}
