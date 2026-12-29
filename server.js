import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import crypto from "node:crypto";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import {
  inspectLaunchboxUrl,
  inspectSteamApp,
  inspectItchPage,
  inspectMyAbandonwareUrl,
  inspectDedomilUrl,
  inspectJavagamesUrl,
  inspectPortSource,
  importRemoteCoverImage,
  fetchWatcherSourceText,
} from "./lib/catalog-core.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000) || 3000;
const HOST = process.env.HOST || "0.0.0.0";
const PUBLIC_DIR = path.join(__dirname, "public");
const LOCAL_CATALOG_CACHE = path.join(__dirname, ".local", "catalog-seed.json");
const LOCAL_SUMMARY_CACHE = path.join(__dirname, ".local", "community-summary-seed.json");
const UPSTREAM_SITE_ORIGIN = "https://fe2rr.github.io";

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
};

const brotliCompressAsync = promisify(zlib.brotliCompress);
const gzipAsync = promisify(zlib.gzip);

const COMPRESSIBLE_RE = /^(?:text\/|application\/(?:json|javascript|manifest\+json)|image\/svg\+xml)/i;

const remoteJsonCache = new Map(); // path -> { body: Buffer, etag: string, br: Buffer | null, gzip: Buffer | null, fetchedAt: number }
const REMOTE_JSON_TTL_MS = 5 * 60 * 1000;
const steamCoverUrlCache = new Map();
const STEAM_COVER_TTL_MS = 24 * 60 * 60 * 1000;

const staticFileCache = new Map(); // filePath -> { mtimeMs, size, body, etag, br, gzip, contentType }
const STATIC_FILE_CACHE_MAX = 140;
const STATIC_FILE_MAX_CACHE_BYTES = 2 * 1024 * 1024;

function computeWeakEtag(buffer, salt = "") {
  const hash = crypto
    .createHash("sha1")
    .update(buffer)
    .digest("base64url")
    .slice(0, 16);
  return salt ? `W/"${buffer.length.toString(16)}-${salt}-${hash}"` : `W/"${buffer.length.toString(16)}-${hash}"`;
}

function matchesIfNoneMatch(req, etag) {
  if (!etag) return false;
  const inm = String(req.headers["if-none-match"] || "").trim();
  if (!inm) return false;
  if (inm === "*") return true;
  return inm
    .split(",")
    .map((part) => part.trim())
    .some((tag) => tag === etag || tag.replace(/^W\//, "") === etag.replace(/^W\//, ""));
}

async function getCompressedVariant(entry, encoding) {
  if (encoding === "br") {
    if (!entry.br) {
      entry.br = await brotliCompressAsync(entry.body, {
        params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 },
      });
    }
    return entry.br;
  }
  if (encoding === "gzip") {
    if (!entry.gzip) {
      entry.gzip = await gzipAsync(entry.body, { level: 6 });
    }
    return entry.gzip;
  }
  return entry.body;
}

async function sendBuffer(
  req,
  res,
  statusCode,
  buffer,
  contentType,
  cacheControl = "no-store",
  options = {}
) {
  const cacheEntry = options.cacheEntry || null;
  const etag = options.etag || cacheEntry?.etag || "";

  const headers = {
    "Content-Type": contentType,
    "Cache-Control": cacheControl,
    "X-Content-Type-Options": "nosniff",
  };
  if (etag) {
    headers.ETag = etag;
  }

  if (statusCode === 200 && etag && matchesIfNoneMatch(req, etag)) {
    res.writeHead(304, headers);
    return res.end();
  }

  const acceptEncoding = String(req.headers["accept-encoding"] || "");
  if (
    req.method !== "HEAD" &&
    buffer.length >= 512 &&
    COMPRESSIBLE_RE.test(contentType)
  ) {
    if (/\bbr\b/i.test(acceptEncoding)) {
      const compressed = cacheEntry
        ? await getCompressedVariant(cacheEntry, "br")
        : await brotliCompressAsync(buffer, {
            params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 },
          });
      res.writeHead(statusCode, {
        ...headers,
        "Content-Encoding": "br",
        Vary: "Accept-Encoding",
        "Content-Length": compressed.length,
      });
      return res.end(compressed);
    }
    if (/\bgzip\b/i.test(acceptEncoding)) {
      const compressed = cacheEntry
        ? await getCompressedVariant(cacheEntry, "gzip")
        : await gzipAsync(buffer, { level: 6 });
      res.writeHead(statusCode, {
        ...headers,
        "Content-Encoding": "gzip",
        Vary: "Accept-Encoding",
        "Content-Length": compressed.length,
      });
      return res.end(compressed);
    }
  }

  res.writeHead(statusCode, { ...headers, "Content-Length": buffer.length });
  return req.method === "HEAD" ? res.end() : res.end(buffer);
}

