// 「保存」ページ。この PC で動く downloader/server.mjs に URL を渡し、進み具合を表示する。
const $ = (s) => document.querySelector(s);
const HELP = {
  best: 'サイトにある最高の画質と音質で保存します。形式は動画しだいで MP4・MKV・WebM になります。',
  h264: '「動画」のページや編集ソフトで開きやすい H.264 を優先します。再圧縮はしませんが、最高画質より解像度が低くなることがあります（YouTube は多くの場合 1080p まで）。',
};
const STATE = { waiting: '順番待ち', running: '保存中', done: '保存しました', partial: '一部だけ保存しました', error: '保存できませんでした', canceled: '中止しました' };
const CODEC = { h264: 'H.264', hevc: 'HEVC', av1: 'AV1', vp9: 'VP9', aac: 'AAC', opus: 'Opus', mp3: 'MP3' };

async function api(path, data) {
  const r = await fetch(path, data ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) } : { cache: 'no-store' });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error);
  return j;
}
function setStatus(text, err) { $('#status').textContent = text; $('#status').classList.toggle('err', !!err); }
const size = (n) => (n >= 1e9 ? `${(n / 1e9).toFixed(2)} GB` : `${(n / 1e6).toFixed(1)} MB`);
function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; }

function fileInfo(f, mode) {
  const m = f.media;
  if (!m) return `${f.name}（中身を確かめられませんでした。再生して確かめてください）`;
  const parts = [];
  if (m.vcodec) parts.push(`${m.width} × ${m.height}`, m.fps && `${m.fps} fps`, CODEC[m.vcodec] || m.vcodec);
  parts.push(m.acodec ? `音声 ${CODEC[m.acodec] || m.acodec}` : '音声なし', size(m.size));
  let s = parts.filter(Boolean).join('・');
  if (f.best > m.height) s += mode === 'h264' ? `（最高画質なら ${f.best}p があります）` : `（サイトには ${f.best}p もありますが、取得できたのは ${m.height}p です）`;
  return s;
}

function jobCard(j) {
  const card = el('div', 'd-job');
  const row = el('div', 'row');
  row.append(el('span', 'name', j.files.length === 1 ? j.files[0].title : j.title || j.url), el('span', 'sub', STATE[j.state]));
  if (j.state === 'waiting' || j.state === 'running') {
    const b = el('button', 'ghost', '中止'); b.type = 'button'; b.onclick = () => act('/api/cancel', { id: j.id }); row.append(b);
  } else if (j.state !== 'done') {
    const b = el('button', 'ghost', 'もう一度'); b.type = 'button'; b.onclick = () => add(j.url); row.append(b);
  }
  card.append(row);
  if (j.state === 'running') {
    const p = j.progress, bar = el('progress');
    if (p?.total) { bar.max = p.total; bar.value = Math.min(p.done, p.total); }
    card.append(bar, el('p', 'sub', !p ? '動画を調べています' : p.finished ? '仕上げています' : `${p.part} ${size(p.done)}${p.total ? ` / ${size(p.total)}` : ''}${p.speed ? `・${size(p.speed)}/秒` : ''}`));
  }
  for (const f of j.files) card.append(el('p', 'sub', (j.files.length > 1 ? `${f.name}：` : '') + fileInfo(f, j.mode)));
  if (j.note) card.append(el('p', 'sub', j.note));
  if (j.error) {
    card.append(el('p', 'err', j.error));
    if (j.detail) { const d = el('details', 'sub'); d.dataset.id = j.id; d.append(el('summary', '', '詳しい内容'), el('pre', '', j.detail)); card.append(d); }
  }
  return card;
}

let last = '', timer, ended = false;
async function refresh() {
  clearTimeout(timer);
  if (ended) return;
  try {
    const s = await api('/api/jobs');
    if ($('#status').dataset.lost) { delete $('#status').dataset.lost; setStatus(''); }
    $('#dir').textContent = s.dir;
    const key = JSON.stringify(s.jobs);
    if (key !== last) {
      last = key;
      const open = new Set([...document.querySelectorAll('.d-job details[open]')].map((d) => d.dataset.id));
      $('#jobs').replaceChildren(...s.jobs.map(jobCard));
      document.querySelectorAll('.d-job details').forEach((d) => { d.open = open.has(d.dataset.id); });
    }
  } catch { $('#status').dataset.lost = '1'; setStatus('保存ツールが止まっています。download.bat をもう一度開いてください。', true); }
  timer = setTimeout(refresh, 1000);
}
async function act(path, data) {
  try { await api(path, data); } catch (e) { setStatus(e.message, true); return false; }
  refresh();
  return true;
}
async function add(text) {
  setStatus('');
  return act('/api/jobs', { text, mode: $('#mode').value, firefox: $('#firefox').checked });
}

