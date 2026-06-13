const crypto = require("crypto");
const { spawn } = require("child_process");
const fs = require("fs");
const http = require("http");
const path = require("path");

const ROOT = __dirname;
const ENV_FILE = path.join(ROOT, ".env");
loadEnvFile(ENV_FILE);

const PORT = Number(process.env.PORT || 4173);
const PUBLIC_DIR = path.join(ROOT, "public");
const DATA_DIR = path.join(ROOT, "data");
const DOWNLOAD_DIR = path.join(ROOT, "downloads");
const DB_FILE = path.join(DATA_DIR, "reels.json");
const MAX_DOWNLOAD_BYTES = 120 * 1024 * 1024;
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const PYTHON_BIN = process.env.PYTHON_BIN || "python";
const IG_PROVIDER = path.join(ROOT, "providers", "instagram_reels.py");

const MIME_TYPES = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".m4v": "video/mp4",
  ".mov": "video/quicktime",
  ".mp4": "video/mp4",
  ".svg": "image/svg+xml; charset=utf-8",
  ".webm": "video/webm"
};

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(DOWNLOAD_DIR, { recursive: true });

function loadEnvFile(filePath) {
  if (!fs.existsSync(filePath)) {
    return;
  }

  const lines = fs.readFileSync(filePath, "utf8").split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }

    const separator = trimmed.indexOf("=");
    if (separator === -1) {
      continue;
    }

    const key = trimmed.slice(0, separator).trim();
    let value = trimmed.slice(separator + 1).trim();
    if (!key || process.env[key] !== undefined) {
      continue;
    }

    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }

    process.env[key] = value;
  }
}

function loadReels() {
  try {
    return JSON.parse(fs.readFileSync(DB_FILE, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") {
      return [];
    }
    throw error;
  }
}

function saveReels(reels) {
  fs.writeFileSync(DB_FILE, JSON.stringify(reels, null, 2));
}

let reels = loadReels();
const activeDownloads = new Map();

function sendJson(res, status, value) {
  const body = JSON.stringify(value);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body)
  });
  res.end(body);
}

function sendText(res, status, value) {
  res.writeHead(status, { "content-type": "text/plain; charset=utf-8" });
  res.end(value);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
      if (body.length > 1024 * 1024) {
        reject(new Error("Request body is too large."));
        req.destroy();
      }
    });
    req.on("end", () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch {
        reject(new Error("Request body must be valid JSON."));
      }
    });
    req.on("error", reject);
  });
}

function publicPathFromUrl(urlPath) {
  const requestedPath = urlPath === "/" ? "/index.html" : decodeURIComponent(urlPath);
  const filePath = path.normalize(path.join(PUBLIC_DIR, requestedPath));
  if (!filePath.startsWith(PUBLIC_DIR)) {
    return null;
  }
  return filePath;
}

function serveFile(res, filePath) {
  fs.stat(filePath, (statError, stat) => {
    if (statError || !stat.isFile()) {
      sendText(res, 404, "Not found");
      return;
    }

    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      "content-type": MIME_TYPES[ext] || "application/octet-stream",
      "content-length": stat.size
    });
    fs.createReadStream(filePath).pipe(res);
  });
}

function normalizeSubmittedUrl(value) {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error("Paste a public Reel or video URL.");
  }

  let parsed;
  try {
    parsed = new URL(value.trim());
  } catch {
    throw new Error("That does not look like a valid URL.");
  }

  if (!["http:", "https:"].includes(parsed.protocol)) {
    throw new Error("Only http and https links are supported.");
  }

  return parsed;
}

function classifyUrl(parsedUrl) {
  const hostname = parsedUrl.hostname.toLowerCase().replace(/^www\./, "");
  const pathname = parsedUrl.pathname.toLowerCase();

  if (hostname === "instagram.com" && /^\/reel\/[^/]+\/?/.test(pathname)) {
    return "instagram-reel";
  }

  if (/\.(mp4|webm|mov|m4v)$/i.test(pathname)) {
    return "direct-video";
  }

  return "unsupported";
}