async function readStaticEntry(filePath, contentType) {
  let stat;
  try {
    stat = await fs.promises.stat(filePath);
  } catch {
    return null;
  }
  if (!stat.isFile()) return null;

  const existing = staticFileCache.get(filePath);
  if (
    existing &&
    existing.mtimeMs === stat.mtimeMs &&
    existing.size === stat.size
  ) {
    return existing;
  }

  const body = await fs.promises.readFile(filePath);
  const etag = `W/"${stat.size.toString(16)}-${Math.trunc(stat.mtimeMs).toString(16)}"`;
  const entry = {
    mtimeMs: stat.mtimeMs,
    size: stat.size,
    body,
    etag,
    br: null,
    gzip: null,
    contentType,
  };

  if (body.length <= STATIC_FILE_MAX_CACHE_BYTES) {
    if (staticFileCache.size >= STATIC_FILE_CACHE_MAX) {
      const oldestKey = staticFileCache.keys().next().value;
      if (oldestKey) staticFileCache.delete(oldestKey);
    }
    staticFileCache.set(filePath, entry);
  }

  return entry;
}

async function fetchUpstreamBuffer(upstreamPath, validateJson = false) {
  const target = `${UPSTREAM_SITE_ORIGIN}${upstreamPath}`;
  const response = await fetch(target, {
    method: "GET",
    headers: { Accept: validateJson ? "application/json" : "*/*" },
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    throw new Error(`Upstream ${upstreamPath} returned HTTP ${response.status}`);
  }
  const buf = Buffer.from(await response.arrayBuffer());
  if (validateJson) {
    JSON.parse(buf.toString("utf8"));
  }
  return {
    buf,
    contentType: response.headers.get("content-type") || "application/octet-stream",
  };
}

async function serveCatalogJson(req, res) {
  const localPublicPath = path.join(PUBLIC_DIR, "assets", "data", "catalog.json");
  const localEntry = await readStaticEntry(localPublicPath, MIME_TYPES[".json"]);
  if (localEntry) {
    return sendBuffer(
      req,
      res,
      200,
      localEntry.body,
      MIME_TYPES[".json"],
      "public, max-age=60, must-revalidate",
      { cacheEntry: localEntry }
    );
  }

  const cached = remoteJsonCache.get("/assets/data/catalog.json");
  if (cached && Date.now() - cached.fetchedAt < REMOTE_JSON_TTL_MS) {
    return sendBuffer(
      req,
      res,
      200,
      cached.body,
      MIME_TYPES[".json"],
      "public, max-age=60, must-revalidate",
      { cacheEntry: cached }
    );
  }

  try {
    const { buf } = await fetchUpstreamBuffer("/assets/data/catalog.json", true);
    const entry = {
      body: buf,
      etag: computeWeakEtag(buf),
      br: null,
      gzip: null,
      fetchedAt: Date.now(),
    };
    remoteJsonCache.set("/assets/data/catalog.json", entry);
    fs.promises
      .mkdir(path.dirname(LOCAL_CATALOG_CACHE), { recursive: true })
      .then(() => fs.promises.writeFile(LOCAL_CATALOG_CACHE, buf))
      .catch(() => {
        // Ignore cache disk write errors
      });
    return sendBuffer(
      req,
      res,
      200,
      entry.body,
      MIME_TYPES[".json"],
      "public, max-age=60, must-revalidate",
      { cacheEntry: entry }
    );
  } catch (err) {
    if (cached) {
      return sendBuffer(
        req,
        res,
        200,
        cached.body,
        MIME_TYPES[".json"],
        "public, max-age=10",
        { cacheEntry: cached }
      );
    }
    const seedEntry = await readStaticEntry(LOCAL_CATALOG_CACHE, MIME_TYPES[".json"]);
    if (seedEntry) {
      return sendBuffer(
        req,
        res,
        200,
        seedEntry.body,
        MIME_TYPES[".json"],
        "public, max-age=10",
        { cacheEntry: seedEntry }
      );
    }
    const errBuf = Buffer.from(JSON.stringify({ error: err?.message || "Catalog unavailable" }));
    return sendBuffer(req, res, 502, errBuf, MIME_TYPES[".json"]);
  }
}

function isPopulatedCommunitySummary(data) {
  if (!data || typeof data !== "object") return false;
  const ratingsCount = Array.isArray(data.ratings?.ports) ? data.ratings.ports.length : 0;
  const compatCount =
    data.compatibility && typeof data.compatibility === "object" && !Array.isArray(data.compatibility)
      ? Object.keys(data.compatibility).length
      : 0;
  const pop = data.popularity || {};
  const popCount =
    (Array.isArray(pop.week) ? pop.week.length : 0) +
    (Array.isArray(pop.month) ? pop.month.length : 0) +
    (Array.isArray(pop.alltime) ? pop.alltime.length : 0);
  return ratingsCount > 0 || compatCount > 0 || popCount > 0;
}

async function serveCommunitySummaryJson(req, res) {
  const localPath = path.join(PUBLIC_DIR, "assets", "data", "community-summary.json");
  const localEntry = await readStaticEntry(localPath, MIME_TYPES[".json"]);
  if (localEntry) {
    return sendBuffer(
      req,
      res,
      200,
      localEntry.body,
      MIME_TYPES[".json"],
      "public, max-age=60, must-revalidate",
      { cacheEntry: localEntry }
    );
  }

  const cached = remoteJsonCache.get("/assets/data/community-summary.json");
  if (cached && Date.now() - cached.fetchedAt < REMOTE_JSON_TTL_MS) {
    return sendBuffer(
      req,
      res,
      200,
      cached.body,
      MIME_TYPES[".json"],
      "public, max-age=60, must-revalidate",
      { cacheEntry: cached }
    );
  }

  try {
    const { buf } = await fetchUpstreamBuffer("/assets/data/community-summary.json", true);
    const parsed = JSON.parse(buf.toString("utf8"));
    if (!isPopulatedCommunitySummary(parsed)) {
      throw new Error("Upstream returned an empty community summary.");
    }
    const entry = {
      body: buf,
      etag: computeWeakEtag(buf),
      br: null,
      gzip: null,
      fetchedAt: Date.now(),
    };
    remoteJsonCache.set("/assets/data/community-summary.json", entry);
    fs.promises
      .mkdir(path.dirname(LOCAL_SUMMARY_CACHE), { recursive: true })
      .then(() => fs.promises.writeFile(LOCAL_SUMMARY_CACHE, buf))
      .catch(() => {
        // Ignore cache disk write errors
      });
    return sendBuffer(
      req,
      res,
      200,
      entry.body,
      MIME_TYPES[".json"],
      "public, max-age=60, must-revalidate",
      { cacheEntry: entry }
    );
  } catch (err) {
    if (cached) {
      return sendBuffer(
        req,
        res,
        200,
        cached.body,
        MIME_TYPES[".json"],
        "public, max-age=10",
        { cacheEntry: cached }
      );
    }
    const seedEntry = await readStaticEntry(LOCAL_SUMMARY_CACHE, MIME_TYPES[".json"]);
    if (seedEntry) {
      return sendBuffer(
        req,
        res,
        200,
        seedEntry.body,
        MIME_TYPES[".json"],
        "public, max-age=10",
        { cacheEntry: seedEntry }
      );
    }
    const errBuf = Buffer.from(
      JSON.stringify({ error: err?.message || "Community summary unavailable" })
    );
    return sendBuffer(req, res, 502, errBuf, MIME_TYPES[".json"], "no-store");
  }
}

const remoteCoverCache = new Map();
const REMOTE_COVER_CACHE_MAX = 250;
const REMOTE_COVER_TTL_MS = 30 * 60 * 1000;

async function serveCoverAsset(req, res, pathname) {
  const rel = pathname.replace(/^\/+/, "");
  const safePath = path.resolve(PUBLIC_DIR, rel);
  if (safePath.startsWith(PUBLIC_DIR + path.sep)) {
    const ext = path.extname(safePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || "application/octet-stream";
    const localEntry = await readStaticEntry(safePath, contentType);
    if (localEntry) {
      return sendBuffer(
        req,
        res,
        200,
        localEntry.body,
        contentType,
        pathname === "/assets/covers/manifest.json"
          ? "public, max-age=300, must-revalidate"
          : "public, max-age=86400",
        { cacheEntry: localEntry }
      );
    }
  }

  const isManifest = pathname === "/assets/covers/manifest.json";
  if (isManifest) {
    const cached = remoteJsonCache.get(pathname);
    if (cached && Date.now() - cached.fetchedAt < REMOTE_JSON_TTL_MS) {
      return sendBuffer(
        req,
        res,
        200,
        cached.body,
        MIME_TYPES[".json"],
        "public, max-age=300, must-revalidate",
        { cacheEntry: cached }
      );
    }
  } else {
    const cachedCover = remoteCoverCache.get(pathname);
    if (cachedCover && Date.now() - cachedCover.fetchedAt < REMOTE_COVER_TTL_MS) {
      return sendBuffer(
        req,
        res,
        200,
        cachedCover.body,
        cachedCover.contentType,
        "public, max-age=86400",
        { etag: cachedCover.etag }
      );
    }
  }

  try {
    const { buf, contentType } = await fetchUpstreamBuffer(pathname, isManifest);
    const etag = computeWeakEtag(buf);
    if (isManifest) {
      const entry = {
        body: buf,
        etag,
        br: null,
        gzip: null,
        fetchedAt: Date.now(),
      };
      remoteJsonCache.set(pathname, entry);
      return sendBuffer(
        req,
        res,
        200,
        entry.body,
        MIME_TYPES[".json"],
        "public, max-age=300, must-revalidate",
        { cacheEntry: entry }
      );
    }

    if (remoteCoverCache.size >= REMOTE_COVER_CACHE_MAX) {
      const oldestKey = remoteCoverCache.keys().next().value;
      if (oldestKey) remoteCoverCache.delete(oldestKey);
    }
    remoteCoverCache.set(pathname, {
      body: buf,
      etag,
      contentType,
      fetchedAt: Date.now(),
    });
    return sendBuffer(req, res, 200, buf, contentType, "public, max-age=86400", {
      etag,
    });
  } catch {
    if (isManifest) {
      const empty = Buffer.from(JSON.stringify({ version: 1, covers: {} }));
      return sendBuffer(req, res, 200, empty, MIME_TYPES[".json"], "no-store");
    }
    res.writeHead(404);
    return res.end();
  }
}

async function serveSteamCoverProxy(req, res, appid) {
  if (!/^\d{1,10}$/.test(appid)) {
    res.writeHead(400);
    return res.end("Invalid Steam App ID.");
  }

  const now = Date.now();
  const cached = steamCoverUrlCache.get(appid);
  const candidates =
    cached && now - cached.time < STEAM_COVER_TTL_MS
      ? [cached.url]
      : [
          `https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/${appid}/library_600x900.jpg`,
          `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${appid}/library_600x900.jpg`,
          `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${appid}/library_capsule.jpg`,
          `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${appid}/header.jpg`,
          `https://cdn.cloudflare.steamstatic.com/steam/apps/${appid}/library_600x900.jpg`,
        ];

  for (const url of candidates) {
    try {
      const upstream = await fetch(url, { signal: AbortSignal.timeout(8_000) });
      const contentType = upstream.headers.get("content-type") || "";
      if (!upstream.ok || !contentType.toLowerCase().startsWith("image/")) {
        continue;
      }
      steamCoverUrlCache.set(appid, { url, time: now });
      const buf = Buffer.from(await upstream.arrayBuffer());
      return sendBuffer(req, res, 200, buf, contentType, "public, max-age=86400");
    } catch {
      // Try next candidate
    }
  }

  res.writeHead(404);
  return res.end();
}

function resolveLegacyRedirect(rawPath, search) {
  const isPublicPrefixed = rawPath === "/public" || rawPath.startsWith("/public/");
  const cleanPath = isPublicPrefixed ? rawPath.replace(/^\/public/, "") || "/" : rawPath;

  if (cleanPath === "/compatibility" || cleanPath === "/compatibility.html") {
    const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
    if (!params.has("page")) params.set("page", "compatibility");
    const qs = params.toString();
    return qs ? `/?${qs}` : "/?page=compatibility";
  }

  if (
    cleanPath === "/index.html" ||
    cleanPath === "/game" ||
    cleanPath === "/game.html" ||
    cleanPath === "/all-games" ||
    cleanPath === "/all-games.html"
  ) {
    return "/" + search;
  }

  return isPublicPrefixed ? cleanPath + search : null;
}

const MAX_LOOKUP_BODY_BYTES = 8192;

async function readJsonBody(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_LOOKUP_BODY_BYTES) {
      const err = new Error("Payload too large.");
      err.status = 413;
      throw err;
    }
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    const err = new Error("Invalid JSON body.");
    err.status = 400;
    throw err;
  }
}

