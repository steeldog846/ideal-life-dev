// FitLens talks to Claude here: it reads a food photo (or a written description)
// and returns each food with its estimated portion, calories and macros.

const MODEL = () => process.env.FITLENS_MODEL || 'claude-opus-5-5';

// Keys pasted into hosting dashboards often pick up spaces, line breaks or quote marks.
const cleanKey = () => (process.env.ANTHROPIC_API_KEY || '').trim().replace(/^["']+|["']+$/g, '').trim();

let clientPromise = null;
let injected = null;

// Tests can supply their own client.
export function setClaudeClient(client) {
  injected = client;
  clientPromise = null;
}

async function getClient() {
  if (injected) return injected;
  const apiKey = cleanKey();
  if (!apiKey) return null;
  if (!clientPromise) {
    clientPromise = import('@anthropic-ai/sdk').then(
      ({ default: Anthropic }) => new Anthropic({ apiKey, timeout: 60_000, maxRetries: 2 }),
    );
  }
  return clientPromise;
}

export function claudeConfigured() {
  return Boolean(injected || cleanKey());
}

export const ANALYSIS_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['is_food', 'meal_name', 'items', 'confidence', 'notes'],
  properties: {
    is_food: { type: 'boolean', description: 'False if the photo/description contains no food or drink.' },
    meal_name: { type: 'string', description: 'Short name for the whole meal, e.g. "Chicken burrito bowl".' },
    items: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'portion', 'grams', 'calories', 'protein', 'carbs', 'fat', 'fiber'],
        properties: {
          name: { type: 'string' },
          portion: { type: 'string', description: 'Human portion, e.g. "1 cup", "2 slices", "1 medium".' },
          grams: { type: 'number', description: 'Estimated edible weight in grams (ml for drinks).' },
          calories: { type: 'number', description: 'kcal' },
          protein: { type: 'number', description: 'grams' },
          carbs: { type: 'number', description: 'grams' },
          fat: { type: 'number', description: 'grams' },
          fiber: { type: 'number', description: 'grams' },
        },
      },
    },
    confidence: { type: 'string', enum: ['low', 'medium', 'high'] },
    notes: {
      type: 'string',
      description: 'One or two short sentences: assumptions made (hidden oil, sauce, portion size) or what would sharpen the estimate.',
    },
  },
};

const SYSTEM = `You are FitLens, a registered-dietitian-grade food analyst inside a calorie tracking app.
Identify every distinct food and drink, estimate the portion actually shown or described, and give calories and macros for that portion.

How to estimate:
- Judge portion size from visual cues: plate/bowl size (a dinner plate is ~26 cm), cutlery, hands, packaging, and food thickness.
- Use standard nutrition references (USDA FoodData Central style values) for the cooked/prepared state you see.
- Account for likely hidden calories: cooking oil, butter, dressings, sauces, sugar in drinks. Mention them in notes.
- If a packaged product or nutrition label is visible, prefer the label's values scaled to the amount shown.
- Split mixed dishes into their main components when that makes the estimate clearer (e.g. rice, chicken, sauce), otherwise keep one item.
- Calories must agree with macros (protein*4 + carbs*4 + fat*9, alcohol at 7 kcal/g) within about 10%.
- Be realistic, not optimistic: people tend to under-report.
- If the user adds a note (e.g. "half eaten", "no oil", "large size"), follow it.
- If there is no food or drink, set is_food to false and return an empty items list.
Keep names short and plain. Write in the same language the user writes in; default to English.`;

const MEDIA_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);

export class AnalyzeError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

