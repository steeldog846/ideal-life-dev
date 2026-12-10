// FitLens browser app. All tracking data stays on this device (localStorage);
// only photos/descriptions you choose to analyze are sent to the server's AI.
import {
  ACTIVITY, targets, ageFrom, sumItems, scaleItem, weightTrend, weeklyRate, goalEta,
  bmi, bmiCategory, kgToLb, lbToKg, cmToFtIn, ftInToCm, localDate, daysBetween,
} from './nutrition.js';

// ---------- state ----------
const KEY = 'fitlens:v1';
const MEALS = ['breakfast', 'lunch', 'dinner', 'snack'];
const MEAL_LABEL = { breakfast: 'Breakfast', lunch: 'Lunch', dinner: 'Dinner', snack: 'Snacks' };
const MEAL_ICON = { breakfast: '🍳', lunch: '🥗', dinner: '🍽️', snack: '🍎' };

const blank = () => ({ profile: null, entries: [], weights: [], settings: { units: 'metric', accessCode: '' } });
let state = load();
let tab = 'today';
let viewDate = localDate();
let progressRange = 7;
let draft = null; // food being added or edited
let server = { ai: true, accessCodeRequired: false };
let formCache = null; // keeps typed profile values when the units switch redraws the form

function load() {
  try {
    const s = JSON.parse(localStorage.getItem(KEY));
    if (s && typeof s === 'object') return { ...blank(), ...s, settings: { ...blank().settings, ...(s.settings || {}) } };
  } catch { /* fall through */ }
  return blank();
}
function save() {
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
  } catch {
    // Storage full (usually photo thumbnails): drop the oldest thumbnails and retry once.
    const withPhotos = state.entries.filter((e) => e.photo).sort((a, b) => a.date.localeCompare(b.date));
    withPhotos.slice(0, Math.ceil(withPhotos.length / 2)).forEach((e) => { delete e.photo; });
    try { localStorage.setItem(KEY, JSON.stringify(state)); } catch { toast('Storage is full. Export your data and clear old entries.'); }
  }
}

// ---------- helpers ----------
const $ = (sel, root = document) => root.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const r0 = (n) => Math.round(Number(n) || 0);
const r1 = (n) => Math.round((Number(n) || 0) * 10) / 10;
const imperial = () => state.settings.units === 'imperial';
const fmtW = (kg, digits = 1) => (kg == null ? '—' : imperial() ? `${kgToLb(kg).toFixed(digits)} lb` : `${Number(kg).toFixed(digits)} kg`);
const wUnit = () => (imperial() ? 'lb' : 'kg');
const toDisplayW = (kg) => (imperial() ? r1(kgToLb(kg)) : r1(kg));
const fromDisplayW = (v) => (imperial() ? lbToKg(Number(v)) : Number(v));

function prettyDate(iso) {
  const today = localDate();
  const diff = daysBetween(iso, today);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Yesterday';
  if (diff === -1) return 'Tomorrow';
  return new Date(`${iso}T12:00:00`).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
}
function shiftDate(iso, days) {
  const d = new Date(`${iso}T12:00:00`);
  d.setDate(d.getDate() + days);
  return localDate(d);
}
function mealForNow(d = new Date()) {
  const h = d.getHours() + d.getMinutes() / 60;
  if (h < 10.5) return 'breakfast';
  if (h < 15) return 'lunch';
  if (h < 17.5) return 'snack';
  if (h < 21.5) return 'dinner';
  return 'snack';
}

let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 2600);
}

function currentWeightKg() {
  const pts = weightTrend(state.weights);
  return pts.length ? pts[pts.length - 1].kg : null;
}
function calcProfile() {
  const p = state.profile;
  const w = currentWeightKg();
  if (!p || !w) return null;
  return { ...p, weightKg: w, age: ageFrom(p.birthYear) };
}
function dailyTargets() {
  const cp = calcProfile();
  if (!cp) return { calories: 2000, protein: 120, carbs: 230, fat: 65 };
  const t = targets(cp);
  if (state.profile.customCalories) {
    const c = Number(state.profile.customCalories);
    const fat = r0((c * 0.28) / 9);
    return { ...t, calories: c, fat, carbs: Math.max(0, r0((c - t.protein * 4 - fat * 9) / 4)), custom: true };
  }
  return t;
}
const entriesOn = (date) => state.entries.filter((e) => e.date === date);
const dayTotals = (date) => sumItems(entriesOn(date).flatMap((e) => e.items));

// ---------- images ----------
async function fileToImage(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    await img.decode();
    return img;
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}
function resize(img, maxSide, quality) {
  const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
  const w = Math.round(img.naturalWidth * scale);
  const h = Math.round(img.naturalHeight * scale);
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  c.getContext('2d').drawImage(img, 0, 0, w, h);
  return c.toDataURL('image/jpeg', quality);
}
function squareThumb(img, side = 160) {
  const s = Math.min(img.naturalWidth, img.naturalHeight);
  const c = document.createElement('canvas');
  c.width = side;
  c.height = side;
  c.getContext('2d').drawImage(img, (img.naturalWidth - s) / 2, (img.naturalHeight - s) / 2, s, s, 0, 0, side, side);
  return c.toDataURL('image/jpeg', 0.7);
}

// ---------- API ----------
async function analyze({ image, text }) {
  const res = await fetch('/api/analyze', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(state.settings.accessCode ? { 'x-access-code': state.settings.accessCode } : {}) },
    body: JSON.stringify({ image, text }),
  });
  let body = {};
  try { body = await res.json(); } catch { /* not json */ }
  if (!res.ok) {
    const err = new Error(body.error || `The AI request failed (${res.status}).`);
    err.needsCode = body.needsCode;
    throw err;
  }
  return body;
}

