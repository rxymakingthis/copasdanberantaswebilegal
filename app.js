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
const HOST_RE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;
const PAGE_SIZE = 50; // Jumlah link per halaman agar enteng
const BATCH_SIZE = 20; // 20 link per bagian
const BATCHES_PER_PAGE = 10; // Tampilkan 10 batch sekaligus

const state = {
  total: 0,
  page: 1,
  search: '',
  links: [], // link yang aktif di halaman ini
  mode: 'local',
  error: '',
  batches: null,
  batchPage: 1,
  view: localStorage.getItem('antijudol.view') || 'detail',
};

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

// Ambil total data & link per page dengan pagination Range header
async function dbFetchPage(page = 1, search = '') {
  const from = (page - 1) * PAGE_SIZE;
  const to = from + PAGE_SIZE - 1;
  let url = CONFIG.SUPABASE_URL + '/rest/v1/links?select=host,url&order=created_at.desc';
  if (search) {
    url += '&host=ilike.*' + encodeURIComponent(search) + '*';
  }
  const r = await fetch(url, {
    headers: {
      ...headers(),
      Range: `${from}-${to}`,
      Prefer: 'count=exact',
    },
  });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const rangeHeader = r.headers.get('content-range'); // format: 0-49/576000
  let total = 0;
  if (rangeHeader) {
    const parts = rangeHeader.split('/');
    if (parts[1] && parts[1] !== '*') total = parseInt(parts[1], 10);
  }
  const data = await r.json();
  return { data, total };
}

async function dbAdd(rows) {
  const r = await fetch(CONFIG.SUPABASE_URL + '/rest/v1/links', {
    method: 'POST',
    headers: { ...headers(), 'Content-Type': 'application/json', Prefer: 'resolution=ignore-duplicates,return=representation' },
    body: JSON.stringify(rows),
  });
  if (!r.ok) throw new Error('HTTP ' + r.status + ': ' + (await r.text()).slice(0, 120));
  return r.json(); // Mengembalikan rows yang benar-benar tersimpan (baru)
}

async function dbDelete(host) {
  const r = await fetch(CONFIG.SUPABASE_URL + '/rest/v1/links?host=eq.' + encodeURIComponent(host), {
    method: 'DELETE',
    headers: { ...headers(), Prefer: 'return=representation' },
  });
  if (!r.ok) throw new Error('HTTP ' + r.status + ': ' + (await r.text()).slice(0, 120));
  const rows = await r.json();
  if (!rows.length) throw new Error('tidak terhapus (cek policy delete di Supabase)');
}

async function removeLink(host, btn) {
  if (!confirm('Hapus ' + host + ' dari database?')) return;
  btn.disabled = true;
  try {
    if (state.mode === 'online') {
      await dbDelete(host);
    } else {
      let local = readLocal(LS_LOCAL);
      local = local.filter((l) => l.host !== host);
      saveLocal(LS_LOCAL, local);
    }
    $('#summary').textContent = host + ' dihapus.';
    await loadCurrentPage();
  } catch (e) {
    btn.disabled = false;
    alert('Gagal hapus: ' + e.message);
  }
}

async function removeAll() {
  if (state.total === 0) return;
  if (!confirm('Hapus SEMUA ' + state.total.toLocaleString() + ' link dari database? Tidak bisa dibatalkan.')) return;
  const btn = $('#deleteAll');
  btn.disabled = true;
  try {
    if (state.mode === 'online') {
      const r = await fetch(CONFIG.SUPABASE_URL + '/rest/v1/links?host=not.is.null', { method: 'DELETE', headers: headers() });
      if (!r.ok) throw new Error('HTTP ' + r.status + ': ' + (await r.text()).slice(0, 120));
    } else {
      saveLocal(LS_LOCAL, []);
    }
    state.links = [];
    state.total = 0;
    state.batches = null;
    $('#summary').textContent = 'Semua link dihapus.';
    render();
  } catch (e) {
    alert('Gagal hapus semua: ' + e.message);
  } finally {
    btn.disabled = false;
  }
}

