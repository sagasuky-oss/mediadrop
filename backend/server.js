/**
 * MediaDrop API — Node.js + Express + yt-dlp
 * Hanya gunakan untuk media yang Anda miliki haknya / domain publik.
 */
require("dotenv").config();
const express = require("express");
const cors = require("cors");
const rateLimit = require("express-rate-limit");
const { spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { pipeline } = require("stream/promises");

const app = express();
const PORT = Number(process.env.PORT || 3000);
const YTDLP = process.env.YTDLP_PATH || "yt-dlp";
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || "http://localhost:8080,http://127.0.0.1:8080,http://localhost:5500,http://127.0.0.1:5500")
  .split(",").map(x => x.trim()).filter(Boolean);
const MAX_RUNTIME_MS = Number(process.env.MAX_RUNTIME_MS || 180000);
const MAX_FILE_BYTES = Number(process.env.MAX_FILE_BYTES || 800 * 1024 * 1024);

app.disable("x-powered-by");
app.use(cors({
  origin(origin, callback) {
    // Tanpa Origin biasanya request lokal/CLI; batasi origin browser sesuai env.
    if (!origin || ALLOWED_ORIGINS.includes("*") || ALLOWED_ORIGINS.includes(origin)) return callback(null, true);
    return callback(new Error("Origin tidak diizinkan oleh CORS."));
  },
  methods: ["POST", "GET", "OPTIONS"],
  allowedHeaders: ["Content-Type"]
}));
app.use(express.json({ limit: "20kb" }));
app.use("/api", rateLimit({
  windowMs: 60 * 1000, limit: 5, standardHeaders: "draft-7", legacyHeaders: false,
  message: { error: "Batas permintaan tercapai. Maksimal 5 request per menit per IP." }
}));

