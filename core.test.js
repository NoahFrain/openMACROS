// core.test.js — run with: node --test   (Node 18+; no dependencies)
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('./core.js');

const foods = C.seedFoods();
const F = Object.fromEntries(foods.map(f => [f.id, f]));
const rice = foods.find(f => f.name.startsWith('White Rice'));
const today = C.dateKey();
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg || ''} ${a} vs ${b} (±${tol})`);

/** 28-day cut: true TDEE ~2800, eating `kcal`/day, ~1 lb/wk loss with scale noise */
function simulate(kcal = 2300) {
  const weights = [], logs = {};
  let w = 190;
  const start = C.addDays(today, -28);
  for (let i = 0; i < 28; i++) {
    const dk = C.addDays(start, i);
    w -= 500 / 3500;
    weights.push({ date: dk, weightLb: +(w + Math.sin(i * 1.7) * 1.2).toFixed(1) });
    logs[dk] = [{ foodId: rice.id, grams: kcal / (rice.kcal / 100), snap: C.snapFood(rice) }];
  }
  return { weights, logs };
}
const prof = { sex: 'male', age: 26, heightIn: 70, startWeightLb: 190, bfPct: '', activity: 'moderate' };

test('seed foods have unique ids', () => {
  assert.equal(new Set(foods.map(f => f.id)).size, foods.length);
});

test('entry snapshot is immune to later food edits and deletion', () => {
  const food = Object.assign({}, rice);
  const entry = { foodId: food.id, grams: 200, snap: C.snapFood(food) };
  const before = C.dayTotals([entry], { [food.id]: food }).kcal;
  food.kcal = 999;
  assert.equal(C.dayTotals([entry], { [food.id]: food }).kcal, before);
  assert.equal(C.dayTotals([entry], {}).kcal, before);
  assert.equal(C.entryName(entry, {}), food.name);
});

test('legacy entry without snapshot falls back to live food; orphan yields 0 not NaN', () => {
  assert.ok(C.dayTotals([{ foodId: rice.id, grams: 100 }], F).kcal > 0);
  assert.equal(C.dayTotals([{ foodId: 'gone', grams: 100 }], F).kcal, 0);
  assert.equal(C.entryName({ foodId: 'gone' }, F), 'Unknown food');
});

test('coachDayStatus: today open, partial vs auto vs manual overrides', () => {
  const y = C.addDays(today, -1);
  assert.equal(C.coachDayStatus(today, 2500, {}), 'open');
  assert.equal(C.coachDayStatus(C.addDays(today, 1), 2500, {}), 'open');
  assert.equal(C.coachDayStatus(y, 900, { planKcal: 2300 }), 'partial');
  assert.equal(C.coachDayStatus(y, 1200, { planKcal: 2300 }), 'auto');
  assert.equal(C.coachDayStatus(y, 900, { planKcal: 2300, dayMeta: { [y]: 'done' } }), 'done');
  assert.equal(C.coachDayStatus(y, 2300, { dayMeta: { [y]: 'skip' } }), 'skip');
  assert.equal(C.coachDayStatus(y, 0, {}), 'empty');
});

test('expenditure: partial days and today no longer drag the estimate down', () => {
  const { weights, logs } = simulate();
  const opts = { planKcal: 2300 };
  const base = C.estimateExpenditure(prof, weights, logs, F, opts).tdee;
  assert.ok(base > 2600 && base < 2950, 'baseline recovers ~2800: ' + base);
  logs[today] = [{ foodId: rice.id, grams: 600 / (rice.kcal / 100) }];
  for (let i = 1; i <= 4; i++) logs[C.addDays(today, -i * 3)] = [{ foodId: rice.id, grams: 1100 / (rice.kcal / 100) }];
  const after = C.estimateExpenditure(prof, weights, logs, F, opts).tdee;
  near(after, base, 60, 'partial days excluded');
});

test('expenditure: user-excluded day is ignored even if large', () => {
  const { weights, logs } = simulate();
  const dk = C.addDays(today, -2);
  logs[dk] = [{ foodId: rice.id, grams: 6000 / (rice.kcal / 100) }];
  const a = C.estimateExpenditure(prof, weights, logs, F, { planKcal: 2300, dayMeta: { [dk]: 'skip' } }).tdee;
  const { logs: clean } = simulate();
  delete clean[dk];
  const b = C.estimateExpenditure(prof, weights, clean, F, { planKcal: 2300 }).tdee;
  assert.equal(a, b);
});

test('barcode normalization: UPC-A / EAN-13 / GTIN-14 are the same product', () => {
  assert.ok(C.sameBarcode('012345678905', '0012345678905'));
  assert.ok(C.sameBarcode('00012345678905', '012345678905'));
  assert.ok(!C.sameBarcode('012345678905', '012345678912'));
  assert.ok(!C.sameBarcode('', ''));
  assert.equal(C.barcodeCandidates('012345678905')[0], '0012345678905');
});

test('UPC-E expands to UPC-A (textbook cases)', () => {
  assert.equal(C.upcEtoA('01234565'), '012345000065');
  assert.equal(C.upcEtoA('04252614'), '042100005264');
  assert.equal(C.upcEtoA('22345678'), null);
  assert.ok(C.barcodeCandidates('01234565').includes('0012345000065'));
});

test('parseOFFProduct: per-100g energy only, kJ fallback, empty panels dropped, code sanitized', () => {
  const kj = C.parseOFFProduct({ code: "12'3", product_name: 'X', nutriments: { energy_100g: 418.4, proteins_100g: 5 } });
  assert.equal(kj.kcal, 100);
  assert.equal(kj.id, 'off_123');
  const perServingOnly = C.parseOFFProduct({ code: '1', product_name: 'Y', nutriments: { 'energy-kcal': 250, proteins_100g: 10 } });
  assert.equal(perServingOnly.kcal, 0);
  assert.equal(C.parseOFFProduct({ code: '1', product_name: 'Z', nutriments: {} }), null);
  const salt = C.parseOFFProduct({ code: '2', product_name: 'S', nutriments: { 'energy-kcal_100g': 50, salt_100g: 1 } });
  assert.equal(salt.na, 400);
});

test('parseUSDAFood: maps nutrient ids, converts IU vitamin D, drops empty', () => {
  const f = C.parseUSDAFood({
    fdcId: 123, description: 'Oats', gtinUpc: '0001-234',
    foodNutrients: [{ nutrientId: 1008, value: 380 }, { nutrientId: 1003, value: 13 }, { nutrientId: 1114, value: 400, unitName: 'IU' }],
  });
  assert.equal(f.id, 'usda_123'); assert.equal(f.kcal, 380); assert.equal(f.vitd, 10); assert.equal(f.barcode, '0001234');
  assert.equal(C.parseUSDAFood({ fdcId: 1, description: 'Water', foodNutrients: [] }), null);
});

test('parseScanPayload: barcodes, GS1 links, JSON QR with sanitized category', () => {
  assert.deepEqual(C.parseScanPayload('012345678905'), { kind: 'barcode', code: '012345678905' });
  assert.equal(C.parseScanPayload('https://id.gs1.org/01/00012345678905').code, '00012345678905');
  const q = C.parseScanPayload('{"name":"Bar","kcal":200,"p":20,"cat":"<img>"}');
  assert.equal(q.kind, 'food'); assert.equal(q.food.cat, 'Other');
  assert.equal(C.parseScanPayload('hello').kind, 'text');
});

test('recentFoods: most-recent-first, frequent needs ≥2 uses', () => {
  const y = C.addDays(today, -1), y2 = C.addDays(today, -2);
  const logs = {
    [y2]: [{ foodId: 'a' }, { foodId: 'b' }],
    [y]: [{ foodId: 'a' }, { foodId: 'c' }, { quick: true, name: 'x' }],
    [today]: [{ foodId: 'd' }],
  };
  const r = C.recentFoods(logs);
  assert.deepEqual(r.recent, ['d', 'c', 'a', 'b']);
  assert.deepEqual(r.frequent, ['a']);
});

test('biometrics CSV converts stored inches to cm in metric', () => {
  const csv = C.biometricsToCSV([{ date: '2026-11-01', weightLb: 180, waist: 32 }], 'kg');
  assert.match(csv, /Waist \(cm\)/);
  assert.match(csv, /,81\.3,/);
});

test('micro targets are sex-specific', () => {
  assert.equal(C.microTargets('male').fe.target, 8);
  assert.equal(C.microTargets('female').fe.target, 18);
  assert.equal(C.microTargets('female').k.target, 2600);
  assert.equal(C.MICRO_TARGETS.fe.target, 14, 'base table untouched');
});

test('buildPlan macros reconcile to the calorie target', () => {
  for (const split of Object.keys(C.SPLITS)) {
    const p = C.buildPlan(prof, { mode: 'lose', ratePctWk: 0.75, protTier: 'high', split }, 2800, 190, '');
    near(p.p * 4 + p.c * 4 + p.f * 9, p.kcal, 25, split);
  }
});

test('dayTargets: training/rest split keeps the weekly average and moves carbs only', () => {
  const base = { kcal: 2500, p: 200, c: 250, f: 78 };
  const o = { on: true, shift: 300, trainDays: 4 };
  const T = C.dayTargets(base, Object.assign({ kind: 'train' }, o)), R = C.dayTargets(base, Object.assign({ kind: 'rest' }, o));
  assert.equal(T.kcal, 2800); assert.equal(R.kcal, 2100);
  near((4 * T.kcal + 3 * R.kcal) / 7, 2500, 1, 'weekly average');
  assert.equal(T.p, 200); assert.equal(T.c, 325); assert.equal(R.c, 150); assert.equal(R.f, 78);
  assert.equal(C.dayTargets(base, { on: false, kind: 'train', shift: 300 }).kcal, 2500, 'off = base');
  assert.equal(C.dayTargets(base, Object.assign({ kind: null }, o)).kcal, 2500, 'unknown day = base');
  const low = C.dayTargets({ kcal: 1800, p: 180, c: 60, f: 70 }, { on: true, shift: 400, trainDays: 5, kind: 'rest' });
  assert.equal(low.c, 20); assert.ok(low.f < 70, 'fat covers what carbs cannot');
});

const wiz = { sex: 'male', age: 26, heightIn: 75, startWeightLb: 199.2, bfPct: '', activity: 'light',
  mode: 'lose', targetWeightLb: 170, ratePctWk: 1, protTier: 'high', split: 'balanced' };

test('wizardPlan: a saved body-fat reading or old weight cannot shift a no-log plan', () => {
  const old = [{ id: 'a', date: C.addDays(today, -10), weightLb: 181, bf: 22.4 }];
  for (const logWeight of [false, true]) {
    const r = C.wizardPlan(wiz, old, {}, F, { logWeight });
    assert.equal(r.plan.tdee, 2708);
    assert.equal(r.plan.kcal, 1712);
  }
  assert.equal(old.length, 1, 'inputs untouched');
});

test('wizardPlan: typed stats become today\'s weigh-in and survive a rerun', () => {
  const old = [{ id: 'a', date: today, weightLb: 181, bf: 22.4, waist: 34 }];
  const r = C.wizardPlan(wiz, old, {}, F, { logWeight: true });
  assert.equal(r.weights.length, 1);
  assert.deepEqual([r.weights[0].weightLb, r.weights[0].bf, r.weights[0].waist], [199.2, '', 34]);
  assert.equal(C.wizardPlan(wiz, r.weights, {}, F, {}).plan.kcal, r.plan.kcal);
  assert.equal(C.wizardPlan(wiz, old, {}, F, {}).weights[0].weightLb, 181, 'untouched fields log nothing');
});

test('wizardPlan: blank body fat retires older readings; a newer one counts again', () => {
  const old = [{ date: C.addDays(today, -3), weightLb: 199, bf: 22 }];
  const r = C.wizardPlan(wiz, old, {}, F, {});
  assert.equal(C.latestBodyFat(r.profile, r.weights), '');
  assert.equal(C.latestBodyFat(r.profile, r.weights.concat({ date: today, weightLb: 199, bf: 18 })), 18);
});

test('wizardPlan: logged data still drives an adaptive TDEE', () => {
  const { weights, logs } = simulate();
  const r = C.wizardPlan(Object.assign({}, wiz, { startWeightLb: 186 }), weights, logs, F, { planKcal: 2300 });
  assert.ok(r.exp.confidence > 0);
  assert.equal(r.plan.tdee, r.exp.tdee);
});

// ---------- target history, meals, planner ----------
test('plan history: changes apply from their day on; earlier days keep old targets', () => {
  const A = { kcal: 2500, p: 180, c: 280, f: 70 }, B = { kcal: 2200, p: 180, c: 205, f: 70 };
  let h = C.recordPlan([], '', A, { on: false, shift: 250 });
  h = C.recordPlan(h, '2026-11-10', B, { on: true, shift: 200 });
  assert.equal(C.planAt(h, '2026-11-01').plan.kcal, 2500);
  assert.equal(C.planAt(h, '2026-11-09').plan.kcal, 2500);
  assert.equal(C.planAt(h, '2026-11-10').plan.kcal, 2200);
  assert.equal(C.planAt(h, '2026-12-01').cycle.shift, 200);
  // second change the same day replaces the first; history is a copy, not a reference
  h = C.recordPlan(h, '2026-11-10', Object.assign({}, B, { kcal: 2100 }), null);
  assert.equal(h.length, 2);
  assert.equal(C.planAt(h, '2026-11-10').plan.kcal, 2100);
  B.kcal = 1; assert.equal(C.planAt(h, '2026-11-10').plan.kcal, 2100);
  // a day before the first entry uses the first entry
  const h2 = C.recordPlan([], '2026-11-10', A, null);
  assert.equal(C.planAt(h2, '2026-01-01').plan.kcal, 2500);
  assert.equal(C.planAt([], '2026-01-01'), null);
});

test('coaching threshold uses the target in effect that day', () => {
  const opts = { today, planKcalFor: (dk) => dk < '2026-06-01' ? 3000 : 1600 };
  assert.equal(C.coachDayStatus('2026-05-10', 1200, opts), 'partial'); // < 50% of 3000
  assert.equal(C.coachDayStatus('2026-06-10', 1200, opts), 'auto');    // ≥ 50% of 1600
});

test('meal list and default meal by hour', () => {
  assert.deepEqual(C.mealList({}), C.MEALS);
  assert.deepEqual(C.mealList({ meals: [' Meal 1 ', '', 'Meal 2', 'Meal 2'] }), ['Meal 1', 'Meal 2']);
  assert.equal(C.mealList({ meals: Array.from({ length: 12 }, (_, i) => 'M' + i) }).length, C.MAX_MEALS);
  assert.equal(C.defaultMealFor(C.MEALS, 8), 'Breakfast');
  assert.equal(C.defaultMealFor(C.MEALS, 22), 'Snacks');
  const five = ['M1', 'M2', 'M3', 'M4', 'M5'];
  assert.equal(C.defaultMealFor(five, 3), 'M1');
  assert.equal(C.defaultMealFor(five, 12), 'M3');
  assert.equal(C.defaultMealFor(five, 23), 'M5');
});

test('meal targets: even by default, custom shares normalized', () => {
  const plan = { kcal: 2400, p: 200, c: 240, f: 70 };
  const ev = C.mealTargets(plan, ['A', 'B', 'C', 'D'], {});
  assert.deepEqual(ev.map(x => x.kcal), [600, 600, 600, 600]);
  const cu = C.mealTargets(plan, ['A', 'B', 'C'], { A: 50, B: 25, C: 25 });
  assert.equal(cu[0].kcal, 1200); assert.equal(cu[1].p, 50);
  const z = C.mealTargets(plan, ['A', 'B'], { A: 100 }); // B has no share in a custom split
  assert.equal(z[1].kcal, 0); assert.equal(z[0].kcal, 2400);
});

test('portion solver hits a meal target with protein + carb + fat sources', () => {
  const chicken = F['f_chickenbreastcooked'], oil = F['f_oliveoilextravirgin'];
  const tgt = { p: 50, c: 80, f: 15 };
  const r = C.solveGrams([chicken, rice, oil], tgt);
  near(r.tot.p, 50, 2.5, 'protein'); near(r.tot.c, 80, 2.5, 'carbs'); near(r.tot.f, 15, 1.5, 'fat');
  assert.ok(r.grams.every(g => g >= 0));
  assert.equal(r.grams[1] % 5, 0); // ≥ 20 g rounds to 5 g
  // a locked amount is kept and the rest re-solved around it
  const l = C.solveGrams([chicken, rice, oil], tgt, { fixed: [100, null, null] });
  assert.equal(l.grams[0], 100);
  near(l.tot.c, 80, 2.5, 'carbs with lock');
  // never negative, even when one food overshoots a macro on its own
  const o = C.solveGrams([F['f_peanutbutternatural'], rice], { p: 10, c: 60, f: 2 });
  assert.ok(o.grams.every(g => g >= 0));
});

test('food roles and meal suggestions', () => {
  assert.equal(C.foodRole(F['f_chickenbreastcooked']), 'p');
  assert.equal(C.foodRole(rice), 'c');
  assert.equal(C.foodRole(F['f_oliveoilextravirgin']), 'f');
  const s = C.suggestFoods(foods, {}, 'Dinner', { today });
  assert.ok(s.p && s.c && s.f);
  assert.equal(C.foodRole(F[s.p]), 'p'); assert.equal(C.foodRole(F[s.c]), 'c'); assert.equal(C.foodRole(F[s.f]), 'f');
  // history in that meal wins
  const logs = { [today]: [{ meal: 'Dinner', foodId: 'f_salmonatlanticcooked', grams: 150 }, { meal: 'Dinner', foodId: 'f_salmonatlanticcooked', grams: 150 }] };
  assert.equal(C.foodRole(F['f_salmonatlanticcooked']), 'p');
  assert.equal(C.suggestFoods(foods, logs, 'Dinner', { today }).p, 'f_salmonatlanticcooked');
  // breakfast leans breakfast-y without history; avoid gives variety
  assert.equal(C.suggestFoods(foods, {}, 'Breakfast', { today }).c, 'f_rolledoatsdry');
  const first = C.suggestFoods(foods, {}, 'Lunch', { today });
  const second = C.suggestFoods(foods, {}, 'Lunch', { today, avoid: new Set([first.p]) });
  assert.notEqual(first.p, second.p);
});