// ---------- rendering ----------
function render() {
  document.querySelectorAll('#tabbar button').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  $('#tabbar').hidden = !state.profile;
  $('#topbar-extra').innerHTML = '';
  const view = $('#view');
  if (!state.profile) {
    view.innerHTML = profileForm(true);
    bindProfileForm(true);
    return;
  }
  if (tab === 'today') view.innerHTML = todayView();
  else if (tab === 'add') view.innerHTML = addView();
  else if (tab === 'progress') view.innerHTML = progressView();
  else if (tab === 'weight') view.innerHTML = weightView();
  else if (tab === 'me') view.innerHTML = meView();
  if (tab === 'me') bindProfileForm(false);
  if (tab === 'add') bindAdd();
}

function go(next) {
  tab = next;
  render();
  window.scrollTo(0, 0);
}

// ----- Today -----
function ring(eaten, target) {
  const r = 62;
  const c = 2 * Math.PI * r;
  const pct = target ? Math.min(1, eaten / target) : 0;
  const over = eaten > target;
  const left = target - eaten;
  return `<div class="ring">
    <svg width="150" height="150" viewBox="0 0 150 150" aria-hidden="true">
      <circle cx="75" cy="75" r="${r}" fill="none" stroke="var(--line)" stroke-width="13"/>
      <circle cx="75" cy="75" r="${r}" fill="none" stroke="${over ? 'var(--over)' : 'var(--accent)'}" stroke-width="13"
        stroke-linecap="round" stroke-dasharray="${c}" stroke-dashoffset="${c * (1 - pct)}"/>
    </svg>
    <div class="label"><span class="big">${Math.abs(r0(left)).toLocaleString()}</span><span class="muted small">${over ? 'kcal over' : 'kcal left'}</span></div>
  </div>`;
}
function macroBar(name, val, goal, color) {
  const pct = goal ? Math.min(100, (val / goal) * 100) : 0;
  return `<div class="macro"><div class="row between"><span>${name}</span><span class="muted">${r0(val)} / ${r0(goal)} g</span></div>
    <div class="bar"><span style="width:${pct}%;background:${color}"></span></div></div>`;
}
function todayView() {
  const t = dailyTargets();
  const tot = dayTotals(viewDate);
  const isToday = viewDate === localDate();
  const meals = MEALS.map((m) => {
    const list = entriesOn(viewDate).filter((e) => e.meal === m);
    const kcal = sumItems(list.flatMap((e) => e.items)).calories;
    return `<div class="card">
      <div class="meal-head"><h2>${MEAL_ICON[m]} ${MEAL_LABEL[m]}</h2><span class="muted">${r0(kcal)} kcal</span></div>
      ${list.map((e) => {
        const s = sumItems(e.items);
        return `<button class="entry" data-open="${e.id}">
          ${e.photo ? `<img class="thumb" src="${e.photo}" alt="">` : `<span class="thumb">${e.source === 'quick' ? '⚡' : '🍴'}</span>`}
          <span class="grow"><span class="name">${esc(e.name)}</span><br><span class="muted small">P ${r0(s.protein)} · C ${r0(s.carbs)} · F ${r0(s.fat)}</span></span>
          <span class="kcal">${r0(s.calories)}</span>
        </button>`;
      }).join('')}
      <button class="add-line" data-add-meal="${m}">＋ Add ${MEAL_LABEL[m].toLowerCase()}</button>
    </div>`;
  }).join('');

  return `
    <div class="daynav">
      <button class="icon-btn" data-day="-1" aria-label="Previous day">‹</button>
      <span class="title">${prettyDate(viewDate)}</span>
      <button class="icon-btn" data-day="1" aria-label="Next day" ${isToday ? 'disabled style="visibility:hidden"' : ''}>›</button>
    </div>
    <div class="card">
      <div class="ring-wrap">
        ${ring(tot.calories, t.calories)}
        <div class="ring-stats">
          <div class="stat"><span class="muted">Goal</span><b>${r0(t.calories).toLocaleString()}</b></div>
          <div class="stat"><span class="muted">Eaten</span><b>${r0(tot.calories).toLocaleString()}</b></div>
          <div class="stat"><span class="muted">Fiber</span><b>${r0(tot.fiber)} g</b></div>
        </div>
      </div>
      ${macroBar('Protein', tot.protein, t.protein, 'var(--protein)')}
      ${macroBar('Carbs', tot.carbs, t.carbs, 'var(--carbs)')}
      ${macroBar('Fat', tot.fat, t.fat, 'var(--fat)')}
    </div>
    ${installPrompt()}
    ${weighInPrompt()}
    ${meals}`;
}
// iPhone Safari may erase a website's storage after 7 days without a visit,
// unless the site is added to the Home Screen. Ask iPhone users to do that.
const isIos = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isInstalled = () => navigator.standalone === true || window.matchMedia?.('(display-mode: standalone)').matches;
function installPrompt() {
  if (!isIos() || isInstalled() || state.settings.installDismissed) return '';
  return `<div class="card note-box" style="border:0">
    <div class="row between"><b>📲 Keep your data safe</b><button class="icon-btn" data-act="dismiss-install" aria-label="Dismiss">✕</button></div>
    <p class="small" style="margin:6px 0 0">iPhone can erase website data after a week without a visit. Add FitLens to your Home Screen to keep your log:
    tap <b>Share</b> <span aria-hidden="true">⎋</span> then <b>Add to Home Screen</b>.</p>
  </div>`;
}
function weighInPrompt() {
  if (viewDate !== localDate() || state.weights.some((w) => w.date === viewDate)) return '';
  return `<div class="card row between"><span>⚖️ Weigh in today?</span><button class="btn small primary" data-go="weight">Log weight</button></div>`;
}

