import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import { once } from 'node:events';
import WebSocket from 'ws';
import { mockKhaya, mockGemini } from './mocks.js';

let khaya, gemini;
const running = [];

async function startServer(env = {}) {
  const child = spawn(process.execPath, ['server.js'], {
    cwd: import.meta.dirname,
    env: { PATH: process.env.PATH, PORT: '0', KHAYA_API_KEY: 'khaya-secret', GEMINI_API_KEY: 'gemini-secret',
      KHAYA_BASE_URL: khaya.url, GEMINI_WS_URL: gemini.url, ...env },
  });
  running.push(child);
  const [line] = await once(child.stdout, 'data');
  return `http://localhost:${/localhost:(\d+)/.exec(line)[1]}`;
}

// fetch won't let us set Host, so go one level down
const status = (base, path, headers) => new Promise((resolve, reject) => {
  http.get(base + path, { headers }, (res) => { res.resume(); resolve(res); }).on('error', reject);
});
const speak = (base, body, origin = base) => fetch(`${base}/api/speak`, {
  method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin }, body: JSON.stringify(body),
});

async function record(base) {
  const ws = new WebSocket(`${base.replace('http', 'ws')}/record`, { headers: { Origin: base } });
  const results = {};
  ws.on('message', (raw) => { const r = JSON.parse(raw); results[r.service] = r; });
  await once(ws, 'open');
  ws.send(JSON.stringify({ type: 'start', sampleRate: 16000 }));
  for (let i = 0; i < 5; i++) ws.send(Buffer.alloc(3200, i));
  ws.send(JSON.stringify({ type: 'stop' }));
  await once(ws, 'close');
  return results;
}

before(async () => { khaya = await mockKhaya(); gemini = await mockGemini(); });
after(() => { running.forEach((child) => child.kill()); khaya.close(); gemini.close(); });

test('a recording comes back from both services with a time', async () => {
  const results = await record(await startServer());
  assert.equal(results.khaya.text, 'Me ho yɛ.');
  assert.equal(results.gemini.text, 'Me ho yɛ.');
  assert.ok(results.khaya.ms > 0);
  assert.ok(results.gemini.ms >= 90 && results.gemini.ms < 900, 'settle time must not count');

  const asr = khaya.calls.at(-1);
  assert.equal(asr.url, '/asr/v1/transcribe?language=twi');
  assert.equal(asr.headers.authorization, 'Bearer khaya-secret');
  assert.equal(asr.body.length, 44 + 16000);

  const { key, setup, inputs } = gemini.sessions.at(-1);
  assert.equal(key, 'gemini-secret');
  assert.deepEqual(setup.inputAudioTranscription, { languageCodes: ['ak'] });
  assert.ok(inputs[0].activityStart && inputs.at(-1).activityEnd);
  const sent = Buffer.concat(inputs.filter((i) => i.audio).map((i) => Buffer.from(i.audio.data, 'base64')));
  assert.deepEqual(sent, asr.body.subarray(44), 'both services get identical audio');
});

test('both voices return playable audio', async () => {
  const base = await startServer();
  for (const [service, voice] of [['khaya', 'female'], ['gemini', 'Kore']]) {
    const result = await (await speak(base, { service, voice, text: 'Wo ho te sɛn?' })).json();
    const wav = Buffer.from(result.audio, 'base64');
    assert.equal(wav.readUInt32LE(40), 4800, `${service} header has the real length`);
    assert.equal(wav.readUInt32LE(24), 24000);
  }
  assert.equal(JSON.parse(khaya.calls.at(-1).body).text, 'Wo ho te sɛn?');
  assert.equal(gemini.sessions.at(-1).setup.generationConfig.speechConfig.languageCode, 'ak');
});

test('one missing key does not stop the other service', async () => {
  const results = await record(await startServer({ GEMINI_API_KEY: '' }));
  assert.match(results.gemini.error, /GEMINI_API_KEY/);
  assert.equal(results.khaya.text, 'Me ho yɛ.');
});

test('other sites and unknown voices are refused', async () => {
  const base = await startServer();
  assert.equal((await speak(base, { service: 'khaya', voice: 'female', text: 'x' }, 'https://evil.example')).status, 403);
  assert.equal((await speak(base, { service: 'constructor', voice: 'female', text: 'x' })).status, 400);
  assert.equal((await status(base, '/speech.js')).statusCode, 404);
});

test('outside access needs the passcode', async () => {
  const open = await startServer();
  assert.equal((await status(open, '/', { Host: 'abc.trycloudflare.com' })).statusCode, 403);

  const base = await startServer({ APP_PASSCODE: 'akwaaba' });
  const Host = 'abc.trycloudflare.com';
  assert.equal((await status(base, '/', { Host })).statusCode, 403);
  assert.equal((await status(base, '/?code=wrong', { Host })).statusCode, 403);
  const login = await status(base, '/?code=akwaaba', { Host });
  assert.equal(login.statusCode, 302);
  const Cookie = login.headers['set-cookie'][0].split(';')[0];
  assert.equal((await status(base, '/', { Host, Cookie })).statusCode, 200);
});
