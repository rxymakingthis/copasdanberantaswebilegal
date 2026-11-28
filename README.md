# Database Link Judol — IMPHNEN Anti-Judol

Frontend statis (HTML + CSS + vanilla JS) untuk Netlify, dengan database gratis **Supabase** (REST/JSON) dan fallback `localStorage`. Cocok jadi sumber referensi AI Agent: agent cukup fetch endpoint JSON, lalu hanya mengirim link/domain yang belum ada.

## Struktur file

```
index.html   # UI: form tambah, daftar, counter, pecah batch, akses agent
style.css    # dark mode, responsif
app.js       # CONFIG database, validasi, dedupe, DNS check, batch, render
README.md
```

## 1. Siapkan database gratis (Supabase, ~3 menit)

1. Daftar di <https://supabase.com> → **New project** (paket Free).
2. Buka **SQL Editor** → **New query** → tempel lalu **Run**:

```sql
create table if not exists links (
  host       text primary key,            -- kunci dedupe
  url        text not null,
  created_at timestamptz not null default now()
);

alter table links enable row level security;

create policy "read all"   on links for select using (true);
create policy "insert all" on links for insert with check (true);
```

Tidak ada policy update → publik hanya bisa baca dan tambah.

**Agar tombol Hapus bekerja**, jalankan juga SQL ini (siapa pun yang membuka web bisa menghapus, jadi pertimbangkan risikonya):

```sql
create policy "delete all" on links for delete using (true);
```

3. Buka **Project Settings → API**, salin:
   - **Project URL** → isi `CONFIG.SUPABASE_URL`
   - **anon public** key → isi `CONFIG.SUPABASE_ANON_KEY`

di bagian paling atas `app.js`:

```js
const CONFIG = {
  SUPABASE_URL: 'https://xxxxxxxx.supabase.co',
  SUPABASE_ANON_KEY: 'eyJhbGciOi...',
};
```

> Anon key memang publik; keamanannya dijaga oleh RLS di atas. Jangan pakai `service_role` key di frontend.

Kalau `CONFIG` dibiarkan kosong, aplikasi tetap jalan dalam **mode lokal** (data hanya di `localStorage` browser) — indikator status di header akan menunjukkan mode aktifnya.

## 2. Deploy ke Netlify

Cara tercepat (tanpa Git): buka <https://app.netlify.com/drop>, lalu drag & drop folder project ini. Situs langsung online di `https://nama-acak.netlify.app` (bisa diganti di **Site configuration → Change site name**).

Atau lewat Git: push ke GitHub → di Netlify **Add new site → Import an existing project** → pilih repo → Build command **kosongkan**, Publish directory **`.`** → Deploy. Setiap `git push` otomatis deploy ulang.


## 3. Endpoint untuk AI Agent

Di halaman, bagian **Akses AI Agent** menampilkan URL JSON siap-fetch:

```
https://<project>.supabase.co/rest/v1/links?select=url&order=created_at.asc&apikey=<anon-key>
```

Agent mem-fetch URL itu (GET, tanpa header tambahan karena key ikut di query) dan mendapat array JSON:

```json
[{"url":"https://contoh.com"},{"url":"https://contoh2.net"}]
```

Alur agent yang disarankan (tombol *Copy ke AI Agent* menyalin versi lengkapnya):

1. Fetch endpoint di atas.
2. Ekstrak daftar domain.
3. Cari kandidat link baru, buang yang sudah ada di daftar.
4. Kirim hanya link baru (maksimal 20 per batch) ke database lewat form web, atau `POST /rest/v1/links` dengan body `[{"host":"contoh.com","url":"https://contoh.com"}]`.

## Cara pakai web

- **Tambah Link**: tempel teks bebas (banyak link sekaligus). Saat submit: input diekstrak per baris, duplikat dibuang, domain dicek via DNS-over-HTTPS (Google + Cloudflare, timeout 5 detik). Ringkasan menampilkan *disimpan · duplikat · mati · tak terverifikasi*.
  - Domain **NXDOMAIN** = mati → dikembalikan ke kolom input agar bisa diperiksa ulang.
  - Gangguan jaringan/CORS/timeout = **tak terverifikasi** → tetap disimpan (tidak ada data hilang karena masalah koneksi).
- **Counter**: total link di header.
- **Copy Semua**: menyalin seluruh daftar, 1 URL per baris.
- **Pecah 20 Link / Bagian**: membagi daftar menjadi bagian maksimal 20 link (Bagian 1: 1–20, Bagian 2: 21–40, ...), tiap bagian punya tombol Copy sendiri — sesuai batas submit 20 link per batch.
- **Reset Bagian**: menyembunyikan pecahan batch tanpa menyentuh database.

## Catatan

- DNS check hanya memverifikasi domain punya record A/AAAA aktif; bukan jaminan situs masih melayani konten judi. Gunakan pengecekan manual untuk keputusan final.
- Deletion/update data sebaiknya dilakukan lewat Supabase Table Editor (dashboard), bukan dari halaman publik.