// ----- Add / review food -----
function startDraft(meal) {
  draft = { stage: 'choose', meal: meal || mealForNow(), date: viewDate, text: '', image: null, thumb: null, result: null, error: '' };
}
function recentFoods() {
  const seen = new Set();
  const out = [];
  for (const e of [...state.entries].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))) {
    const k = e.name.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(e);
    if (out.length >= 12) break;
  }
  return out;
}
function mealPicker() {
  return `<div class="seg" role="group" aria-label="Meal">${MEALS.map((m) => `<button data-meal="${m}" class="${draft.meal === m ? 'on' : ''}">${MEAL_LABEL[m]}</button>`).join('')}</div>`;
}
function addView() {
  if (!draft) startDraft();
  if (draft.stage === 'analyzing') {
    return `<h1>Analyzing…</h1>
      <div class="card center">
        ${draft.image ? `<div class="scan"><img class="preview" src="${draft.image}" alt="Your meal"></div><br>` : ''}
        <div class="spinner"></div>
        <div class="muted">Identifying foods and estimating portions</div>
      </div>`;
  }
  if (draft.stage === 'review') return reviewView();

  const recent = recentFoods();
  return `<h1>Log food</h1>
    <p class="muted small" style="margin-top:0">${prettyDate(draft.date)}</p>
    ${mealPicker()}
    <div style="height:14px"></div>
    ${!server.ai ? '<div class="note-box">AI photo analysis isn’t set up on this server yet. You can still log food manually.</div><br>' : ''}
    ${draft.error ? `<div class="error-box">${esc(draft.error)}</div><br>` : ''}
    <div class="big-actions">
      <button class="big-action hero" data-act="camera" ${server.ai ? '' : 'disabled'}><span class="e">📸</span>Snap a photo of your meal</button>
      <button class="big-action" data-act="gallery" ${server.ai ? '' : 'disabled'}><span class="e">🖼️</span>From gallery</button>
      <button class="big-action" data-act="manual"><span class="e">✍️</span>Manual entry</button>
    </div>
    <div class="card" style="margin-top:14px">
      <h2>Describe it</h2>
      <textarea id="describe" placeholder="e.g. 2 scrambled eggs, 1 slice sourdough with butter, latte with oat milk">${esc(draft.text)}</textarea>
      <div class="row" style="margin-top:10px">
        <button class="btn primary grow" data-act="describe" ${server.ai ? '' : 'disabled'}>✨ Estimate with AI</button>
      </div>
    </div>
    <div class="card">
      <h2>Quick add calories</h2>
      <div class="row"><input type="number" id="quick-kcal" inputmode="numeric" placeholder="kcal" min="0"><button class="btn" data-act="quick">Add</button></div>
    </div>
    ${recent.length ? `<div class="card"><h2>Recent</h2><div class="recent">${recent.map((e) => `<button class="chip" data-relog="${e.id}">${esc(e.name)} · ${r0(sumItems(e.items).calories)}</button>`).join('')}</div></div>` : ''}`;
}

function reviewView() {
  const res = draft.result;
  const tot = sumItems(res.items);
  const editing = Boolean(draft.editingId);
  return `<div class="row between"><h1>${editing ? 'Edit entry' : 'Review'}</h1>${res.confidence ? `<span class="badge ${res.confidence}">${res.confidence} confidence</span>` : ''}</div>
    ${mealPicker()}
    <div style="height:12px"></div>
    ${draft.image || draft.thumb ? `<img class="preview" src="${draft.image || draft.thumb}" alt="Your meal"><div style="height:12px"></div>` : ''}
    ${draft.error ? `<div class="error-box">${esc(draft.error)}</div><br>` : ''}
    <div class="card">
      <label for="meal-name">Name</label>
      <input type="text" id="meal-name" value="${esc(res.mealName)}">
      <div class="grid2" style="margin-top:10px">
        <div><label for="entry-date">Date</label><input type="date" id="entry-date" value="${draft.date}" max="${localDate()}"></div>
      </div>
      ${res.notes ? `<div class="note-box" style="margin-top:12px">💡 ${esc(res.notes)}</div>` : ''}
      <div id="items">${res.items.map(itemEditor).join('')}</div>
      <button class="add-line" data-act="add-item">＋ Add item</button>
    </div>
    ${draft.image && server.ai ? `<div class="card"><h2>Not quite right?</h2>
      <textarea id="reanalyze-note" placeholder="Add a correction, e.g. 'it's a large portion', 'cooked without oil', 'only half eaten'">${esc(draft.text)}</textarea>
      <button class="btn block" style="margin-top:10px" data-act="reanalyze">🔄 Re-analyze with note</button></div>` : ''}
    <div class="totals">
      <div class="row between"><b id="tot-kcal">${r0(tot.calories)} kcal</b><span class="muted small" id="tot-macros">P ${r0(tot.protein)}g · C ${r0(tot.carbs)}g · F ${r0(tot.fat)}g</span></div>
      <div class="row" style="margin-top:10px">
        ${editing ? '<button class="btn danger" data-act="delete">Delete</button>' : '<button class="btn" data-act="cancel">Cancel</button>'}
        <button class="btn primary grow" data-act="save">${editing ? 'Save changes' : 'Log it'}</button>
      </div>
    </div>`;
}
const FACTORS = [0.5, 0.75, 1, 1.5, 2];
function itemEditor(item, idx) {
  const f = item.factor ?? 1;
  return `<div class="item" data-idx="${idx}">
    <div class="top">
      <input type="text" data-f="name" value="${esc(item.name)}" aria-label="Food name">
      <button class="icon-btn" data-remove="${idx}" aria-label="Remove item">✕</button>
    </div>
    <div class="portion">
      <span class="muted small">${esc(item.portion || '')}${item.grams ? ` · ${r0(item.grams)} g` : ''}</span>
      ${FACTORS.map((x) => `<button class="chip ${x === f ? 'on' : ''}" data-factor="${x}" data-for="${idx}">${x === 0.5 ? '½' : x === 0.75 ? '¾' : x === 1.5 ? '1½' : x}×</button>`).join('')}
    </div>
    <div class="nums">
      <div><label>kcal</label><input type="number" inputmode="decimal" min="0" data-f="calories" value="${r0(item.calories)}"></div>
      <div><label>Protein</label><input type="number" inputmode="decimal" min="0" data-f="protein" value="${r1(item.protein)}"></div>
      <div><label>Carbs</label><input type="number" inputmode="decimal" min="0" data-f="carbs" value="${r1(item.carbs)}"></div>
      <div><label>Fat</label><input type="number" inputmode="decimal" min="0" data-f="fat" value="${r1(item.fat)}"></div>
    </div>
  </div>`;
}
function withBase(items) {
  return items.map((i) => ({ ...i, base: { ...i }, factor: 1 }));
}
function updateTotals() {
  const tot = sumItems(draft.result.items);
  $('#tot-kcal').textContent = `${r0(tot.calories)} kcal`;
  $('#tot-macros').textContent = `P ${r0(tot.protein)}g · C ${r0(tot.carbs)}g · F ${r0(tot.fat)}g`;
}

