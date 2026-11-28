'use strict';

/* ============ KONFIGURASI DATABASE ============
   Isi dua nilai di bawah dengan milik project Supabase kamu.
   Kosongkan (default) = mode lokal pakai localStorage.
   Lihat README.md untuk SQL + langkah setup. */
const CONFIG = {
  SUPABASE_URL: 'https://asguaykawphhvtjmksfu.supabase.co',
  SUPABASE_ANON_KEY: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImFzZ3VheWthd3BoaHZ0am1rc2Z1Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTU4NjY0NzksImV4cCI6MjExMTQ0MjQ3OX0.NbvIP5ihbGJZ0BiLkFI0Lgr4szBAOJBQFQxsorAzkkk', // Settings > API > anon public
};

const $ = (s) => document.querySelector(s);
const LS_LOCAL = 'antijudol.links';
const LS_CACHE = 'antijudol.cache';
const HOST_RE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;
const BATCH = 20;

const state = { links: [], mode: 'local', error: '', batches: null, view: localStorage.getItem('antijudol.view') || 'detail' };

const isConfigured = () => !!(CONFIG.SUPABASE_URL && CONFIG.SUPABASE_ANON_KEY);

/* ============ PARSE INPUT ============ */

function parseToken(raw) {
  let t = raw.trim().replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').replace(/^\/+/, '');
  t = t.replace(/^www\./i, '');
  const cut = t.search(/[/?#]/);
  const host = (cut < 0 ? t : t.slice(0, cut)).toLowerCase();
  if (!HOST_RE.test(host)) return null;
  return { host, url: 'https://' + host + (cut < 0 ? '' : t.slice(cut)) };
}

function extract(text) {
  const seen = new Set();
  const out = [];
  for (const tok of text.split(/[\s,;<>"'`()\[\]]+/)) {
    if (!tok) continue;
    const p = parseToken(tok);
    if (!p || seen.has(p.host)) continue;
    seen.add(p.host);
    out.push(p);
  }
  return out;
}

/* ============ DATABASE (Supabase REST) ============ */

function headers() {
  return { apikey: CONFIG.SUPABASE_ANON_KEY, Authorization: 'Bearer ' + CONFIG.SUPABASE_ANON_KEY };
}

async function dbLoad() {
  const r = await fetch(CONFIG.SUPABASE_URL + '/rest/v1/links?select=host,url&order=created_at.asc', { headers: headers() });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.json();
}

async function dbAdd(rows) {
  const r = await fetch(CONFIG.SUPABASE_URL + '/rest/v1/links', {
    method: 'POST',
    headers: { ...headers(), 'Content-Type': 'application/json', Prefer: 'resolution=ignore-duplicates,return=representation' },
    body: JSON.stringify(rows),
  });
  if (!r.ok) throw new Error('HTTP ' + r.status + ': ' + (await r.text()).slice(0, 120));
  return r.json();
}

async function dbDelete(host) {
  const r = await fetch(CONFIG.SUPABASE_URL + '/rest/v1/links?host=eq.' + encodeURIComponent(host), {
    method: 'DELETE',
    headers: { ...headers(), Prefer: 'return=representation' },
  });
  if (!r.ok) throw new Error('HTTP ' + r.status + ': ' + (await r.text()).slice(0, 120));
  const rows = await r.json();
  if (!rows.length) throw new Error('tidak terhapus (cek policy delete di Supabase, lihat README)');
}

async function removeLink(host, btn) {
  if (!confirm('Hapus ' + host + ' dari database?')) return;
  btn.disabled = true;
  try {
    if (state.mode === 'online') await dbDelete(host);
    state.links = state.links.filter((l) => l.host !== host);
    if (state.batches) splitBatches();
    saveLocal(state.mode === 'online' ? LS_CACHE : LS_LOCAL);
    $('#summary').textContent = host + ' dihapus.';
    render();
  } catch (e) {
    btn.disabled = false;
    alert('Gagal hapus: ' + e.message);
  }
}

async function removeAll() {
  if (!state.links.length) return;
  if (!confirm('Hapus SEMUA ' + state.links.length + ' link dari database? Tidak bisa dibatalkan.')) return;
  const btn = $('#deleteAll');
  btn.disabled = true;
  try {
    if (state.mode === 'online') {
      const r = await fetch(CONFIG.SUPABASE_URL + '/rest/v1/links?host=not.is.null', { method: 'DELETE', headers: headers() });
      if (!r.ok) throw new Error('HTTP ' + r.status + ': ' + (await r.text()).slice(0, 120));
    }
    state.links = [];
    state.batches = null;
    saveLocal(state.mode === 'online' ? LS_CACHE : LS_LOCAL);
    $('#summary').textContent = 'Semua link dihapus.';
    render();
  } catch (e) {
    alert('Gagal hapus semua: ' + e.message);
  } finally {
    btn.disabled = false;
  }
}

function merge(rows) {
  const have = new Set(state.links.map((l) => l.host));
  for (const r of rows) {
    if (!r || !r.host || have.has(r.host)) continue;
    have.add(r.host);
    state.links.push({ host: r.host, url: r.url });
  }
  state.links.sort((a, b) => (a.host < b.host ? -1 : a.host > b.host ? 1 : 0));
}

const saveLocal = (key) => localStorage.setItem(key, JSON.stringify(state.links));

function readLocal(key) {
  try { return JSON.parse(localStorage.getItem(key) || '[]'); } catch { return []; }
}

/* ============ CEK DNS ============ */

async function isAlive(host) {
  const endpoints = [
    'https://dns.google/resolve?name=' + encodeURIComponent(host) + '&type=A',
    'https://cloudflare-dns.com/dns-query?name=' + encodeURIComponent(host) + '&type=A',
  ];
  for (const url of endpoints) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 5000);
    try {
      const r = await fetch(url, { signal: ctrl.signal, headers: { Accept: 'application/dns-json' } });
      if (!r.ok) continue;
      const j = await r.json();
      if ((j.Answer || []).length) return true;
      if (j.Status === 3) return false; // NXDOMAIN = domain tidak ada
      return null;                      // NODATA / jawaban aneh = tak terverifikasi
    } catch {
      /* timeout / CORS / offline -> coba endpoint berikutnya */
    } finally {
      clearTimeout(timer);
    }
  }
  return null;
}

async function pool(items, size, fn) {
  const out = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  });
  await Promise.all(workers);
  return out;
}