const PLATFORMS = [
  { name: "YouTube", test: h => h === "youtube.com" || h.endsWith(".youtube.com") || h === "youtu.be" },
  { name: "TikTok", test: h => h === "tiktok.com" || h.endsWith(".tiktok.com") },
  { name: "Instagram", test: h => h === "instagram.com" || h.endsWith(".instagram.com") }
];
function validateUrl(raw) {
  if (typeof raw !== "string" || raw.length > 2048) throw httpError(400, "URL wajib berupa teks dan maksimal 2048 karakter.");
  let u;
  try { u = new URL(raw); } catch { throw httpError(400, "Format URL tidak valid."); }
  if (!["https:", "http:"].includes(u.protocol) || u.username || u.password) throw httpError(400, "Gunakan URL HTTP/HTTPS yang valid.");
  const host = u.hostname.toLowerCase().replace(/\.$/, "");
  const platform = PLATFORMS.find(p => p.test(host));
  if (!platform) throw httpError(400, "Platform tidak didukung. Gunakan YouTube, TikTok, atau Instagram.");
  // Tolak hostname lokal/IP untuk mengurangi risiko SSRF.
  if (host === "localhost" || host.endsWith(".localhost") || /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(":")) {
    throw httpError(400, "Host URL tidak diizinkan.");
  }
  return { url: u.toString(), platform: platform.name };
}
function httpError(status, message) { const e = new Error(message); e.status = status; return e; }
function runYtDlp(args, timeout = MAX_RUNTIME_MS) {
  return new Promise((resolve, reject) => {
    const child = spawn(YTDLP, args, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "", stderr = "", settled = false;
    const timer = setTimeout(() => { child.kill("SIGKILL"); finish(httpError(504, "Proses yt-dlp melewati batas waktu.")); }, timeout);
    function finish(err, value) { if (settled) return; settled = true; clearTimeout(timer); err ? reject(err) : resolve(value); }
    child.stdout.on("data", d => { stdout += d.toString(); if (stdout.length > 3_000_000) child.kill("SIGKILL"); });
    child.stderr.on("data", d => { stderr += d.toString(); if (stderr.length > 12000) stderr = stderr.slice(-12000); });
    child.on("error", e => finish(httpError(503, `yt-dlp tidak dapat dijalankan: ${e.message}`)));
    child.on("close", code => {
      if (code === 0) return finish(null, { stdout, stderr });
      const lower = stderr.toLowerCase();
      if (/private|login|sign in|members-only|not available|unavailable/.test(lower))
        return finish(httpError(403, "Media privat, dibatasi, atau tidak tersedia. Aplikasi tidak melewati pembatasan akses."));
      finish(httpError(422, "yt-dlp gagal memproses URL. Pastikan konten publik dan URL benar."));
    });
  });
}
function safeFilename(name, ext) {
  const clean = String(name || "mediadrop").normalize("NFKD").replace(/[^\w .-]/g, "").trim().replace(/\s+/g, "_").slice(0, 90) || "mediadrop";
  return `${clean}.${ext}`;
}

app.get("/health", (_req, res) => res.json({ status: "ok", service: "mediadrop-api" }));

app.post("/api/info", async (req, res, next) => {
  try {
    const { url, platform } = validateUrl(req.body?.url);
    const { stdout } = await runYtDlp(["--dump-single-json", "--no-playlist", "--no-warnings", "--skip-download", url]);
    let info;
    try { info = JSON.parse(stdout.trim().split("\n").filter(Boolean).at(-1)); }
    catch { throw httpError(502, "Metadata dari yt-dlp tidak dapat dibaca."); }
    res.json({
      platform, title: info.title || "Tanpa judul",
      thumbnail: info.thumbnail || (Array.isArray(info.thumbnails) ? info.thumbnails.at(-1)?.url : null) || null,
      duration: Number.isFinite(info.duration) ? info.duration : null
    });
  } catch (e) { next(e); }
});

app.post("/api/download", async (req, res, next) => {
  let tempDir;
  try {
    const { url } = validateUrl(req.body?.url);
    const format = req.body?.format;
    const quality = String(req.body?.quality || "");
    if (!["mp3", "mp4"].includes(format)) throw httpError(400, "Format harus MP3 atau MP4.");
    if (format === "mp3" && !["128", "192", "320"].includes(quality)) throw httpError(400, "Bitrate MP3 tidak valid.");
    if (format === "mp4" && !["360", "480", "720", "1080"].includes(quality)) throw httpError(400, "Kualitas MP4 tidak valid.");

    tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "mediadrop-"));
    const output = path.join(tempDir, "%(title).80B-%(id)s.%(ext)s");
    const args = ["--no-playlist", "--no-warnings", "--no-progress", "--restrict-filenames", "-o", output];
    if (format === "mp3") args.push("-x", "--audio-format", "mp3", "--audio-quality", `${quality}K`);
    else args.push("-f", `bestvideo[height<=${quality}]+bestaudio/best[height<=${quality}]`, "--merge-output-format", "mp4");
    args.push(url);

    await runYtDlp(args);
    const files = await fs.promises.readdir(tempDir);
    const file = files.map(name => path.join(tempDir, name)).find(p => fs.existsSync(p) && fs.statSync(p).isFile());
    if (!file) throw httpError(502, "File hasil tidak ditemukan.");
    const stat = await fs.promises.stat(file);
    if (stat.size > MAX_FILE_BYTES) throw httpError(413, "Ukuran file melewati batas server.");
    const ext = format;
    const filename = safeFilename(path.basename(file, path.extname(file)), ext);
    res.setHeader("Content-Type", format === "mp3" ? "audio/mpeg" : "video/mp4");
    res.setHeader("Content-Length", stat.size);
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    res.setHeader("Cache-Control", "no-store");
    await pipeline(fs.createReadStream(file), res);
  } catch (e) {
    if (!res.headersSent) next(e);
    else res.destroy(e);
  } finally {
    if (tempDir) fs.promises.rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }
});

app.use((err, _req, res, _next) => {
  const status = err.status || (err.message?.includes("CORS") ? 403 : 500);
  if (status >= 500) console.error("[MediaDrop]", err);
  if (!res.headersSent) res.status(status).json({ error: status === 500 ? "Terjadi kesalahan internal server." : err.message });
});

app.listen(PORT, () => console.log(`MediaDrop API berjalan di port ${PORT}`));
