import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const { nutEnsureIds, nutMergeMeals, nutTotals, nutDayTotals, nutParseNum } =
  createRequire(import.meta.url)('../nutrition-core.js');

const plan = () => nutEnsureIds([{ id: 1, type: 'Petit-déj', icon: '🍳', options: [
  { label: 'A', items: [
    { id: 'i1', food: 'Oeufs', qty: '3', p: 18, g: 1, l: 15, kcal: 210 },
    { id: 'i2', food: 'Pain', qty: '60g', p: 5, g: 30, l: 1, kcal: 160 } ] } ] }]);
const clone = x => JSON.parse(JSON.stringify(x));
const items = m => m[0].options[0].items;

test('ensureIds is idempotent and fills every level', () => {
  const m = [{ options: [{ items: [{ food: 'x' }] }] }];
  nutEnsureIds(m);
  const ids = [m[0].id, m[0].options[0].id, m[0].options[0].items[0].id];
  assert.ok(ids.every(Boolean));
  nutEnsureIds(m);
  assert.deepEqual([m[0].id, m[0].options[0].id, m[0].options[0].items[0].id], ids);
});

test('merge: coach and student edit different fields of the same row', () => {
  const base = plan();
  const local = clone(base);  items(local)[0].qty = '4';
  const remote = clone(base); items(remote)[0].kcal = 250;
  const m = nutMergeMeals(base, local, remote);
  assert.equal(items(m)[0].qty, '4');
  assert.equal(items(m)[0].kcal, 250);
});

test('merge: local wins on the same field', () => {
  const base = plan();
  const local = clone(base);  items(local)[0].food = 'Blancs';
  const remote = clone(base); items(remote)[0].food = 'Omelette';
  assert.equal(items(nutMergeMeals(base, local, remote))[0].food, 'Blancs');
});

test('merge: rows added on both sides are both kept', () => {
  const base = plan();
  const local = clone(base);  items(local).push({ id: 'L', food: 'Riz' });
  const remote = clone(base); items(remote).push({ id: 'R', food: 'Banane' });
  const ids = items(nutMergeMeals(base, local, remote)).map(i => i.id);
  assert.deepEqual(ids.sort(), ['L', 'R', 'i1', 'i2'].sort());
});

test('merge: a row deleted locally stays deleted, a row deleted remotely too', () => {
  const base = plan();
  const local = clone(base);  items(local).splice(0, 1);        // i1 deleted here
  const remote = clone(base); items(remote).splice(1, 1);       // i2 deleted there
  assert.equal(items(nutMergeMeals(base, local, remote)).length, 0);
});

test('merge: delete loses against a concurrent edit of the same row', () => {
  const base = plan();
  const local = clone(base);  items(local).splice(0, 1);
  const remote = clone(base); items(remote)[0].qty = '5';
  const out = items(nutMergeMeals(base, local, remote));
  assert.ok(out.find(i => i.id === 'i1' && i.qty === '5'));
});

test('merge: meal added by the other side is kept', () => {
  const base = plan();
  const remote = clone(base); remote.push({ id: 2, type: 'Dîner', icon: '🍝', options: [] });
  assert.equal(nutMergeMeals(base, clone(base), remote).length, 2);
});

test('totals and day totals', () => {
  const m = plan();
  assert.deepEqual(nutTotals(items(m)), { p: 23, g: 31, l: 16, kcal: 370 });
  assert.equal(nutDayTotals(m, () => 0).kcal, 370);
  assert.equal(nutDayTotals([], () => 0).kcal, 0);
});

test('parseNum accepts units and comma, rejects junk', () => {
  assert.equal(nutParseNum('12g'), 12);
  assert.equal(nutParseNum('12,5'), 12.5);
  assert.equal(nutParseNum('abc'), 0);
  assert.equal(nutParseNum('-3'), 0);
});
