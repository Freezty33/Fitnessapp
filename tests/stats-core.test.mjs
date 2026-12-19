import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const S = createRequire(import.meta.url)('../stats-core.js');

test('statsParseDone', () => {
  assert.deepEqual(S.statsParseDone('3x10'), { series: 3, reps: 10 });
  assert.deepEqual(S.statsParseDone('4 × 8-10'), { series: 4, reps: 8 });
  assert.equal(S.statsParseDone('ok'), null);
});

test('autoFillWeek: remplit done depuis les cibles, jamais une saisie existante', () => {
  assert.deepEqual(S.autoFillWeek({ series: '3', reps: '10-12', charge: '', done: '' }, '40').patch, { done: '3x10', charge: '40' });
  assert.deepEqual(S.autoFillWeek({ series: '3', reps: '10', charge: '30', done: '' }, '40').patch, { done: '3x10' });
  assert.deepEqual(S.autoFillWeek({ series: '3', reps: '10', charge: '', done: '3x8' }, '').patch, {});
  assert.deepEqual(S.autoFillWeek({ series: '3', reps: '10', charge: '', done: '3x8' }, '25').patch, { charge: '25' });
  assert.deepEqual(S.autoFillWeek({ series: '', reps: '', charge: '20', done: '' }, '').patch, { done: '✓' });
  assert.equal(S.autoFillWeek({ series: '3', reps: 'max', charge: '', done: '' }, '').patch.done, '3x max');
});

test('autoFillWeek: idempotent', () => {
  const w = { series: '4', reps: '8', charge: '', done: '' };
  Object.assign(w, S.autoFillWeek(w, '50').patch);
  assert.deepEqual(S.autoFillWeek(w, '50').patch, {});
});

const logs = [
  { exercise_name: 'Squat', day_number: 1, week_number: 1, charge_kg: 60, done_value: '', completed: false },
  { exercise_name: 'Squat', day_number: 1, week_number: 2, charge_kg: 65, done_value: '3x10', completed: true, logged_date: '2026-12-10' },
  { exercise_name: 'Squat', day_number: 1, week_number: 3, charge_kg: 70, done_value: '3x8', completed: true, notes: 'auto-bilan', logged_date: '2026-12-17' },
  { exercise_name: 'Curl', day_number: 2, week_number: 1, charge_kg: null, done_value: '', completed: false },
];

test('buildStatEntries: logs charge-seule comptés, logs vides ignorés, repli sur le plan', () => {
  const days = { 2: { exercises: [{ name: 'Curl', weeks: [{ charge: '12', done: '3x12' }] }] } };
  const e = S.buildStatEntries(logs, days, 4);
  assert.equal(e.length, 4);
  assert.equal(e.find(x => x.name === 'Squat' && x.week === 1).charge, 60);
  assert.equal(e.find(x => x.name === 'Squat' && x.week === 3).auto, true);
  assert.equal(e.find(x => x.name === 'Curl').charge, 12);
});

test('progressByExercise: meilleure charge par semaine', () => {
  const e = S.buildStatEntries(logs, {}, 4);
  assert.deepEqual(S.progressByExercise(e, 4).Squat, [60, 65, 70, null]);
});

test('volumeByGroup: réalisé seulement, groupes par exercice, poids du corps', () => {
  const e = S.buildStatEntries([
    { exercise_name: 'Squat', day_number: 1, week_number: 1, charge_kg: 100, done_value: '3x10', completed: true },
    { exercise_name: 'Tractions', day_number: 1, week_number: 1, done_value: '3x5', completed: true },
    { exercise_name: 'Leg curl assis', day_number: 1, week_number: 2, charge_kg: 40, done_value: '4x10', completed: true },
  ], {}, 3);
  const v = S.volumeByGroup(e, 3, 80);
  assert.deepEqual(v.Jambes, [3000, 1600, 0]);
  assert.deepEqual(v.Dos, [1200, 0, 0]);
});

test('attendanceStats: séances faites, série en cours, semaine courante non comptée comme ratée', () => {
  const s = [
    { week: 1, day: 1, planned: 4, done: 4 }, { week: 1, day: 2, planned: 4, done: 4 },
    { week: 2, day: 1, planned: 4, done: 4 }, { week: 2, day: 2, planned: 4, done: 1 },
    { week: 3, day: 1, planned: 4, done: 4 }, { week: 3, day: 2, planned: 4, done: 0 },
    { week: 4, day: 1, planned: 4, done: 0 },
  ];
  const a = S.attendanceStats(s, 3);
  assert.deepEqual(a.week, { done: 1, planned: 2 });
  assert.deepEqual(a.total, { done: 4, planned: 5 });
  assert.equal(a.pct, 80);
  assert.equal(a.streak, 1);
  assert.equal(S.attendanceStats([], 1).pct, null);
});

test('recordsBeaten: charge strictement supérieure aux semaines précédentes', () => {
  const e = S.buildStatEntries(logs, {}, 4);
  assert.equal(S.recordsBeaten(e).count, 2);
  assert.equal(S.recordsBeaten(e, x => x.date && x.date >= '2026-12-15').count, 1);
});