const saveLocal = (key, data) => localStorage.setItem(key, JSON.stringify(data));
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
    const timer = setTimeout(() => ctrl.abort(), 4000);
    try {
      const r = await fetch(url, { signal: ctrl.signal, headers: { Accept: 'application/dns-json' } });
      if (!r.ok) continue;
      const j = await r.json();
      if ((j.Answer || []).length) return true;
      if (j.Status === 3) return false;
      return null;
    } catch {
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

  btn.disabled = true;
  summary.textContent = 'Memeriksa DNS ' + items.length + ' domain...';

  const checked = await pool(items, 6, async (it) => ({ ...it, ok: await isAlive(it.host) }));
  const keep = checked.filter((x) => x.ok !== false);
  const dead = checked.filter((x) => x.ok === false);
  const unknown = keep.filter((x) => x.ok === null).length;

  let savedCount = 0;
  let dupesCount = 0;
  let err = '';

  if (keep.length) {
    if (state.mode === 'online') {
      try {
        const savedRows = await dbAdd(keep.map(({ host, url }) => ({ host, url })));
        savedCount = savedRows.length;
        dupesCount = keep.length - savedCount;
      } catch (e) {
        err = e.message;
      }
    } else {
      let local = readLocal(LS_LOCAL);
      const exist = new Set(local.map((l) => l.host));
      const toAdd = keep.filter((k) => !exist.has(k.host));
      local.push(...toAdd);
      saveLocal(LS_LOCAL, local);
      savedCount = toAdd.length;
      dupesCount = keep.length - savedCount;
    }
  }

  const parts = [savedCount + ' disimpan baru', dupesCount + ' duplikat', dead.length + ' mati'];
  if (unknown) parts.push(unknown + ' tak terverifikasi');
  if (err) parts.push('Gagal DB: ' + err);
  summary.textContent = parts.join(' · ');

  $('#input').value = dead.map((d) => d.url).join('\n');
  btn.disabled = false;
  await loadCurrentPage();
}

async function loadCurrentPage() {
  if (state.mode === 'online') {
    try {
      const res = await dbFetchPage(state.page, state.search);
      state.links = res.data;
      state.total = res.total;
    } catch (e) {
      state.error = e.message;
    }
  } else {
    let local = readLocal(LS_LOCAL);
    if (state.search) {
      local = local.filter((l) => l.host.includes(state.search.toLowerCase()));
    }
    state.total = local.length;
    const start = (state.page - 1) * PAGE_SIZE;
    state.links = local.slice(start, start + PAGE_SIZE);
  }
  render();
}

/* ============ DOWNLOAD TXT STREAMING ============ */

async function downloadTxt() {
  const btn = $('#downloadTxt');
  const origText = btn.textContent;
  btn.disabled = true;
  btn.textContent = 'Menyiapkan...';

  try {
    let allUrls = [];
    if (state.mode === 'online') {
      btn.textContent = 'Mengunduh...';
      let page = 0;
      const step = 1000;
      let hasMore = true;
      while (hasMore) {
        const from = page * step;
        const to = from + step - 1;
        const r = await fetch(CONFIG.SUPABASE_URL + '/rest/v1/links?select=url&order=created_at.asc', {
          headers: { ...headers(), Range: `${from}-${to}` },
        });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const chunk = await r.json();
        if (!chunk.length) break;
        for (const item of chunk) allUrls.push(item.url);
        btn.textContent = `${allUrls.length.toLocaleString()} diunduh...`;
        if (chunk.length < step) hasMore = false;
        page++;
      }
    } else {
      const local = readLocal(LS_LOCAL);
      allUrls = local.map((l) => l.url);
    }

    if (!allUrls.length) {
      alert('Tidak ada link untuk di-download.');
      return;
    }

    const blob = new Blob([allUrls.join('\n')], { type: 'text/plain;charset=utf-8' });
    const u = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = u;
    a.download = `database-link-judol-${allUrls.length}.txt`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(u);
  } catch (e) {
    alert('Gagal mendownload txt: ' + e.message);
  } finally {
    btn.disabled = false;
    btn.textContent = origText;
  }
}

/* ============ PECAH BATCH DENGAN PAGINATION ============ */