async function handleLookupMetadata(req, res) {
  try {
    const body = await readJsonBody(req);
    const mode = String(body?.mode || "").trim().toLowerCase();
    const url = String(body?.url || "").trim();
    if (!mode || !url || url.length > 2000) {
      const errBuf = Buffer.from(
        JSON.stringify({ ok: false, error: "Parámetros inválidos." })
      );
      return sendBuffer(req, res, 400, errBuf, MIME_TYPES[".json"]);
    }

    const env = {
      GITHUB_TOKEN: process.env.GITHUB_TOKEN || "",
      GITLAB_TOKEN: process.env.GITLAB_TOKEN || "",
      STEAMGRIDDB_API_KEY: process.env.STEAMGRIDDB_API_KEY || "",
    };

    let data;
    if (mode === "launchbox") {
      data = await inspectLaunchboxUrl(url);
    } else if (mode === "steam") {
      data = await inspectSteamApp(url, env);
    } else if (mode === "itch") {
      data = await inspectItchPage(url);
    } else if (mode === "myabandonware") {
      data = await inspectMyAbandonwareUrl(url);
    } else if (mode === "dedomil") {
      data = await inspectDedomilUrl(url);
    } else if (mode === "javagames") {
      data = await inspectJavagamesUrl(url);
    } else if (mode === "cover_import") {
      data = await importRemoteCoverImage(url);
    } else if (mode === "watcher_source") {
      data = await fetchWatcherSourceText(url, env);
    } else if (mode === "port_source" || mode === "source") {
      data = await inspectPortSource(url, env);
    } else {
      const errBuf = Buffer.from(
        JSON.stringify({ ok: false, error: `Modo no soportado: ${mode}` })
      );
      return sendBuffer(req, res, 400, errBuf, MIME_TYPES[".json"]);
    }

    const okBuf = Buffer.from(JSON.stringify({ ok: true, data }));
    return sendBuffer(req, res, 200, okBuf, MIME_TYPES[".json"]);
  } catch (err) {
    const status = Number(err?.status) || 502;
    const errBuf = Buffer.from(
      JSON.stringify({
        ok: false,
        error: err?.message || "Error consultando metadatos.",
      })
    );
    return sendBuffer(req, res, status, errBuf, MIME_TYPES[".json"]);
  }
}

