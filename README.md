# MediaDrop — Social Media Downloader

Aplikasi web mobile-first untuk mengambil metadata dan mengunduh media publik yang memang Anda miliki haknya atau berada di domain publik. Backend menggunakan Node.js, Express, dan `yt-dlp`.

> **Disclaimer legal:** Hanya untuk konten yang kamu miliki haknya / domain publik. Menghormati ToS YouTube, TikTok, Instagram. Jangan mengunduh konten tanpa izin. Aplikasi tidak dirancang untuk melewati DRM, login, konten privat, atau pembatasan akses.

## Struktur

```text
project/
├── frontend/
│   ├── index.html
│   └── sw.js
└── backend/
    ├── server.js
    ├── package.json
    └── .env.example
```

`index.html` adalah frontend mandiri tanpa framework. `sw.js` sengaja dipisah karena browser hanya mengizinkan service worker dari URL script same-origin, bukan JavaScript inline/blob. Manifest PWA ditanam sebagai data URL di HTML. Untuk fitur Add to Home Screen, host frontend melalui HTTPS (atau localhost).

## Persyaratan

- Node.js 20+
- Python 3.9+ (dibutuhkan oleh instalasi `yt-dlp` pada banyak sistem)
- `yt-dlp` terbaru
- `ffmpeg` dan `ffprobe` (dibutuhkan untuk ekstraksi MP3 dan penggabungan audio/video)

### Install yt-dlp dan ffmpeg

Linux Debian/Ubuntu:
```bash
sudo apt update
sudo apt install -y ffmpeg python3-pip
python3 -m pip install -U yt-dlp
```

macOS:
```bash
brew install yt-dlp ffmpeg
```

Windows (PowerShell):
```powershell
winget install yt-dlp.yt-dlp
winget install Gyan.FFmpeg
```

Pastikan `yt-dlp` dan `ffmpeg` tersedia di PATH:
```bash
yt-dlp --version
ffmpeg -version
```

## Jalankan lokal

1. Masuk folder backend:
   ```bash
   cd backend
   npm install
   cp .env.example .env
   ```
2. Edit `ALLOWED_ORIGINS` di `.env` sesuai origin frontend lokal.
3. Jalankan backend:
   ```bash
   npm start
   ```
   API berjalan pada `http://localhost:3000`.
4. Jalankan frontend dari folder `frontend` menggunakan server statis. Contoh:
   ```bash
   cd ../frontend
   python3 -m http.server 5500
   ```
5. Buka `http://localhost:5500` di browser. Pada Android, gunakan IP LAN komputer untuk uji perangkat yang sama jaringan, lalu masukkan origin itu ke `ALLOWED_ORIGINS`. Untuk HTTPS/PWA, gunakan hosting HTTPS.

### API

- `GET /health` — status backend.
- `POST /api/info` dengan body `{"url":"https://..."}` — metadata `{platform,title,thumbnail,duration}`.
- `POST /api/download` dengan body `{"url":"...","format":"mp3|mp4","quality":"128|192|320|360|480|720|1080"}` — stream file.

Rate limit: maksimal 5 request per menit per IP pada prefix `/api`. `MAX_FILE_BYTES` dan `MAX_RUNTIME_MS` dapat diatur melalui environment.

## Konfigurasi frontend

Jika frontend dan backend berbeda domain, ubah konstanta `API_BASE` di awal script `index.html` menjadi URL backend, misalnya:
```js
const API_BASE = "https://nama-api.up.railway.app";
```
Lalu set `ALLOWED_ORIGINS` backend ke origin frontend, misalnya `https://nama-app.netlify.app` (tanpa path/trailing slash).

## Deploy backend

### Railway
1. Buat project baru dari repository, pilih root directory `backend`.
2. Railway mendeteksi Node.js dari `package.json`.
3. Tambahkan environment variables dari `.env.example`, terutama `ALLOWED_ORIGINS`.
4. Pastikan binary `yt-dlp` dan `ffmpeg` tersedia pada image. Gunakan Dockerfile/image turunan yang memasang keduanya jika buildpack standar tidak menyediakannya.
5. Deploy, lalu tes `https://domain-backend/health`.

### Render
1. Buat Web Service dari repository dengan Root Directory `backend`.
2. Build command: `npm install`.
3. Start command: `npm start`.
4. Gunakan Docker runtime bila perlu memasang `yt-dlp` dan `ffmpeg` secara konsisten. Contoh Dockerfile ada di bawah.
5. Atur environment variables, termasuk `ALLOWED_ORIGINS`, lalu deploy.

### Dockerfile backend (opsional, direkomendasikan untuk hosting)
Simpan sebagai `backend/Dockerfile`:
```dockerfile
FROM node:20-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends python3 python3-pip ffmpeg && rm -rf /var/lib/apt/lists/*
RUN pip3 install --break-system-packages -U yt-dlp
WORKDIR /app
COPY package*.json ./
RUN npm install --omit=dev
COPY server.js ./
ENV NODE_ENV=production
CMD ["npm","start"]
```
Pada beberapa host, image bisa memerlukan penyesuaian kebijakan pip. Selalu verifikasi `yt-dlp --version` dan `ffmpeg -version` saat build.

## Deploy frontend

Upload isi folder `frontend/` ke salah satu layanan berikut:
- **Netlify:** drag-and-drop folder `frontend`, atau hubungkan repository dan set publish directory `frontend`.
- **Vercel:** import repository, set framework preset `Other`, output/static directory ke `frontend`.
- **GitHub Pages:** aktifkan Pages dari branch/folder yang berisi `frontend`. Pastikan path `sw.js` tetap berada satu folder dengan `index.html`.

Setelah deploy:
1. Ubah `API_BASE` di `index.html` ke URL backend.
2. Set `ALLOWED_ORIGINS` di backend ke domain frontend.
3. Pastikan keduanya HTTPS.
4. Buka situs dari Chrome Android → menu ⋮ → **Tambahkan ke layar utama / Install app**.

## PWA dan batasan file tunggal

HTML memuat manifest inline melalui `data:` URL. Namun Service Worker tidak dapat didaftarkan dari `<script>` inline, `blob:` URL, atau origin berbeda. Karena itu `sw.js` merupakan satu file pendamping minimum. Tanpa file tersebut, halaman tetap berfungsi sebagai web app, tetapi cache offline/service worker tidak aktif.

## Catatan operasional dan keamanan

- Jangan pernah menjalankan `yt-dlp` melalui shell string. Server memakai `spawn()` dengan array argumen (tanpa `shell`) untuk menghindari shell injection.
- Rate limit bawaan bersifat per proses. Untuk deployment multi-instance, gunakan rate-limit store terpusat (mis. Redis).
- Gunakan HTTPS, batasi origin CORS, pasang batas bandwidth dan concurrency di level platform, serta pantau biaya transfer.
- Aplikasi tidak menyimpan file di server setelah response selesai; file sementara dibersihkan.
- Private/login-only/DRM-protected media tidak didukung. Jika platform mengubah kebijakannya atau formatnya, update `yt-dlp` dan tinjau ToS masing-masing platform.
- CORS bukan mekanisme autentikasi. Untuk penggunaan publik, tambahkan autentikasi, kuota pengguna, abuse monitoring, dan proteksi biaya.