function publicReel(reel) {
  return {
    id: reel.id,
    sourceUrl: reel.sourceUrl,
    displayTitle: reel.displayTitle || null,
    type: reel.type,
    status: reel.status,
    message: reel.message,
    mediaUrl: reel.fileName ? `/media/${encodeURIComponent(reel.fileName)}` : null,
    cachedAt: reel.cachedAt || null,
    expiresAt: reel.expiresAt || null,
    createdAt: reel.createdAt,
    updatedAt: reel.updatedAt
  };
}

function cleanDisplayTitle(value) {
  if (typeof value !== "string") {
    return null;
  }

  const title = value.replace(/\s+/g, " ").trim();
  if (!title) {
    return null;
  }

  return title.length > 140 ? `${title.slice(0, 137)}...` : title;
}

function markCached(reel) {
  const now = Date.now();
  reel.cachedAt = new Date(now).toISOString();
  reel.expiresAt = new Date(now + CACHE_TTL_MS).toISOString();
}

function removeStoredFile(fileName) {
  if (!fileName || fileName !== path.basename(fileName)) {
    return;
  }

  fs.rmSync(path.join(DOWNLOAD_DIR, fileName), { force: true });
}

function removeReel(reel) {
  const active = activeDownloads.get(reel.id);
  if (active) {
    active.abort();
    activeDownloads.delete(reel.id);
  }
  removeStoredFile(reel.fileName);
  reels = reels.filter((item) => item.id !== reel.id);
  saveReels(reels);
}

function cleanupExpiredReels() {
  const now = Date.now();
  let changed = false;

  for (const reel of reels) {
    if (!reel.fileName || reel.expiresAt) {
      continue;
    }

    const cachedAt = Date.parse(reel.cachedAt || reel.updatedAt || reel.createdAt);
    if (Number.isFinite(cachedAt)) {
      reel.cachedAt = new Date(cachedAt).toISOString();
      reel.expiresAt = new Date(cachedAt + CACHE_TTL_MS).toISOString();
      changed = true;
    }
  }

  const expired = reels.filter((reel) => {
    if (!reel.fileName) {
      return false;
    }

    let expiresAt = Date.parse(reel.expiresAt);
    if (!Number.isFinite(expiresAt)) {
      const cachedAt = Date.parse(reel.cachedAt || reel.updatedAt || reel.createdAt);
      expiresAt = Number.isFinite(cachedAt) ? cachedAt + CACHE_TTL_MS : NaN;
    }
    return Number.isFinite(expiresAt) && expiresAt <= now;
  });

  for (const reel of expired) {
    removeStoredFile(reel.fileName);
  }

  if (expired.length) {
    const expiredIds = new Set(expired.map((reel) => reel.id));
    reels = reels.filter((reel) => !expiredIds.has(reel.id));
    changed = true;
  }

  if (changed) {
    saveReels(reels);
  }
}

