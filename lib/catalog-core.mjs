import crypto from "node:crypto";
import {
  parseGithubRepo,
  parseGitlabProject,
  parseGiteaRepo,
  parsePlayStorePackage,
  resolvePortSyncTarget,
} from "../public/js/lib/source-parsers.js";

export {
  parseGithubRepo,
  parseGitlabProject,
  parseGiteaRepo,
  parsePlayStorePackage,
  resolvePortSyncTarget,
};

export const DATA_REPO = process.env.NAPL_DATA_REPO || "Fe2rr/NAPL-Data";
export const DATA_BRANCH = process.env.NAPL_DATA_BRANCH || "main";
export const SHEET_URL =
  process.env.NAPL_SHEET_URL ||
  "https://docs.google.com/spreadsheets/d/1CO7dH7mbj9sl67g4e94wczHESp0NAsOa7_chKKii9OA/export?format=csv";

const UPSTREAM_TIMEOUT_MS = 10000;
const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

const normHeadCache = new Map();
const normCache = new Map();
const slugifyCache = new Map();
const NORM_CACHE_MAX = 4096;

export function normHead(v) {
  const raw = String(v || "");
  const cached = normHeadCache.get(raw);
  if (cached !== undefined) return cached;
  const out = raw
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "");
  if (normHeadCache.size >= NORM_CACHE_MAX) normHeadCache.clear();
  normHeadCache.set(raw, out);
  return out;
}

export function norm(v) {
  const raw = String(v || "");
  const cached = normCache.get(raw);
  if (cached !== undefined) return cached;
  const out = raw
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
  if (normCache.size >= NORM_CACHE_MAX) normCache.clear();
  normCache.set(raw, out);
  return out;
}

export function slugify(v) {
  const raw = String(v || "");
  const cached = slugifyCache.get(raw);
  if (cached !== undefined) return cached;
  const out = norm(raw).replace(/\s+/g, "-");
  if (slugifyCache.size >= NORM_CACHE_MAX) slugifyCache.clear();
  slugifyCache.set(raw, out);
  return out;
}

