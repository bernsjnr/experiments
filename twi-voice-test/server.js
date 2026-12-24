import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { createHash, timingSafeEqual } from 'node:crypto';
import { WebSocketServer } from 'ws';
import { khayaTranscribe, khayaSpeak, geminiTranscriber, geminiSpeak } from './speech.js';

const PORT = process.env.PORT || 3000;
const PASSCODE = process.env.APP_PASSCODE || '';
const MAX_SECONDS = 35; // the page stops at 30
const MAX_CHARS = 300;

const FILES = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/style.css': ['style.css', 'text/css'],
  '/app.js': ['app.js', 'text/javascript'],
  '/recorder-worklet.js': ['recorder-worklet.js', 'text/javascript'],
};
const VOICES = {
  khaya: { speak: khayaSpeak, names: ['female', 'female_high', 'male_low', 'male_high'] },
  gemini: { speak: geminiSpeak, names: ['Kore', 'Zephyr', 'Puck', 'Charon'] },
};

// ---- Access: anyone who can reach this server can spend your credits ----

const hash = (s) => createHash('sha256').update(s).digest();
const codeMatches = (code) => timingSafeEqual(hash(code), hash(PASSCODE));
const isLocal = (req) => /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(req.headers.host || '');

function denied(req) {
  if (PASSCODE) {
    const cookie = /(?:^|;\s*)code=([^;]*)/.exec(req.headers.cookie || '')?.[1] ?? '';
    return codeMatches(cookie) ? null : 'Open this page with ?code=YOUR_PASSCODE on the end of the address.';
  }
  return isLocal(req) ? null : 'Set APP_PASSCODE in .env before opening this from another device.';
}

function sameOrigin(req) {
  try { return new URL(req.headers.origin).host === req.headers.host; } catch { return false; }
}

// ---- HTTP ----

function json(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
}

async function readJson(req) {
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 10_000) throw new Error('Request too large');
  }
  return JSON.parse(body);
}

async function speak(req, res) {
  let service, text, voice;
  try { ({ service, text, voice } = await readJson(req)); } catch { return json(res, 400, { error: 'Bad request' }); }
  text = typeof text === 'string' ? text.normalize('NFC').trim() : '';
  const target = Object.hasOwn(VOICES, service) && VOICES[service];
  if (!target || !target.names.includes(voice) || !text || text.length > MAX_CHARS) {
    return json(res, 400, { error: `Enter a sentence of up to ${MAX_CHARS} characters` });
  }
  try {
    const { wav, ...rest } = await target.speak(text, voice);
    json(res, 200, { ...rest, audio: wav.toString('base64') });
  } catch (e) {
    json(res, 502, { error: e.message });
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const code = url.searchParams.get('code');
  if (PASSCODE && url.pathname === '/' && code !== null && codeMatches(code)) {
    const secure = isLocal(req) ? '' : '; Secure';
    return res.writeHead(302, {
      Location: '/',
      'Set-Cookie': `code=${encodeURIComponent(code)}; HttpOnly; SameSite=Strict; Max-Age=2592000; Path=/${secure}`,
    }).end();
  }
  const reason = denied(req);
  if (reason) return res.writeHead(403, { 'Content-Type': 'text/plain' }).end(reason);

  if (req.method === 'POST' && url.pathname === '/api/speak') {
    return sameOrigin(req) ? speak(req, res) : json(res, 403, { error: 'Wrong origin' });
  }
  const file = req.method === 'GET' && Object.hasOwn(FILES, url.pathname) && FILES[url.pathname];
  if (!file) return res.writeHead(404).end('Not found');
  const body = await readFile(new URL(`public/${file[0]}`, import.meta.url));
  res.writeHead(200, { 'Content-Type': file[1], 'Cache-Control': 'no-cache' }).end(body);
});

// ---- Recording: browser sends {start}, PCM chunks, {stop}; gets one result per service ----

const wss = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024 });

server.on('upgrade', (req, socket, head) => {
  if (req.url !== '/record' || denied(req) || !sameOrigin(req)) return socket.destroy();
  wss.handleUpgrade(req, socket, head, onRecord);
});

function onRecord(ws) {
  const chunks = [];
  let bytes = 0;
  let sampleRate = 0;
  let gemini = null;
  let geminiError = null;
  let stopped = false;

  const reply = (service, promise) => promise
    .then((r) => ({ service, ...r }), (e) => ({ service, error: e.message }))
    .then((r) => ws.readyState === ws.OPEN && ws.send(JSON.stringify(r)));

  ws.on('error', () => {});
  ws.on('close', () => gemini?.cancel());
  ws.on('message', async (data, isBinary) => {
    if (stopped) return;
    if (isBinary) {
      bytes += data.length;
      if (!sampleRate || bytes > sampleRate * 2 * MAX_SECONDS) return ws.close(1009, 'Recording too long');
      chunks.push(data);
      gemini?.push(data);
      return;
    }
    let message;
    try { message = JSON.parse(data); } catch { return ws.close(1003); }
    if (message.type === 'start' && !sampleRate) {
      if (!(message.sampleRate >= 8000 && message.sampleRate <= 96000)) return ws.close(1003);
      sampleRate = message.sampleRate;
      try { gemini = geminiTranscriber(sampleRate); } catch (e) { geminiError = e; }
    }
    if (message.type === 'stop' && sampleRate) {
      stopped = true;
      await Promise.all([
        reply('gemini', geminiError ? Promise.reject(geminiError) : gemini.finish()),
        reply('khaya', khayaTranscribe(Buffer.concat(chunks), sampleRate)),
      ]);
      ws.close();
    }
  });
}

server.listen(PORT, process.env.HOST || '127.0.0.1', () => {
  console.log(`Twi voice test: http://localhost:${server.address().port}`);
  for (const key of ['KHAYA_API_KEY', 'GEMINI_API_KEY']) {
    if (!process.env[key]) console.log(`  ${key} is missing, so that service will show an error`);
  }
});
