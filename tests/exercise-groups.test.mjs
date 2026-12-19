import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const { muscleGroupOf, isBodyweightName, unclassifiedNames, normExerciseName, isBackoffName, backoffGroups } = createRequire(import.meta.url)('../exercise-groups.js');

const CASES = {
  'Abdos à la poulie/crunch': 'Abdos', 'Crunch à la poulie obliques': 'Abdos', 'Relevé de jambes suspendu': 'Abdos', 'Gainage': 'Abdos',
  'Tirage uni horizontal': 'Dos', 'Low Row': 'Dos', 'Tirage vertical prise large': 'Dos', 'Lat Pulldown': 'Dos', 'Tractions guidées': 'Dos', 'Soulevé de terre': 'Dos', 'Rowing haltère': 'Dos',
  'Curl biceps à la poulie': 'Biceps', 'Curl biceps supination sur banc': 'Biceps', 'Curl incliné haltères': 'Biceps', 'Curl marteau': 'Biceps',
  'Couché à la smith': 'Pectoraux', 'Butterfly': 'Pectoraux', 'Chestpress classique': 'Pectoraux', 'Incliné smith': 'Pectoraux', 'Couché haltères': 'Pectoraux', 'Développé incliné haltères': 'Pectoraux', 'Pompes': 'Pectoraux',
  'Machine à dips': 'Triceps', 'Extension triceps à la corde': 'Triceps', 'Barre au front': 'Triceps',
  'Squat smith pieds surélevés': 'Jambes', 'Fentes bulgares haltères': 'Jambes', 'Hammer strength presse uni': 'Jambes', 'Leg Extension': 'Jambes', 'Leg curl assis': 'Jambes', 'Leg curl couché': 'Jambes', 'Hip thrust': 'Jambes', 'Mollets debout': 'Jambes', 'Soulevé de terre roumain': 'Jambes',
  'Élévations latérales assis': 'Épaules', 'Développé militaire': 'Épaules', 'Face pull': 'Épaules', 'Oiseau': 'Épaules', 'Tirage menton': 'Épaules',
  'Zumba': 'Autre', '': 'Autre',
};

test('muscleGroupOf: noms réels et cas ambigus', () => {
  for (const [name, g] of Object.entries(CASES)) assert.equal(muscleGroupOf(name), g, name);
});
test('muscleGroupOf: insensible aux accents/casse', () => {
  assert.equal(muscleGroupOf('ELEVATIONS LATERALES'), 'Épaules');
  assert.equal(normExerciseName('Élévations  latérales!'), 'elevations laterales');
});
test('unclassifiedNames: liste les noms en « Autre » sans doublon', () => {
  assert.deepEqual(unclassifiedNames(['Zumba', 'zumba', 'Squat', 'Yoga']), ['Zumba', 'Yoga']);
});
test('isBodyweightName', () => {
  assert.equal(isBodyweightName('Tractions'), true);
  assert.equal(isBodyweightName('Tractions guidées'), false);
  assert.equal(isBodyweightName('Machine à dips'), false);
  assert.equal(isBodyweightName('Dips'), true);
  assert.equal(isBodyweightName('Squat'), false);
});

test('noms réels du plan de Thibault', () => {
  const eq = (n, g) => assert.equal(muscleGroupOf(n), g, n);
  eq('X-FLY POULIE DOUBLE', 'Pectoraux'); eq('Reverse fly', 'Épaules');
  eq('Bayesian curl', 'Biceps'); eq('Leg curl allongé uni', 'Jambes');
  eq('B.O Deadlift', 'Dos'); eq('Zercher Squat', 'Jambes');
});

test('B.O seul hérite du groupe de l\'exercice précédent du même jour', () => {
  assert.ok(isBackoffName('B.O') && isBackoffName('Back off') && !isBackoffName('B.O Deadlift'));
  const days = {
    1: { exercises: [{ name: 'Développé couché' }, { name: 'B.O' }, { name: 'Squat' }] },
    2: { exercises: [{ name: 'B.O' }, { name: 'Tirage vertical' }, { name: 'B.O' }] },
    3: { exercises: [{ name: 'Squat' }, { name: 'B.O' }, { name: 'Leg curl' }, { name: 'B.O' }] },
    4: { exercises: [{ name: 'Squat' }, { name: 'B.O' }, { name: 'Curl' }, { name: 'B.O' }] },
  };
  const m = backoffGroups(days);
  assert.equal(m['1|B.O'], 'Pectoraux');
  assert.equal(m['2|B.O'], 'Dos');       // 1er B.O sans précédent ignoré, 2e hérite de Dos
  assert.equal(m['3|B.O'], 'Jambes');
  assert.equal(m['4|B.O'], undefined);   // ambigu (Jambes vs Biceps) -> Autre
});