export function formatNaplDate(isoDate) {
  if (!isoDate) return "";
  const d = new Date(isoDate);
  if (Number.isNaN(d.getTime())) return "";
  return `${d.getUTCFullYear()}, ${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
}

export function gitBlobSha(content) {
  const bytes = Buffer.from(String(content), "utf8");
  const header = Buffer.from(`blob ${bytes.length}\0`, "utf8");
  return crypto
    .createHash("sha1")
    .update(header)
    .update(bytes)
    .digest("hex");
}

function fetchWithTimeout(url, init = {}, timeoutMs = UPSTREAM_TIMEOUT_MS) {
  const options = { ...init };
  if (
    !options.signal &&
    typeof AbortSignal !== "undefined" &&
    typeof AbortSignal.timeout === "function"
  ) {
    options.signal = AbortSignal.timeout(timeoutMs);
  }
  return fetch(url, options);
}

export function decodeHtmlEntities(str) {
  return String(str || "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/g, "'")
    .replace(/&nbsp;/g, " ");
}

export function csvParse(csv) {
  const rows = [];
  let row = [];
  let buf = "";
  let start = 0;
  let q = false;
  const len = csv.length;

  for (let i = 0; i < len; i++) {
    const code = csv.charCodeAt(i);
    if (code === 34) {
      if (i > start) buf += csv.slice(start, i);
      if (q && csv.charCodeAt(i + 1) === 34) {
        buf += '"';
        i++;
      } else {
        q = !q;
      }
      start = i + 1;
    } else if (!q && (code === 44 || code === 10 || code === 13)) {
      const val = buf ? buf + csv.slice(start, i) : csv.slice(start, i);
      buf = "";
      row.push(val);
      if (code === 44) {
        start = i + 1;
      } else {
        if (code === 13 && csv.charCodeAt(i + 1) === 10) i++;
        start = i + 1;
        for (let k = 0; k < row.length; k++) {
          if (row[k].trim()) {
            rows.push(row);
            break;
          }
        }
        row = [];
      }
    }
  }

  if (start < len || buf.length || row.length) {
    const val = buf ? buf + csv.slice(start) : csv.slice(start);
    row.push(val);
    for (let k = 0; k < row.length; k++) {
      if (row[k].trim()) {
        rows.push(row);
        break;
      }
    }
  }

  if (!rows.length) return [];
  const headers = rows.shift().map(normHead);
  const out = new Array(rows.length);
  for (let r = 0; r < rows.length; r++) {
    const values = rows[r];
    const o = {};
    for (let i = 0; i < headers.length; i++) {
      const h = headers[i];
      if (h) o[h] = String(values[i] || "").trim();
    }
    out[r] = o;
  }
  return out;
}

function col(row, names) {
  for (const n of names) {
    const k = normHead(n);
    if (Object.prototype.hasOwnProperty.call(row, k)) {
      return String(row[k] || "").trim();
    }
  }
  return "";
}

export function fromRows(rows) {
  let currentGame = "";
  let currentYear = "";
  let currentPlatform = "";
  const platforms = new Map();
  const groups = new Map();

  for (const row of rows) {
    const gv = col(row, ["GAME", "GAME NAME", "NAME", "JUEGO"]);
    const yv = col(row, ["YEAR", "ANO", "AÑO"]);
    const platformValue = col(row, ["PLATFORM", "PLATAFORM", "PLATAFORMA"]);
    if (gv) currentGame = gv;
    if (yv) currentYear = yv;
    if (platformValue) currentPlatform = platformValue;
    if (!currentGame) continue;

    const platform = currentPlatform;
    if (
      platform &&
      norm(platform) !== "multi game apps" &&
      !platforms.has(norm(platform))
    ) {
      platforms.set(norm(platform), platform);
    }

    const key = `${norm(currentGame)}|${norm(platform)}`;
    const sourcePopularityKey = col(row, [
      "POPULARITY_KEY",
      "POPULARITY KEY",
      "POPULARITY ID",
      "POPULARITY_ID",
    ]);

    if (!groups.has(key)) {
      groups.set(key, {
        name: currentGame,
        platform,
        year: currentYear || "",
        popularityKey: sourcePopularityKey,
        coverUrl: "",
        genre: "",
        description: "",
        launchboxUrl: "",
        ports: [],
      });
    }

    const g = groups.get(key);
    if (!g.year && currentYear) g.year = currentYear;
    if (!g.popularityKey && sourcePopularityKey) {
      g.popularityKey = sourcePopularityKey;
    }
    const lb = col(row, ["LAUNCHBOX_URL", "LAUNCHBOX URL"]);
    if (!g.launchboxUrl && lb) g.launchboxUrl = lb;

    for (const [field, names] of [
      [
        "coverUrl",
        ["COVER_URL", "COVER URL", "COVER", "COVER IMAGE", "IMAGE URL", "PORTADA"],
      ],
      ["genre", ["GENRE", "GÉNERO", "GENERO"]],
      ["description", ["DESCRIPTION", "DESCRIPCIÓN", "DESCRIPCION"]],
    ]) {
      const v = col(row, names);
      if (!g[field] && v) g[field] = v;
    }

    const url = col(row, ["URL", "PORT URL", "PORT LINK"]);
    const link = col(row, ["LINK", "PROJECT LINK", "ENLACE"]);
    const syncInfo = resolvePortSyncTarget({ url, link });
    const p = {
      portId: col(row, ["PORTS_ID", "PORT ID", "PORT_ID"]),
      project: col(row, ["PROJECT", "PROYECTO"]),
      developer: col(row, ["DEVELOPER", "DEVELOPER/PUBLISHER", "DESARROLLADOR"]),
      year: currentYear,
      version: col(row, ["VERSION", "VERSIÓN"]),
      controller: col(row, ["CONTROLLER SUPPORT", "CONTROLLER", "GAMEPAD", "MANDO"]),
      files: col(row, [
        "NEEDS GAME FILES?",
        "NEEDS GAME FILES",
        "GAME FILES",
        "NECESITA ARCHIVOS",
      ]),
      works: col(row, ["WORKS?", "WORKS", "FUNCIONA"]),
      link,
      url,
      dataUrl: col(row, ["DATA URL", "DATA LINK", "GAME FILES URL"]),
      githubRepo: syncInfo.githubRepo,
      syncProvider: syncInfo.provider,
      syncTarget: syncInfo.target,
      lastUpdate: col(row, ["LAST UPDATE", "LAST UPDATED", "ÚLTIMA ACTUALIZACIÓN"]),
      dateAdded: col(row, ["DATE ADDED"]),
      notes: col(row, ["NOTES", "NOTE", "NOTAS"]),
    };

    if (/^unofficial-port(?:-\d+)?$/i.test(p.portId)) {
      p.portId = `${slugify(currentGame)}-${p.portId.toLowerCase()}`;
    }

    if (
      Object.entries(p).some(([k, v]) => k !== "year" && String(v || "").trim())
    ) {
      g.ports.push(p);
    }
  }

  const seen = new Set();
  const games = Array.from(groups.values()).map((g) => {
    const base = `${slugify(g.name)}-${slugify(g.platform) || "sin-plataforma"}`;
    let n = 1;
    let slug = `${base}-${n}`;
    while (seen.has(slug)) slug = `${base}-${++n}`;
    seen.add(slug);
    return {
      ...g,
      slug,
      popularityKey: String(g.popularityKey || "").trim(),
    };
  });

  return {
    version: 1,
    updatedAt: new Date().toISOString(),
    platformOrder: Array.from(platforms.values()),
    games,
  };
}

function repairImportedPortIds(games, oldGamesByPortId) {
  const groups = new Map();
  for (const game of games || []) {
    for (let index = 0; index < (game.ports || []).length; index++) {
      const port = game.ports[index];
      const id = String(port.portId || "").trim();
      if (!id) continue;
      if (!groups.has(id)) groups.set(id, []);
      groups.get(id).push({ game, port, index });
    }
  }

  const reserved = new Set(groups.keys());
  const makeUnique = (game, index) => {
    const base = `${slugify(game.slug || game.name)}-port-${index + 1}`;
    let candidate = base;
    let suffix = 2;
    while (reserved.has(candidate)) candidate = `${base}-${suffix++}`;
    reserved.add(candidate);
    return candidate;
  };

  let repaired = 0;
  for (const [id, entries] of groups) {
    if (entries.length < 2) continue;
    const oldOwner = oldGamesByPortId.get(id);
    const keeper =
      entries.find((entry) => oldOwner && entry.game.slug === oldOwner.slug) ||
      entries.find((entry) => entry.game.slug === "gran-turismo-4") ||
      entries[0];
    for (const entry of entries) {
      if (entry === keeper) continue;
      entry.port.portId = makeUnique(entry.game, entry.index);
      repaired++;
    }
  }

  for (const game of games || []) {
    for (let index = 0; index < (game.ports || []).length; index++) {
      const port = game.ports[index];
      if (String(port.portId || "").trim()) continue;
      port.portId = makeUnique(game, index);
      repaired++;
    }
  }
  return repaired;
}

export function mergeImportedCatalog(state, imported) {
  const oldGames = state.catalog?.games || [];
  const oldSet = new Set();
  const oldPorts = new Map();
  const oldGamesBySlug = new Map();
  const oldGamesByName = new Map();
  const oldGamesByPortId = new Map();

  for (const game of oldGames) {
    oldSet.add(game.slug);
    oldGamesBySlug.set(game.slug, game);
    const nKey = norm(game.name);
    if (nKey && !oldGamesByName.has(nKey)) oldGamesByName.set(nKey, game);
    for (const p of game.ports || []) {
      oldPorts.set(p.portId, p);
      oldGamesByPortId.set(p.portId, game);
    }
  }

  const repairedPortIds = repairImportedPortIds(imported.games, oldGamesByPortId);
  if (repairedPortIds) console.warn(`Repaired ${repairedPortIds} duplicate or missing port IDs during catalog import.`);

  const newSet = new Set(imported.games.map((g) => g.slug));
  let totalPorts = 0;
  let addedGames = 0;

  for (const game of imported.games) {
    if (!oldSet.has(game.slug)) addedGames++;
    let oldGame =
      oldGamesBySlug.get(game.slug) ||
      oldGamesByName.get(norm(game.name)) ||
      null;
    if (!oldGame) {
      for (const port of game.ports || []) {
        const found = oldGamesByPortId.get(port.portId);
        if (found) {
          oldGame = found;
          break;
        }
      }
    }

    if (!game.popularityKey) {
      game.popularityKey =
        oldGame?.popularityKey || slugify(oldGame?.name || game.name);
    }
    if (oldGame) {
      game.steamUrl = oldGame.steamUrl || "";
      game.sortOrder = oldGame.sortOrder;
      game.sourceUpdatedAt = oldGame.sourceUpdatedAt || "";
    }

    game.ports = (game.ports || []).map((port, index) => {
      if (!port.portId) port.portId = `${game.slug}-port-${index + 1}`;
      const old = oldPorts.get(port.portId);
      return old
        ? {
            ...port,
            platform: old.platform || "",
            slug: old.slug || "",
            launchboxUrl: old.launchboxUrl || "",
            launchboxName: old.launchboxName || "",
            coverUrl: old.coverUrl || "",
            genre: old.genre || "",
            description: old.description || "",
            githubEtag: old.githubEtag || "",
            sortOrder: old.sortOrder,
            githubRepo: old.githubRepo || "",
            syncProvider: old.syncProvider || "",
            syncTarget: old.syncTarget || "",
            githubStatus: old.githubStatus || "",
            lastCheckedAt: old.lastCheckedAt || "",
            down: Boolean(old.down),
            manualCheck: Boolean(old.manualCheck),
            dualScreen: Boolean(old.dualScreen),
            mirrorUrl: old.mirrorUrl || "",
            ...(Array.isArray(old.platforms) && old.platforms.length > 0
              ? { platforms: old.platforms.filter(Boolean) }
              : {}),
          }
        : port;
    });
    totalPorts += game.ports.length;
  }

  let removedGames = 0;
  for (const oldSlug of oldSet) {
    if (!newSet.has(oldSlug)) removedGames++;
  }

  return {
    imported,
    summary: {
      games: imported.games.length,
      ports: totalPorts,
      addedGames,
      removedGames,
    },
  };
}

function collectUniquePlatforms(primary, ...lists) {
  const seen = new Set();
  const out = [];
  const push = (val) => {
    const clean = String(val || "").trim();
    if (!clean) return;
    const key = clean.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(clean);
  };
  push(primary);
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const item of list) push(item);
  }
  return out;
}

function projectCompatibleGames(rawList) {
  if (!Array.isArray(rawList) || rawList.length === 0) return [];
  const out = [];
  const seen = new Set();
  for (const entry of rawList) {
    const isObj = entry && typeof entry === "object";
    const name = String(isObj ? entry.name : entry ?? "").trim();
    if (!name) continue;
    const key = name.toLowerCase().replace(/\s+/g, " ");
    if (seen.has(key)) continue;
    seen.add(key);
    const item = { name };
    if (isObj) {
      const subtitle = String(entry.subtitle ?? "").trim();
      const version = String(entry.version ?? "").trim();
      const platform = String(entry.platform ?? "").trim();
      if (subtitle) item.subtitle = subtitle;
      if (version) item.version = version;
      if (platform) item.platform = platform;
    }
    out.push(item);
  }
  return out;
}

export function toPublicCatalog(catalog) {
  return {
    version: catalog.version,
    updatedAt: catalog.updatedAt,
    platformOrder: catalog.platformOrder,
    games: (catalog.games || []).map((game) => {
      const gamePlatforms = collectUniquePlatforms(
        game.platform,
        game.platforms,
        ...(game.ports || []).map((port) => port?.platforms)
      );
      const compatibleGames = projectCompatibleGames(game.compatibleGames);
      return {
        name: game.name,
        slug: game.slug,
        year: game.year,
        coverUrl: game.coverUrl,
        genre: game.genre,
        description: game.description,
        platform: game.platform,
        ...(gamePlatforms.length > 1 ? { platforms: gamePlatforms } : {}),
        ...(game.launchboxUrl ? { launchboxUrl: game.launchboxUrl } : {}),
        ...(game.steamUrl ? { steamUrl: game.steamUrl } : {}),
        ...(compatibleGames.length > 0 ? { compatibleGames } : {}),
        ports: (game.ports || []).map((port) => {
          const publicPort = {
            portId: port.portId,
            project: port.project,
            developer: port.developer,
            year: port.year,
            version: port.version,
            controller: port.controller,
            files: port.files,
            works: port.works,
            link: port.link,
            url: port.url,
            dataUrl: port.dataUrl,
            lastUpdate: port.lastUpdate,
            dateAdded: port.dateAdded,
            notes: port.notes,
          };
          const portPlatforms = collectUniquePlatforms(
            game.platform || port.platform,
            port.platforms
          );
          const hasExtraPlatform = portPlatforms.some(
            (p) => p.toLowerCase() !== String(game.platform || "").trim().toLowerCase()
          );
          if (portPlatforms.length > 1 || hasExtraPlatform) {
            publicPort.platforms = portPlatforms;
          }
          if (port.githubRepo) publicPort.githubRepo = port.githubRepo;
          if (port.down) publicPort.down = true;
          if (port.dualScreen) publicPort.dualScreen = true;
          if (port.mirrorUrl) publicPort.mirrorUrl = port.mirrorUrl;
          return publicPort;
        }),
      };
    }),
  };
}

async function parseJsonResponse(res, fallback = {}) {
  const text = await res.text();
  if (!text) return { data: fallback, parsed: false };
  try {
    return { data: JSON.parse(text), parsed: true };
  } catch {
    return { data: fallback, parsed: false };
  }
}

function getRetryAfterMs(res) {
  const retryAfter = res?.headers?.get?.("retry-after");
  if (retryAfter) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds) && seconds > 0) {
      return Math.min(Math.max(seconds * 1000, 1000), 30000);
    }
    const dateMs = Date.parse(retryAfter);
    if (Number.isFinite(dateMs) && dateMs > Date.now()) {
      return Math.min(Math.max(dateMs - Date.now(), 1000), 30000);
    }
  }
  const remaining = res?.headers?.get?.("x-ratelimit-remaining");
  const reset = Number(res?.headers?.get?.("x-ratelimit-reset") || 0);
  if (remaining === "0" && Number.isFinite(reset) && reset > 0) {
    const waitMs = reset * 1000 - Date.now();
    if (waitMs > 0) return Math.min(Math.max(waitMs, 1000), 30000);
  }
  return 0;
}

function createHttpError(message, res) {
  const err = new Error(message);
  if (res) {
    err.status = res.status;
    const retryAfterMs = getRetryAfterMs(res);
    if (retryAfterMs > 0) err.retryAfterMs = retryAfterMs;
  }
  return err;
}

function isRateLimitOrServerError(res, message = "") {
  if (!res) return false;
  if (res.status === 429 || res.status >= 500) return true;
  if (res.status === 403) {
    const remaining = res.headers?.get?.("x-ratelimit-remaining");
    if (remaining === "0" || /rate limit|secondary rate/i.test(String(message || ""))) {
      return true;
    }
  }
  return false;
}

function pickFirstItem(outcome) {
  return outcome?.res?.ok && Array.isArray(outcome.data) && outcome.data.length > 0
    ? outcome.data[0]
    : null;
}

function findPreferredApkAsset(items, getTarget, getName = (item) => item?.name) {
  const list = Array.isArray(items) ? items : [];
  const isApk = (item) => /\.apk(?:$|[?#])/i.test(String(getTarget(item) || ""));
  return (
    list.find((item) => isApk(item) && !/debug/i.test(String(getName(item) || ""))) ||
    list.find(isApk) ||
    null
  );
}

async function ghFetch(apiPath, env = {}, options = {}) {
  const headers = {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "NAPL-Catalog-Sync/3.0",
    ...(options.headers || {}),
  };
  const token = options.token || env.GITHUB_TOKEN || env.CATALOG_DATA_GITHUB_TOKEN;
  if (token) headers.Authorization = `Bearer ${token}`;

  const res = await fetchWithTimeout(
    `https://api.github.com${apiPath}`,
    {
      method: options.method || "GET",
      headers,
      body: options.body ? JSON.stringify(options.body) : undefined,
    },
    options.timeoutMs || UPSTREAM_TIMEOUT_MS
  );
  const { data } = await parseJsonResponse(res, {});
  return { res, data };
}