async function loadBatches() {
  const btn = $('#splitBtn');
  btn.disabled = true;
  btn.textContent = 'Memuat...';

  try {
    let urls = [];
    if (state.mode === 'online') {
      // Ambil hingga 500 link untuk 25 batch pertama agar tidak hang
      const r = await fetch(CONFIG.SUPABASE_URL + '/rest/v1/links?select=url&order=created_at.asc&limit=1000', {
        headers: headers(),
      });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const data = await r.json();
      urls = data.map((d) => d.url);
    } else {
      urls = readLocal(LS_LOCAL).map((l) => l.url);
    }

    state.batches = [];
    for (let i = 0; i < urls.length; i += BATCH_SIZE) {
      state.batches.push(urls.slice(i, i + BATCH_SIZE));
    }
    state.batchPage = 1;
    renderBatches();
  } catch (e) {
    alert('Gagal memuat batch: ' + e.message);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Muat Pecahan';
  }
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

const agentCount = () => Math.max(1, parseInt($('#agentCount').value, 10) || 20);
const agentFile = () => $('#agentFile').value.trim() || 'file.txt';

function agentPrompt() {
  return [
    'Kamu adalah asisten pengumpul data situs judi online (judol) aktif untuk project IMPHNEN Anti-Judol.',
    '',
    'Instruksi:',
    '1. Cari ' + agentCount() + ' link / domain situs judi online yang saat ini aktif.',
    '2. Hapus awalan protokol (http://, https://) dan www. Tuliskan domainnya saja (contoh: slotgacor77.com).',
    '3. Pastikan tidak ada duplikasi domain di dalam daftar temuanmu.',
    '4. Format hasil: tepat 1 domain per baris, tanpa nomor urut, tanda kutip, atau kalimat pembuka/penutup.',
    '5. Tuliskan seluruh hasilnya ke file ' + agentFile() + '.',
  ].join('\n');
}

function renderBatches() {
  const box = $('#batches');
  const nav = $('#batchNavRow');
  box.innerHTML = '';
  if (!state.batches || !state.batches.length) {
    nav.style.display = 'none';
    return;
  }

  nav.style.display = 'flex';
  const totalBatchPages = Math.ceil(state.batches.length / BATCHES_PER_PAGE);
  const startIdx = (state.batchPage - 1) * BATCHES_PER_PAGE;
  const currentChunk = state.batches.slice(startIdx, startIdx + BATCHES_PER_PAGE);

  $('#batchPageInfo').textContent = `Menampilkan Bagian ${startIdx + 1} - ${startIdx + currentChunk.length} (dari total ${state.batches.length} bagian)`;
  $('#prevBatchPage').disabled = state.batchPage <= 1;
  $('#nextBatchPage').disabled = state.batchPage >= totalBatchPages;

  currentChunk.forEach((chunk, idx) => {
    const i = startIdx + idx;
    const startNum = i * BATCH_SIZE + 1;
    const div = document.createElement('div');
    div.className = 'batch';

    const head = document.createElement('div');
    head.className = 'row between';
    const title = document.createElement('span');
    const strong = document.createElement('strong');
    strong.textContent = 'Bagian ' + (i + 1);
    const info = document.createElement('span');
    info.className = 'muted';
    info.textContent = ' (link ' + startNum + '-' + (startNum + chunk.length - 1) + ' · ' + chunk.length + ' link)';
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
  $('#total').textContent = state.total.toLocaleString();

  const pill = $('#dbStatus');
  pill.className = 'pill ' + state.mode;
  pill.textContent = state.mode === 'online'
    ? 'Supabase terhubung'
    : isConfigured() ? 'Offline — pakai data lokal' : 'Mode lokal (localStorage)';

  const ol = $('#list');
  ol.innerHTML = '';
  ol.start = (state.page - 1) * PAGE_SIZE + 1;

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

  // Pagination Controls
  const totalPages = Math.max(1, Math.ceil(state.total / PAGE_SIZE));
  $('#pageInfo').textContent = `Halaman ${state.page} dari ${totalPages.toLocaleString()} (${state.total.toLocaleString()} link)`;
  $('#prevPage').disabled = state.page <= 1;
  $('#nextPage').disabled = state.page >= totalPages;

  $('#agentPrompt').textContent = agentPrompt();
}

/* ============ INIT ============ */

async function init() {
  if (isConfigured()) {
    try {
      state.mode = 'online';
      await loadCurrentPage();
    } catch (e) {
      state.mode = 'local';
      state.error = e.message;
      await loadCurrentPage();
    }
  } else {
    state.mode = 'local';
    await loadCurrentPage();
  }
}

$('#addForm').addEventListener('submit', onSubmit);
$('#downloadTxt').addEventListener('click', downloadTxt);
$('#splitBtn').addEventListener('click', loadBatches);
$('#resetSplit').addEventListener('click', () => { state.batches = null; renderBatches(); });

$('#prevBatchPage').addEventListener('click', () => {
  if (state.batchPage > 1) {
    state.batchPage--;
    renderBatches();
  }
});
$('#nextBatchPage').addEventListener('click', () => {
  state.batchPage++;
  renderBatches();
});

$('#prevPage').addEventListener('click', () => {
  if (state.page > 1) {
    state.page--;
    loadCurrentPage();
  }
});
$('#nextPage').addEventListener('click', () => {
  state.page++;
  loadCurrentPage();
});

let searchTimer;
$('#searchInput').addEventListener('input', (e) => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    state.search = e.target.value.trim();
    state.page = 1;
    loadCurrentPage();
  }, 350);
});

$('#copyPrompt').addEventListener('click', (e) => copyText(agentPrompt(), e.currentTarget));
$('#deleteAll').addEventListener('click', removeAll);
['#agentCount', '#agentFile'].forEach((s) => $(s).addEventListener('input', () => { $('#agentPrompt').textContent = agentPrompt(); }));

function setView(v) {
  state.view = v;
  localStorage.setItem('antijudol.view', v);
  $('#modeDetail').classList.toggle('active', v === 'detail');
  $('#modeSimple').classList.toggle('active', v === 'simple');
  if (state.batches) renderBatches();
}
$('#modeDetail').addEventListener('click', () => setView('detail'));
$('#modeSimple').addEventListener('click', () => setView('simple'));
setView(state.view);

init();
