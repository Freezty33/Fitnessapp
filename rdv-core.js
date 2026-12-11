// ============================================================
// rdv-core.js — Pure booking logic (no DOM, no Supabase),
// unit-tested with `node --test tests/*.mjs`. Loaded before app.js.
// Times are minutes since midnight (09:30 = 570).
// The coach's availability is a list of RANGES per weekday
// ({start, end}, end exclusive), mirrored server-side by coach_hours.
// ============================================================

const RDV_STEP     = 15;     // sessions may start every 15 min
const RDV_FIRST    = 6 * 60; // 06:00
const RDV_LAST     = 21 * 60; // 21:00 (end of the last possible session)
const RDV_DURATION = 60;     // every session lasts exactly 1 h

// [a, a+da) and [b, b+db) intersect
function rdvOverlaps(a, b, da = RDV_DURATION, db = RDV_DURATION) {
  return a < b + db && b < a + da;
}

// Sort + merge overlapping/adjacent ranges. Drops empty/invalid ones.
function rdvNormalizeRanges(ranges) {
  const sorted = (ranges || [])
    .filter(r => r && r.end > r.start)
    .map(r => ({ start: r.start, end: r.end }))
    .sort((x, y) => x.start - y.start);
  const out = [];
  for (const r of sorted) {
    const last = out[out.length - 1];
    if (last && r.start <= last.end) last.end = Math.max(last.end, r.end);
    else out.push(r);
  }
  return out;
}

// Client mirror of the set_availability() RPC: open (merge) or close (split) [from, to).
function rdvApplyRange(ranges, from, to, open) {
  if (!(to > from)) return rdvNormalizeRanges(ranges);
  if (open) return rdvNormalizeRanges([...(ranges || []), { start: from, end: to }]);
  const out = [];
  for (const r of rdvNormalizeRanges(ranges)) {
    if (r.end <= from || r.start >= to) { out.push(r); continue; }
    if (r.start < from) out.push({ start: r.start, end: from });
    if (r.end > to) out.push({ start: to, end: r.end });
  }
  return out;
}

function rdvIsOpen(ranges, min) {
  return (ranges || []).some(r => min >= r.start && min < r.end);
}

// Bookable start times for one day.
//  ranges: coach ranges for that day; taken: booked sessions that day, either
//  start minutes (assumed `dur` long) or {start, dur}.
// A start S is listed only if [S, S+dur) lies fully inside ONE range; it is
// `available` only if no booking overlaps it.
function rdvStartsForDay(ranges, taken = [], { step = RDV_STEP, dur = RDV_DURATION } = {}) {
  const bookings = taken.map(t => typeof t === 'number' ? { start: t, dur } : { start: t.start, dur: t.dur || dur });
  const seen = new Set();
  const out = [];
  for (const r of rdvNormalizeRanges(ranges)) {
    for (let s = r.start; s + dur <= r.end; s += step) {
      if (s % step !== 0 || seen.has(s)) continue;
      seen.add(s);
      out.push({ start: s, end: s + dur, available: !bookings.some(b => rdvOverlaps(s, b.start, dur, b.dur)) });
    }
  }
  return out;
}

// Group list for the student view
function rdvPeriod(start) {
  if (start < 12 * 60) return 'Matin';
  if (start < 18 * 60) return 'Après-midi';
  return 'Soir';
}

// Week templates: [{days:[...], ranges:[{start,end}]}]
const RDV_TEMPLATES = [
  { id: 'wk-day',  label: 'Lun–Ven 9h–12h + 14h–18h', days: ['Lun', 'Mar', 'Mer', 'Jeu', 'Ven'], ranges: [{ start: 540, end: 720 }, { start: 840, end: 1080 }] },
  { id: 'wk-long', label: 'Lun–Ven 6h–21h',           days: ['Lun', 'Mar', 'Mer', 'Jeu', 'Ven'], ranges: [{ start: RDV_FIRST, end: RDV_LAST }] },
  { id: 'all',     label: 'Toute la semaine 6h–21h',  days: ['Lun', 'Mar', 'Mer', 'Jeu', 'Ven', 'Sam', 'Dim'], ranges: [{ start: RDV_FIRST, end: RDV_LAST }] },
];

function rdvFmt(min) {
  return String(Math.floor(min / 60)).padStart(2, '0') + ':' + String(min % 60).padStart(2, '0');
}

function rdvLabel(start, dur = RDV_DURATION) {
  return `${rdvFmt(start)} – ${rdvFmt(start + dur)}`;
}

// Map a Supabase/PostgREST error from book_rdv_slot() to a user message
function rdvErrorMessage(error) {
  if (!error) return null;
  const code = error.code || '';
  const msg = error.message || '';
  if (code === '23P01' || code === '23505') return 'Ce créneau vient d\'être réservé. Veuillez en choisir un autre.';
  if (msg.includes('slot_closed')) return 'Ce créneau n\'est plus ouvert par le coach.';
  if (msg.includes('not_a_student')) return 'Seul un étudiant peut réserver un créneau.';
  if (msg.includes('invalid_slot')) return 'Créneau invalide.';
  return 'Réservation impossible : ' + msg;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    RDV_STEP, RDV_FIRST, RDV_LAST, RDV_DURATION, RDV_TEMPLATES,
    rdvOverlaps, rdvNormalizeRanges, rdvApplyRange, rdvIsOpen, rdvStartsForDay,
    rdvPeriod, rdvFmt, rdvLabel, rdvErrorMessage,
  };
}
