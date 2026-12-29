import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const { createPlanSaveQueue, applyLogToWeek, applyOldLogToWeek, chargeNum, carryOverCharge } = createRequire(import.meta.url)('../sync-core.js');

// Manual timer harness so tests are deterministic
function fakeTimers() {
  let id = 0; const timers = new Map();
  return {
    setTimer: (fn, ms) => { timers.set(++id, { fn, ms }); return id; },
    clearTimer: t => timers.delete(t),
    runAll() { const t = [...timers.values()]; timers.clear(); t.forEach(x => x.fn()); },
    pendingDelays: () => [...timers.values()].map(t => t.ms),
  };
}
const tick = () => new Promise(r => setImmediate(r));

function setup(saveImpl) {
  const ft = fakeTimers(); const statuses = []; const calls = [];
  const q = createPlanSaveQueue({
    save: async (sid, snap) => { calls.push({ sid, snap }); return saveImpl(sid, snap, calls.length); },
    onStatus: s => statuses.push(s), ...ft,
  });
  return { q, ft, statuses, calls };
}

test('debounce: several edits produce one save with the newest snapshot', async () => {
  const { q, ft, calls } = setup(async () => true);
  q.queue('A', { v: 1 }); q.queue('A', { v: 2 }); q.queue('A', { v: 3 });
  assert.equal(q.isDirty('A'), true);
  ft.runAll(); await tick();
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].snap, { v: 3 });
  assert.equal(q.isDirty('A'), false);
});

test('only one save in flight; edits during a save are sent after it, latest only', async () => {
  let release; const gate = new Promise(r => (release = r));
  const { q, ft, calls } = setup(async (sid, snap, n) => { if (n === 1) await gate; return true; });
  q.queue('A', { v: 1 }); ft.runAll(); await tick();
  assert.equal(calls.length, 1);
  q.queue('A', { v: 2 }); q.queue('A', { v: 3 }); ft.runAll(); await tick();
  assert.equal(calls.length, 1, 'second save must wait for the first');
  assert.equal(q.isDirty('A'), true);
  release(); await tick(); await tick();
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].snap, { v: 3 }, 'intermediate v2 is skipped');
  assert.equal(q.isDirty('A'), false);
});

test('failure keeps the plan dirty and retries with backoff', async () => {
  let fail = true;
  const { q, ft, statuses, calls } = setup(async () => !fail);
  q.queue('A', { v: 1 }); ft.runAll(); await tick();
  assert.equal(statuses.at(-1), 'error');
  assert.equal(q.isDirty('A'), true);
  assert.deepEqual(ft.pendingDelays(), [3000]);
  ft.runAll(); await tick();                     // retry 1 fails
  assert.deepEqual(ft.pendingDelays(), [10000]);
  fail = false;
  ft.runAll(); await tick();                     // retry 2 succeeds
  assert.equal(calls.length, 3);
  assert.equal(q.isDirty('A'), false);
  assert.equal(statuses.at(-1), 'saved');
});

test('a newer edit made during a failing save is not overwritten by the failed snapshot', async () => {
  let release; const gate = new Promise(r => (release = r));
  const { q, ft, calls } = setup(async (sid, snap, n) => { if (n === 1) { await gate; return false; } return true; });
  q.queue('A', { v: 1 }); ft.runAll(); await tick();
  q.queue('A', { v: 2 });
  release(); await tick(); await tick();
  ft.runAll(); await tick();
  assert.deepEqual(calls.at(-1).snap, { v: 2 });
});

test('thrown error counts as failure', async () => {
  const { q, ft, statuses } = setup(async () => { throw new Error('net'); });
  q.queue('A', {}); ft.runAll(); await tick();
  assert.equal(statuses.at(-1), 'error');
  assert.equal(q.isDirty('A'), true);
});

test('edits for two students are saved separately (switch before the timer fires)', async () => {
  const { q, ft, calls } = setup(async () => true);
  q.queue('A', { v: 'a' }); q.queue('B', { v: 'b' });
  ft.runAll(); await tick();
  assert.deepEqual(calls.map(c => c.sid).sort(), ['A', 'B']);
  assert.deepEqual(calls.find(c => c.sid === 'A').snap, { v: 'a' });
});

test('flush() saves immediately without waiting for the debounce', async () => {
  const { q, calls } = setup(async () => true);
  q.queue('A', { v: 1 });
  await q.flush();
  assert.equal(calls.length, 1);
});

test('flush() with nothing pending does not block later saves', async () => {
  const { q, ft, calls } = setup(async () => true);
  await q.flush();                                // e.g. app hidden with no edits
  q.queue('A', { v: 1 });
  ft.runAll(); await tick();
  assert.equal(calls.length, 1, 'a later edit must still be saved');
  assert.equal(q.isDirty('A'), false);
});