const server = http.createServer(async (req, res) => {
  try {
    const reqUrl = new URL(req.url || "/", "http://localhost");
    const pathname = decodeURIComponent(reqUrl.pathname);
    const search = reqUrl.search || "";

    if (pathname === "/api/lookup-metadata" && req.method === "POST") {
      return await handleLookupMetadata(req, res);
    }

    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405, { Allow: "GET, HEAD" });
      return res.end("Method Not Allowed");
    }

    if (pathname === "/api/health") {
      const body = Buffer.from(JSON.stringify({ ok: true, mode: "preview-proxy" }));
      return sendBuffer(req, res, 200, body, MIME_TYPES[".json"]);
    }

    if (pathname === "/api/public-catalog" || pathname === "/assets/data/catalog.json") {
      return await serveCatalogJson(req, res);
    }

    if (pathname === "/assets/data/community-summary.json") {
      return await serveCommunitySummaryJson(req, res);
    }

    if (pathname.startsWith("/assets/covers/")) {
      return await serveCoverAsset(req, res, pathname);
    }

    if (pathname.startsWith("/api/steam-cover/")) {
      const appid = pathname.slice("/api/steam-cover/".length).trim();
      return await serveSteamCoverProxy(req, res, appid);
    }

    const redirectTarget = resolveLegacyRedirect(pathname, search);
    if (redirectTarget) {
      res.writeHead(301, { Location: redirectTarget });
      return res.end();
    }

    let relPath = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
    let filePath = path.resolve(PUBLIC_DIR, relPath);
    if (!filePath.startsWith(PUBLIC_DIR)) {
      res.writeHead(403);
      return res.end("Forbidden");
    }

    try {
      const stat = await fs.promises.stat(filePath);
      if (stat.isDirectory()) {
        filePath = path.join(filePath, "index.html");
      }
    } catch {
      res.writeHead(404);
      return res.end("Not Found");
    }

    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || "application/octet-stream";
    const entry = await readStaticEntry(filePath, contentType);
    if (!entry) {
      res.writeHead(404);
      return res.end("Not Found");
    }

    const hasVersionQuery = reqUrl.searchParams.has("v");
    const cacheControl =
      /\.(css|js|mjs)$/i.test(ext) && hasVersionQuery
        ? "public, max-age=31536000, immutable"
        : ext === ".json"
        ? "public, max-age=300, must-revalidate"
        : /\.(html|css|js|mjs)$/i.test(ext)
        ? "public, max-age=0, must-revalidate"
        : "public, max-age=86400";

    return await sendBuffer(req, res, 200, entry.body, contentType, cacheControl, {
      cacheEntry: entry,
    });
  } catch (err) {
    console.error("Preview server error:", err);
    res.writeHead(500);
    return res.end("Internal Server Error");
  }
});

server.listen(PORT, HOST, () => {
  console.log(`NAPL preview server running at http://${HOST}:${PORT}`);
});
