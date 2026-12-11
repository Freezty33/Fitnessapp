// ============================================================
// nutrition-core.js — Pure nutrition-plan logic (no DOM, no Supabase),
// unit-tested with `node --test tests/*.mjs`. Loaded before app.js.
//
// Plan shape: meals[{ id, type, icon, options[{ id, label, items[{ id, food, qty, p, g, l, kcal }] }] }]
// Coach and student can both edit the same plan, so every meal / option / item
// has a stable id and concurrent edits are merged three-way (base, local, remote).
// ============================================================

let _nutIdSeq = 0;
function nutId() {
  return 'n' + Date.now().toString(36) + (++_nutIdSeq).toString(36) + Math.random().toString(36).slice(2, 6);
}

// Give every meal / option / item a stable id (idempotent). Mutates and returns meals.
function nutEnsureIds(meals) {
  (meals || []).forEach((m, mi) => {
    if (m.id == null) m.id = Date.now() + mi;
    (m.options || []).forEach(o => {
      if (!o.id) o.id = nutId();
      (o.items || []).forEach(it => { if (!it.id) it.id = nutId(); });
    });
  });
  return meals;
}

const _eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// Three-way merge of two id'd lists. Local edits win field by field; an item
// removed on one side stays removed unless the other side changed it.
function _mergeList(base, local, remote, mergeOne) {
  const bMap = new Map((base || []).map(x => [x.id, x]));
  const lMap = new Map((local || []).map(x => [x.id, x]));
  const rMap = new Map((remote || []).map(x => [x.id, x]));
  const out = [];
  (remote || []).forEach(r => {
    const l = lMap.get(r.id), b = bMap.get(r.id);
    if (l) out.push(mergeOne(b, l, r));
    else if (!b) out.push(r);                 // added remotely
    else if (!_eq(b, r)) out.push(r);         // removed locally but edited remotely -> keep
    // else: removed locally -> drop
  });
  (local || []).forEach(l => {
    if (rMap.has(l.id)) return;
    const b = bMap.get(l.id);
    if (!b) out.push(l);                      // added locally
    else if (!_eq(b, l)) out.push(l);         // removed remotely but edited locally -> keep
  });
  return out;
}

function _mergeFields(base, local, remote, skip) {
  const out = { ...remote };
  Object.keys(local).forEach(k => {
    if (skip.includes(k)) return;
    if (!base || !_eq(local[k], base[k])) out[k] = local[k];
  });
  return out;
}

function nutMergeMeals(base, local, remote) {
  return _mergeList(base, local, remote, (b, l, r) => {
    const m = _mergeFields(b, l, r, ['options']);
    m.options = _mergeList(b && b.options, l.options, r.options, (ob, ol, or) => {
      const o = _mergeFields(ob, ol, or, ['items']);
      o.items = _mergeList(ob && ob.items, ol.items, or.items, (ib, il, ir) => _mergeFields(ib, il, ir, []));
      return o;
    });
    return m;
  });
}

function nutTotals(items) {
  return (items || []).reduce((a, it) => ({
    p: a.p + (+it.p || 0), g: a.g + (+it.g || 0), l: a.l + (+it.l || 0), kcal: a.kcal + (+it.kcal || 0),
  }), { p: 0, g: 0, l: 0, kcal: 0 });
}

// Totals of a whole day: the selected option of each meal.
// selected(meal) -> option index (defaults to 0).
function nutDayTotals(meals, selected) {
  return (meals || []).reduce((acc, m) => {
    const opt = (m.options || [])[(selected ? selected(m) : 0) || 0] || (m.options || [])[0];
    const t = nutTotals(opt && opt.items);
    return { p: acc.p + t.p, g: acc.g + t.g, l: acc.l + t.l, kcal: acc.kcal + t.kcal };
  }, { p: 0, g: 0, l: 0, kcal: 0 });
}

// Parse a typed macro cell ("12g", "12,5", "abc") -> number >= 0 (0 if invalid).
function nutParseNum(raw) {
  const n = parseFloat(String(raw == null ? '' : raw).replace(',', '.').replace(/[^\d.\-]/g, ''));
  return isFinite(n) && n > 0 ? Math.round(n * 10) / 10 : 0;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { nutEnsureIds, nutMergeMeals, nutTotals, nutDayTotals, nutParseNum, nutId };
}