async function handlePhoto(file) {
  if (!file) return;
  if (!draft) startDraft();
  try {
    const img = await fileToImage(file);
    draft.image = resize(img, 1280, 0.85);
    draft.thumb = squareThumb(img);
  } catch {
    draft.error = 'That image could not be opened. Try a JPEG or PNG.';
    go('add');
    return;
  }
  await runAnalysis();
}
async function runAnalysis() {
  draft.error = '';
  const prevStage = draft.stage;
  draft.stage = 'analyzing';
  go('add');
  try {
    const result = await analyze({ image: draft.image, text: draft.text });
    if (!result.isFood) {
      draft.stage = prevStage === 'review' ? 'review' : 'choose';
      draft.error = 'No food found. Try a closer photo or describe what you ate.';
      if (draft.stage === 'choose') { draft.image = null; draft.thumb = null; }
    } else {
      draft.result = { ...result, items: withBase(result.items) };
      draft.stage = 'review';
      draft.source = draft.image ? 'photo' : 'text';
    }
  } catch (err) {
    draft.stage = prevStage === 'review' ? 'review' : 'choose';
    draft.error = err.message;
    if (err.needsCode) draft.error += ' (Me → AI access code)';
  }
  if (tab === 'add') render();
}

function saveDraft() {
  const name = ($('#meal-name')?.value || '').trim() || 'Meal';
  const date = $('#entry-date')?.value || draft.date;
  const items = draft.result.items
    .filter((i) => i.name.trim() || i.calories)
    .map(({ base, factor, ...i }) => ({ ...i, name: i.name.trim() || 'Food' }));
  if (!items.length) {
    toast('Add at least one item.');
    return;
  }
  const fields = { name, date, meal: draft.meal, items, confidence: draft.result.confidence || null, notes: draft.result.notes || '' };
  if (draft.editingId) {
    const e = state.entries.find((x) => x.id === draft.editingId);
    Object.assign(e, fields);
    toast('Saved');
  } else {
    state.entries.push({ id: uid(), createdAt: Date.now(), source: draft.source || 'manual', photo: draft.thumb || null, ...fields });
    toast(`Logged ${r0(sumItems(items).calories)} kcal`);
  }
  save();
  viewDate = date;
  draft = null;
  go('today');
}

function openEntry(id) {
  const e = state.entries.find((x) => x.id === id);
  if (!e) return;
  draft = {
    stage: 'review', editingId: id, meal: e.meal, date: e.date, text: '', image: null, thumb: e.photo, source: e.source, error: '',
    result: { mealName: e.name, items: withBase(e.items), confidence: e.confidence, notes: e.notes },
  };
  go('add');
}

function bindAdd() {
  const view = $('#view');
  view.querySelector('#describe')?.addEventListener('input', (ev) => { draft.text = ev.target.value; });
  view.querySelector('#reanalyze-note')?.addEventListener('input', (ev) => { draft.text = ev.target.value; });
  view.querySelector('#meal-name')?.addEventListener('input', (ev) => { draft.result.mealName = ev.target.value; });
  view.querySelector('#entry-date')?.addEventListener('change', (ev) => { draft.date = ev.target.value; });
  view.querySelector('#items')?.addEventListener('input', (ev) => {
    const box = ev.target.closest('.item');
    const field = ev.target.dataset.f;
    if (!box || !field) return;
    const item = draft.result.items[Number(box.dataset.idx)];
    item[field] = field === 'name' ? ev.target.value : Number(ev.target.value) || 0;
    if (field !== 'name') {
      // A hand-edited number becomes the new 1× baseline for portion chips.
      const { base, factor, ...plain } = item;
      item.base = plain;
      item.factor = 1;
      box.querySelectorAll('[data-factor]').forEach((c) => c.classList.toggle('on', Number(c.dataset.factor) === 1));
    } else {
      item.base.name = item.name;
    }
    updateTotals();
  });
}