// 公開ページで開いたとき。PC のツールが動いていれば、その画面に切り替える（保存の操作は PC の中の画面だけで受ける）
const LOCAL = 'http://127.0.0.1:8765';
let asking = false;
async function toLocal() {
  if (asking) return;
  asking = true;
  try {
    const r = await fetch(`${LOCAL}/api/hello`, { cache: 'no-store', credentials: 'omit' });
    if ((await r.json()).app === 'face-crop-downloader') location.replace(`${LOCAL}/download.html${location.search}`);
  } catch { /* 動いていないか、ブラウザで許可されていない */ }
  asking = false;
}

async function start() {
  const own = location.origin === LOCAL || /^(127\.0\.0\.1|localhost)$/.test(location.hostname);
  const s = own && await fetch('/api/jobs', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  if (s?.app !== 'face-crop-downloader') {
    $('#local').href += location.search;
    setTimeout(() => { $('#setup').hidden = false; }, 600); // 切り替わるときに案内を一瞬出さない
    toLocal();
    document.addEventListener('visibilitychange', () => { if (!document.hidden) toLocal(); }); // 準備を終えて戻ってきたとき
    return;
  }
  $('#app').hidden = false;
  $('#other').append($('.d-steps').cloneNode(true)); // 準備の案内は、済んだ PC でも見られるように残す
  $('#mode').value = localStorage.getItem('dl-mode') === 'h264' ? 'h264' : 'best';
  const help = () => { $('#modeHelp').textContent = HELP[$('#mode').value]; };
  $('#mode').onchange = () => { localStorage.setItem('dl-mode', $('#mode').value); help(); };
  help();
  $('#open').onclick = () => act('/api/open', {});
  $('#autoBox').hidden = s.autostart === null || s.autostart === undefined;
  $('#auto').checked = !!s.autostart;
  $('#auto').onchange = async () => {
    const on = $('#auto').checked;
    $('#auto').disabled = true;
    setStatus('切り替えています');
    if (await act('/api/autostart', { on })) setStatus(on ? '次の PC の起動から、裏で自動で動きます。' : '自動の起動を止めました。');
    else $('#auto').checked = !on;
    $('#auto').disabled = false;
  };
  let armed; // 保存の途中で終了を押したときは、もう一度押すまで終わらせない
  $('#quit').onclick = async () => {
    if (!armed && document.querySelector('.d-job progress')) {
      setStatus('保存の途中です。中止して終了するなら、もう一度押してください。', true);
      armed = setTimeout(() => { armed = 0; }, 8000);
      return;
    }
    ended = true;
    await api('/api/quit', {}).catch(() => {});
    $('#form').hidden = $('#quit').hidden = $('#open').hidden = true;
    $('#autoBox').hidden = true;
    setStatus(`ツールを終了しました。また使うときは download.bat を開いてください。${$('#auto').checked ? '次に PC を起動したときは自動で動きます。' : ''}`);
  };
  const box = $('#urls');
  const submit = async () => { if (await add(box.value)) box.value = ''; };
  $('#form').onsubmit = (e) => { e.preventDefault(); submit(); };
  box.onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); submit(); } };
  // 空の欄に URL を貼ったら、ボタンを押さなくても始める
  box.onpaste = (e) => { if (!box.value.trim() && /https?:\/\//.test(e.clipboardData.getData('text'))) setTimeout(submit); };
  $('#mark').href = `javascript:void(window.open('${location.origin}/download.html?url='+encodeURIComponent(location.href)))`;
  $('#mark').onclick = (e) => e.preventDefault();
  const url = new URLSearchParams(location.search).get('url');
  if (url) { // ほかのサイトから勝手に始められないよう、欄に入れるだけにする
    box.value = url;
    history.replaceState(null, '', 'download.html');
    setStatus('URL を受け取りました。「保存する」を押すと始まります。');
    $('#go').focus();
  } else {
    box.focus();
  }
  refresh();
}
start();
