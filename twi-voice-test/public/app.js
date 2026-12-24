const $ = (selector, root = document) => root.querySelector(selector);
const el = (tag, className, text) => Object.assign(document.createElement(tag), { className, textContent: text ?? '' });
const seconds = (ms) => `${(ms / 1000).toFixed(2)}s`;
const NAMES = { khaya: 'Khaya', gemini: 'Gemini Live' };
const MAX_MS = 30_000;

// ---- Playback: one player, created up front so iOS lets it play ----

const player = new Audio();
let playing = null;
function stopPlaying() {
  player.pause();
  if (playing) playing.textContent = playing.dataset.label;
  playing = null;
}
player.onended = stopPlaying;
function playButton(label, url) {
  const button = el('button', '', label);
  button.type = 'button';
  button.dataset.label = label;
  button.onclick = () => {
    const wasPlaying = playing === button;
    stopPlaying();
    if (wasPlaying) return;
    player.src = url;
    playing = button;
    button.textContent = 'Stop';
    player.play().catch(() => { if (playing === button) stopPlaying(); });
  };
  return button;
}

// ---- Part 1: record, then compare transcripts ----

const recordButton = $('#record');
const setStatus = (text) => { $('#status').textContent = text; };
let recording = null;
let takeCount = 0;

async function openMic() {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error('The microphone needs localhost or an https address.');
  }
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 } });
  const build = async (options) => {
    const context = new AudioContext(options);
    try {
      const source = context.createMediaStreamSource(stream);
      await context.audioWorklet.addModule('/recorder-worklet.js');
      const node = new AudioWorkletNode(context, 'recorder');
      source.connect(node);
      node.connect(context.destination); // silent, keeps the graph running
      await context.resume();
      return { stream, context, node };
    } catch (e) {
      context.close();
      throw e;
    }
  };
  try {
    // 16 kHz is what both services want. Firefox can't open the mic at a
    // chosen rate, so fall back to its own; both services accept that too.
    return await build({ sampleRate: 16000 }).catch(() => build());
  } catch (e) {
    stream.getTracks().forEach((track) => track.stop());
    throw e;
  }
}

