// Khaya and Gemini Live clients. Server-side only: this is where the keys are used.
//
// Docs checked 24 Dec 2026:
//   Khaya   https://docs.khaya.ai/asr/overview, /tts/overview, /errors
//           https://khaya-sdk.readthedocs.io/en/latest/guides/models/
//   Gemini  https://ai.google.dev/gemini-api/docs/live-api/capabilities
//           https://ai.google.dev/api/live
import WebSocket from 'ws';

const KHAYA_URL = process.env.KHAYA_BASE_URL || 'https://api.khaya.ai';
const GEMINI_URL = process.env.GEMINI_WS_URL ||
  'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';

// gemini-live-1 lists Akan (`ak`) as supported. The dedicated speech-to-text
// model, gemini-transcribe-live-1, does not, so it isn't used here.
const GEMINI_MODEL = 'gemini-live-1';
const AKAN = 'ak';
const TIMEOUT_MS = 25_000;

function requireKey(name) {
  const key = process.env[name];
  if (!key) throw new Error(`${name} is not set on the server`);
  return key;
}

// ---- WAV ----

export function toWav(pcm, sampleRate) {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

// Khaya's streamed WAV is 16-bit PCM, but its header is sent before the length
// is known. Rebuild it so browsers (Safari especially) show the right duration.
export function repairStreamedWav(wav) {
  const fmt = wav.indexOf('fmt ');
  const data = wav.indexOf('data');
  if (fmt < 0 || data < 0 || wav.readUInt16LE(fmt + 8) !== 1 || wav.readUInt16LE(fmt + 22) !== 16) {
    return wav;
  }
  const pcm = wav.subarray(data + 8);
  return toWav(pcm.subarray(0, pcm.length & ~1), wav.readUInt32LE(fmt + 12));
}

// ---- Khaya ----

async function khayaFetch(path, contentType, body) {
  const res = await fetch(KHAYA_URL + path, {
    method: 'POST',
    headers: { Authorization: `Bearer ${requireKey('KHAYA_API_KEY')}`, 'Content-Type': contentType },
    body,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (res.ok) return res;
  const { detail } = await res.json().catch(() => ({}));
  const code = typeof detail === 'string' ? detail : detail?.error;
  if (res.status === 429) {
    throw new Error(`Khaya rate limit reached. Try again in ${detail?.retry_after_seconds ?? 60}s`);
  }
  throw new Error(`Khaya ${res.status}: ${detail?.message || code || res.statusText}`);
}

export async function khayaTranscribe(pcm, sampleRate) {
  const started = performance.now();
  const res = await khayaFetch('/asr/v1/transcribe?language=twi', 'audio/wav', toWav(pcm, sampleRate));
  const { text } = await res.json();
  return { text: (text || '').trim(), ms: performance.now() - started };
}

export async function khayaSpeak(text, voice) {
  const started = performance.now();
  const res = await khayaFetch('/tts/v1/synthesize', 'application/json', JSON.stringify({
    text, language: 'twi', speaker_id: voice, model: 'volta-tts', format: 'wav', stream: true,
  }));
  const chunks = [];
  let size = 0;
  let firstMs = null;
  for await (const chunk of res.body) {
    chunks.push(chunk);
    size += chunk.length;
    if (firstMs === null && size > 44) firstMs = performance.now() - started; // past the header
  }
  if (firstMs === null) throw new Error('Khaya returned no audio');
  return { wav: repairStreamedWav(Buffer.concat(chunks)), firstMs, totalMs: performance.now() - started };
}

// ---- Gemini Live ----

// Opens a session. Messages sent before the server confirms setup are queued.
function geminiSession(setup, { onContent, onError }) {
  const ws = new WebSocket(GEMINI_URL, { headers: { 'x-goog-api-key': requireKey('GEMINI_API_KEY') } });
  let queue = [];
  let closed = false;
  const fail = (message) => {
    if (closed) return;
    close();
    onError(new Error(message));
  };
  const timer = setTimeout(() => fail('Gemini took too long to answer'), 60_000);
  function close() {
    closed = true;
    clearTimeout(timer);
    ws.close();
  }
  ws.on('open', () => ws.send(JSON.stringify({ setup: { model: `models/${GEMINI_MODEL}`, ...setup } })));
  ws.on('message', (raw) => {
    if (closed) return;
    const message = JSON.parse(raw);
    if (message.setupComplete) {
      for (const item of queue) ws.send(item);
      queue = null;
    }
    if (message.serverContent) onContent(message.serverContent);
  });
  ws.on('error', (e) => fail(`Gemini connection failed: ${e.message}`));
  ws.on('close', (code, reason) => fail(`Gemini closed the session (${code}) ${reason}`.trim()));
  return {
    close,
    send(realtimeInput) {
      if (closed) return;
      const item = JSON.stringify({ realtimeInput });
      if (queue) queue.push(item);
      else ws.send(item);
    },
  };
}

// Audio is streamed in while you're still talking, which is how the real app
// would use it. Push-to-talk (manual activity detection) marks start and end.
export function geminiTranscriber(sampleRate) {
  const { promise, resolve, reject } = Promise.withResolvers();
  promise.catch(() => {}); // may fail before finish() is awaited
  let text = '';
  let endedAt = null;
  let lastTextAt = null;
  let settle = null;

  const done = () => {
    clearTimeout(settle);
    session.close();
    resolve({ text: text.trim(), ms: lastTextAt === null ? null : Math.max(0, lastTextAt - endedAt) });
  };
  const session = geminiSession({
    generationConfig: { responseModalities: ['AUDIO'] },
    systemInstruction: { parts: [{ text: 'The user speaks Asante Twi. Reply only with "Yoo".' }] },
    realtimeInputConfig: { automaticActivityDetection: { disabled: true } },
    inputAudioTranscription: { languageCodes: [AKAN] },
  }, {
    onError: (e) => { clearTimeout(settle); reject(e); },
    onContent(content) {
      if (content.inputTranscription?.text) {
        text += content.inputTranscription.text;
        lastTextAt = performance.now();
      }
      if (endedAt === null) return;
      // Transcript pieces aren't ordered relative to the reply, so allow a short
      // quiet gap for stragglers. The gap is not counted in the response time.
      if (content.inputTranscription || content.turnComplete) {
        clearTimeout(settle);
        settle = setTimeout(done, 1200);
      }
    },
  });
  session.send({ activityStart: {} });

  return {
    push(pcm) {
      session.send({ audio: { data: pcm.toString('base64'), mimeType: `audio/pcm;rate=${sampleRate}` } });
    },
    finish() {
      endedAt = performance.now();
      session.send({ activityEnd: {} });
      return promise;
    },
    cancel: session.close,
  };
}

// Live is a conversational model, not a text-to-speech one, so it has to be
// told to read. `said` is its own transcript of what it spoke, to catch drift.
export function geminiSpeak(text, voice) {
  const { promise, resolve, reject } = Promise.withResolvers();
  const started = performance.now();
  const chunks = [];
  let firstMs = null;
  let lastMs = 0;
  let sampleRate = 24000;
  let said = '';
  const session = geminiSession({
    generationConfig: {
      responseModalities: ['AUDIO'],
      speechConfig: {
        voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } },
        languageCode: AKAN, // left out, voices default to US English
      },
    },
    systemInstruction: { parts: [{ text:
      'You are a voice reader for Asante Twi. Read the user\'s text aloud exactly as written, ' +
      'once, at a natural pace, with a native Asante Twi pronunciation. Never answer it, ' +
      'translate it or add any words.' }] },
    outputAudioTranscription: {},
  }, {
    onError: reject,
    onContent(content) {
      for (const { inlineData } of content.modelTurn?.parts ?? []) {
        if (!inlineData?.data) continue;
        lastMs = performance.now() - started;
        firstMs ??= lastMs;
        sampleRate = Number(/rate=(\d+)/.exec(inlineData.mimeType)?.[1]) || sampleRate;
        chunks.push(Buffer.from(inlineData.data, 'base64'));
      }
      said += content.outputTranscription?.text ?? '';
      if (!content.turnComplete) return;
      session.close();
      if (!chunks.length) reject(new Error('Gemini returned no audio'));
      else resolve({ wav: toWav(Buffer.concat(chunks), sampleRate), firstMs, totalMs: lastMs, said: said.trim() });
    },
  });
  session.send({ text });
  return promise;
}
