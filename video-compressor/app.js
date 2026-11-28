import {
  Input, Output, Conversion, BlobSource, BufferTarget, Mp4OutputFormat, ALL_FORMATS, canEncodeVideo,
} from './vendor-mediabunny.min.mjs';

const PRESETS = [
  { id: 'light',    title: 'Light',    desc: 'Up to 1080p. Hard to tell from the original.', edge: 1920, vbps: 6_000_000, abps: 128_000 },
  { id: 'balanced', title: 'Balanced', desc: '720p. Good for sharing and messaging.',        edge: 1280, vbps: 2_500_000, abps: 128_000 },
  { id: 'small',    title: 'Small',    desc: '480p. Smallest file, a bit softer.',           edge: 854,  vbps: 1_000_000, abps: 96_000  },
];

const $ = id => document.getElementById(id);
const screens = ['s-pick', 's-setup', 's-work', 's-done'];
const show = id => screens.forEach(s => $(s).hidden = s !== id);

const fmtSize = b => b >= 1e9 ? (b / 1e9).toFixed(2) + ' GB' : b >= 1e6 ? (b / 1e6).toFixed(1) + ' MB' : Math.round(b / 1e3) + ' KB';
const fmtTime = s => { s = Math.round(s); const m = Math.floor(s / 60); return m + ':' + String(s % 60).padStart(2, '0'); };

let file = null, info = null, objectUrl = null, outUrl = null, outBlob = null, outName = '';
let lostAudio = false, conversion = null, cancelled = false, wakeLock = null;

// ---------- setup ----------
if (!('VideoEncoder' in window)) $('unsupported').hidden = false;

$('presets').innerHTML = PRESETS.map((p, i) => `
  <label class="preset">
    <input type="radio" name="preset" value="${p.id}" ${i === 1 ? 'checked' : ''}>
    <span><span class="t">${p.title}</span><span class="d">${p.desc}</span></span>
    <span class="est" data-est="${p.id}"></span>
  </label>`).join('');

$('file').addEventListener('change', e => { if (e.target.files[0]) load(e.target.files[0]); });
$('change').addEventListener('click', reset);
$('again').addEventListener('click', reset);
$('go').addEventListener('click', run);
$('cancel').addEventListener('click', async () => { cancelled = true; try { await conversion?.cancel(); } catch {} });

function reset() {
  if (objectUrl) URL.revokeObjectURL(objectUrl);
  if (outUrl) URL.revokeObjectURL(outUrl);
  objectUrl = outUrl = outBlob = file = info = null;
  $('file').value = '';
  $('preview').removeAttribute('src');
  $('out').removeAttribute('src');
  $('err').hidden = true;
  show('s-pick');
}

function plan(p) {
  const longEdge = Math.max(info.w, info.h);
  const scale = Math.min(1, p.edge / longEdge);
  const w = Math.round(info.w * scale), h = Math.round(info.h * scale);
  // Never ask for more bitrate than the source has.
  const srcV = info.videoBps || Infinity;
  const vbps = Math.round(Math.min(p.vbps, srcV * 0.85));
  return { w, h, scale, vbps, abps: p.abps, est: ((vbps + p.abps) * info.dur) / 8 };
}

function refreshEstimates() {
  for (const p of PRESETS) {
    const { est } = plan(p);
    $('presets').querySelector(`[data-est="${p.id}"]`).textContent = '~' + fmtSize(Math.min(est, file.size));
  }
}

