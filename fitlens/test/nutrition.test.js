import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  bmr, targets, sumItems, scaleItem, weightTrend, weeklyRate, goalEta, kgToLb, lbToKg, cmToFtIn, ftInToCm, bmi, bmiCategory,
} from '../public/nutrition.js';

const base = { sex: 'male', weightKg: 80, heightCm: 180, age: 30, activity: 'moderate' };

test('Mifflin-St Jeor BMR', () => {
  assert.equal(bmr(base), 10 * 80 + 6.25 * 180 - 5 * 30 + 5); // 1780
  assert.equal(bmr({ ...base, sex: 'female' }), 1780 - 166);
});

test('targets: maintain, lose and gain', () => {
  const m = targets({ ...base, goal: 'maintain' });
  assert.equal(m.maintenance, Math.round(1780 * 1.55));
  assert.equal(m.calories, Math.round((1780 * 1.55) / 10) * 10);
  const lose = targets({ ...base, goal: 'lose', ratePerWeekKg: 0.5 });
  assert.equal(lose.calories, Math.round((1780 * 1.55 - 550) / 10) * 10);
  const gain = targets({ ...base, goal: 'gain', ratePerWeekKg: 0.25 });
  assert.ok(gain.calories > m.calories);
  // Macros add back up to roughly the calorie goal.
  const kcal = lose.protein * 4 + lose.carbs * 4 + lose.fat * 9;
  assert.ok(Math.abs(kcal - lose.calories) < 20);
});

test('targets never go below a safe floor', () => {
  const t = targets({ sex: 'female', weightKg: 50, heightCm: 155, age: 60, activity: 'sedentary', goal: 'lose', ratePerWeekKg: 1 });
  assert.equal(t.calories, 1200);
  assert.equal(t.clampedToFloor, true);
});

test('sumItems and scaleItem', () => {
  const items = [{ calories: 200, protein: 10, carbs: 20, fat: 5 }, { calories: 100, protein: 2, carbs: 'x', fat: 1, fiber: 3 }];
  assert.deepEqual(sumItems(items), { calories: 300, protein: 12, carbs: 20, fat: 6, fiber: 3 });
  const half = scaleItem({ name: 'Rice', grams: 150, calories: 195, protein: 4, carbs: 42, fat: 0.4, fiber: 0.6 }, 0.5);
  assert.equal(half.calories, 98);
  assert.equal(half.grams, 75);
  assert.equal(half.carbs, 21);
  assert.equal(scaleItem({ calories: 10 }, -1).calories, 10);
});

test('weight trend smooths and sorts', () => {
  const pts = weightTrend([{ date: '2026-01-03', kg: 79 }, { date: '2026-01-01', kg: 80 }, { date: '2026-01-02', kg: 81 }]);
  assert.deepEqual(pts.map((p) => p.date), ['2026-01-01', '2026-01-02', '2026-01-03']);
  assert.equal(pts[0].trend, 80);
  assert.equal(pts[1].trend, 80.25);
});

test('weekly rate and goal ETA', () => {
  const ws = [];
  for (let i = 0; i < 15; i++) ws.push({ date: `2026-01-${String(i + 1).padStart(2, '0')}`, kg: 80 - i * 0.1 });
  const rate = weeklyRate(ws);
  assert.ok(Math.abs(rate - -0.7) < 1e-9);
  assert.equal(weeklyRate([{ date: '2026-01-01', kg: 80 }]), null);
  const eta = goalEta({ currentKg: 78.6, goalKg: 75, ratePerWeek: rate, from: new Date('2026-01-15T00:00:00Z') });
  assert.ok(Math.abs(eta.weeks - 3.6 / 0.7) < 1e-9);
  assert.deepEqual(goalEta({ currentKg: 80, goalKg: 75, ratePerWeek: 0.3 }), { wrongDirection: true });
  assert.deepEqual(goalEta({ currentKg: 75.01, goalKg: 75, ratePerWeek: -0.3 }), { reached: true });
});

test('unit conversions and BMI', () => {
  assert.ok(Math.abs(lbToKg(kgToLb(70)) - 70) < 1e-9);
  assert.deepEqual(cmToFtIn(180), { ft: 5, in: 11 });
  assert.ok(Math.abs(ftInToCm(6, 0) - 182.88) < 1e-9);
  assert.equal(bmiCategory(bmi(70, 175)), 'Healthy');
  assert.equal(bmiCategory(31), 'Obese');
});