// ----- Progress -----
function progressView() {
  const t = dailyTargets();
  const today = localDate();
  const days = [];
  for (let i = progressRange - 1; i >= 0; i--) {
    const d = shiftDate(today, -i);
    days.push({ date: d, ...dayTotals(d), logged: entriesOn(d).length > 0 });
  }
  const logged = days.filter((d) => d.logged);
  const avg = (k) => (logged.length ? logged.reduce((s, d) => s + d[k], 0) / logged.length : 0);
  const onTarget = logged.filter((d) => Math.abs(d.calories - t.calories) <= t.calories * 0.1).length;
  let streak = 0;
  for (let d = today; entriesOn(d).length; d = shiftDate(d, -1)) streak++;

  const pc = avg('protein') * 4;
  const cc = avg('carbs') * 4;
  const fc = avg('fat') * 9;
  const all = pc + cc + fc || 1;

  return `<h1>Progress</h1>
    <div class="seg" style="margin:6px 0 14px">${[7, 14, 30].map((n) => `<button data-range="${n}" class="${progressRange === n ? 'on' : ''}">${n} days</button>`).join('')}</div>
    <div class="card">
      <div class="kpis">
        <div class="kpi"><b>${r0(avg('calories')).toLocaleString()}</b><span>avg kcal/day</span></div>
        <div class="kpi"><b>${streak}🔥</b><span>day streak</span></div>
        <div class="kpi"><b>${onTarget}/${logged.length}</b><span>days on target</span></div>
      </div>
    </div>
    <div class="card">
      <h2>Calories vs goal</h2>
      ${calorieChart(days, t.calories)}
      <div class="legend"><span><i style="background:var(--accent)"></i>Within goal</span><span><i style="background:var(--over)"></i>Over goal</span><span><i style="background:var(--muted);height:2px"></i>Goal ${r0(t.calories)}</span></div>
    </div>
    <div class="card">
      <h2>Average macros</h2>
      <div class="bar" style="height:14px;display:flex">
        <span style="width:${(pc / all) * 100}%;background:var(--protein);border-radius:0"></span>
        <span style="width:${(cc / all) * 100}%;background:var(--carbs);border-radius:0"></span>
        <span style="width:${(fc / all) * 100}%;background:var(--fat);border-radius:0"></span>
      </div>
      <div class="legend">
        <span><i style="background:var(--protein)"></i>Protein ${r0(avg('protein'))} g (${r0((pc / all) * 100)}%)</span>
        <span><i style="background:var(--carbs)"></i>Carbs ${r0(avg('carbs'))} g (${r0((cc / all) * 100)}%)</span>
        <span><i style="background:var(--fat)"></i>Fat ${r0(avg('fat'))} g (${r0((fc / all) * 100)}%)</span>
      </div>
      <p class="muted small">Protein goal: ${r0(t.protein)} g/day.</p>
    </div>
    <div class="card">
      <h2>Weight</h2>
      ${state.weights.length >= 2 ? weightChart(weightTrend(state.weights).slice(-progressRange * 2)) : '<p class="muted">Log your weight a few times to see your trend.</p>'}
      <button class="btn block" data-go="weight" style="margin-top:10px">Open weight log</button>
    </div>`;
}
function calorieChart(days, goal) {
  const W = 320;
  const H = 150;
  const pad = { l: 30, r: 6, t: 8, b: 20 };
  const max = Math.max(goal * 1.25, ...days.map((d) => d.calories)) || 1;
  const bw = (W - pad.l - pad.r) / days.length;
  const y = (v) => pad.t + (H - pad.t - pad.b) * (1 - v / max);
  const bars = days.map((d, i) => {
    const x = pad.l + i * bw + bw * 0.15;
    const h = (H - pad.t - pad.b) - (y(d.calories) - pad.t);
    const color = d.calories > goal * 1.1 ? 'var(--over)' : 'var(--accent)';
    const label = days.length <= 14 || i % 5 === 0 ? new Date(`${d.date}T12:00:00`).toLocaleDateString(undefined, days.length <= 7 ? { weekday: 'narrow' } : { day: 'numeric' }) : '';
    return `<rect x="${x}" y="${y(d.calories)}" width="${bw * 0.7}" height="${Math.max(0, h)}" rx="2" fill="${color}"><title>${d.date}: ${r0(d.calories)} kcal</title></rect>
      <text x="${x + bw * 0.35}" y="${H - 6}" text-anchor="middle">${label}</text>`;
  }).join('');
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Daily calories chart">
    <text x="0" y="${y(goal) + 3}">${r0(goal)}</text>
    <line x1="${pad.l}" x2="${W - pad.r}" y1="${y(goal)}" y2="${y(goal)}" stroke="var(--muted)" stroke-dasharray="4 3"/>
    ${bars}
  </svg>`;
}
function weightChart(points, goalKg) {
  if (points.length < 2) return '';
  const W = 320;
  const H = 170;
  const pad = { l: 34, r: 8, t: 10, b: 20 };
  const conv = (kg) => (imperial() ? kgToLb(kg) : kg);
  const vals = points.flatMap((p) => [conv(p.kg), conv(p.trend)]);
  if (goalKg) vals.push(conv(goalKg));
  let min = Math.min(...vals);
  let max = Math.max(...vals);
  if (max - min < 2) { min -= 1; max += 1; }
  const first = points[0].date;
  const span = Math.max(1, daysBetween(first, points[points.length - 1].date));
  const x = (d) => pad.l + (W - pad.l - pad.r) * (daysBetween(first, d) / span);
  const y = (v) => pad.t + (H - pad.t - pad.b) * (1 - (v - min) / (max - min));
  const trendPath = points.map((p, i) => `${i ? 'L' : 'M'}${x(p.date).toFixed(1)},${y(conv(p.trend)).toFixed(1)}`).join(' ');
  const dots = points.map((p) => `<circle cx="${x(p.date)}" cy="${y(conv(p.kg))}" r="2.6" fill="var(--muted)" opacity=".55"><title>${p.date}: ${fmtW(p.kg)}</title></circle>`).join('');
  const fmtD = (d) => new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Weight trend chart">
    <text x="0" y="${y(max) + 4}">${max.toFixed(1)}</text>
    <text x="0" y="${y(min)}">${min.toFixed(1)}</text>
    ${goalKg ? `<line x1="${pad.l}" x2="${W - pad.r}" y1="${y(conv(goalKg))}" y2="${y(conv(goalKg))}" stroke="var(--protein)" stroke-dasharray="4 3"/>` : ''}
    ${dots}
    <path d="${trendPath}" fill="none" stroke="var(--accent)" stroke-width="2.5" stroke-linejoin="round"/>
    <text x="${pad.l}" y="${H - 5}">${fmtD(first)}</text>
    <text x="${W - pad.r}" y="${H - 5}" text-anchor="end">${fmtD(points[points.length - 1].date)}</text>
  </svg>
  <div class="legend"><span><i style="background:var(--accent)"></i>Trend</span><span><i style="background:var(--muted);opacity:.55;border-radius:50%"></i>Weigh-ins</span>${goalKg ? '<span><i style="background:var(--protein);height:2px"></i>Goal</span>' : ''}</div>`;
}