/* ============ ACTIONS ============ */

async function onSubmit(ev) {
  ev.preventDefault();
  const btn = $('#submitBtn');
  const summary = $('#summary');
  const items = extract($('#input').value);
  if (!items.length) {
    summary.textContent = 'Tidak ada link/domain valid di input.';
    return;
  }

  const have = new Set(state.links.map((l) => l.host));
  const fresh = items.filter((i) => !have.has(i.host));
  const dupes = items.length - fresh.length;

  btn.disabled = true;
  summary.textContent = 'Memeriksa ' + fresh.length + ' link baru...';

  const checked = await pool(fresh, 6, async (it) => ({ ...it, ok: await isAlive(it.host) }));
  const keep = checked.filter((x) => x.ok !== false);
  const dead = checked.filter((x) => x.ok === false);
  const unknown = keep.filter((x) => x.ok === null).length;

  let err = '';
  if (keep.length) {
    let saved = keep;
    if (state.mode === 'online') {
      try {
        saved = await dbAdd(keep.map(({ host, url }) => ({ host, url })));
      } catch (e) {
        err = e.message;
        state.mode = 'local';
        state.error = err;
      }
    }
    merge(saved);
    saveLocal(state.mode === 'online' ? LS_CACHE : LS_LOCAL);
  }

  const parts = [keep.length + ' disimpan', dupes + ' duplikat', dead.length + ' mati'];
  if (unknown) parts.push(unknown + ' tak terverifikasi');
  if (err) parts.push('DB gagal, disimpan lokal: ' + err);
  summary.textContent = parts.join(' · ');

  $('#input').value = dead.map((d) => d.url).join('\n');
  btn.disabled = false;
  render();
}

function splitBatches() {
  const urls = state.links.map((l) => l.url);
  state.batches = [];
  for (let i = 0; i < urls.length; i += BATCH) state.batches.push(urls.slice(i, i + BATCH));
  render();
}

async function copyText(text, btn) {
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
  }
  if (btn) {
    const label = btn.textContent;
    btn.textContent = 'Tersalin';
    setTimeout(() => { btn.textContent = label; }, 1200);
  }
}

/* ============ RENDER ============ */

function agentUrl() {
  if (!isConfigured()) return 'Belum dikonfigurasi: isi CONFIG di app.js (lihat README.md)';
  return CONFIG.SUPABASE_URL + '/rest/v1/links?select=url&order=created_at.asc&apikey=' + CONFIG.SUPABASE_ANON_KEY;
}

const agentCount = () => Math.max(1, parseInt($('#agentCount').value, 10) || 20);
const agentFile = () => $('#agentFile').value.trim() || 'file.txt';