export async function inspectGithubRepo(repoSlug, env = {}) {
  const parsed = parseGithubRepo(repoSlug);
  if (!parsed) throw new Error("URL de GitHub inválida.");

  const { res: repoRes, data: repoData } = await ghFetch(
    `/repos/${parsed.owner}/${parsed.repo}`,
    env
  );

  if (repoRes.status === 404 || repoRes.status === 410) {
    return {
      provider: "github",
      status: "down",
      syncTarget: `${parsed.owner}/${parsed.repo}`,
      githubRepo: `${parsed.owner}/${parsed.repo}`,
      repoUrl: `https://github.com/${parsed.owner}/${parsed.repo}`,
      error: `Repositorio no disponible (HTTP ${repoRes.status}).`,
      checkedAt: new Date().toISOString(),
    };
  }

  if (!repoRes.ok) {
    throw createHttpError(
      repoData.message || `GitHub HTTP ${repoRes.status}`,
      repoRes
    );
  }

  const canonicalRepo = String(
    repoData.full_name || `${parsed.owner}/${parsed.repo}`
  );
  const repoUrl = String(
    repoData.html_url || `https://github.com/${canonicalRepo}`
  );
  const moved =
    canonicalRepo.toLowerCase() !==
    `${parsed.owner}/${parsed.repo}`.toLowerCase();

  let release = null;
  const latest = await ghFetch(`/repos/${canonicalRepo}/releases/latest`, env);
  if (latest.res.ok && latest.data && latest.data.tag_name) {
    release = latest.data;
  } else if (latest.res.status === 404) {
    // Only fall back to pre-releases/draft-filtered lists when no stable release exists.
    const list = await ghFetch(
      `/repos/${canonicalRepo}/releases?per_page=1`,
      env
    );
    if (!list.res.ok && isRateLimitOrServerError(list.res, list.data?.message)) {
      throw createHttpError(
        list.data?.message || `GitHub releases HTTP ${list.res.status}`,
        list.res
      );
    }
    release = pickFirstItem(list);
  } else if (isRateLimitOrServerError(latest.res, latest.data?.message) || !latest.res.ok) {
    throw createHttpError(
      latest.data?.message || `GitHub latest release HTTP ${latest.res.status}`,
      latest.res
    );
  }

  let tagFallback = null;
  if (!release) {
    const tags = await ghFetch(`/repos/${canonicalRepo}/tags?per_page=1`, env);
    if (!tags.res.ok && isRateLimitOrServerError(tags.res, tags.data?.message)) {
      throw createHttpError(
        tags.data?.message || `GitHub tags HTTP ${tags.res.status}`,
        tags.res
      );
    }
    tagFallback = pickFirstItem(tags);
  }

  const apkAsset = findPreferredApkAsset(release?.assets, (a) => a?.name);

  const version = String(
    release?.tag_name || tagFallback?.name || ""
  ).trim();
  const updatedIso =
    release?.published_at || repoData.pushed_at || repoData.updated_at || "";

  return {
    provider: "github",
    syncProvider: "github",
    syncTarget: canonicalRepo,
    status: moved ? "moved" : "ok",
    moved,
    archived: Boolean(repoData.archived),
    githubRepo: canonicalRepo,
    repoUrl,
    releaseUrl: release?.html_url || repoUrl,
    apkUrl: apkAsset?.browser_download_url || "",
    recommendedUrl: repoUrl,
    project: String(repoData.name || parsed.repo),
    developer: String(repoData.owner?.login || parsed.owner),
    version,
    lastUpdate: formatNaplDate(updatedIso),
    link: repoData.archived ? "Free (Github - Archived)" : "Free (Github)",
    description: String(repoData.description || ""),
    checkedAt: new Date().toISOString(),
  };
}

async function glFetch(origin, apiPath, env = {}) {
  const headers = {
    Accept: "application/json",
    "User-Agent": "NAPL-Catalog-Sync/3.0",
  };
  if (env?.GITLAB_TOKEN) {
    headers["PRIVATE-TOKEN"] = env.GITLAB_TOKEN;
  }
  const base = String(origin || "https://gitlab.com").replace(/\/+$/, "");
  const res = await fetchWithTimeout(`${base}/api/v4${apiPath}`, {
    headers,
  });
  const { data } = await parseJsonResponse(res, {});
  return { res, data };
}

export async function inspectGitlabProject(projectInput, env = {}, options = {}) {
  let parsed = parseGitlabProject(projectInput, options);
  if (
    !parsed &&
    typeof projectInput === "string" &&
    /^[^/\s:]+\/[^/\s:]+/.test(projectInput.trim()) &&
    !/^https?:\/\//i.test(projectInput.trim())
  ) {
    parsed = parseGitlabProject(`https://gitlab.com/${projectInput.trim()}`);
  }
  if (!parsed) throw new Error("URL de GitLab inválida.");

  const encoded = encodeURIComponent(parsed.projectPath);
  const { res: projRes, data: projData } = await glFetch(
    parsed.origin,
    `/projects/${encoded}`,
    env
  );
  if (projRes.status === 404 || projRes.status === 410) {
    return {
      provider: "gitlab",
      status: "down",
      syncTarget: parsed.host === "gitlab.com" ? parsed.projectPath : parsed.webUrl,
      githubRepo: "",
      repoUrl: parsed.webUrl,
      error: `Repositorio de GitLab no disponible (HTTP ${projRes.status}).`,
      checkedAt: new Date().toISOString(),
    };
  }
  if (!projRes.ok) {
    throw createHttpError(
      projData?.message || `GitLab HTTP ${projRes.status}`,
      projRes
    );
  }

  const canonicalPath = String(
    projData.path_with_namespace || parsed.projectPath
  );
  const canonicalEncoded = encodeURIComponent(canonicalPath);
  const repoUrl = String(
    projData.web_url || `${parsed.origin}/${canonicalPath}`
  );
  const moved =
    canonicalPath.toLowerCase() !== parsed.projectPath.toLowerCase();

  const [rels, tags, commits] = await Promise.all([
    glFetch(parsed.origin, `/projects/${canonicalEncoded}/releases?per_page=1`, env),
    glFetch(parsed.origin, `/projects/${canonicalEncoded}/repository/tags?per_page=1`, env),
    glFetch(parsed.origin, `/projects/${canonicalEncoded}/repository/commits?per_page=1`, env),
  ]);

  const release = pickFirstItem(rels);
  const tagFallback = !release ? pickFirstItem(tags) : null;
  const commitFallback = !release && !tagFallback ? pickFirstItem(commits) : null;

  const apkAsset = findPreferredApkAsset(
    release?.assets?.links,
    (l) => l?.name || l?.direct_asset_url || l?.url
  );
  let apkUrl = String(
    apkAsset?.direct_asset_url || apkAsset?.url || ""
  ).trim();
  if (!apkUrl && release?.description) {
    const mdApk = String(release.description).match(
      /https?:\/\/[^\s)"']+\.apk/i
    );
    if (mdApk) apkUrl = mdApk[0];
  }

  const version = String(
    release?.tag_name || tagFallback?.name || ""
  ).trim();
  const updatedIso =
    release?.released_at ||
    release?.created_at ||
    tagFallback?.commit?.committed_date ||
    commitFallback?.committed_date ||
    projData.last_activity_at ||
    "";
  const releaseUrl = release?.tag_name
    ? `${repoUrl}/-/releases/${encodeURIComponent(release.tag_name)}`
    : repoUrl;

  return {
    provider: "gitlab",
    syncProvider: "gitlab",
    syncTarget: parsed.host === "gitlab.com" ? canonicalPath : repoUrl,
    status: moved ? "moved" : "ok",
    moved,
    archived: Boolean(projData.archived),
    githubRepo: "",
    repoUrl,
    releaseUrl,
    apkUrl,
    recommendedUrl: apkUrl || releaseUrl || repoUrl,
    project: String(projData.name || parsed.project),
    developer: String(
      projData.namespace?.name ||
        projData.namespace?.full_path ||
        parsed.namespace
    ),
    version,
    lastUpdate: formatNaplDate(updatedIso),
    link: projData.archived ? "Free (Gitlab - Archived)" : "Free (Gitlab)",
    description: String(projData.description || ""),
    checkedAt: new Date().toISOString(),
  };
}

