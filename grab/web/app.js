const $ = id => document.getElementById(id);
const show = id => { for (const s of ['s-auth','s-url','s-setup','s-work','s-done']) $(s).hidden = s !== id; };
let token = ''; try { token = localStorage.getItem('grab-token') || ''; } catch {}
let current = '', jobId = '', preset = 'best', timer;

const api = async (path, body) => {
  const r = await fetch(path + (path.includes('/job/') || path.includes('/file/') ? '' : ''), {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', 'X-Token': token },
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401) { show('s-auth'); throw new Error('locked'); }
  if (!r.ok) throw new Error(j.error || 'Something went wrong.');
  return j;
};
const fmtDur = s => { if (!s) return '—'; s = Math.round(s); const h = Math.floor(s/3600), m = Math.floor(s%3600/60), x = s%60;
  return (h ? h + ':' + String(m).padStart(2,'0') : m) + ':' + String(x).padStart(2,'0'); };
const fmtSize = b => b > 1e9 ? (b/1e9).toFixed(2) + ' GB' : (b/1e6).toFixed(1) + ' MB';
const err = (id, msg) => { $(id).hidden = !msg; $(id).textContent = msg || ''; };

$('unlock').onclick = async () => {
  token = $('pass').value;
  try { await api('/api/job/' + '0'.repeat(32)); } catch (e) { if (e.message === 'locked') return; }
  try { localStorage.setItem('grab-token', token); } catch {}
  show('s-url');
};

if (navigator.clipboard?.readText) $('paste').hidden = false;
$('paste').onclick = async () => { try { $('url').value = (await navigator.clipboard.readText()).trim(); } catch {} };
$('url').addEventListener('keydown', e => { if (e.key === 'Enter') $('look').click(); });

$('look').onclick = async () => {
  const url = $('url').value.trim(); if (!url) return;
  err('err1'); $('look').disabled = true; $('look').textContent = 'Looking…';
  try {
    const d = await api('/api/info', { url }); current = url;
    $('thumb').style.backgroundImage = d.thumb ? `url("${d.thumb}")` : ''; $('thumb').hidden = !d.thumb;
    $('m-title').textContent = d.title; $('m-site').textContent = d.site || '—';
    $('m-dur').textContent = fmtDur(d.duration);
    const top = d.heights[0]; $('m-res').textContent = top ? top + 'p' : '—';
    const opts = [['best', 'Best quality', top ? `Up to ${top}p` : 'Highest available'],
                  ...[1080, 720].filter(h => top && h < top).map(h => [String(h), `${h}p`, 'Smaller file']),
                  ['audio', 'Audio only', 'MP3']];
    preset = 'best';
    $('presets').innerHTML = opts.map(([v, t, d2], i) =>
      `<label class="preset"><span><span class="t">${t}</span><span class="d">${d2}</span></span><input type="radio" name="p" value="${v}" ${i ? '' : 'checked'}></label>`).join('');
    $('presets').onchange = e => preset = e.target.value;
    err('err2'); show('s-setup');
  } catch (e) { if (e.message !== 'locked') err('err1', e.message); }
  $('look').disabled = false; $('look').textContent = 'Look up';
};
$('change').onclick = () => show('s-url');

$('go').onclick = async () => {
  try {
    const { id } = await api('/api/start', { url: current, preset }); jobId = id;
    $('bar').style.width = '0'; $('pct').textContent = 'Starting…'; $('eta').textContent = ''; show('s-work');
    timer = setInterval(poll, 800);
  } catch (e) { err('err2', e.message); }
};

async function poll() {
  try {
    const j = await api('/api/job/' + jobId);
    if (j.status === 'working') {
      $('bar').style.width = j.pct + '%';
      $('pct').textContent = j.stage === 'finishing' ? 'Finishing…' : Math.round(j.pct) + '%';
      $('eta').textContent = j.eta != null ? j.eta + 's left' : '';
    } else {
      clearInterval(timer);
      if (j.status === 'error') { err('err2', j.error); show('s-setup'); return; }
      finish(j);
    }
  } catch (e) { clearInterval(timer); err('err2', e.message); show('s-setup'); }
}

function finish(j) {
  const q = `?t=${encodeURIComponent(token)}`;
  const base = `/api/file/${jobId}${q}`;
  $('r-size').textContent = fmtSize(j.size); $('r-name').textContent = j.file;
  const isAudio = /\.(mp3|m4a|opus)$/i.test(j.file);
  $('out').hidden = isAudio; if (!isAudio) $('out').src = base + '&inline';
  $('dl').href = base; $('dl').setAttribute('download', j.file);
  $('share').onclick = async () => {
    try {
      const blob = await (await fetch(base)).blob();
      const file = new File([blob], j.file, { type: blob.type });
      if (navigator.canShare?.({ files: [file] })) await navigator.share({ files: [file] });
      else $('dl').click();
    } catch {}
  };
  show('s-done');
}
$('again').onclick = () => { $('url').value = ''; $('out').removeAttribute('src'); show('s-url'); };

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
// Show the passcode screen first if the server wants one.
fetch('/api/auth', { headers: { 'X-Token': token } }).then(r => { if (r.status === 401) show('s-auth'); });
