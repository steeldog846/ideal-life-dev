import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { requestHandler, resetRateLimits } from '../src/server.js';
import { setClaudeClient, parseDataUrl, normalizeAnalysis } from '../src/analyze.js';

const PIXEL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

function fakeClient(reply, capture = {}) {
  return {
    beta: {
      messages: {
        async create(params) {
          capture.params = params;
          if (reply instanceof Error) throw reply;
          return reply;
        },
      },
    },
  };
}
const ok = (obj) => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(obj) }] });

async function call(method, path, body, headers = {}) {
  const server = http.createServer(requestHandler);
  await new Promise((r) => server.listen(0, r));
  const { port } = server.address();
  try {
    const res = await fetch(`http://localhost:${port}${path}`, {
      method,
      headers: { 'content-type': 'application/json', ...headers },
      body: body ? JSON.stringify(body) : undefined,
    });
    const type = res.headers.get('content-type') || '';
    return { status: res.status, body: type.includes('json') ? await res.json() : await res.text(), type };
  } finally {
    server.close();
  }
}

beforeEach(() => {
  resetRateLimits();
  delete process.env.FITLENS_ACCESS_CODE;
  setClaudeClient(null);
});

test('serves the app shell', async () => {
  const r = await call('GET', '/');
  assert.equal(r.status, 200);
  assert.match(r.body, /FitLens/);
  const js = await call('GET', '/nutrition.js');
  assert.match(js.type, /javascript/);
  const traversal = await call('GET', '/..%2Fsrc%2Fanalyze.js');
  assert.notEqual(traversal.status, 200);
});

test('health reports whether AI is configured', async () => {
  const before = process.env.ANTHROPIC_API_KEY;
  delete process.env.ANTHROPIC_API_KEY;
  let r = await call('GET', '/api/health');
  assert.equal(r.body.ai, false);
  setClaudeClient(fakeClient(ok({})));
  r = await call('GET', '/api/health');
  assert.equal(r.body.ai, true);
  if (before) process.env.ANTHROPIC_API_KEY = before;
});

test('analyze sends the photo to Claude and returns normalized items', async () => {
  const capture = {};
  setClaudeClient(fakeClient(ok({
    is_food: true,
    meal_name: 'Avocado toast',
    items: [
      { name: 'Sourdough toast', portion: '1 slice', grams: 50, calories: 130, protein: 5, carbs: 25, fat: 1, fiber: 1.2 },
      { name: 'Avocado', portion: '1/2 medium', grams: 70, calories: 112.4, protein: 1.4, carbs: 6, fat: 10.3, fiber: 4.7 },
    ],
    confidence: 'high',
    notes: 'Assumed no butter.',
  }), capture));
  const r = await call('POST', '/api/analyze', { image: PIXEL, text: 'no butter' });
  assert.equal(r.status, 200);
  assert.equal(r.body.isFood, true);
  assert.equal(r.body.mealName, 'Avocado toast');
  assert.equal(r.body.items[1].calories, 112);
  const content = capture.params.messages[0].content;
  assert.equal(content[0].type, 'image');
  assert.equal(content[0].source.media_type, 'image/png');
  assert.match(content[1].text, /no butter/);
  assert.equal(capture.params.output_config.format.type, 'json_schema');
});

test('analyze works from a text description', async () => {
  const capture = {};
  setClaudeClient(fakeClient(ok({ is_food: true, meal_name: 'Eggs', items: [{ name: 'Egg', portion: '2 large', grams: 100, calories: 143, protein: 12.6, carbs: 0.7, fat: 9.5, fiber: 0 }], confidence: 'medium', notes: '' }), capture));
  const r = await call('POST', '/api/analyze', { text: '2 boiled eggs' });
  assert.equal(r.status, 200);
  assert.equal(capture.params.messages[0].content.length, 1);
});

test('analyze validates input and maps failures', async () => {
  setClaudeClient(fakeClient(ok({})));
  assert.equal((await call('POST', '/api/analyze', {})).status, 400);
  assert.equal((await call('POST', '/api/analyze', { image: 'data:text/plain;base64,aGk=' })).status, 400);
  assert.equal((await call('GET', '/api/analyze')).status, 405);

  setClaudeClient(fakeClient({ stop_reason: 'refusal', content: [] }));
  assert.equal((await call('POST', '/api/analyze', { text: 'x' })).status, 422);

  const e = new Error('rate'); e.status = 429;
  setClaudeClient(fakeClient(e));
  assert.equal((await call('POST', '/api/analyze', { text: 'x' })).status, 429);
});

test('analyze reports a missing API key', async () => {
  const before = process.env.ANTHROPIC_API_KEY;
  delete process.env.ANTHROPIC_API_KEY;
  const r = await call('POST', '/api/analyze', { text: 'apple' });
  assert.equal(r.status, 503);
  if (before) process.env.ANTHROPIC_API_KEY = before;
});

test('optional access code and rate limit', async () => {
  setClaudeClient(fakeClient(ok({ is_food: false, meal_name: '', items: [], confidence: 'low', notes: '' })));
  process.env.FITLENS_ACCESS_CODE = 'secret';
  const denied = await call('POST', '/api/analyze', { text: 'x' });
  assert.equal(denied.status, 401);
  assert.equal(denied.body.needsCode, true);
  const allowed = await call('POST', '/api/analyze', { text: 'x' }, { 'x-access-code': 'secret' });
  assert.equal(allowed.status, 200);
  assert.equal(allowed.body.isFood, false);

  delete process.env.FITLENS_ACCESS_CODE;
  process.env.FITLENS_HOURLY_LIMIT = '2';
  resetRateLimits();
  await call('POST', '/api/analyze', { text: 'x' });
  await call('POST', '/api/analyze', { text: 'x' });
  assert.equal((await call('POST', '/api/analyze', { text: 'x' })).status, 429);
  delete process.env.FITLENS_HOURLY_LIMIT;
});

test('parseDataUrl and normalizeAnalysis guard bad data', () => {
  assert.equal(parseDataUrl(PIXEL).mediaType, 'image/png');
  assert.throws(() => parseDataUrl('nope'));
  const n = normalizeAnalysis({ is_food: true, items: [{ name: 'X', calories: -5, protein: 'abc' }], confidence: 'weird' });
  assert.equal(n.items[0].calories, 0);
  assert.equal(n.items[0].protein, 0);
  assert.equal(n.confidence, 'medium');
  assert.equal(normalizeAnalysis({ is_food: true, items: [] }).isFood, false);
});
