// FitLens server: serves the app and the AI food analysis endpoint.
// Runs locally with `npm start`, and on Vercel through api/index.js.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { analyzeFood, AnalyzeError, claudeConfigured } from './analyze.js';

const PUBLIC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const MAX_BODY = 4 * 1024 * 1024; // Vercel's request limit is 4.5 MB; photos are resized in the browser first.

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

// Simple per-IP limit so one visitor can't run up the Claude bill.
const RATE_WINDOW_MS = 60 * 60 * 1000;
const rateHits = new Map();
export function rateLimited(ip, limit = Number(process.env.FITLENS_HOURLY_LIMIT) || 60, now = Date.now()) {
  const hits = (rateHits.get(ip) || []).filter((t) => now - t < RATE_WINDOW_MS);
  if (hits.length >= limit) {
    rateHits.set(ip, hits);
    return true;
  }
  hits.push(now);
  rateHits.set(ip, hits);
  return false;
}
export function resetRateLimits() {
  rateHits.clear();
}

function sendJson(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    if (req.body !== undefined) {
      // Vercel may have parsed it already.
      resolve(typeof req.body === 'string' ? req.body : JSON.stringify(req.body));
      return;
    }
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new AnalyzeError('That photo is too large.', 413));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function clientIp(req) {
  return String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket?.remoteAddress || 'unknown';
}

async function serveStatic(res, pathname) {
  const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) return sendJson(res, 404, { error: 'Not found' });
  try {
    const data = await readFile(file);
    res.writeHead(200, {
      'content-type': TYPES[path.extname(file)] || 'application/octet-stream',
      'cache-control': rel === 'sw.js' || rel === 'index.html' ? 'no-cache' : 'public, max-age=300',
    });
    res.end(data);
  } catch {
    // Single-page app: unknown paths get the app.
    if (!path.extname(rel)) return serveStatic(res, '/');
    sendJson(res, 404, { error: 'Not found' });
  }
}

export async function requestHandler(req, res) {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (url.pathname === '/api/health') {
      return sendJson(res, 200, { ok: true, ai: claudeConfigured(), accessCodeRequired: Boolean(process.env.FITLENS_ACCESS_CODE) });
    }

    if (url.pathname === '/api/analyze') {
      if (req.method !== 'POST') return sendJson(res, 405, { error: 'Use POST.' });
      const code = process.env.FITLENS_ACCESS_CODE;
      if (code && req.headers['x-access-code'] !== code) {
        return sendJson(res, 401, { error: 'Enter the access code in Settings to use AI analysis.', needsCode: true });
      }
      if (rateLimited(clientIp(req))) return sendJson(res, 429, { error: 'Too many analyses this hour. Try again later.' });

      let body;
      try {
        body = JSON.parse((await readBody(req)) || '{}');
      } catch (err) {
        if (err instanceof AnalyzeError) throw err;
        return sendJson(res, 400, { error: 'Bad request.' });
      }
      const result = await analyzeFood({ image: body.image, text: body.text });
      return sendJson(res, 200, result);
    }

    if (url.pathname.startsWith('/api/')) return sendJson(res, 404, { error: 'Not found' });
    if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { error: 'Method not allowed' });
    return serveStatic(res, decodeURIComponent(url.pathname));
  } catch (err) {
    if (err instanceof AnalyzeError) return sendJson(res, err.status, { error: err.message });
    console.error('[fitlens] unexpected error', err);
    return sendJson(res, 500, { error: 'Something went wrong.' });
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const port = Number(process.env.PORT) || 3000;
  http.createServer(requestHandler).listen(port, () => {
    console.log(`FitLens running at http://localhost:${port}`);
    if (!claudeConfigured()) console.log('Note: ANTHROPIC_API_KEY is not set, so photo analysis is off (manual logging still works).');
  });
}