async function downloadDirectVideo(reel, parsedUrl) {
  reel.status = "downloading";
  reel.message = "Downloading the public video through the backend.";
  reel.updatedAt = new Date().toISOString();
  saveReels(reels);

  const controller = new AbortController();
  activeDownloads.set(reel.id, {
    abort: () => controller.abort()
  });

  const response = await fetch(parsedUrl, {
    redirect: "follow",
    signal: controller.signal,
    headers: {
      "user-agent": "ReelView/1.0"
    }
  });

  if (!response.ok) {
    throw new Error(`The source returned HTTP ${response.status}.`);
  }

  const contentLength = Number(response.headers.get("content-length") || 0);
  if (contentLength > MAX_DOWNLOAD_BYTES) {
    throw new Error("That video is larger than the 120 MB download limit.");
  }

  const contentType = response.headers.get("content-type") || "";
  if (!contentType.startsWith("video/") && !parsedUrl.pathname.match(/\.(mp4|webm|mov|m4v)$/i)) {
    throw new Error("The URL did not return a video file.");
  }

  const ext = path.extname(parsedUrl.pathname).toLowerCase() || ".mp4";
  const fileName = `${reel.id}${ext}`;
  const targetPath = path.join(DOWNLOAD_DIR, fileName);
  const file = fs.createWriteStream(targetPath);
  let downloaded = 0;

  for await (const chunk of response.body) {
    downloaded += chunk.length;
    if (downloaded > MAX_DOWNLOAD_BYTES) {
      file.destroy();
      fs.rmSync(targetPath, { force: true });
      throw new Error("That video is larger than the 120 MB download limit.");
    }
    file.write(chunk);
  }

  await new Promise((resolve, reject) => {
    file.end(resolve);
    file.on("error", reject);
  });

  reel.status = "ready";
  reel.fileName = fileName;
  markCached(reel);
  reel.message = "Ready to watch.";
  reel.updatedAt = new Date().toISOString();
  activeDownloads.delete(reel.id);
  saveReels(reels);
}

function runInstagramProvider(reel, parsedUrl) {
  return new Promise((resolve, reject) => {
    const fileName = `${reel.id}.mp4`;
    const targetPath = path.join(DOWNLOAD_DIR, fileName);
    const child = spawn(PYTHON_BIN, [IG_PROVIDER, parsedUrl.toString(), targetPath], {
      cwd: ROOT,
      env: process.env,
      windowsHide: true
    });
    let stdout = "";
    let stderr = "";

    activeDownloads.set(reel.id, {
      abort: () => {
        child.kill();
        fs.rmSync(targetPath, { force: true });
      }
    });

    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    child.on("error", reject);
    child.on("close", (code) => {
      activeDownloads.delete(reel.id);
      if (code !== 0) {
        const details = (stderr || stdout || `Instagram provider exited with code ${code}.`).trim();
        reject(new Error(details));
        return;
      }

      if (!fs.existsSync(targetPath)) {
        reject(new Error("Instagram provider did not return a video file."));
        return;
      }

      const stat = fs.statSync(targetPath);
      if (stat.size > MAX_DOWNLOAD_BYTES) {
        fs.rmSync(targetPath, { force: true });
        reject(new Error("That video is larger than the 120 MB download limit."));
        return;
      }

      let metadata = {};
      try {
        metadata = stdout.trim() ? JSON.parse(stdout) : {};
      } catch {
        metadata = {};
      }

      resolve({
        fileName,
        displayTitle: cleanDisplayTitle(metadata.caption || metadata.ownerUsername)
      });
    });
  });
}

function fetchInstagramMetadata(parsedUrl) {
  return new Promise((resolve) => {
    const child = spawn(PYTHON_BIN, [IG_PROVIDER, "--metadata", parsedUrl.toString()], {
      cwd: ROOT,
      env: process.env,
      windowsHide: true
    });
    let stdout = "";

    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString();
    });
    child.on("error", () => resolve(null));
    child.on("close", (code) => {
      if (code !== 0) {
        resolve(null);
        return;
      }

      try {
        const metadata = stdout.trim() ? JSON.parse(stdout) : {};
        resolve(cleanDisplayTitle(metadata.caption || metadata.ownerUsername));
      } catch {
        resolve(null);
      }
    });
  });
}

async function downloadInstagramReel(reel, parsedUrl) {
  reel.status = "downloading";
  reel.message = "Downloading the public Instagram Reel through the Python provider.";
  reel.updatedAt = new Date().toISOString();
  saveReels(reels);

  const result = await runInstagramProvider(reel, parsedUrl);

  reel.status = "ready";
  reel.fileName = result.fileName;
  reel.displayTitle = result.displayTitle;
  markCached(reel);
  reel.message = "Ready to watch.";
  reel.updatedAt = new Date().toISOString();
  saveReels(reels);
}