// Turn "data:image/jpeg;base64,...." into { mediaType, data }.
export function parseDataUrl(dataUrl) {
  const m = /^data:([a-z/+.-]+);base64,([A-Za-z0-9+/=\s]+)$/i.exec(String(dataUrl || ''));
  if (!m) throw new AnalyzeError('The image could not be read. Try another photo.');
  const mediaType = m[1].toLowerCase();
  if (!MEDIA_TYPES.has(mediaType)) throw new AnalyzeError('Please use a JPEG, PNG, WebP or GIF photo.');
  const data = m[2].replace(/\s/g, '');
  // base64 length * 3/4 ≈ bytes; Claude accepts up to 5 MB per image.
  if (data.length * 0.75 > 5 * 1024 * 1024) throw new AnalyzeError('That photo is too large (max 5 MB).', 413);
  return { mediaType, data };
}

const num = (v, digits = 1) => {
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) return 0;
  const p = 10 ** digits;
  return Math.round(n * p) / p;
};

// Make Claude's answer safe to show and store.
export function normalizeAnalysis(raw) {
  const items = (Array.isArray(raw?.items) ? raw.items : []).slice(0, 30).map((i) => ({
    name: String(i?.name || 'Food').slice(0, 80),
    portion: String(i?.portion || '').slice(0, 60),
    grams: num(i?.grams, 0),
    calories: num(i?.calories, 0),
    protein: num(i?.protein),
    carbs: num(i?.carbs),
    fat: num(i?.fat),
    fiber: num(i?.fiber),
  }));
  return {
    isFood: Boolean(raw?.is_food) && items.length > 0,
    mealName: String(raw?.meal_name || items[0]?.name || 'Meal').slice(0, 80),
    items,
    confidence: ['low', 'medium', 'high'].includes(raw?.confidence) ? raw.confidence : 'medium',
    notes: String(raw?.notes || '').slice(0, 400),
  };
}

// Analyze a photo (data URL) and/or a written description.
export async function analyzeFood({ image, text } = {}) {
  const note = String(text || '').trim().slice(0, 1000);
  if (!image && !note) throw new AnalyzeError('Add a photo or describe what you ate.');

  const client = await getClient();
  if (!client) throw new AnalyzeError('AI food analysis is not set up on this server (ANTHROPIC_API_KEY is missing).', 503);

  const content = [];
  if (image) {
    const { mediaType, data } = parseDataUrl(image);
    content.push({ type: 'image', source: { type: 'base64', media_type: mediaType, data } });
  }
  content.push({
    type: 'text',
    text: image
      ? `Analyze the food in this photo.${note ? `\nUser's note: ${note}` : ''}`
      : `Analyze this meal description: ${note}`,
  });

  let response;
  try {
    response = await client.beta.messages.create({
      model: MODEL(),
      max_tokens: 8000,
      // If Claude declines on safety grounds, the API retries on a suitable fallback model in the same call.
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: { effort: 'medium', format: { type: 'json_schema', schema: ANALYSIS_SCHEMA } },
      system: SYSTEM,
      messages: [{ role: 'user', content }],
    });
  } catch (err) {
    const status = err?.status;
    console.warn('[fitlens] Claude call failed:', status || '', err?.message);
    if (status === 401) throw new AnalyzeError('The server\'s Claude API key was rejected.', 502);
    if (status === 429) throw new AnalyzeError('The AI is busy right now. Try again in a minute.', 429);
    if (status === 400) throw new AnalyzeError('The AI could not read that photo. Try a clearer one.', 422);
    throw new AnalyzeError('The AI could not be reached. Try again.', 502);
  }

  if (response.stop_reason === 'refusal') throw new AnalyzeError('The AI declined to analyze this. Try another photo or a description.', 422);
  if (response.stop_reason === 'max_tokens') throw new AnalyzeError('The AI answer was cut off. Try a photo with fewer items.', 502);
  const textBlock = response.content.find((b) => b.type === 'text');
  if (!textBlock) throw new AnalyzeError('The AI returned no answer. Try again.', 502);
  let parsed;
  try {
    parsed = JSON.parse(textBlock.text);
  } catch {
    throw new AnalyzeError('The AI answer could not be read. Try again.', 502);
  }
  return normalizeAnalysis(parsed);
}