async function load(f) {
  file = f;
  $('err').hidden = true;
  try {
    const input = new Input({ source: new BlobSource(f), formats: ALL_FORMATS });
    const v = await input.getPrimaryVideoTrack();
    if (!v) throw new Error('No video track found in this file.');
    const dur = await input.computeDuration();
    const stats = await v.computePacketStats(200);
    info = { w: v.displayWidth, h: v.displayHeight, dur, videoBps: stats.averageBitrate || (f.size * 8 / dur) * 0.95 };
    input.dispose?.();
  } catch (e) {
    show('s-pick');
    alert("Couldn't read that video. " + (e.message || ''));
    return;
  }
  objectUrl = URL.createObjectURL(f);
  $('preview').src = objectUrl;
  $('m-name').textContent = f.name;
  $('m-size').textContent = fmtSize(f.size);
  $('m-res').textContent = `${info.w} × ${info.h}`;
  $('m-dur').textContent = fmtTime(info.dur);
  refreshEstimates();
  show('s-setup');
}

// ---------- compress ----------
async function run() {
  const preset = PRESETS.find(p => p.id === document.querySelector('input[name=preset]:checked').value);
  const pl = plan(preset);
  $('err').hidden = true;
  cancelled = false;

  if (!(await canEncodeVideo('avc', { width: pl.w, height: pl.h, bitrate: pl.vbps }))) {
    $('err').textContent = "This device can't encode H.264 at that size. Try a smaller preset.";
    $('err').hidden = false;
    return;
  }

  show('s-work');
  setProgress(0, 0);
  try { wakeLock = await navigator.wakeLock?.request('screen'); } catch {}

  const t0 = performance.now();
  try {
    const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
    const output = new Output({ format: new Mp4OutputFormat(), target: new BufferTarget() });
    const opts = { input, output, audio: { bitrate: pl.abps }, video: { codec: 'avc', bitrate: pl.vbps } };
    if (pl.scale < 1) {
      // Set only the long edge; the other is deduced from aspect ratio.
      if (info.w >= info.h) opts.video.width = pl.w; else opts.video.height = pl.h;
    }
    conversion = await Conversion.init(opts);
    if (!conversion.isValid) throw new Error('This video format is not supported on this device.');
    lostAudio = conversion.discardedTracks.some(d => d.track.type === 'audio');
    conversion.onProgress = p => setProgress(p, (performance.now() - t0) / 1000);
    await conversion.execute();
    if (cancelled) throw new Error('cancelled');

    outBlob = new Blob([output.target.buffer], { type: 'video/mp4' });
    outName = file.name.replace(/\.[^.]+$/, '') + '-small.mp4';
    finish();
  } catch (e) {
    if (cancelled || e.message === 'cancelled') { show('s-setup'); }
    else { show('s-setup'); $('err').textContent = 'Compression failed: ' + (e.message || e); $('err').hidden = false; }
  } finally {
    conversion = null;
    try { await wakeLock?.release(); } catch {}
    wakeLock = null;
  }
}

function setProgress(p, elapsed) {
  $('bar').style.width = (p * 100).toFixed(1) + '%';
  $('pct').textContent = Math.round(p * 100) + '%';
  $('eta').textContent = p > 0.03 ? fmtTime(elapsed * (1 - p) / p) + ' left' : '';
}

function finish() {
  const saved = 1 - outBlob.size / file.size;
  if (outBlob.size >= file.size) {
    $('r-pct').textContent = 'Already small';
    $('r-sub').textContent = `The result (${fmtSize(outBlob.size)}) isn't smaller than the original (${fmtSize(file.size)}). Keep the original, or try a smaller preset.`;
  } else {
    $('r-pct').textContent = '−' + Math.round(saved * 100) + '%';
    $('r-sub').textContent = `${fmtSize(file.size)} → ${fmtSize(outBlob.size)}`;
  }
  if (lostAudio) $('r-sub').textContent += '. Audio could not be kept on this device.';
  outUrl = URL.createObjectURL(outBlob);
  $('out').src = outUrl;
  $('dl').href = outUrl;
  $('dl').download = outName;
  const f = new File([outBlob], outName, { type: 'video/mp4' });
  $('share').hidden = !(navigator.canShare && navigator.canShare({ files: [f] }));
  $('share').onclick = async () => { try { await navigator.share({ files: [f] }); } catch {} };
  show('s-done');
}

if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