async function gtFetch(origin, apiPath, env = {}) {
  const headers = {
    Accept: "application/json",
    "User-Agent": "NAPL-Catalog-Sync/3.0",
  };
  if (env?.GITEA_TOKEN) {
    headers.Authorization = `token ${env.GITEA_TOKEN}`;
  }
  const base = String(origin || "").replace(/\/+$/, "");
  const res = await fetchWithTimeout(`${base}/api/v1${apiPath}`, {
    headers,
  });
  const contentType = String(res.headers.get("content-type") || "").toLowerCase();
  const { data } = await parseJsonResponse(res, null);
  return { res, data, isJson: contentType.includes("application/json") || data !== null };
}

export async function inspectGiteaRepo(projectInput, env = {}, options = {}) {
  const parsed = parseGiteaRepo(projectInput, options);
  if (!parsed) throw new Error("URL de repositorio Gitea/Forgejo inválida.");

  const { res: repoRes, data: repoData, isJson } = await gtFetch(
    parsed.origin,
    `/repos/${encodeURIComponent(parsed.owner)}/${encodeURIComponent(parsed.repo)}`,
    env
  );

  if (repoRes.status === 404 || repoRes.status === 410) {
    if (!isJson || (repoData && typeof repoData !== "object")) {
      const err = new Error("El servidor no expone una API Gitea/Forgejo compatible.");
      err.notGitea = true;
      throw err;
    }
    return {
      provider: "gitea",
      syncProvider: "gitea",
      status: "down",
      syncTarget: parsed.repoUrl,
      githubRepo: "",
      repoUrl: parsed.repoUrl,
      error: `Repositorio no disponible (HTTP ${repoRes.status}).`,
      checkedAt: new Date().toISOString(),
    };
  }
  if (!repoRes.ok || !repoData || typeof repoData !== "object" || (!repoData.full_name && !repoData.name)) {
    const err = createHttpError(repoData?.message || `Gitea HTTP ${repoRes.status}`, repoRes);
    if (!isJson) err.notGitea = true;
    throw err;
  }

  const canonicalFullName = String(repoData.full_name || parsed.fullName);
  const [canonOwner, canonRepo] = canonicalFullName.split("/");
  const ownerSeg = encodeURIComponent(canonOwner || parsed.owner);
  const repoSeg = encodeURIComponent(canonRepo || parsed.repo);
  const repoUrl = String(
    repoData.html_url || `${parsed.origin}/${canonicalFullName}`
  ).replace(/\/+$/, "");
  const moved =
    canonicalFullName.toLowerCase() !== parsed.fullName.toLowerCase();

  const [rels, tags, commits] = await Promise.all([
    gtFetch(parsed.origin, `/repos/${ownerSeg}/${repoSeg}/releases?limit=1`, env),
    gtFetch(parsed.origin, `/repos/${ownerSeg}/${repoSeg}/tags?limit=1`, env),
    gtFetch(parsed.origin, `/repos/${ownerSeg}/${repoSeg}/commits?limit=1`, env),
  ]);

  const release = pickFirstItem(rels);
  const tagFallback = !release ? pickFirstItem(tags) : null;
  const commitFallback = !release && !tagFallback ? pickFirstItem(commits) : null;

  const apkAsset = findPreferredApkAsset(
    release?.assets,
    (a) => a?.name || a?.browser_download_url
  );

  const apkUrl = String(apkAsset?.browser_download_url || "").trim();
  const version = String(release?.tag_name || tagFallback?.name || "").trim();
  const updatedIso =
    release?.published_at ||
    release?.created_at ||
    tagFallback?.commit?.created ||
    commitFallback?.commit?.committer?.date ||
    commitFallback?.created ||
    repoData.updated_at ||
    "";
  const releaseUrl = String(
    release?.html_url ||
      (release?.tag_name
        ? `${repoUrl}/releases/tag/${encodeURIComponent(release.tag_name)}`
        : repoUrl)
  );
  const hostLabel = parsed.host === "codeberg.org" ? "Codeberg" : "Gitea";

  return {
    provider: "gitea",
    syncProvider: "gitea",
    syncTarget: repoUrl,
    status: moved ? "moved" : "ok",
    moved,
    archived: Boolean(repoData.archived),
    githubRepo: "",
    repoUrl,
    releaseUrl,
    apkUrl,
    recommendedUrl: repoUrl,
    project: String(repoData.name || parsed.repo),
    developer: String(
      repoData.owner?.full_name ||
        repoData.owner?.login ||
        repoData.owner?.username ||
        parsed.owner
    ).trim(),
    version,
    lastUpdate: formatNaplDate(updatedIso),
    link: repoData.archived
      ? `Free (${hostLabel} - Archived)`
      : `Free (${hostLabel})`,
    description: String(repoData.description || ""),
    checkedAt: new Date().toISOString(),
  };
}

