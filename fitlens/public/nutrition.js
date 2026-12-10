// Nutrition math shared by the browser app and the tests. No dependencies.

export const ACTIVITY = {
  sedentary: { factor: 1.2, label: 'Sedentary (desk job, little exercise)' },
  light: { factor: 1.375, label: 'Light (exercise 1–3 days/week)' },
  moderate: { factor: 1.55, label: 'Moderate (exercise 3–5 days/week)' },
  active: { factor: 1.725, label: 'Active (exercise 6–7 days/week)' },
  athlete: { factor: 1.9, label: 'Very active (physical job or 2x/day training)' },
};

export const KCAL_PER_KG = 7700; // energy in ~1 kg of body fat
export const KG_PER_LB = 0.45359237;

export const kgToLb = (kg) => kg / KG_PER_LB;
export const lbToKg = (lb) => lb * KG_PER_LB;
export const cmToFtIn = (cm) => {
  const totalIn = cm / 2.54;
  let ft = Math.floor(totalIn / 12);
  let inch = Math.round(totalIn - ft * 12);
  if (inch === 12) { ft += 1; inch = 0; }
  return { ft, in: inch };
};
export const ftInToCm = (ft, inch) => (Number(ft) * 12 + Number(inch)) * 2.54;

export function ageFrom(birthYear, now = new Date()) {
  return now.getFullYear() - Number(birthYear);
}

// Mifflin-St Jeor resting energy expenditure.
export function bmr({ sex, weightKg, heightCm, age }) {
  const base = 10 * weightKg + 6.25 * heightCm - 5 * age;
  return sex === 'female' ? base - 161 : base + 5;
}

export function tdee(profile) {
  const factor = (ACTIVITY[profile.activity] || ACTIVITY.sedentary).factor;
  return bmr(profile) * factor;
}

// Daily calorie and macro targets.
// goal: 'lose' | 'maintain' | 'gain'; ratePerWeekKg: how fast (positive number).
export function targets(profile) {
  const maintenance = tdee(profile);
  const rate = Math.max(0, Number(profile.ratePerWeekKg) || 0);
  const delta = (rate * KCAL_PER_KG) / 7;
  let calories = maintenance;
  if (profile.goal === 'lose') calories -= delta;
  if (profile.goal === 'gain') calories += delta;

  // Never recommend fewer calories than a safe floor.
  const floor = profile.sex === 'female' ? 1200 : 1500;
  const clamped = calories < floor;
  calories = Math.max(floor, calories);
  calories = Math.round(calories / 10) * 10;

  const proteinPerKg = profile.goal === 'maintain' ? 1.6 : 1.8;
  const protein = Math.round(proteinPerKg * profile.weightKg);
  const fat = Math.round((calories * 0.28) / 9);
  const carbs = Math.max(0, Math.round((calories - protein * 4 - fat * 9) / 4));

  return {
    calories,
    maintenance: Math.round(maintenance),
    bmr: Math.round(bmr(profile)),
    protein,
    carbs,
    fat,
    clampedToFloor: clamped,
  };
}

export function bmi(weightKg, heightCm) {
  const m = heightCm / 100;
  return weightKg / (m * m);
}

export function bmiCategory(value) {
  if (value < 18.5) return 'Underweight';
  if (value < 25) return 'Healthy';
  if (value < 30) return 'Overweight';
  return 'Obese';
}

// Sum calories and macros over a list of food items.
export function sumItems(items) {
  const t = { calories: 0, protein: 0, carbs: 0, fat: 0, fiber: 0 };
  for (const i of items || []) {
    t.calories += Number(i.calories) || 0;
    t.protein += Number(i.protein) || 0;
    t.carbs += Number(i.carbs) || 0;
    t.fat += Number(i.fat) || 0;
    t.fiber += Number(i.fiber) || 0;
  }
  return t;
}

// Scale one item's nutrition when the user changes the portion multiplier.
export function scaleItem(item, factor) {
  const f = Number(factor);
  if (!Number.isFinite(f) || f <= 0) return { ...item };
  const r1 = (n) => Math.round((Number(n) || 0) * f * 10) / 10;
  return {
    ...item,
    grams: item.grams ? Math.round(item.grams * f) : item.grams,
    calories: Math.round((Number(item.calories) || 0) * f),
    protein: r1(item.protein),
    carbs: r1(item.carbs),
    fat: r1(item.fat),
    fiber: r1(item.fiber),
  };
}

// Days between two YYYY-MM-DD strings.
export function daysBetween(a, b) {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);
}

// Exponentially smoothed weight trend: evens out day-to-day water swings.
// weights: [{ date: 'YYYY-MM-DD', kg }] in any order. Returns sorted points with `trend`.
export function weightTrend(weights, alpha = 0.25) {
  const sorted = [...(weights || [])].sort((x, y) => x.date.localeCompare(y.date));
  let trend = null;
  return sorted.map((w) => {
    trend = trend === null ? w.kg : trend + alpha * (w.kg - trend);
    return { ...w, trend: Math.round(trend * 100) / 100 };
  });
}

// Least-squares slope in kg/week over the recent window, or null if too little data.
export function weeklyRate(weights, windowDays = 28) {
  const sorted = [...(weights || [])].sort((x, y) => x.date.localeCompare(y.date));
  if (sorted.length < 2) return null;
  const last = sorted[sorted.length - 1].date;
  const pts = sorted
    .map((w) => ({ x: -daysBetween(w.date, last), y: w.kg })) // days before the latest entry, as negatives
    .filter((p) => p.x >= -windowDays);
  if (pts.length < 2) return null;
  const n = pts.length;
  const mx = pts.reduce((s, p) => s + p.x, 0) / n;
  const my = pts.reduce((s, p) => s + p.y, 0) / n;
  let num = 0;
  let den = 0;
  for (const p of pts) {
    num += (p.x - mx) * (p.y - my);
    den += (p.x - mx) ** 2;
  }
  if (den === 0) return null;
  return (num / den) * 7;
}

// Estimated date the goal weight is reached at the current rate, or null.
export function goalEta({ currentKg, goalKg, ratePerWeek, from = new Date() }) {
  if (ratePerWeek === null || ratePerWeek === undefined || !goalKg) return null;
  const remaining = goalKg - currentKg;
  if (Math.abs(remaining) < 0.05) return { reached: true };
  if (ratePerWeek === 0 || Math.sign(remaining) !== Math.sign(ratePerWeek)) return { wrongDirection: true };
  const weeks = remaining / ratePerWeek;
  const date = new Date(from.getTime() + weeks * 7 * 86400000);
  return { weeks, date };
}

export function localDate(d = new Date()) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}