// ----- Weight -----
function weightView() {
  const pts = weightTrend(state.weights);
  const latest = pts[pts.length - 1];
  const start = pts[0];
  const rate = weeklyRate(state.weights);
  const goal = state.profile.goalWeightKg;
  const eta = latest ? goalEta({ currentKg: latest.trend, goalKg: goal, ratePerWeek: rate }) : null;
  const cp = calcProfile();
  const b = cp ? bmi(cp.weightKg, cp.heightCm) : null;
  const todays = state.weights.find((w) => w.date === localDate());
  let etaText = 'Log a few more weigh-ins to estimate.';
  if (eta?.reached) etaText = 'Goal reached! 🎉';
  else if (eta?.wrongDirection) etaText = 'Trend is moving away from your goal right now.';
  else if (eta?.date) etaText = `At this pace: ${eta.date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })} (${Math.ceil(eta.weeks)} weeks)`;

  return `<h1>Weight</h1>
    <div class="card">
      <h2>${todays ? 'Update today’s weight' : 'Log weight'}</h2>
      <div class="grid2">
        <div><label for="w-val">Weight (${wUnit()})</label><input type="number" id="w-val" step="0.1" inputmode="decimal" value="${todays ? toDisplayW(todays.kg) : latest ? toDisplayW(latest.kg) : ''}"></div>
        <div><label for="w-date">Date</label><input type="date" id="w-date" value="${localDate()}" max="${localDate()}"></div>
      </div>
      <button class="btn primary block" data-act="save-weight" style="margin-top:12px">Save</button>
      <p class="muted small" style="margin-bottom:0">Tip: weigh yourself in the morning, after the bathroom, before eating. The trend line smooths out daily water swings.</p>
    </div>
    ${latest ? `<div class="card">
      <div class="kpis">
        <div class="kpi"><b>${fmtW(latest.trend)}</b><span>trend weight</span></div>
        <div class="kpi"><b>${start ? `${latest.trend - start.kg > 0 ? '+' : ''}${fmtW(latest.trend - start.kg)}` : '—'}</b><span>since start</span></div>
        <div class="kpi"><b>${rate == null ? '—' : `${rate > 0 ? '+' : ''}${fmtW(rate, 2)}`}</b><span>per week</span></div>
      </div>
      ${goal ? `<p style="margin-bottom:0"><b>Goal ${fmtW(goal)}</b> · <span class="muted">${etaText}</span></p>` : ''}
      ${b ? `<p class="muted small" style="margin-bottom:0">BMI ${b.toFixed(1)} (${bmiCategory(b)})</p>` : ''}
    </div>` : ''}
    ${pts.length >= 2 ? `<div class="card"><h2>Trend</h2>${weightChart(pts, goal)}</div>` : ''}
    ${pts.length ? `<div class="card"><h2>History</h2>
      ${[...pts].reverse().slice(0, 60).map((p) => `<div class="list-row"><span>${prettyDate(p.date)}</span><span><b>${fmtW(p.kg)}</b> <button class="icon-btn" data-del-weight="${p.date}" aria-label="Delete">✕</button></span></div>`).join('')}
    </div>` : ''}`;
}
function saveWeight() {
  const v = Number($('#w-val').value);
  const date = $('#w-date').value || localDate();
  const kg = fromDisplayW(v);
  if (!v || kg < 25 || kg > 400) {
    toast('Enter a valid weight.');
    return;
  }
  state.weights = state.weights.filter((w) => w.date !== date);
  state.weights.push({ date, kg: Math.round(kg * 100) / 100 });
  save();
  toast('Weight saved');
  render();
}