async function enrichInstagramTitle(reel) {
  if (reel.displayTitle || reel.type !== "instagram-reel") {
    return;
  }

  const displayTitle = await fetchInstagramMetadata(new URL(reel.sourceUrl));
  if (!displayTitle) {
    return;
  }

  reel.displayTitle = displayTitle;
  reel.updatedAt = new Date().toISOString();
  saveReels(reels);
}

async function processReel(reel) {
  const parsedUrl = new URL(reel.sourceUrl);

  try {
    if (reel.type === "direct-video") {
      await downloadDirectVideo(reel, parsedUrl);
      return;
    }

    if (reel.type === "instagram-reel") {
      await downloadInstagramReel(reel, parsedUrl);
      return;
    }

    reel.status = "unsupported";
    reel.message = "This URL is not a supported public video source yet.";
    reel.updatedAt = new Date().toISOString();
    saveReels(reels);
  } catch (error) {
    activeDownloads.delete(reel.id);
    reel.status = "failed";
    reel.message = error.message;
    reel.updatedAt = new Date().toISOString();
    saveReels(reels);
  }
}

for (const reel of reels) {
  enrichInstagramTitle(reel);
}
cleanupExpiredReels();
setInterval(cleanupExpiredReels, 60 * 60 * 1000);

async function createReel(req, res) {
  try {
    const body = await readJson(req);
    const parsedUrl = normalizeSubmittedUrl(body.url);
    const type = classifyUrl(parsedUrl);
    const now = new Date().toISOString();
    const reel = {
      id: crypto.randomUUID(),
      sourceUrl: parsedUrl.toString(),
      type,
      status: "queued",
      message: "Queued for backend processing.",
      createdAt: now,
      updatedAt: now
    };

    reels = [reel, ...reels].slice(0, 50);
    saveReels(reels);
    processReel(reel);
    sendJson(res, 202, publicReel(reel));
  } catch (error) {
    sendJson(res, 400, { error: error.message });
  }
}

function routeApi(req, res, url) {
  if (req.method === "GET" && url.pathname === "/api/reels") {
    sendJson(res, 200, reels.map(publicReel));
    return true;
  }

  if (req.method === "POST" && url.pathname === "/api/reels") {
    createReel(req, res);
    return true;
  }

  const reelMatch = url.pathname.match(/^\/api\/reels\/([a-f0-9-]+)$/i);
  if (req.method === "GET" && reelMatch) {
    const reel = reels.find((item) => item.id === reelMatch[1]);
    sendJson(res, reel ? 200 : 404, reel ? publicReel(reel) : { error: "Reel not found." });
    return true;
  }

  if (req.method === "DELETE" && reelMatch) {
    const reel = reels.find((item) => item.id === reelMatch[1]);
    if (!reel) {
      sendJson(res, 404, { error: "Reel not found." });
      return true;
    }

    removeReel(reel);
    sendJson(res, 200, { ok: true });
    return true;
  }

  return false;
}

function routeMedia(req, res, url) {
  const match = url.pathname.match(/^\/media\/([^/]+)$/);
  if (!match) {
    return false;
  }

  const fileName = decodeURIComponent(match[1]);
  if (fileName !== path.basename(fileName)) {
    sendText(res, 400, "Invalid media path");
    return true;
  }

  serveFile(res, path.join(DOWNLOAD_DIR, fileName));
  return true;
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);

  if (routeApi(req, res, url)) {
    return;
  }

  if (routeMedia(req, res, url)) {
    return;
  }

  const filePath = publicPathFromUrl(url.pathname);
  if (!filePath) {
    sendText(res, 400, "Invalid path");
    return;
  }
  serveFile(res, filePath);
});

server.listen(PORT, () => {
  console.log(`ReelView is running at http://localhost:${PORT}`);
});
