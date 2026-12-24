// Stand-ins for both services, following their documented wire formats. Used by test.js.
import http from 'node:http';
import { once } from 'node:events';
import { WebSocketServer } from 'ws';
import { toWav } from './speech.js';

export async function mockKhaya() {
  const calls = [];
  const server = http.createServer(async (req, res) => {
    const parts = [];
    for await (const part of req) parts.push(part);
    calls.push({ url: req.url, headers: req.headers, body: Buffer.concat(parts) });
    if (req.url.startsWith('/asr/')) return res.end(JSON.stringify({ text: 'Me ho yɛ.', model: 'birim-asr@1' }));
    const wav = toWav(Buffer.alloc(4800), 24000);
    wav.writeUInt32LE(0xffffffff, 40); // streamed: length unknown
    res.writeHead(200, { 'Content-Type': 'audio/wav' }).end(wav);
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { calls, url: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
}

export async function mockGemini() {
  const sessions = [];
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await once(wss, 'listening');
  wss.on('connection', (ws, req) => {
    const session = { key: req.headers['x-goog-api-key'], inputs: [] };
    sessions.push(session);
    const send = (serverContent) => ws.send(JSON.stringify({ serverContent }));
    ws.on('message', (raw) => {
      const message = JSON.parse(raw);
      if (message.setup) {
        session.setup = message.setup;
        setTimeout(() => ws.send('{"setupComplete":{}}'), 50);
        return;
      }
      session.inputs.push(message.realtimeInput);
      if (message.realtimeInput.activityEnd) {
        send({ inputTranscription: { text: 'Me ho ' } });
        setTimeout(() => send({ inputTranscription: { text: 'yɛ.' } }), 100);
        setTimeout(() => send({ turnComplete: true }), 150);
      }
      if (message.realtimeInput.text) {
        const data = Buffer.alloc(4800).toString('base64');
        send({ modelTurn: { parts: [{ inlineData: { data, mimeType: 'audio/pcm;rate=24000' } }] } });
        send({ outputTranscription: { text: message.realtimeInput.text } });
        send({ turnComplete: true });
      }
    });
  });
  return { sessions, url: `ws://127.0.0.1:${wss.address().port}`, close: () => { wss.close(); wss.clients.forEach((c) => c.terminate()); } };
}
