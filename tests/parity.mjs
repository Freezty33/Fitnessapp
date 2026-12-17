// Garde-fou de refonte : aucune action (onclick) ni id de index.html / app.js / auth.js
// présent dans la baseline de prod ne doit disparaître. Ajouter est permis, retirer non.
// Régénérer la baseline volontairement : node tests/parity.mjs --update
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';

const FILES = ['index.html', 'app.js', 'auth.js'];
const BASELINE = new URL('./parity-baseline.json', import.meta.url);

function inventory() {
  const onclicks = new Set();
  const ids = new Set();
  const classes = new Set();
  for (const f of FILES) {
    const t = readFileSync(new URL('../' + f, import.meta.url), 'utf8');
    for (const m of t.matchAll(/onclick=\\?["']([^"']+?)\\?["']/g)) onclicks.add(m[1].replace(/\s+/g, ' ').trim());
    for (const m of t.matchAll(/\bid=\\?["']([A-Za-z][\w-]*)\\?["']/g)) ids.add(m[1]);
  }
  const css = readFileSync(new URL('../style.css', import.meta.url), 'utf8');
  for (const c of ['btn-delete-plan', 'btn-repeat-training', 'btn-seance-terminee', 'btn-pdf', 'wm-']) {
    if (css.includes('.' + c)) classes.add(c);
  }
  return { onclicks: [...onclicks].sort(), ids: [...ids].sort(), classes: [...classes].sort() };
}

if (process.argv.includes('--update')) {
  writeFileSync(BASELINE, JSON.stringify(inventory(), null, 1) + '\n');
  console.log('baseline mise à jour');
}

test('parité : aucune action ni id retiré par rapport à la baseline', () => {
  const base = JSON.parse(readFileSync(BASELINE, 'utf8'));
  const now = inventory();
  for (const k of ['onclicks', 'ids', 'classes']) {
    const missing = base[k].filter(x => !now[k].includes(x));
    assert.deepEqual(missing, [], `${k} disparus : ${missing.join(' | ')}`);
  }
});

test('le bouton « Supprimer le plan d’entraînement » existe toujours', () => {
  const app = readFileSync(new URL('../app.js', import.meta.url), 'utf8');
  assert.match(app, /btn-delete-plan[^>]*onclick="deleteTrainingPlan\(\)"/);
  assert.match(app, /function deleteTrainingPlan\s*\(/);
});
