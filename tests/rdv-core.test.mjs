import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const R = createRequire(import.meta.url)('../rdv-core.js');

const H = (h, m = 0) => h * 60 + m;
const r9to12 = [{ start: H(9), end: H(12) }];
const avail = (list) => list.filter(s => s.available).map(s => R.rdvFmt(s.start));
const names = (list) => list.map(s => R.rdvFmt(s.start));

test('constants: 15-min step, 06:00–21:00, 1 h sessions', () => {
  assert.equal(R.RDV_STEP, 15);
  assert.equal(R.RDV_FIRST, 360);
  assert.equal(R.RDV_LAST, 1260);
  assert.equal(R.RDV_DURATION, 60);
});

test('overlap: intervals intersect iff strictly overlapping', () => {
  assert.equal(R.rdvOverlaps(H(9, 30), H(9)), true);
  assert.equal(R.rdvOverlaps(H(9, 15), H(10, 0)), true);
  assert.equal(R.rdvOverlaps(H(9, 30), H(8, 30)), false);   // touching
  assert.equal(R.rdvOverlaps(H(9, 30), H(10, 30)), false);
  assert.equal(R.rdvOverlaps(H(9), H(9, 30), 60, 30), true);
});

test('starts every 15 min inside a range; last one ends at the range end', () => {
  const list = R.rdvStartsForDay(r9to12);
  assert.deepEqual(names(list), ['09:00', '09:15', '09:30', '09:45', '10:00', '10:15', '10:30', '10:45', '11:00']);
  assert.equal(list.at(-1).end, H(12));
});

test('a session may not span two separate ranges', () => {
  const ranges = [{ start: H(9), end: H(10, 30) }, { start: H(10, 45), end: H(12) }];
  assert.deepEqual(names(R.rdvStartsForDay(ranges)), ['09:00', '09:15', '09:30', '10:45', '11:00']);
});

test('adjacent ranges are merged: a session can cross the seam', () => {
  const ranges = [{ start: H(9), end: H(10) }, { start: H(10), end: H(11) }];
  assert.deepEqual(names(R.rdvStartsForDay(ranges)), ['09:00', '09:15', '09:30', '09:45', '10:00']);
});

test('a 09:30 booking blocks starts 08:45..10:15 exclusive', () => {
  const ranges = [{ start: H(8), end: H(12) }];
  const list = R.rdvStartsForDay(ranges, [{ start: H(9, 30), dur: 60 }]);
  const blocked = list.filter(s => !s.available).map(s => R.rdvFmt(s.start));
  assert.deepEqual(blocked, ['08:45', '09:00', '09:15', '09:30', '09:45', '10:00', '10:15']);
  assert.ok(avail(list).includes('08:30'));
  assert.ok(avail(list).includes('10:30'));
});

test('taken may be plain start minutes (assumed 1 h)', () => {
  assert.deepEqual(avail(R.rdvStartsForDay(r9to12, [H(9), H(10)])), ['11:00']);
});

test('empty day / too-short range give no slot', () => {
  assert.deepEqual(R.rdvStartsForDay([], [H(9)]), []);
  assert.deepEqual(R.rdvStartsForDay([{ start: H(9), end: H(9, 45) }]), []);
});

test('normalize merges overlapping and adjacent ranges', () => {
  const out = R.rdvNormalizeRanges([{ start: 600, end: 660 }, { start: 540, end: 600 }, { start: 630, end: 700 }, { start: 800, end: 800 }]);
  assert.deepEqual(out, [{ start: 540, end: 700 }]);
});

test('applyRange open merges, close splits (mirrors set_availability)', () => {
  let r = R.rdvApplyRange([], H(9), H(12), true);
  r = R.rdvApplyRange(r, H(12), H(13), true);
  assert.deepEqual(r, [{ start: H(9), end: H(13) }]);
  r = R.rdvApplyRange(r, H(10), H(11), false);
  assert.deepEqual(r, [{ start: H(9), end: H(10) }, { start: H(11), end: H(13) }]);
  r = R.rdvApplyRange(r, H(8), H(10), false);            // closes the first range entirely
  assert.deepEqual(r, [{ start: H(11), end: H(13) }]);
});

test('isOpen is end-exclusive', () => {
  const r = [{ start: 540, end: 600 }];
  assert.equal(R.rdvIsOpen(r, 540), true);
  assert.equal(R.rdvIsOpen(r, 585), true);
  assert.equal(R.rdvIsOpen(r, 600), false);
});

test('periods and labels', () => {
  assert.equal(R.rdvPeriod(H(11, 45)), 'Matin');
  assert.equal(R.rdvPeriod(H(12)), 'Après-midi');
  assert.equal(R.rdvPeriod(H(18)), 'Soir');
  assert.equal(R.rdvLabel(H(9, 15)), '09:15 – 10:15');
});

test('templates stay within 06:00–21:00 and on 15-min boundaries', () => {
  for (const t of R.RDV_TEMPLATES) for (const r of t.ranges) {
    assert.ok(r.start >= R.RDV_FIRST && r.end <= R.RDV_LAST && r.start % 15 === 0 && r.end % 15 === 0 && r.end > r.start);
  }
});

test('error mapping', () => {
  assert.match(R.rdvErrorMessage({ code: '23P01' }), /vient d'être réservé/);
  assert.match(R.rdvErrorMessage({ code: '23505' }), /vient d'être réservé/);
  assert.match(R.rdvErrorMessage({ code: 'P0001', message: 'slot_closed' }), /plus ouvert/);
  assert.equal(R.rdvErrorMessage(null), null);
});