async function start() {
  stopPlaying();
  recordButton.disabled = true;
  setStatus('Opening microphone');
  let mic;
  try {
    mic = await openMic();
  } catch (e) {
    recordButton.disabled = false;
    setStatus(e.name === 'NotAllowedError' ? 'Microphone access is blocked. Allow it in your browser settings.' : e.message);
    return;
  }
  const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/record`);
  const outbox = [];
  const send = (data) => (ws.readyState === WebSocket.OPEN ? ws.send(data) : outbox.push(data));
  const current = { mic, ws, send, chunks: [], results: {}, show: null };
  recording = current;

  send(JSON.stringify({ type: 'start', sampleRate: mic.context.sampleRate }));
  ws.onopen = () => outbox.splice(0).forEach((data) => ws.send(data));
  ws.onmessage = (event) => {
    const result = JSON.parse(event.data);
    current.results[result.service] = result;
    current.show?.(result);
  };
  ws.onclose = () => {
    for (const service of Object.keys(NAMES)) {
      if (current.results[service]) continue;
      const lost = { service, error: 'Lost connection to the server' };
      current.results[service] = lost;
      current.show?.(lost);
    }
    if (recording === current) stop();
  };
  mic.node.port.onmessage = ({ data }) => {
    if (data === 'done') return current.flushed();
    current.chunks.push(data);
    send(data);
    // Only invite speech once audio is really arriving.
    if (current.chunks.length === 1 && recording === current) {
      recordButton.disabled = false;
      recordButton.setAttribute('aria-pressed', 'true');
      $('#record-label').textContent = 'Stop';
      setStatus('Listening');
    }
  };
  current.timer = setTimeout(stop, MAX_MS);
}

async function stop() {
  const current = recording;
  if (!current) return;
  recording = null;
  clearTimeout(current.timer);
  recordButton.disabled = false;
  recordButton.setAttribute('aria-pressed', 'false');
  $('#record-label').textContent = 'Record';
  setStatus('');

  await new Promise((resolve) => {
    current.flushed = resolve;
    current.mic.node.port.postMessage('flush');
    setTimeout(resolve, 300);
  });
  current.send(JSON.stringify({ type: 'stop' }));
  current.mic.stream.getTracks().forEach((track) => track.stop());
  current.mic.context.close();
  showTake(current);
}

function showTake(current) {
  const pcm = new Blob(current.chunks);
  const rate = current.mic.context.sampleRate;
  const take = el('article', 'take');
  const head = el('div', 'take-head');
  head.append(
    el('span', 'time', `Take ${++takeCount}, ${(pcm.size / 2 / rate).toFixed(1)}s of speech`),
    playButton('Play mine', URL.createObjectURL(new Blob([wavHeader(pcm.size, rate), pcm], { type: 'audio/wav' }))),
  );
  const pair = el('div', 'pair');
  const sides = {};
  for (const [service, name] of Object.entries(NAMES)) {
    const side = el('div', 'side');
    const body = el('div');
    body.setAttribute('aria-live', 'polite');
    body.append(el('p', 'note', 'Working'));
    side.append(el('h3', '', name), body);
    pair.append(side);
    sides[service] = body;
  }
  take.append(head, pair);
  $('#takes').prepend(take);

  current.show = ({ service, text, ms, error }) => {
    if (error) return sides[service].replaceChildren(el('p', 'error', error));
    if (!text) return sides[service].replaceChildren(el('p', 'note', 'Heard nothing'));
    const said = el('p', 'said', text);
    said.lang = 'ak';
    sides[service].replaceChildren(said, el('p', 'time', `${seconds(ms)} after you stopped`));
  };
  Object.values(current.results).forEach(current.show);
}

function wavHeader(bytes, rate) {
  const view = new DataView(new ArrayBuffer(44));
  const ascii = (at, s) => [...s].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
  ascii(0, 'RIFF'); view.setUint32(4, 36 + bytes, true); ascii(8, 'WAVEfmt ');
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  ascii(36, 'data'); view.setUint32(40, bytes, true);
  return view.buffer;
}

recordButton.onclick = () => (recording ? stop() : start());

// ---- Part 2: same sentence, both voices ----

// Unchecked by a native speaker. Only here so there's something to play.
const SAMPLES = ['Wo ho te sɛn?', 'Me ho yɛ, meda wo ase.', 'Mepa wo kyɛw, wo wɔ he?', 'Ɔkyena mɛba fie.'];
const textBox = $('#text');
textBox.value = SAMPLES[0];
for (const sample of SAMPLES) {
  const button = el('button', '', sample);
  button.type = 'button';
  button.lang = 'ak';
  button.onclick = () => { textBox.value = sample; };
  $('#samples').append(button);
}
for (const key of document.querySelectorAll('[data-char]')) {
  key.onclick = () => {
    textBox.setRangeText(key.dataset.char, textBox.selectionStart, textBox.selectionEnd, 'end');
    textBox.focus();
  };
}

async function generate(side, text) {
  const out = $('.out', side);
  out.replaceChildren(el('p', 'note', 'Working'));
  try {
    const res = await fetch('/api/speak', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ service: side.dataset.voice, voice: $('select', side).value, text }),
    });
    const result = await res.json();
    if (!res.ok) throw new Error(result.error);
    const bytes = Uint8Array.from(atob(result.audio), (c) => c.charCodeAt(0));
    out.replaceChildren(
      playButton('Play', URL.createObjectURL(new Blob([bytes], { type: 'audio/wav' }))),
      el('p', 'time', `${seconds(result.firstMs)} to first sound`),
      el('p', 'time', `${seconds(result.totalMs)} in full`),
    );
    if (result.said) out.append(el('p', 'note', `Its own transcript: ${result.said}`));
  } catch (e) {
    out.replaceChildren(el('p', 'error', e.message));
  }
}

$('#generate').onclick = async ({ currentTarget }) => {
  const text = textBox.value.trim();
  if (!text) return textBox.focus();
  stopPlaying();
  currentTarget.disabled = true;
  await Promise.all([...document.querySelectorAll('[data-voice]')].map((side) => generate(side, text)));
  currentTarget.disabled = false;
};
