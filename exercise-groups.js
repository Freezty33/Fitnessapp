// ============================================================
// exercise-groups.js — Muscle group of an exercise, deduced from its NAME.
// Pure (no DOM / no Supabase), unit-tested with `node --test tests/`.
// Loaded before app.js. No stored category: computed at read time, so every
// existing exercise is classified without a migration.
// ============================================================

const MUSCLE_GROUP_LIST = ['Pectoraux', 'Dos', 'Épaules', 'Biceps', 'Triceps', 'Jambes', 'Abdos'];
const MUSCLE_GROUP_OTHER = 'Autre';

// Lowercase, no accents, punctuation -> single spaces ("Élévations latérales" -> "elevations laterales").
function normExerciseName(name) {
  return String(name == null ? '' : name)
    .toLowerCase()
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/œ/g, 'oe')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

// ORDER MATTERS: specific rules first ("leg curl" must win over "curl",
// "leg extension" over "extension", "curl incline" over "incline").
const _GROUP_RULES = [
  ['Abdos',     /\b(crunch|abdo|abdos|abdominaux|gainage|planche|plank|obliques?|russian twist|ab wheel|roue abdominale|mountain climbers?|releve(?:s)? de jambes?|elevations? de jambes?|leg raise|toes to bar|sit ?ups?)\b/],
  ['Jambes',    /\b(leg curl|leg extension|leg press|presse a cuisses|presse a jambes|squat|squats|fentes?|lunges?|hack|hip thrust|fessiers?|glutes?|mollets?|calf|adducteurs?|abducteurs?|ischios?|quadriceps|quads?|jambes?|romanian|roumain|rdl|stiff|jambes tendues|good morning|step ?ups?|sissy)\b/],
  ['Triceps',   /\b(triceps?|dips?|barre au front|skull ?crushers?|kick ?backs?|jm press|extensions? (?:a la )?(?:corde|poulie|nuque|verticale)|pushdown|push down)\b/],
  ['Biceps',    /\b(curls?|biceps?|marteaux?|hammer curls?|pupitre|larry scott|concentration)\b/],
  ['Épaules',   /\b(epaules?|shoulder|elevations? (?:laterales?|frontales?|late)|militaire|face ?pulls?|oiseau|reverse fly|arnold|delto\w*|shrugs?|haussements?|tirages? menton|upright row|lateral raises?)\b/],
  ['Dos',       /\b(tirages?|rowing|rows?|low row|lat pulldown|pulldown|pull ?down|tractions?|pull ?ups?|chin ?ups?|dorsal\w*|lombaires?|hyper ?extensions?|extensions? lombaires?|t bar|pull ?over|souleve(?:s)? de terre|deadlifts?|dos|trapezes?)\b/],
  ['Pectoraux', /\b(pec|pecs|pectoraux|pectoral\w*|butterfly|pec deck|chest ?press|chest|developpe(?:s)?(?: \w+)? couche|couche(?:s)?|incline(?:s|e|es)?|ecartes?|x ?fly|flys?|flyes|pompes?|push ?ups?|cable ?cross\w*|vis a vis|poulies? croisees?|bench)\b/],
];
// Weak fallbacks, only reached when nothing above matched.
const _FALLBACK_RULES = [
  ['Jambes',    /\b(presse|presses)\b/],
  ['Pectoraux', /\b(developpe|developpes)\b/],
  ['Triceps',   /\b(extension|extensions)\b/],
];

function muscleGroupOf(name) {
  const n = normExerciseName(name);
  if (!n) return MUSCLE_GROUP_OTHER;
  for (const [g, re] of _GROUP_RULES) if (re.test(n)) return g;
  for (const [g, re] of _FALLBACK_RULES) if (re.test(n)) return g;
  return MUSCLE_GROUP_OTHER;
}

// Exercises where the lifted mass is the student's own weight (volume fallback).
function isBodyweightName(name) {
  const n = normExerciseName(name);
  if (/\b(guidees?|assistees?|machine|elastiques?)\b/.test(n)) return false;
  return /\b(tractions?|pull ?ups?|chin ?ups?|pompes?|push ?ups?|dips?|burpees?)\b/.test(n);
}

// Lone back-off rows ("B.O", "Back off"): no muscle info in the name itself.
function isBackoffName(name) {
  return /^(b ?o|back ?offs?)( \d+)?$/.test(normExerciseName(name));
}

// {"day|name": group} for back-off rows, inherited from the preceding exercise of the
// same day. Ambiguous (same name, different groups in one day) -> left out (= Autre).
function backoffGroups(planDays) {
  const out = {}, bad = new Set();
  Object.entries(planDays || {}).forEach(([d, day]) => {
    let prev = null;
    (day.exercises || []).forEach(ex => {
      if (!ex || !ex.name) return;
      if (isBackoffName(ex.name)) {
        if (!prev) return;
        const k = d + '|' + ex.name;
        if (k in out && out[k] !== prev) bad.add(k); else out[k] = prev;
      } else {
        const g = muscleGroupOf(ex.name);
        if (g !== MUSCLE_GROUP_OTHER) prev = g;
      }
    });
  });
  bad.forEach(k => delete out[k]);
  return out;
}

// Names that fall into "Autre" (to show the coach what the dictionary misses).
function unclassifiedNames(names, skip) {
  const seen = new Set(), out = [];
  (names || []).forEach(n => {
    const k = normExerciseName(n);
    if (!k || seen.has(k) || (skip && skip(n))) return;
    seen.add(k);
    if (muscleGroupOf(n) === MUSCLE_GROUP_OTHER) out.push(n);
  });
  return out;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { MUSCLE_GROUP_LIST, MUSCLE_GROUP_OTHER, normExerciseName, muscleGroupOf, isBodyweightName, unclassifiedNames, isBackoffName, backoffGroups };
}