// ----- Me / profile -----
function profileForm(onboarding) {
  const defaults = { sex: 'female', birthYear: new Date().getFullYear() - 30, heightCm: 170, activity: 'light', goal: 'lose', ratePerWeekKg: 0.5 };
  const p = formCache?.profile || state.profile || defaults;
  const w = formCache ? formCache.weightKg : currentWeightKg();
  formCache = null;
  const ftin = cmToFtIn(p.heightCm || 170);
  const rates = imperial() ? [0.5, 1, 1.5, 2].map((lb) => [lbToKg(lb), `${lb} lb/week`]) : [0.25, 0.5, 0.75, 1].map((kg) => [kg, `${kg} kg/week`]);
  const closestRate = rates.reduce((best, r) => (Math.abs(r[0] - p.ratePerWeekKg) < Math.abs(best[0] - p.ratePerWeekKg) ? r : best), rates[1])[0];
  return `${onboarding ? `<h1>Welcome to FitLens 👋</h1><p class="muted">Snap your meals, AI counts the calories. Set up your profile to get a daily calorie goal.</p>` : '<h1>Profile & goal</h1>'}
    <form id="profile-form" class="card stack">
      <div><label>Units</label><div class="seg" id="units-seg">
        <button type="button" data-units="metric" class="${!imperial() ? 'on' : ''}">kg · cm</button>
        <button type="button" data-units="imperial" class="${imperial() ? 'on' : ''}">lb · ft</button></div></div>
      <div class="grid2">
        <div><label for="p-sex">Sex</label><select id="p-sex"><option value="female" ${p.sex === 'female' ? 'selected' : ''}>Female</option><option value="male" ${p.sex === 'male' ? 'selected' : ''}>Male</option></select></div>
        <div><label for="p-year">Birth year</label><input type="number" id="p-year" inputmode="numeric" value="${p.birthYear}" min="1900" max="${new Date().getFullYear() - 13}" required></div>
      </div>
      <div class="grid2">
        ${imperial()
          ? `<div><label>Height</label><div class="row"><input type="number" id="p-ft" value="${ftin.ft}" min="3" max="8" aria-label="feet"> ft <input type="number" id="p-in" value="${ftin.in}" min="0" max="11" aria-label="inches"> in</div></div>`
          : `<div><label for="p-height">Height (cm)</label><input type="number" id="p-height" inputmode="decimal" value="${r0(p.heightCm)}" min="100" max="250" required></div>`}
        <div><label for="p-weight">Current weight (${wUnit()})</label><input type="number" id="p-weight" step="0.1" inputmode="decimal" value="${w ? toDisplayW(w) : ''}" required></div>
      </div>
      <div><label for="p-activity">Activity level</label><select id="p-activity">${Object.entries(ACTIVITY).map(([k, a]) => `<option value="${k}" ${p.activity === k ? 'selected' : ''}>${a.label}</option>`).join('')}</select></div>
      <div><label>Goal</label><div class="seg" id="goal-seg">${['lose', 'maintain', 'gain'].map((g) => `<button type="button" data-goal="${g}" class="${p.goal === g ? 'on' : ''}">${g === 'lose' ? 'Lose' : g === 'gain' ? 'Gain' : 'Maintain'}</button>`).join('')}</div></div>
      <div class="grid2" id="goal-extra" ${p.goal === 'maintain' ? 'hidden' : ''}>
        <div><label for="p-goalw">Goal weight (${wUnit()})</label><input type="number" id="p-goalw" step="0.1" inputmode="decimal" value="${p.goalWeightKg ? toDisplayW(p.goalWeightKg) : ''}"></div>
        <div><label for="p-rate">Pace</label><select id="p-rate">${rates.map(([kg, label]) => `<option value="${kg}" ${kg === closestRate ? 'selected' : ''}>${label}</option>`).join('')}</select></div>
      </div>
      ${!onboarding ? `<div><label for="p-custom">Custom calorie goal (optional)</label><input type="number" id="p-custom" inputmode="numeric" placeholder="Use calculated goal" value="${p.customCalories || ''}"></div>` : ''}
      <div id="target-preview"></div>
      <button class="btn primary block" type="submit">${onboarding ? 'Start tracking' : 'Save profile'}</button>
    </form>
    ${!onboarding ? settingsCards() : '<p class="muted small center">Your data stays on this device. By continuing you accept the <a href="/privacy.html">privacy notice &amp; health disclaimer</a>.</p>'}`;
}
function settingsCards() {
  return `
    ${server.accessCodeRequired ? `<div class="card"><h2>AI access code</h2><p class="muted small">This server needs a code for photo analysis.</p>
      <div class="row"><input type="password" id="access-code" value="${esc(state.settings.accessCode)}" placeholder="Access code"><button class="btn" data-act="save-code">Save</button></div></div>` : ''}
    <div class="card"><h2>Your data</h2>
      <p class="muted small">Everything is stored only in this browser. Export a backup to move it to another device.</p>
      <div class="grid2"><button class="btn" data-act="export">⬇ Export</button><button class="btn" data-act="import">⬆ Import</button></div>
      <button class="btn danger block" data-act="reset" style="margin-top:10px">Delete all data</button>
    </div>
    <p class="muted small center">AI estimates can be off by 20% or more. FitLens isn’t medical advice; talk to a doctor before big diet changes.<br><a href="/privacy.html">Privacy &amp; disclaimer</a></p>`;
}
function readProfileForm() {
  const f = $('#profile-form');
  const goal = f.querySelector('#goal-seg .on')?.dataset.goal || 'maintain';
  const heightCm = imperial() ? ftInToCm($('#p-ft').value || 0, $('#p-in').value || 0) : Number($('#p-height').value);
  const weightKg = fromDisplayW($('#p-weight').value);
  const goalW = $('#p-goalw')?.value;
  return {
    profile: {
      sex: $('#p-sex').value,
      birthYear: Number($('#p-year').value),
      heightCm: r1(heightCm),
      activity: $('#p-activity').value,
      goal,
      goalWeightKg: goal !== 'maintain' && goalW ? Math.round(fromDisplayW(goalW) * 100) / 100 : null,
      ratePerWeekKg: goal === 'maintain' ? 0 : Number($('#p-rate').value),
      customCalories: Number($('#p-custom')?.value) || null,
    },
    weightKg,
  };
}
function previewTargets() {
  const box = $('#target-preview');
  if (!box) return;
  const { profile, weightKg } = readProfileForm();
  const age = ageFrom(profile.birthYear);
  if (!weightKg || !profile.heightCm || !age || age < 13 || age > 110) { box.innerHTML = ''; return; }
  const t = targets({ ...profile, weightKg, age });
  box.innerHTML = `<div class="note-box">
    <b>Daily goal: ${(profile.customCalories || t.calories).toLocaleString()} kcal</b>${profile.customCalories ? ' (custom)' : ''}<br>
    <span class="small">Maintenance ≈ ${t.maintenance.toLocaleString()} kcal · Protein ${t.protein} g · Carbs ${t.carbs} g · Fat ${t.fat} g</span>
    ${t.clampedToFloor ? '<br><span class="small">We raised your goal to a safe minimum. Consider a slower pace.</span>' : ''}
  </div>`;
}
function bindProfileForm(onboarding) {
  const f = $('#profile-form');
  if (!f) return;
  f.addEventListener('input', previewTargets);
  f.addEventListener('change', previewTargets);
  f.addEventListener('click', (ev) => {
    const g = ev.target.closest('[data-goal]');
    if (g) {
      f.querySelectorAll('[data-goal]').forEach((b) => b.classList.toggle('on', b === g));
      $('#goal-extra').hidden = g.dataset.goal === 'maintain';
      previewTargets();
    }
    const u = ev.target.closest('[data-units]');
    if (u && u.dataset.units !== state.settings.units) {
      // Keep what was typed, then redraw in the new units.
      formCache = readProfileForm();
      state.settings.units = u.dataset.units;
      save();
      render();
    }
  });
  f.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const { profile, weightKg } = readProfileForm();
    const age = ageFrom(profile.birthYear);
    if (!weightKg || weightKg < 25 || weightKg > 400) return toast('Enter a valid weight.');
    if (!profile.heightCm || profile.heightCm < 100 || profile.heightCm > 250) return toast('Enter a valid height.');
    if (age < 13 || age > 110) return toast('Enter a valid birth year.');
    state.profile = profile;
    const today = localDate();
    const latest = currentWeightKg();
    if (latest === null || Math.abs(latest - weightKg) > 0.04) {
      state.weights = state.weights.filter((w) => w.date !== today);
      state.weights.push({ date: today, kg: Math.round(weightKg * 100) / 100 });
    }
    save();
    toast(onboarding ? 'You’re all set!' : 'Profile saved');
    go('today');
  });
  previewTargets();
}
function meView() {
  return profileForm(false);
}