test('coach: student log never overwrites target series/reps/charge', () => {
  const w = { series: 4, reps: '10', charge: 45, done: '' };
  applyLogToWeek(w, { series_done: 3, reps_done: '8', charge_kg: 40, completed: true, done_value: '40kg' }, true);
  assert.deepEqual(w, { series: 4, reps: '10', charge: 45, done: '40kg' });
});

test('student: own log is applied to the week', () => {
  const w = { series: 4, reps: '10', charge: 45, done: '' };
  applyLogToWeek(w, { series_done: 3, reps_done: '8', charge_kg: 40, completed: true, done_value: 'ok' }, false);
  assert.deepEqual(w, { series: 3, reps: '8', charge: 40, done: 'ok' });
});

test('uncompleted log clears done', () => {
  const w = { series: 1, reps: 1, charge: 1, done: 'x' };
  applyLogToWeek(w, { completed: false }, true);
  assert.equal(w.done, '');
});

test('chargeNum: first number of a free-text load', () => {
  assert.equal(chargeNum('25-35'), 25);
  assert.equal(chargeNum('45/40'), 45);
  assert.equal(chargeNum('17,5'), 17.5);
  assert.equal(chargeNum(30), 30);
  assert.equal(chargeNum(''), null);
  assert.equal(chargeNum(null), null);
  assert.equal(chargeNum('PDC'), null);
});

test('student: logged load that matches the range reference keeps the range', () => {
  const w = { series: 4, reps: '10', charge: '25-35', done: '' };
  applyLogToWeek(w, { charge_kg: 25, completed: false }, false);
  assert.equal(w.charge, '25-35');
  applyLogToWeek(w, { charge_kg: 40, completed: false }, false);
  assert.equal(w.charge, 40);
});

test('applyOldLogToWeek comble un « réalisé » vide sans toucher aux cibles', () => {
  const w = { series: '3', reps: '8', charge: '40', done: '' };
  assert.equal(applyOldLogToWeek(w, { completed: true, done_value: '3x8', charge_kg: 99 }), true);
  assert.deepEqual(w, { series: '3', reps: '8', charge: '40', done: '3x8' });
});

test('applyOldLogToWeek n\'écrase jamais une valeur existante et ignore les logs non complétés', () => {
  const w = { done: '4x6' };
  assert.equal(applyOldLogToWeek(w, { completed: true, done_value: '3x8' }), false);
  assert.equal(w.done, '4x6');
  const v = { done: '' };
  assert.equal(applyOldLogToWeek(v, { completed: false, done_value: '3x8' }), false);
  assert.equal(applyOldLogToWeek(v, { completed: true, done_value: '  ' }), false);
  assert.equal(v.done, '');
});

test('carryOverCharge: empty weeks inherit the last charge, chained', () => {
  const w = [{charge:'40'},{charge:''},{charge:undefined},{charge:'—'}];
  carryOverCharge(w);
  assert.deepEqual(w.map(x=>x.charge), ['40','40','40','40']);
  assert.equal(w[0].chargeCarried, undefined);
  assert.equal(w[1].chargeCarried, true);
});
test('carryOverCharge: a non-empty target is never overridden and becomes the new reference', () => {
  const w = [{charge:'40'},{charge:'45'},{charge:''}];
  carryOverCharge(w);
  assert.deepEqual(w.map(x=>x.charge), ['40','45','45']);
});
test('carryOverCharge: idempotent, follows later edits, keeps ranges, nothing to carry', () => {
  const w = [{charge:''},{charge:''},{charge:''}];
  carryOverCharge(w);
  assert.deepEqual(w.map(x=>x.charge), ['','','']);
  w[0].charge = '25-35'; carryOverCharge(w); carryOverCharge(w);
  assert.deepEqual(w.map(x=>x.charge), ['25-35','25-35','25-35']);
  w[0].charge = '30'; carryOverCharge(w);
  assert.deepEqual(w.map(x=>x.charge), ['30','30','30']);
  w[1].charge = '50'; delete w[1].chargeCarried; carryOverCharge(w);
  assert.deepEqual(w.map(x=>x.charge), ['30','50','50']);
});
test('applyLogToWeek clears chargeCarried when a real log charge lands', () => {
  const wk = {charge:'40', chargeCarried:true, done:''};
  applyLogToWeek(wk, {charge_kg:42, completed:false}, false);
  assert.equal(wk.charge, 42); assert.equal(wk.chargeCarried, undefined);
});

test('applyOldLogToWeek: fillCharge fills an EMPTY charge only, even for a non-completed log', () => {
  const a = {charge:'', done:''};
  assert.equal(applyOldLogToWeek(a, {charge_kg:40, completed:false}, true), true);
  assert.equal(a.charge, 40);
  const b = {charge:'45', done:''};
  assert.equal(applyOldLogToWeek(b, {charge_kg:40, completed:false}, true), false);
  assert.equal(b.charge, '45');
  const c = {charge:'', done:''};
  assert.equal(applyOldLogToWeek(c, {charge_kg:40, completed:false}), false);
  assert.equal(c.charge, '');
});