function agentPrompt() {
  return [
    'Kamu membantu project IMPHNEN Anti-Judol mengumpulkan link situs judi online (judol).',
    '',
    '1. Fetch (GET) URL berikut. Hasilnya array JSON berisi link judol yang SUDAH tercatat di database:',
    agentUrl(),
    '2. Ambil domain dari setiap link tersebut sebagai daftar pengecualian.',
    '3. Cari link/domain situs judi online lain yang masih aktif dan BELUM ada di daftar itu (bandingkan per domain, abaikan "www." dan path).',
    '4. Jangan mengulang domain yang sudah ada di database, dan jangan ada duplikat di hasilmu.',
    '5. Berikan ' + agentCount() + ' link, 1 URL per baris, tanpa penjelasan tambahan. Hapus awalan http:// / https:// (dan www.), tulis domainnya saja, contoh: contoh.com',
    '6. Tulis hasilnya ke file ' + agentFile() + '.',
    '',
    'Jika URL di langkah 1 gagal di-fetch, beri tahu saya dan jangan lanjut mencari.',
  ].join('\n');
}

function renderBatches() {
  const box = $('#batches');
  box.innerHTML = '';
  if (!state.batches) return;
  state.batches.forEach((chunk, i) => {
    const start = i * BATCH + 1;
    const div = document.createElement('div');
    div.className = 'batch';

    const head = document.createElement('div');
    head.className = 'row between';
    const title = document.createElement('span');
    const strong = document.createElement('strong');
    strong.textContent = 'Bagian ' + (i + 1);
    const info = document.createElement('span');
    info.className = 'muted';
    info.textContent = ' link ' + start + '-' + (start + chunk.length - 1) + ' · ' + chunk.length + ' link';
    title.append(strong, info);

    const copy = document.createElement('button');
    copy.textContent = 'Copy';
    copy.onclick = () => copyText(chunk.join('\n'), copy);

    const pre = document.createElement('pre');
    pre.textContent = chunk.join('\n');

    head.append(title, copy);
    div.append(head);
    if (state.view === 'detail') {
      div.append(pre);
    } else {
      div.classList.add('simple');
      info.remove();
    }
    box.appendChild(div);
  });
}

function render() {
  $('#total').textContent = state.links.length;

  const pill = $('#dbStatus');
  pill.className = 'pill ' + state.mode;
  pill.textContent = state.mode === 'online'
    ? 'Supabase terhubung'
    : isConfigured() ? 'Offline — pakai cache lokal' : 'Mode lokal (localStorage)';

  const ol = $('#list');
  ol.innerHTML = '';
  for (const l of state.links) {
    const li = document.createElement('li');
    const a = document.createElement('a');
    a.href = l.url;
    a.textContent = l.url;
    a.target = '_blank';
    a.rel = 'noopener noreferrer nofollow';
    const del = document.createElement('button');
    del.className = 'del';
    del.textContent = 'Hapus';
    del.title = 'Hapus ' + l.host;
    del.onclick = () => removeLink(l.host, del);
    li.append(a, del);
    ol.appendChild(li);
  }
  $('#empty').hidden = state.links.length > 0;

  $('#agentPrompt').textContent = agentPrompt();
  renderBatches();
}

/* ============ INIT ============ */

async function init() {
  if (isConfigured()) {
    try {
      merge(await dbLoad());
      state.mode = 'online';
      saveLocal(LS_CACHE);
    } catch (e) {
      state.mode = 'local';
      state.error = e.message;
      merge(readLocal(LS_CACHE));
    }
  } else {
    merge(readLocal(LS_LOCAL));
  }
  render();
}

$('#addForm').addEventListener('submit', onSubmit);
$('#splitBtn').addEventListener('click', splitBatches);
$('#resetSplit').addEventListener('click', () => { state.batches = null; render(); });
$('#copyAll').addEventListener('click', (e) => copyText(state.links.map((l) => l.url).join('\n'), e.currentTarget));
$('#copyPrompt').addEventListener('click', (e) => copyText(agentPrompt(), e.currentTarget));
$('#deleteAll').addEventListener('click', removeAll);
['#agentCount', '#agentFile'].forEach((s) => $(s).addEventListener('input', () => { $('#agentPrompt').textContent = agentPrompt(); }));
function setView(v) {
  state.view = v;
  localStorage.setItem('antijudol.view', v);
  $('#modeDetail').classList.toggle('active', v === 'detail');
  $('#modeSimple').classList.toggle('active', v === 'simple');
  renderBatches();
}
$('#modeDetail').addEventListener('click', () => setView('detail'));
$('#modeSimple').addEventListener('click', () => setView('simple'));
setView(state.view);

init();