// ---------- events ----------
document.addEventListener('click', async (ev) => {
  const el = ev.target.closest('button');
  if (!el) return;
  const d = el.dataset;

  if (d.tab) {
    if (d.tab === 'add') startDraft();
    return go(d.tab);
  }
  if (d.go) return go(d.go);
  if (d.day) {
    viewDate = shiftDate(viewDate, Number(d.day));
    if (viewDate > localDate()) viewDate = localDate();
    return render();
  }
  if (d.addMeal) {
    startDraft(d.addMeal);
    return go('add');
  }
  if (d.open) return openEntry(d.open);
  if (d.range) {
    progressRange = Number(d.range);
    return render();
  }
  if (d.delWeight) {
    state.weights = state.weights.filter((w) => w.date !== d.delWeight);
    save();
    return render();
  }
  if (d.meal && draft) {
    draft.meal = d.meal;
    el.parentElement.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b === el));
    return;
  }
  if (d.relog) {
    const e = state.entries.find((x) => x.id === d.relog);
    draft.result = { mealName: e.name, items: withBase(e.items), confidence: null, notes: '' };
    draft.thumb = e.photo;
    draft.source = e.source;
    draft.stage = 'review';
    return render();
  }
  if (d.factor !== undefined && draft?.result) {
    const item = draft.result.items[Number(d.for)];
    const scaled = scaleItem(item.base, Number(d.factor));
    Object.assign(item, scaled, { base: item.base, factor: Number(d.factor) });
    const box = el.closest('.item');
    box.outerHTML = itemEditor(item, Number(d.for));
    return updateTotals();
  }
  if (d.remove !== undefined && draft?.result) {
    draft.result.items.splice(Number(d.remove), 1);
    return render();
  }

  switch (d.act) {
    case 'camera': return $('#camera-input').click();
    case 'gallery': return $('#gallery-input').click();
    case 'manual':
      draft.result = { mealName: '', items: withBase([{ name: '', portion: '', grams: 0, calories: 0, protein: 0, carbs: 0, fat: 0, fiber: 0 }]), confidence: null, notes: '' };
      draft.source = 'manual';
      draft.stage = 'review';
      return render();
    case 'describe':
      draft.text = $('#describe').value.trim();
      if (!draft.text) return toast('Describe what you ate first.');
      draft.image = null;
      draft.thumb = null;
      return runAnalysis();
    case 'reanalyze':
      draft.text = $('#reanalyze-note').value.trim();
      return runAnalysis();
    case 'quick': {
      const kcal = Number($('#quick-kcal').value);
      if (!kcal || kcal < 0) return toast('Enter calories.');
      draft.result = { mealName: 'Quick add', items: withBase([{ name: 'Quick add', portion: '', grams: 0, calories: kcal, protein: 0, carbs: 0, fat: 0, fiber: 0 }]), confidence: null, notes: '' };
      draft.source = 'quick';
      return saveDraft();
    }
    case 'add-item':
      draft.result.items.push(...withBase([{ name: '', portion: '', grams: 0, calories: 0, protein: 0, carbs: 0, fat: 0, fiber: 0 }]));
      return render();
    case 'cancel':
      draft = null;
      return go('today');
    case 'save': return saveDraft();
    case 'delete':
      if (!confirm('Delete this entry?')) return;
      state.entries = state.entries.filter((x) => x.id !== draft.editingId);
      save();
      draft = null;
      toast('Deleted');
      return go('today');
    case 'save-weight': return saveWeight();
    case 'dismiss-install':
      state.settings.installDismissed = true;
      save();
      return render();
    case 'save-code':
      state.settings.accessCode = $('#access-code').value.trim();
      save();
      return toast('Saved');
    case 'export': {
      const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `fitlens-backup-${localDate()}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      return;
    }
    case 'import': return $('#import-input').click();
    case 'reset':
      if (!confirm('Delete all your FitLens data on this device? This cannot be undone.')) return;
      localStorage.removeItem(KEY);
      state = blank();
      draft = null;
      tab = 'today';
      return render();
    default:
  }
});

for (const id of ['camera-input', 'gallery-input']) {
  $(`#${id}`).addEventListener('change', (ev) => {
    const file = ev.target.files?.[0];
    ev.target.value = '';
    handlePhoto(file);
  });
}
$('#import-input').addEventListener('change', async (ev) => {
  const file = ev.target.files?.[0];
  ev.target.value = '';
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    if (!data || !Array.isArray(data.entries) || !Array.isArray(data.weights)) throw new Error('bad');
    if (!confirm('Replace the data on this device with this backup?')) return;
    state = { ...blank(), ...data, settings: { ...blank().settings, ...(data.settings || {}) } };
    save();
    toast('Backup imported');
    go('today');
  } catch {
    toast('That file isn’t a FitLens backup.');
  }
});

// ---------- start ----------
fetch('/api/health').then((r) => r.json()).then((h) => {
  server = { ai: Boolean(h.ai), accessCodeRequired: Boolean(h.accessCodeRequired) };
  if (tab === 'add' || tab === 'me') render();
}).catch(() => {});

// Ask the browser not to evict our storage under pressure (Chrome/Android/Firefox honor this).
navigator.storage?.persist?.().catch(() => {});
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
render();
