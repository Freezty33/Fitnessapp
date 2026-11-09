import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const R = createRequire(import.meta.url)('../rdv-core.js');

const H = (h, m = 0) => h * 60 + m;
const open9to12 = [H(9), H(9, 30), H(10), H(10, 30), H(11), H(11, 30)];   // sessions 09:00 → 11:30 start
const avail = (list) => list.filter(s => s.available).map(s => R.rdvFmt(s.start));

test('overlap: 1 h sessions overlap iff starts are < 60 min apart', () => {
  assert.equal(R.rdvOverlaps(H(9, 30), H(9)), true);
  assert.equal(R.rdvOverlaps(H(9, 30), H(10)), true);
  assert.equal(R.rdvOverlaps(H(9, 30), H(9, 30)), true);
  assert.equal(R.rdvOverlaps(H(9, 30), H(8, 30)), false);   // 08:30–09:30 touches, no overlap
  assert.equal(R.rdvOverlaps(H(9, 30), H(10, 30)), false);
});

test('a 09:30 booking blocks 09:00, 09:30, 10:00 but not 08:30 / 10:30', () => {
  const open = [H(8, 30), ...open9to12];
  const list = R.rdvStartsForDay(open, [H(9, 30)]);
  assert.deepEqual(avail(list), ['08:30', '10:30', '11:00']);
  const blocked = list.filter(s => !s.available).map(s => R.rdvFmt(s.start));
  assert.deepEqual(blocked, ['09:00', '09:30', '10:00']);
});

test('no start listed unless both half-hours are open', () => {
  const list = R.rdvStartsForDay([H(9), H(9, 30), H(10, 30)]);   // 10:00 closed
  assert.deepEqual(list.map(s => R.rdvFmt(s.start)), ['09:00']);
});

test('the last listed session ends inside the open range', () => {
  const list = R.rdvStartsForDay(open9to12);
  assert.equal(R.rdvFmt(list.at(-1).start), '11:00');
  assert.equal(list.at(-1).end, H(12));
});

test('empty day gives no slot', () => {
  assert.deepEqual(R.rdvStartsForDay([], [H(9)]), []);
});

test('back-to-back bookings 09:00 and 10:00 leave 11:00 only', () => {
  assert.deepEqual(avail(R.rdvStartsForDay(open9to12, [H(9), H(10)])), ['11:00']);
});

test('labels and default cells', () => {
  assert.equal(R.rdvLabel(H(9, 30)), '09:30 – 10:30');
  const cells = R.rdvDefaultCells();
  assert.equal(R.rdvFmt(cells[0]), '08:00');
  assert.equal(R.rdvFmt(cells.at(-1)), '20:30');
  assert.equal(R.rdvFmt(R.rdvStartsForDay(cells).at(-1).start), '20:00');
});

test('error mapping', () => {
  assert.match(R.rdvErrorMessage({ code: '23P01' }), /vient d'être réservé/);
  assert.match(R.rdvErrorMessage({ code: '23505' }), /vient d'être réservé/);
  assert.match(R.rdvErrorMessage({ code: 'P0001', message: 'slot_closed' }), /plus ouvert/);
  assert.equal(R.rdvErrorMessage(null), null);
});