export async function inspectPlayStoreApp(appInput) {
  const parsed = parsePlayStorePackage(appInput);
  if (!parsed) throw new Error("URL o ID de Google Play Store inválido.");

  const packageId = parsed.packageId;
  const storeUrl = `https://play.google.com/store/apps/details?id=${encodeURIComponent(
    packageId
  )}`;
  const res = await fetchWithTimeout(`${storeUrl}&hl=en&gl=US`, {
    headers: {
      "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
      "Accept-Language": "en-US,en;q=0.9",
      Accept: "text/html,application/xhtml+xml",
    },
  });

  if (res.status === 404 || res.status === 410) {
    return {
      provider: "playstore",
      status: "down",
      syncTarget: packageId,
      githubRepo: "",
      repoUrl: storeUrl,
      storeUrl,
      error: `App no disponible en Play Store (HTTP ${res.status}).`,
      checkedAt: new Date().toISOString(),
    };
  }
  if (!res.ok) {
    throw new Error(`Play Store HTTP ${res.status}`);
  }

  const html = await res.text();
  let appInfo = null;
  const cbRegex =
    /AF_initDataCallback\(\{key:\s*['"](ds:\d+)['"][\s\S]*?data:([\s\S]*?),\s*sideChannel:/g;
  for (const m of html.matchAll(cbRegex)) {
    if (m[1] !== "ds:5" && !m[2].includes(packageId)) continue;
    try {
      const parsedJson = JSON.parse(m[2]);
      const candidate = parsedJson?.[1]?.[2];
      if (
        Array.isArray(candidate) &&
        (candidate?.[77]?.[0] === packageId ||
          (m[1] === "ds:5" && candidate?.[0]?.[0]))
      ) {
        appInfo = candidate;
        if (candidate?.[77]?.[0] === packageId) break;
      }
    } catch {
      // Continue scanning
    }
  }

  if (!appInfo) {
    throw new Error(
      "No se pudieron leer los datos de la ficha en Google Play Store."
    );
  }

  const title = decodeHtmlEntities(String(appInfo?.[0]?.[0] || "").trim());
  const developer = decodeHtmlEntities(
    String(appInfo?.[37]?.[0] || appInfo?.[68]?.[0] || "").trim()
  );

  const priceMicros = Number(
    appInfo?.[57]?.[0]?.[0]?.[0]?.[0]?.[1]?.[0]?.[0] || 0
  );
  const priceFormatted = String(
    appInfo?.[57]?.[0]?.[0]?.[0]?.[0]?.[1]?.[0]?.[2] || ""
  ).trim();
  const isPaid =
    priceMicros > 0 ||
    Boolean(
      priceFormatted && !/^(\$?0(\.0+)?|free)$/i.test(priceFormatted)
    );

  const rawVersion = String(appInfo?.[140]?.[0]?.[0]?.[0] || "").trim();
  const version = /^varies with device$/i.test(rawVersion) ? "" : rawVersion;

  const updatedTs = Number(appInfo?.[145]?.[0]?.[1]?.[0] || 0);
  const updatedText = String(appInfo?.[145]?.[0]?.[0] || "").trim();
  let lastUpdate = "";
  if (Number.isFinite(updatedTs) && updatedTs > 0) {
    lastUpdate = formatNaplDate(new Date(updatedTs * 1000).toISOString());
  } else if (updatedText) {
    const parsedDate = Date.parse(updatedText);
    if (!Number.isNaN(parsedDate)) {
      lastUpdate = formatNaplDate(new Date(parsedDate).toISOString());
    }
  }

  return {
    provider: "playstore",
    syncProvider: "playstore",
    syncTarget: packageId,
    status: "ok",
    moved: false,
    archived: false,
    githubRepo: "",
    repoUrl: storeUrl,
    storeUrl,
    recommendedUrl: storeUrl,
    project: title || packageId,
    developer,
    version,
    lastUpdate,
    link: isPaid ? "Paid (Playstore)" : "Free (Playstore)",
    checkedAt: new Date().toISOString(),
  };
}

export async function inspectPortSource(rawInput, env = {}) {
  const value = String(rawInput || "").trim();
  if (!value) throw new Error("Ingresá una URL de GitHub, GitLab, Gitea/Codeberg o Play Store.");
  if (parsePlayStorePackage(value)) return inspectPlayStoreApp(value);
  if (parseGithubRepo(value)) return inspectGithubRepo(value, env);
  if (parseGitlabProject(value)) return inspectGitlabProject(value, env);
  if (parseGiteaRepo(value)) return inspectGiteaRepo(value, env);
  if (parseGiteaRepo(value, { allowAnyHost: true })) {
    try {
      return await inspectGiteaRepo(value, env, { allowAnyHost: true });
    } catch {
      if (parseGitlabProject(value, { allowAnyHost: true })) {
        return inspectGitlabProject(value, env, { allowAnyHost: true });
      }
    }
  }
  if (parseGitlabProject(value, { allowAnyHost: true })) {
    return inspectGitlabProject(value, env, { allowAnyHost: true });
  }
  throw new Error(
    "URL no reconocida. Usá enlaces de GitHub, GitLab, Gitea/Codeberg o Google Play Store."
  );
}

function resolveLaunchboxImageUrl(fileName) {
  const clean = String(fileName || "").trim().replace(/^\/+/, "");
  if (!clean) return "";
  if (/^https?:\/\//i.test(clean)) return clean;
  if (clean.startsWith("r2_")) {
    return `https://gamesdb-images.launchbox.gg/${clean}`;
  }
  return `https://images.launchbox-app.com//${clean}`;
}

export async function inspectLaunchboxUrl(rawUrl) {
  let targetUrl;
  try {
    targetUrl = new URL(String(rawUrl || "").trim());
  } catch {
    throw new Error("URL de LaunchBox inválida.");
  }
  if (
    (targetUrl.protocol !== "https:" && targetUrl.protocol !== "http:") ||
    targetUrl.hostname.toLowerCase() !== "gamesdb.launchbox-app.com"
  ) {
    throw new Error("Solo se permiten URLs de gamesdb.launchbox-app.com.");
  }

  const res = await fetchWithTimeout(targetUrl.toString(), {
    headers: {
      "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
      Accept: "text/html,application/xhtml+xml",
    },
  });
  if (!res.ok) throw new Error(`LaunchBox respondió HTTP ${res.status}.`);

  const html = await res.text();
  let name = "";
  let year = "";
  let genre = "";
  let description = "";
  let coverUrl = "";
  let developer = "";

  const nuxtMatch = html.match(
    /<script[^>]+id=["']__NUXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i
  );
  if (nuxtMatch) {
    try {
      // LaunchBox's Nuxt payload is a devalue-style reference pool. Treating
      // every integer as a reference without memoization can recursively expand
      // the same subtrees many times and exceed Cloudflare Workers' CPU budget.
      // Bound the input and traversal so a large or cyclic payload stays cheap.
      const payload = nuxtMatch[1];
      if (payload.length <= 6_000_000) {
        const pool = JSON.parse(payload);
        const gameIdx = pool.length <= 150_000
          ? pool.findIndex(
              (item) =>
                item &&
                typeof item === "object" &&
                !Array.isArray(item) &&
                "gameGenres" in item &&
                "gameImages" in item
            )
          : -1;
        if (gameIdx >= 0) {
          const resolvedRefs = new Map();
          const resolvingRefs = new Set();
          let remainingNodes = 15_000;

          const resolveVal = (value, depth = 0) => {
            if (depth > 10 || remainingNodes <= 0) return null;
            if (
              typeof value === "number" &&
              Number.isInteger(value) &&
              value >= 0 &&
              value < pool.length
            ) {
              if (resolvedRefs.has(value)) return resolvedRefs.get(value);
              if (resolvingRefs.has(value)) return null;
              remainingNodes--;
              resolvingRefs.add(value);
              const resolved = resolveNode(pool[value], depth + 1);
              resolvingRefs.delete(value);
              resolvedRefs.set(value, resolved);
              return resolved;
            }
            return value;
          };

          const resolveNode = (node, depth = 0) => {
            if (depth > 10 || remainingNodes <= 0) return null;
            remainingNodes--;
            if (Array.isArray(node)) {
              return node.slice(0, 500).map((item) => resolveVal(item, depth + 1));
            }
            if (node && typeof node === "object") {
              const out = {};
              for (const [key, value] of Object.entries(node).slice(0, 100)) {
                out[key] = resolveVal(value, depth + 1);
                if (remainingNodes <= 0) break;
              }
              return out;
            }
            return node;
          };

          const rawGame = pool[gameIdx];
          if (rawGame && typeof rawGame === "object") {
            name = String(resolveVal(rawGame.name, 0) || "").trim();
            description = String(resolveVal(rawGame.overview, 0) || "").trim();
            const ym = String(
              resolveVal(rawGame.releaseYear, 0) ||
                resolveVal(rawGame.releaseDate, 0) ||
                ""
            ).match(/\b(19\d\d|20\d\d)\b/);
            if (ym) year = ym[1];

            const genres = resolveVal(rawGame.gameGenres, 0);
            if (Array.isArray(genres) && genres.length) {
              genre = genres
                .map((g) => String(g?.name || "").trim())
                .filter(Boolean)
                .slice(0, 2)
                .join(", ");
            }
            const devs = resolveVal(rawGame.gameDevelopers, 0);
            if (Array.isArray(devs) && devs.length) {
              developer = String(devs[0]?.name || "").trim();
            }
            const images = resolveVal(rawGame.gameImages, 0);
            if (Array.isArray(images) && images.length) {
              const preferred =
                images.find((img) =>
                  /box\s*-\s*front/i.test(String(img?.imageTypeName || ""))
                ) ||
                images.find((img) =>
                  /fanart|poster|clear logo/i.test(String(img?.imageTypeName || ""))
                ) ||
                images[0];
              if (preferred) {
                coverUrl = resolveLaunchboxImageUrl(
                  preferred.fullGameImageFileName || preferred.imageFileName || ""
                );
              }
            }
          }
        }
      }
    } catch {
      // Fallback below
    }
  }

  if (!name) {
    const h1 = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
    if (h1) name = decodeHtmlEntities(h1[1].replace(/<[^>]+>/g, "")).trim();
  }
  if (!name) {
    const ogTitle = html.match(
      /<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i
    );
    if (ogTitle) {
      name = decodeHtmlEntities(ogTitle[1])
        .replace(/\s*-\s*LaunchBox Games Database\s*$/i, "")
        .trim();
    }
  }
  if (!name) {
    const titleTag = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    if (titleTag) {
      name = decodeHtmlEntities(titleTag[1].replace(/<[^>]+>/g, ""))
        .replace(/\s*-\s*LaunchBox Games Database\s*$/i, "")
        .trim();
    }
  }
  if (!description) {
    const metaDesc = html.match(
      /<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["']/i
    );
    if (metaDesc) description = decodeHtmlEntities(metaDesc[1]).trim();
  }
  if (!year) {
    const timeMatch = html.match(
      /<time[^>]*datetime=["']([^"']+)["']/i
    );
    const ym = timeMatch && timeMatch[1].match(/\b(19\d\d|20\d\d)\b/);
    if (ym) year = ym[1];
  }
  if (!coverUrl) {
    const ogImg = html.match(
      /<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i
    );
    if (ogImg) coverUrl = ogImg[1].trim();
  }

  if (!name) {
    throw new Error("No se pudieron leer los datos de esa ficha de LaunchBox.");
  }

  return {
    name,
    year,
    genre,
    description: description.replace(/\r\n/g, "\n").trim(),
    coverUrl,
    developer,
    launchboxUrl: targetUrl.toString(),
  };
}

export function extractSteamAppId(rawInput) {
  const raw = String(rawInput || "").trim();
  if (/^\d{1,10}$/.test(raw)) return raw;
  const match = raw.match(/store\.steampowered\.com\/app\/(\d{1,10})/i);
  if (match) return match[1];
  const pathMatch = raw.match(/\/steam\/apps\/(\d{1,10})\//i);
  return pathMatch ? pathMatch[1] : "";
}

export async function inspectSteamApp(rawInput, env = {}) {
  const appId = extractSteamAppId(rawInput);
  if (!appId) {
    throw new Error("Ingresá una URL de Steam o AppID numérico válido.");
  }

  const steamUrl = `https://store.steampowered.com/app/${appId}`;
  let name = "";
  let year = "";
  let genre = "";
  let description = "";
  let developer = "";

  const browseInput = JSON.stringify({
    ids: [{ appid: Number(appId) }],
    context: { country_code: "US" },
    data_request: { include_assets: true },
  });

  const [detailsOutcome, browseOutcome] = await Promise.allSettled([
    fetchWithTimeout(
      `https://store.steampowered.com/api/appdetails?appids=${encodeURIComponent(
        appId
      )}&l=english&cc=US`
    ),
    fetchWithTimeout(
      `https://api.steampowered.com/IStoreBrowseService/GetItems/v1/?input_json=${encodeURIComponent(
        browseInput
      )}`
    ),
  ]);

  if (detailsOutcome.status === "fulfilled" && detailsOutcome.value.ok) {
    const detailsPayload = await detailsOutcome.value.json().catch(() => ({}));
    const entry = detailsPayload?.[appId];
    if (entry?.success && entry.data) {
      const d = entry.data;
      name = String(d.name || "").trim();
      description = decodeHtmlEntities(
        String(d.short_description || "").replace(/<[^>]+>/g, " ")
      )
        .replace(/\s+/g, " ")
        .trim();
      if (Array.isArray(d.genres) && d.genres.length) {
        genre = d.genres
          .map((g) => String(g?.description || "").trim())
          .filter(Boolean)
          .slice(0, 2)
          .join(", ");
      }
      if (Array.isArray(d.developers) && d.developers.length) {
        developer = String(d.developers[0] || "").trim();
      }
      const ym = String(d.release_date?.date || "").match(
        /\b(19\d\d|20\d\d)\b/
      );
      if (ym) year = ym[1];
    }
  }

  const candidates = [];
  if (browseOutcome.status === "fulfilled" && browseOutcome.value.ok) {
    const browsePayload = await browseOutcome.value.json().catch(() => ({}));
    const assets = browsePayload?.response?.store_items?.[0]?.assets;
    if (assets) {
      const format = String(
        assets.asset_url_format || `steam/apps/${appId}/\${FILENAME}`
      );
      for (const file of [
        assets.library_capsule_2x,
        assets.library_capsule,
        assets.library_600x900_2x,
        assets.library_600x900,
      ].filter(Boolean)) {
        candidates.push(
          `https://shared.akamai.steamstatic.com/store_item_assets/${format.replace(
            "${FILENAME}",
            file
          )}`
        );
      }
    }
  }

  candidates.push(
    `https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/${appId}/library_600x900.jpg`,
    `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${appId}/library_600x900_2x.jpg`,
    `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${appId}/library_600x900.jpg`,
    `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${appId}/library_capsule_2x.jpg`,
    `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${appId}/library_capsule.jpg`,
    `https://cdn.cloudflare.steamstatic.com/steam/apps/${appId}/library_600x900.jpg`
  );

  const uniqueCandidates = [...new Set(candidates)];
  const candidateChecks = await Promise.all(
    uniqueCandidates.map(async (url) => {
      try {
        const check = await fetchWithTimeout(url, { method: "HEAD" }, 4000);
        const ct = String(check.headers.get("content-type") || "").toLowerCase();
        return check.ok && ct.startsWith("image/") ? url : "";
      } catch {
        return "";
      }
    })
  );
  let coverUrl = candidateChecks.find(Boolean) || "";

  if (!coverUrl && env.STEAMGRIDDB_API_KEY) {
    try {
      const headers = { Authorization: `Bearer ${env.STEAMGRIDDB_API_KEY}` };
      const gameRes = await fetchWithTimeout(
        `https://www.steamgriddb.com/api/v2/games/steam/${encodeURIComponent(
          appId
        )}`,
        { headers }
      );
      if (gameRes.ok) {
        const gameData = await gameRes.json().catch(() => ({}));
        const sgdbId = gameData?.data?.id;
        if (sgdbId) {
          const gridsRes = await fetchWithTimeout(
            `https://www.steamgriddb.com/api/v2/grids/game/${sgdbId}?dimensions=600x900,342x482&types=static`,
            { headers }
          );
          if (gridsRes.ok) {
            const gridsData = await gridsRes.json().catch(() => ({}));
            const firstGrid = Array.isArray(gridsData?.data)
              ? gridsData.data.find((g) => g?.url)
              : null;
            if (firstGrid?.url) coverUrl = String(firstGrid.url);
          }
        }
      }
    } catch {
      // Optional SteamGridDB fallback
    }
  }

  if (!name) {
    throw new Error(`No se encontraron datos de Steam para AppID ${appId}.`);
  }

  return {
    appId,
    name,
    year,
    genre,
    description,
    coverUrl,
    developer,
    steamUrl,
  };
}

export async function inspectItchPage(rawUrl) {
  let target;
  try {
    target = new URL(String(rawUrl || "").trim());
  } catch {
    throw new Error("URL de itch.io inválida.");
  }
  const host = target.hostname.toLowerCase();
  if (
    target.protocol !== "https:" ||
    !(host === "itch.io" || host.endsWith(".itch.io"))
  ) {
    throw new Error("Solo se permiten páginas HTTPS de itch.io.");
  }
  const response = await fetchWithTimeout(target.toString(), {
    headers: {
      "User-Agent": "Mozilla/5.0 NAPL metadata lookup",
      Accept: "text/html,application/xhtml+xml",
    },
  });
  if (!response.ok) {
    throw new Error(`itch.io respondió HTTP ${response.status}.`);
  }
  const html = await response.text();
  const readMeta = (pattern) => {
    const match = html.match(pattern);
    return match ? decodeHtmlEntities(match[1]).trim() : "";
  };
  const name =
    readMeta(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i) ||
    decodeHtmlEntities(
      (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || "").replace(/<[^>]+>/g, "")
    ).trim();
  if (!name) {
    throw new Error("No se pudo obtener el título de itch.io.");
  }
  return {
    name,
    coverUrl: readMeta(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i),
    description: readMeta(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["']/i),
    itchUrl: target.toString(),
  };
}

const SCRAPE_BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

function cleanScrapedText(value) {
  return decodeHtmlEntities(
    String(value || "")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
  ).trim();
}

function extractScrapedYear(value) {
  const match = String(value || "").match(/\b(19\d{2}|20\d{2})\b/);
  return match ? match[1] : "";
}

function resolveScrapedUrl(raw, baseUrl) {
  const value = String(raw || "").trim();
  if (!value) return "";
  try {
    return new URL(value, baseUrl).toString();
  } catch {
    return "";
  }
}

export async function inspectMyAbandonwareUrl(rawUrl) {
  let target;
  try {
    target = new URL(String(rawUrl || "").trim());
  } catch {
    throw new Error("URL de My Abandonware inválida.");
  }
  const host = target.hostname.toLowerCase();
  if (
    (target.protocol !== "https:" && target.protocol !== "http:") ||
    !(host === "myabandonware.com" || host === "www.myabandonware.com")
  ) {
    throw new Error("Solo se permiten páginas de myabandonware.com.");
  }
  if (!/^\/game\/[^/?#]+/i.test(target.pathname)) {
    throw new Error("Usá el enlace directo a la ficha de un juego en My Abandonware (/game/...).");
  }

  const response = await fetchWithTimeout(target.toString(), {
    headers: {
      "User-Agent": SCRAPE_BROWSER_UA,
      Accept: "text/html,application/xhtml+xml",
    },
  });
  if (!response.ok) {
    throw new Error(`My Abandonware respondió HTTP ${response.status}.`);
  }
  const html = await response.text();
  const ldBlocks = [
    ...html.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi),
  ];
  let videoGame = null;
  for (const block of ldBlocks) {
    try {
      const parsed = JSON.parse(block[1]);
      if (parsed && parsed["@type"] === "VideoGame") {
        videoGame = parsed;
        break;
      }
    } catch {
      // Ignore malformed JSON-LD blocks
    }
  }

  const readMeta = (attrName, attrValue) => {
    const escaped = attrValue.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re1 = new RegExp(`<meta[^>]+${attrName}=["']${escaped}["'][^>]+content=["']([^"']+)["']`, "i");
    const re2 = new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+${attrName}=["']${escaped}["']`, "i");
    const match = html.match(re1) || html.match(re2);
    return match ? decodeHtmlEntities(match[1]).trim() : "";
  };

  const name =
    cleanScrapedText(videoGame?.name) ||
    cleanScrapedText(readMeta("property", "og:title")).replace(/\s*-\s*My Abandonware.*$/i, "") ||
    cleanScrapedText(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || "").replace(
      /\s*\(.*?\)\s*-\s*My Abandonware.*$/i,
      ""
    );

  if (!name) {
    throw new Error("No se pudo obtener el título desde My Abandonware.");
  }

  const rawGenre = Array.isArray(videoGame?.genre)
    ? videoGame.genre.filter(Boolean).slice(0, 2).join(", ")
    : String(videoGame?.genre || "");
  const extractEntityName = (entity) => {
    if (!entity) return "";
    if (typeof entity === "string") return entity;
    if (Array.isArray(entity)) return extractEntityName(entity[0]);
    return entity.name || "";
  };
  const developer = cleanScrapedText(
    extractEntityName(videoGame?.author) || extractEntityName(videoGame?.publisher)
  );
  const rawCover =
    (typeof videoGame?.image === "string" ? videoGame.image : videoGame?.image?.url) ||
    readMeta("property", "og:image");
  const description = cleanScrapedText(
    videoGame?.description || readMeta("name", "description") || readMeta("property", "og:description")
  );

  return {
    name,
    year: extractScrapedYear(videoGame?.datePublished),
    genre: cleanScrapedText(rawGenre),
    description,
    coverUrl: resolveScrapedUrl(rawCover, target.toString()),
    developer,
  };
}

export async function inspectDedomilUrl(rawUrl) {
  let target;
  try {
    target = new URL(String(rawUrl || "").trim());
  } catch {
    throw new Error("URL de Dedomil inválida.");
  }
  const host = target.hostname.toLowerCase();
  if (
    (target.protocol !== "https:" && target.protocol !== "http:") ||
    !(host === "dedomil.net" || host === "www.dedomil.net")
  ) {
    throw new Error("Solo se permiten páginas de dedomil.net.");
  }
  const idMatch = target.pathname.match(/^\/games\/(\d+)(?:\/(screens|screen\/\d+))?\/?$/i);
  if (!idMatch) {
    throw new Error("Usá el enlace a un juego de Dedomil (/games/<id>/screens o /games/<id>/screen/<n>).");
  }
  const gameId = idMatch[1];
  const subPath = (idMatch[2] || "").toLowerCase();
  const baseOrigin = "http://dedomil.net";

  let detailUrl = `${baseOrigin}/games/${gameId}/screens`;
  let detailHtml = "";
  if (subPath.startsWith("screen/")) {
    detailUrl = `${baseOrigin}/games/${gameId}/${subPath}`;
    const res = await fetchWithTimeout(detailUrl, {
      headers: { "User-Agent": SCRAPE_BROWSER_UA, Accept: "text/html,application/xhtml+xml" },
    });
    if (!res.ok) throw new Error(`Dedomil respondió HTTP ${res.status}.`);
    detailHtml = await res.text();
  } else {
    const screensUrl = `${baseOrigin}/games/${gameId}/screens`;
    const screensRes = await fetchWithTimeout(screensUrl, {
      headers: { "User-Agent": SCRAPE_BROWSER_UA, Accept: "text/html,application/xhtml+xml" },
    });
    if (!screensRes.ok) throw new Error(`Dedomil respondió HTTP ${screensRes.status}.`);
    const screensHtml = await screensRes.text();
    const subMatch = screensHtml.match(new RegExp(`href=["'](/games/${gameId}/screen/\\d+)["']`, "i"));
    if (subMatch) {
      detailUrl = `${baseOrigin}${subMatch[1]}`;
      const detailRes = await fetchWithTimeout(detailUrl, {
        headers: { "User-Agent": SCRAPE_BROWSER_UA, Accept: "text/html,application/xhtml+xml" },
      });
      if (!detailRes.ok) throw new Error(`Dedomil respondió HTTP ${detailRes.status}.`);
      detailHtml = await detailRes.text();
    } else {
      detailHtml = screensHtml;
    }
  }

  const text = cleanScrapedText(
    detailHtml
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
  );
  const titleMatch = detailHtml.match(
    /<title[^>]*>Download\s+(.+?)\s+(?:\d+x\d+\s+)?Java Game/i
  );
  const fallbackTitle = detailHtml.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || "";
  const name = cleanScrapedText(titleMatch?.[1] || fallbackTitle);
  if (!name) {
    throw new Error("No se pudo obtener el título desde Dedomil.");
  }

  const developer = cleanScrapedText(
    (text.match(/Vendor\s*:\s*([^]+?)\s+(?:Description|Added|Downloads)\s*:/i) || [])[1] || ""
  );
  const addedRaw = (text.match(/Added\s*:\s*(\d{2}\.\d{2}\.\d{4})/i) || [])[1] || "";
  const description = cleanScrapedText(
    (text.match(
      /Description\s*:\s*([\s\S]+?)(?:supplied by\b|The game's characteristics\b|Nokia\b|JAD\s*\|)/i
    ) || [])[1] || ""
  );
  const screenMatch = detailHtml.match(/<img[^>]+src=["'](\/hry_scr\/[^"']+)["']/i);
  const coverUrl = screenMatch ? `${baseOrigin}${screenMatch[1]}` : "";

  return {
    name,
    year: extractScrapedYear(addedRaw),
    genre: "",
    description,
    coverUrl,
    developer,
  };
}

export async function inspectJavagamesUrl(rawUrl) {
  let target;
  try {
    target = new URL(String(rawUrl || "").trim());
  } catch {
    throw new Error("URL de JavaGames.cc inválida.");
  }
  const host = target.hostname.toLowerCase();
  if (
    (target.protocol !== "https:" && target.protocol !== "http:") ||
    !(host === "javagames.cc" || host === "www.javagames.cc")
  ) {
    throw new Error("Solo se permiten páginas de javagames.cc.");
  }
  const playMatch = target.pathname.match(/^\/play\/(\d+)\/?$/i);
  if (!playMatch) {
    throw new Error("Usá el enlace directo a un juego de JavaGames.cc (/play/<id>).");
  }
  const playId = playMatch[1];
  const playPath = `/play/${playId}`;
  const playUrl = `https://javagames.cc${playPath}`;

  const response = await fetchWithTimeout(playUrl, {
    headers: { "User-Agent": SCRAPE_BROWSER_UA, Accept: "text/html,application/xhtml+xml" },
  });
  if (!response.ok) {
    throw new Error(`JavaGames.cc respondió HTTP ${response.status}.`);
  }
  const html = await response.text();
  const titleMatch = html.match(/<title[^>]*>\s*Play\s+(.+?)\s+online\s*<\/title>/i);
  const h1Match = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  const h1Text = cleanScrapedText(h1Match?.[1] || "");
  const name = cleanScrapedText(
    titleMatch?.[1] || (/^starting midlet/i.test(h1Text) ? "" : h1Text)
  );
  if (!name) {
    throw new Error("No se pudo obtener el título desde JavaGames.cc.");
  }

  let coverUrl = "";
  let genre = "";
  const firstChar = name.trim()[0]?.toLowerCase() || "";
  const letterParam = /^[a-z0-9]$/.test(firstChar) ? firstChar : "";
  const cardRe =
    /<a\s+href=["'](\/play\/\d+)["'][^>]*>[\s\S]*?background-image:\s*url\(["']?([^"')]+)["']?\)[\s\S]*?<p[^>]*>([^<]+)<\/p>\s*<p[^>]*>([^<]*)<\/p>\s*<\/div>\s*<\/a>/gi;

  const findCardInPage = async (page) => {
    const listUrl = `https://javagames.cc/p/${page}?g=&t=${encodeURIComponent(letterParam)}`;
    const res = await fetchWithTimeout(listUrl, {
      headers: { "User-Agent": SCRAPE_BROWSER_UA, Accept: "text/html" },
    });
    if (!res.ok) return { empty: true, match: null };
    const listHtml = await res.text();
    let count = 0;
    for (const m of listHtml.matchAll(cardRe)) {
      count += 1;
      if (m[1].toLowerCase() === playPath.toLowerCase()) {
        return {
          empty: false,
          match: {
            name: cleanScrapedText(m[3]),
            genre: cleanScrapedText(m[4]),
            coverUrl: resolveScrapedUrl(m[2], "https://javagames.cc"),
          },
        };
      }
    }
    return { empty: count === 0, match: null };
  };

  for (let page = 1; page <= 12; page += 3) {
    const batch = await Promise.all(
      [page, page + 1, page + 2]
        .filter((p) => p <= 12)
        .map((p) => findCardInPage(p).catch(() => ({ empty: true, match: null })))
    );
    const hit = batch.find((entry) => entry.match)?.match;
    if (hit) {
      coverUrl = hit.coverUrl;
      genre = hit.genre;
      break;
    }
    if (batch.some((entry) => entry.empty)) break;
  }

  return {
    name,
    year: "",
    genre,
    description: "",
    coverUrl,
    developer: "",
  };
}


const COVER_IMPORT_MAX_BYTES = 8 * 1024 * 1024;
const ALLOWED_RASTER_IMAGE_MIME_RE = /^image\/(?:jpeg|jpg|png|webp|gif|avif|bmp|x-icon|vnd\.microsoft\.icon)$/i;

function assertPublicImageUrl(rawUrl) {
  let target;
  try {
    target = new URL(String(rawUrl || "").trim());
  } catch {
    const err = new Error("URL de imagen inválida.");
    err.status = 400;
    throw err;
  }
  if (target.protocol !== "https:" && target.protocol !== "http:") {
    const err = new Error("Solo se permiten URLs HTTP o HTTPS.");
    err.status = 400;
    throw err;
  }
  const host = target.hostname.toLowerCase();
  if (
    !host ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host === "0.0.0.0" ||
    host.startsWith("127.") ||
    host.startsWith("10.") ||
    host.startsWith("192.168.") ||
    host.startsWith("169.254.") ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
    host === "::1" ||
    host.startsWith("[::1]") ||
    host.startsWith("fc") ||
    host.startsWith("fd") ||
    host.startsWith("fe80")
  ) {
    const err = new Error("Host de imagen no permitido.");
    err.status = 400;
    throw err;
  }
  return target;
}

export async function importRemoteCoverImage(rawUrl) {
  let currentUrl = assertPublicImageUrl(rawUrl).toString();
  let response = null;

  for (let hop = 0; hop <= 4; hop++) {
    response = await fetchWithTimeout(
      currentUrl,
      {
        headers: {
          "User-Agent": "NAPL-Cover-Importer/1.0",
          Accept: "image/webp,image/png,image/jpeg,image/avif,image/gif,*/*;q=0.5",
        },
        redirect: "manual",
      },
      12000
    );
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (!location || hop === 4) {
        throw new Error("Demasiadas redirecciones al descargar la imagen.");
      }
      currentUrl = assertPublicImageUrl(new URL(location, currentUrl).toString()).toString();
      continue;
    }
    break;
  }

  if (!response || !response.ok) {
    throw new Error(`El servidor de la imagen respondió HTTP ${response?.status || "error"}.`);
  }

  const rawType = String(response.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
  if (!ALLOWED_RASTER_IMAGE_MIME_RE.test(rawType)) {
    const err = new Error("La URL no devolvió una imagen raster válida (PNG, JPG, WebP, GIF o AVIF).");
    err.status = 400;
    throw err;
  }

  const contentLength = Number(response.headers.get("content-length") || 0);
  if (contentLength > COVER_IMPORT_MAX_BYTES) {
    const err = new Error("La imagen supera el máximo permitido de 8 MB.");
    err.status = 400;
    throw err;
  }

  const buffer = Buffer.from(await response.arrayBuffer());
  if (!buffer.length || buffer.length > COVER_IMPORT_MAX_BYTES) {
    const err = new Error("Tamaño de imagen inválido o superior a 8 MB.");
    err.status = 400;
    throw err;
  }

  const mimeType = rawType === "image/jpg" ? "image/jpeg" : rawType;
  const base64 = buffer.toString("base64");
  return {
    mimeType,
    base64,
    dataUrl: `data:${mimeType};base64,${base64}`,
    sourceUrl: currentUrl,
    bytesLength: buffer.length,
  };
}

const WATCHER_SOURCE_MAX_BYTES = 2 * 1024 * 1024;

async function fetchPublicTextSafe(rawUrl) {
  let currentUrl = assertPublicImageUrl(rawUrl).toString();
  let response = null;
  for (let hop = 0; hop <= 4; hop++) {
    response = await fetchWithTimeout(
      currentUrl,
      {
        headers: {
          "User-Agent": "NAPL-Watcher/1.0",
          Accept: "text/plain, text/markdown, application/json, */*;q=0.5",
        },
        redirect: "manual",
      },
      12000
    );
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (!location || hop === 4) {
        throw new Error("Demasiadas redirecciones al leer la fuente.");
      }
      currentUrl = assertPublicImageUrl(new URL(location, currentUrl).toString()).toString();
      continue;
    }
    break;
  }
  if (!response || !response.ok) {
    const err = new Error(`HTTP ${response?.status || "error"} al leer ${currentUrl}`);
    err.status = response?.status || 502;
    throw err;
  }
  const buf = Buffer.from(await response.arrayBuffer());
  if (buf.length > WATCHER_SOURCE_MAX_BYTES) {
    const err = new Error("El archivo remoto supera el máximo permitido de 2 MB.");
    err.status = 400;
    throw err;
  }
  return {
    url: currentUrl,
    text: buf.toString("utf8"),
    contentType: String(response.headers.get("content-type") || "text/plain"),
  };
}

export async function fetchWatcherSourceText(rawUrl, env = {}) {
  const value = String(rawUrl || "").trim();
  if (!value) {
    const err = new Error("Falta la URL de la fuente.");
    err.status = 400;
    throw err;
  }
  assertPublicImageUrl(value);

  const gitea = parseGiteaRepo(value, { allowAnyHost: false });
  if (gitea && new URL(value).pathname.replace(/^\/+|\/+$/g, "").split("/").length <= 2) {
    const { res: repoRes, data: repoData } = await gtFetch(
      gitea.origin,
      `/repos/${encodeURIComponent(gitea.owner)}/${encodeURIComponent(gitea.repo)}`,
      env
    );
    if (!repoRes.ok || !repoData || typeof repoData !== "object") {
      throw new Error(`No se pudo consultar el repositorio ${gitea.fullName} (HTTP ${repoRes.status}).`);
    }
    const canonFull = String(repoData.full_name || gitea.fullName);
    const branch = encodeURIComponent(String(repoData.default_branch || "main"));
    const candidates = [".github/README.md", "README.md", "readme.md"];
    for (const filePath of candidates) {
      try {
        const rawCandidate = `${gitea.origin}/${canonFull}/raw/branch/${branch}/${filePath}`;
        const out = await fetchPublicTextSafe(rawCandidate);
        if (out.text && out.text.trim()) {
          return { ...out, urlHint: filePath };
        }
      } catch {
        // Try next candidate
      }
    }
    throw new Error(`No se encontró README.md ni .github/README.md en ${canonFull}.`);
  }

  const gitlab = parseGitlabProject(value);
  if (gitlab && new URL(value).pathname.replace(/^\/+|\/+$/g, "").split("/").length <= 2) {
    const encoded = encodeURIComponent(gitlab.projectPath);
    const { res: projRes, data: projData } = await glFetch(gitlab.origin, `/projects/${encoded}`, env);
    if (!projRes.ok || !projData) {
      throw new Error(`No se pudo consultar ${gitlab.projectPath} en GitLab (HTTP ${projRes.status}).`);
    }
    const canonPath = String(projData.path_with_namespace || gitlab.projectPath);
    const branch = encodeURIComponent(String(projData.default_branch || "main"));
    for (const filePath of ["README.md", ".github/README.md", "readme.md"]) {
      try {
        const rawCandidate = `${gitlab.origin}/${canonPath}/-/raw/${branch}/${filePath}`;
        const out = await fetchPublicTextSafe(rawCandidate);
        if (out.text && out.text.trim()) {
          return { ...out, urlHint: filePath };
        }
      } catch {
        // Try next candidate
      }
    }
    throw new Error(`No se encontró README.md en ${canonPath}.`);
  }

  const out = await fetchPublicTextSafe(value);
  return { ...out, urlHint: out.url };
}


function resolveNextPortLink(port, info) {
  const current = String(port.link || "");
  const shouldReplace =
    current === "Repo Down" ||
    current === "App Down" ||
    !current ||
    /github|gitlab|gitea|codeberg|play\s*store|playstore/i.test(current);
  return shouldReplace ? info.link : port.link;
}

function resolveNextPortUrl(port, syncInfo, info) {
  const currentUrl = port.url;
  if (syncInfo.provider === "github") {
    const parsed = parseGithubRepo(currentUrl);
    if (
      !currentUrl ||
      info.moved ||
      (parsed && info.apkUrl && /\/releases\/|github\.com/i.test(currentUrl))
    ) {
      return info.repoUrl;
    }
    return currentUrl;
  }
  if (syncInfo.provider === "gitlab") {
    const parsed = parseGitlabProject(currentUrl, { allowAnyHost: true });
    if (
      !currentUrl ||
      info.moved ||
      (parsed && info.apkUrl && /\/releases\/|gitlab\./i.test(currentUrl))
    ) {
      return info.apkUrl || info.repoUrl;
    }
    return currentUrl;
  }
  if (syncInfo.provider === "gitea") {
    const parsed = parseGiteaRepo(currentUrl, { allowAnyHost: true });
    if (
      !currentUrl ||
      info.moved ||
      (parsed && info.apkUrl && /\/releases\//i.test(currentUrl))
    ) {
      return parsed && info.apkUrl && /\/releases\//i.test(currentUrl || "")
        ? info.apkUrl
        : info.repoUrl;
    }
    return currentUrl;
  }
  if (syncInfo.provider === "playstore" && !currentUrl) {
    return info.storeUrl;
  }
  return currentUrl;
}

function applyPortDownState(port, syncInfo, info, now) {
  const downLabel = syncInfo.provider === "playstore" ? "App Down" : "Repo Down";
  const currentLink = String(port.link || "").trim();
  // Preserve intentional labels such as "Mirror" or "Free (Dev Site)".
  const nextLink =
    !currentLink || /^(repo|app)\s*down$/i.test(currentLink)
      ? downLabel
      : currentLink;
  const changed =
    port.githubStatus !== "down" ||
    port.link !== nextLink ||
    port.syncProvider !== syncInfo.provider ||
    port.syncTarget !== syncInfo.target;
  Object.assign(port, {
    githubRepo: syncInfo.githubRepo || "",
    syncProvider: syncInfo.provider,
    syncTarget: syncInfo.target,
    githubStatus: "down",
    link: nextLink,
    lastCheckedAt: now,
  });
  return {
    portId: port.portId,
    gameSlug: port.gameSlug || "",
    project: port.project,
    provider: syncInfo.provider,
    syncTarget: syncInfo.target,
    githubRepo: syncInfo.githubRepo,
    status: "down",
    changed,
    message: info.error,
  };
}

async function fetchPortSourceInfo(syncInfo, env) {
  if (syncInfo.provider === "playstore") {
    return inspectPlayStoreApp(syncInfo.target);
  }
  if (syncInfo.provider === "gitlab") {
    const target = /^https?:\/\//i.test(syncInfo.target)
      ? syncInfo.target
      : `https://gitlab.com/${syncInfo.target.replace(/^\/+/, "")}`;
    return inspectGitlabProject(target, env, { allowAnyHost: true });
  }
  if (syncInfo.provider === "gitea") {
    return inspectGiteaRepo(syncInfo.target, env, { allowAnyHost: true });
  }
  return inspectGithubRepo(syncInfo.target, env);
}

export async function syncSinglePortWithSource(env, port) {
  const syncInfo = resolvePortSyncTarget(port);
  if (!syncInfo.provider || !syncInfo.target) {
    return {
      portId: port.portId,
      status: "skipped",
      reason: "Sin fuente sincronizable",
      changed: false,
    };
  }

  const now = new Date().toISOString();
  const oldVersion = port.version;
  const info = await fetchPortSourceInfo(syncInfo, env);

  if (info.status === "down") {
    return applyPortDownState(port, syncInfo, info, now);
  }

  const nextVersion = info.version || port.version;
  const nextLastUpdate = info.lastUpdate || port.lastUpdate;
  const nextLink = resolveNextPortLink(port, info);
  const nextUrl = resolveNextPortUrl(port, syncInfo, info);
  const nextGithubRepo =
    syncInfo.provider === "github" ? info.githubRepo : "";
  const nextSyncTarget = info.syncTarget || syncInfo.target;

  const changed =
    nextVersion !== port.version ||
    nextLastUpdate !== port.lastUpdate ||
    nextGithubRepo !== port.githubRepo ||
    syncInfo.provider !== (port.syncProvider || "") ||
    nextSyncTarget !== (port.syncTarget || "") ||
    nextUrl !== port.url ||
    nextLink !== port.link ||
    port.githubStatus !== info.status;

  Object.assign(port, {
    githubRepo: nextGithubRepo,
    syncProvider: syncInfo.provider,
    syncTarget: nextSyncTarget,
    githubStatus: info.status,
    version: nextVersion,
    lastUpdate: nextLastUpdate,
    url: nextUrl,
    link: nextLink,
    lastCheckedAt: now,
  });

  return {
    portId: port.portId,
    gameSlug: port.gameSlug || "",
    project: port.project || info.project,
    provider: syncInfo.provider,
    syncTarget: nextSyncTarget,
    githubRepo: nextGithubRepo,
    status: info.status,
    changed,
    oldVersion,
    newVersion: nextVersion,
    url: nextUrl,
    lastUpdate: nextLastUpdate,
  };
}
