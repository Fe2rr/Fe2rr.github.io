const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, apikey",
};

const UPSTREAM_TIMEOUT_MS = 9000;
const ANDROID_PKG_RE = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z0-9_]+)+$/;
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

function json(data: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...corsHeaders,
      ...headers,
    },
  });
}

class ClientInputError extends Error {
  status = 400;
}

const githubPermissionCache = new Map<string, { expiresAt: number; allowed: boolean }>();

async function verifyGithubAdminPat(request: Request): Promise<boolean> {
  const authorization = request.headers.get("Authorization") || "";
  const match = authorization.match(/^Bearer\s+(.+)$/i);
  const token = match?.[1]?.trim() || "";
  if (!token || token.length > 512) return false;

  const cached = githubPermissionCache.get(token);
  if (cached && cached.expiresAt > Date.now()) return cached.allowed;

  try {
    const response = await fetch("https://api.github.com/repos/Fe2rr/NAPL-Data", {
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${token}`,
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "NAPL-lookup-metadata",
      },
      signal: AbortSignal.timeout(6000),
    });
    if (!response.ok) return false;
    const repository = await response.json();
    const allowed = repository?.permissions?.push === true || repository?.permissions?.admin === true;
    githubPermissionCache.set(token, { allowed, expiresAt: Date.now() + 5 * 60_000 });
    return allowed;
  } catch {
    return false;
  }
}

function fetchWithTimeout(url: string, init: RequestInit = {}, timeoutMs = UPSTREAM_TIMEOUT_MS) {
  return fetch(url, {
    ...init,
    signal: init.signal ?? AbortSignal.timeout(timeoutMs),
  });
}

function decodeHtmlEntities(str: string): string {
  return String(str || "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/g, "'")
    .replace(/&nbsp;/g, " ");
}

function formatNaplDate(isoDate: string): string {
  if (!isoDate) return "";
  const d = new Date(isoDate);
  if (Number.isNaN(d.getTime())) return "";
  return `${d.getUTCFullYear()}, ${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
}

function resolveLaunchboxImageUrl(fileName: string): string {
  const clean = String(fileName || "").trim().replace(/^\/+/, "");
  if (!clean) return "";
  if (/^https?:\/\//i.test(clean)) return clean;
  if (clean.startsWith("r2_")) {
    return `https://gamesdb-images.launchbox.gg/${clean}`;
  }
  return `https://images.launchbox-app.com//${clean}`;
}

async function inspectLaunchboxUrl(rawUrl: string) {
  let targetUrl: URL;
  try {
    targetUrl = new URL(String(rawUrl || "").trim());
  } catch {
    throw new ClientInputError("URL de LaunchBox inválida.");
  }
  if (
    (targetUrl.protocol !== "https:" && targetUrl.protocol !== "http:") ||
    targetUrl.hostname.toLowerCase() !== "gamesdb.launchbox-app.com"
  ) {
    throw new ClientInputError("Solo se permiten URLs de gamesdb.launchbox-app.com.");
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
      const payload = nuxtMatch[1];
      if (payload.length <= 6_000_000) {
        const pool = JSON.parse(payload);
        const gameIdx =
          Array.isArray(pool) && pool.length <= 150_000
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
          const resolvedRefs = new Map<number, unknown>();
          const resolvingRefs = new Set<number>();
          let remainingNodes = 15_000;

          const resolveVal = (value: unknown, depth = 0): unknown => {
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

          const resolveNode = (node: unknown, depth = 0): unknown => {
            if (depth > 10 || remainingNodes <= 0) return null;
            remainingNodes--;
            if (Array.isArray(node)) {
              return node.slice(0, 500).map((item) => resolveVal(item, depth + 1));
            }
            if (node && typeof node === "object") {
              const out: Record<string, unknown> = {};
              for (const [key, value] of Object.entries(node).slice(0, 100)) {
                out[key] = resolveVal(value, depth + 1);
                if (remainingNodes <= 0) break;
              }
              return out;
            }
            return node;
          };

          const rawGame = pool[gameIdx] as Record<string, unknown>;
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
                .map((g) => String((g as Record<string, unknown>)?.name || "").trim())
                .filter(Boolean)
                .slice(0, 2)
                .join(", ");
            }
            const devs = resolveVal(rawGame.gameDevelopers, 0);
            if (Array.isArray(devs) && devs.length) {
              developer = String((devs[0] as Record<string, unknown>)?.name || "").trim();
            }
            const images = resolveVal(rawGame.gameImages, 0);
            if (Array.isArray(images) && images.length) {
              const list = images as Array<Record<string, unknown>>;
              const preferred =
                list.find((img) =>
                  /box\s*-\s*front/i.test(String(img?.imageTypeName || ""))
                ) ||
                list.find((img) =>
                  /fanart|poster|clear logo/i.test(String(img?.imageTypeName || ""))
                ) ||
                list[0];
              if (preferred) {
                coverUrl = resolveLaunchboxImageUrl(
                  String(preferred.fullGameImageFileName || preferred.imageFileName || "")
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
    const timeMatch = html.match(/<time[^>]*datetime=["']([^"']+)["']/i);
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
    throw new ClientInputError("No se pudieron leer los datos de esa ficha de LaunchBox.");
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

function extractSteamAppId(rawInput: string): string {
  const raw = String(rawInput || "").trim();
  if (/^\d{1,10}$/.test(raw)) return raw;
  const match = raw.match(/store\.steampowered\.com\/app\/(\d{1,10})/i);
  if (match) return match[1];
  const pathMatch = raw.match(/\/steam\/apps\/(\d{1,10})\//i);
  return pathMatch ? pathMatch[1] : "";
}

async function inspectSteamApp(rawInput: string) {
  const appId = extractSteamAppId(rawInput);
  if (!appId) {
    throw new ClientInputError("Ingresá una URL de Steam o AppID numérico válido.");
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
          .map((g: { description?: string }) => String(g?.description || "").trim())
          .filter(Boolean)
          .slice(0, 2)
          .join(", ");
      }
      if (Array.isArray(d.developers) && d.developers.length) {
        developer = String(d.developers[0] || "").trim();
      }
      const ym = String(d.release_date?.date || "").match(/\b(19\d\d|20\d\d)\b/);
      if (ym) year = ym[1];
    }
  }

  const candidates: string[] = [];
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

  const checks = await Promise.all(
    [...new Set(candidates)].map(async (url) => {
      try {
        const check = await fetchWithTimeout(url, { method: "HEAD" }, 4000);
        const ct = String(check.headers.get("content-type") || "").toLowerCase();
        return check.ok && ct.startsWith("image/") ? url : "";
      } catch {
        return "";
      }
    })
  );
  const coverUrl = checks.find(Boolean) || "";

  if (!name) {
    throw new ClientInputError(`No se encontraron datos de Steam para AppID ${appId}.`);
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

async function inspectItchPage(rawUrl: string) {
  let target: URL;
  try {
    target = new URL(String(rawUrl || "").trim());
  } catch {
    throw new ClientInputError("URL de itch.io inválida.");
  }
  const host = target.hostname.toLowerCase();
  if (
    target.protocol !== "https:" ||
    !(host === "itch.io" || host.endsWith(".itch.io"))
  ) {
    throw new ClientInputError("Solo se permiten páginas HTTPS de itch.io.");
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
  const readMeta = (pattern: RegExp) => {
    const match = html.match(pattern);
    return match ? decodeHtmlEntities(match[1]).trim() : "";
  };
  const name =
    readMeta(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i) ||
    decodeHtmlEntities(
      (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || "").replace(/<[^>]+>/g, "")
    ).trim();
  if (!name) {
    throw new ClientInputError("No se pudo obtener el título de itch.io.");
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

function cleanScrapedText(value: unknown) {
  return decodeHtmlEntities(
    String(value || "")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
  ).trim();
}

function extractScrapedYear(value: unknown) {
  const match = String(value || "").match(/\b(19\d{2}|20\d{2})\b/);
  return match ? match[1] : "";
}

function resolveScrapedUrl(raw: unknown, baseUrl: string) {
  const value = String(raw || "").trim();
  if (!value) return "";
  try {
    return new URL(value, baseUrl).toString();
  } catch {
    return "";
  }
}

async function inspectMyAbandonwareUrl(rawUrl: string) {
  let target: URL;
  try {
    target = new URL(String(rawUrl || "").trim());
  } catch {
    throw new ClientInputError("URL de My Abandonware inválida.");
  }
  const host = target.hostname.toLowerCase();
  if (
    (target.protocol !== "https:" && target.protocol !== "http:") ||
    !(host === "myabandonware.com" || host === "www.myabandonware.com")
  ) {
    throw new ClientInputError("Solo se permiten páginas de myabandonware.com.");
  }
  if (!/^\/game\/[^/?#]+/i.test(target.pathname)) {
    throw new ClientInputError("Usá el enlace directo a la ficha de un juego en My Abandonware (/game/...).");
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
  let videoGame: Record<string, unknown> | null = null;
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

  const readMeta = (attrName: string, attrValue: string) => {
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
    throw new ClientInputError("No se pudo obtener el título desde My Abandonware.");
  }

  const rawGenre = Array.isArray(videoGame?.genre)
    ? videoGame.genre.filter(Boolean).slice(0, 2).join(", ")
    : String(videoGame?.genre || "");
  const extractEntityName = (entity: unknown): string => {
    if (!entity) return "";
    if (typeof entity === "string") return entity;
    if (Array.isArray(entity)) return extractEntityName(entity[0]);
    if (typeof entity === "object" && "name" in entity) {
      return String((entity as { name?: unknown }).name || "");
    }
    return "";
  };
  const developer = cleanScrapedText(
    extractEntityName(videoGame?.author) || extractEntityName(videoGame?.publisher)
  );
  const rawImage = videoGame?.image;
  const rawCover =
    (typeof rawImage === "string"
      ? rawImage
      : rawImage && typeof rawImage === "object" && "url" in rawImage
      ? (rawImage as { url?: unknown }).url
      : "") || readMeta("property", "og:image");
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

async function inspectDedomilUrl(rawUrl: string) {
  let target: URL;
  try {
    target = new URL(String(rawUrl || "").trim());
  } catch {
    throw new ClientInputError("URL de Dedomil inválida.");
  }
  const host = target.hostname.toLowerCase();
  if (
    (target.protocol !== "https:" && target.protocol !== "http:") ||
    !(host === "dedomil.net" || host === "www.dedomil.net")
  ) {
    throw new ClientInputError("Solo se permiten páginas de dedomil.net.");
  }
  const idMatch = target.pathname.match(/^\/games\/(\d+)(?:\/(screens|screen\/\d+))?\/?$/i);
  if (!idMatch) {
    throw new ClientInputError("Usá el enlace a un juego de Dedomil (/games/<id>/screens o /games/<id>/screen/<n>).");
  }
  const gameId = idMatch[1];
  const subPath = (idMatch[2] || "").toLowerCase();
  const baseOrigin = "http://dedomil.net";

  let detailHtml = "";
  if (subPath.startsWith("screen/")) {
    const res = await fetchWithTimeout(`${baseOrigin}/games/${gameId}/${subPath}`, {
      headers: { "User-Agent": SCRAPE_BROWSER_UA, Accept: "text/html,application/xhtml+xml" },
    });
    if (!res.ok) throw new Error(`Dedomil respondió HTTP ${res.status}.`);
    detailHtml = await res.text();
  } else {
    const screensRes = await fetchWithTimeout(`${baseOrigin}/games/${gameId}/screens`, {
      headers: { "User-Agent": SCRAPE_BROWSER_UA, Accept: "text/html,application/xhtml+xml" },
    });
    if (!screensRes.ok) throw new Error(`Dedomil respondió HTTP ${screensRes.status}.`);
    const screensHtml = await screensRes.text();
    const subMatch = screensHtml.match(new RegExp(`href=["'](/games/${gameId}/screen/\\d+)["']`, "i"));
    if (subMatch) {
      const detailRes = await fetchWithTimeout(`${baseOrigin}${subMatch[1]}`, {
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
    throw new ClientInputError("No se pudo obtener el título desde Dedomil.");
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

async function inspectJavagamesUrl(rawUrl: string) {
  let target: URL;
  try {
    target = new URL(String(rawUrl || "").trim());
  } catch {
    throw new ClientInputError("URL de JavaGames.cc inválida.");
  }
  const host = target.hostname.toLowerCase();
  if (
    (target.protocol !== "https:" && target.protocol !== "http:") ||
    !(host === "javagames.cc" || host === "www.javagames.cc")
  ) {
    throw new ClientInputError("Solo se permiten páginas de javagames.cc.");
  }
  const playMatch = target.pathname.match(/^\/play\/(\d+)\/?$/i);
  if (!playMatch) {
    throw new ClientInputError("Usá el enlace directo a un juego de JavaGames.cc (/play/<id>).");
  }
  const playPath = `/play/${playMatch[1]}`;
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
    throw new ClientInputError("No se pudo obtener el título desde JavaGames.cc.");
  }

  let coverUrl = "";
  let genre = "";
  const firstChar = name.trim()[0]?.toLowerCase() || "";
  const letterParam = /^[a-z0-9]$/.test(firstChar) ? firstChar : "";
  const cardRe =
    /<a\s+href=["'](\/play\/\d+)["'][^>]*>[\s\S]*?background-image:\s*url\(["']?([^"')]+)["']?\)[\s\S]*?<p[^>]*>([^<]+)<\/p>\s*<p[^>]*>([^<]*)<\/p>\s*<\/div>\s*<\/a>/gi;

  const findCardInPage = async (page: number) => {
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

function parsePlayStorePackage(rawUrl: string) {
  const value = String(rawUrl || "").trim();
  if (!value) return null;
  if (ANDROID_PKG_RE.test(value) && !value.includes("/")) {
    return { packageId: value };
  }
  try {
    const url = new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`);
    const host = url.hostname.toLowerCase();
    if (host !== "play.google.com") return null;
    if (!url.pathname.toLowerCase().startsWith("/store/apps/details")) return null;
    const pkg = String(url.searchParams.get("id") || "").trim();
    if (!ANDROID_PKG_RE.test(pkg)) return null;
    return { packageId: pkg };
  } catch {
    return null;
  }
}

async function inspectPlayStoreApp(appInput: string) {
  const parsed = parsePlayStorePackage(appInput);
  if (!parsed) throw new ClientInputError("URL o ID de Google Play Store inválido.");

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
  let appInfo: unknown[] | null = null;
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
    throw new Error("No se pudieron leer los datos de la ficha en Google Play Store.");
  }

  const title = decodeHtmlEntities(String((appInfo as any)?.[0]?.[0] || "").trim());
  const developer = decodeHtmlEntities(
    String((appInfo as any)?.[37]?.[0] || (appInfo as any)?.[68]?.[0] || "").trim()
  );

  const priceMicros = Number(
    (appInfo as any)?.[57]?.[0]?.[0]?.[0]?.[0]?.[1]?.[0]?.[0] || 0
  );
  const priceFormatted = String(
    (appInfo as any)?.[57]?.[0]?.[0]?.[0]?.[0]?.[1]?.[0]?.[2] || ""
  ).trim();
  const isPaid =
    priceMicros > 0 ||
    Boolean(priceFormatted && !/^(\$?0(\.0+)?|free)$/i.test(priceFormatted));

  const rawVersion = String((appInfo as any)?.[140]?.[0]?.[0]?.[0] || "").trim();
  const version = /^varies with device$/i.test(rawVersion) ? "" : rawVersion;

  const updatedTs = Number((appInfo as any)?.[145]?.[0]?.[1]?.[0] || 0);
  const updatedText = String((appInfo as any)?.[145]?.[0]?.[0] || "").trim();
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

function assertPublicHttpUrl(rawUrl: string): URL {
  let target: URL;
  try {
    target = new URL(String(rawUrl || "").trim());
  } catch {
    throw new ClientInputError("URL inválida.");
  }
  if (target.protocol !== "https:" && target.protocol !== "http:") {
    throw new ClientInputError("Solo se permiten URLs HTTP o HTTPS.");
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
    throw new ClientInputError("Host no permitido.");
  }
  return target;
}

const GITLAB_STOP = new Set([
  "-", "blob", "tree", "raw", "commits", "commit", "releases", "tags",
  "issues", "merge_requests", "wikis", "snippets", "packages", "jobs",
  "pipelines", "activity",
]);

function parseGitlabInput(rawUrl: string, allowAnyHost = false) {
  const target = assertPublicHttpUrl(rawUrl);
  const rawHost = target.hostname.toLowerCase();
  const host = rawHost === "www.gitlab.com" ? "gitlab.com" : rawHost;
  const isExplicit =
    host === "gitlab.com" ||
    /^gitlab\./i.test(host) ||
    /\.gitlab\./i.test(host) ||
    target.pathname.includes("/-/");
  if (!allowAnyHost && !isExplicit) return null;
  if (host === "github.com" || host === "www.github.com" || host === "play.google.com") {
    return null;
  }
  const parts: string[] = [];
  for (const seg of target.pathname.split("/").filter(Boolean)) {
    if (GITLAB_STOP.has(seg.toLowerCase())) break;
    parts.push(seg);
  }
  if (parts.length < 2) return null;
  if (["explore", "users", "dashboard", "admin", "help", "api"].includes(parts[0].toLowerCase())) {
    return null;
  }
  parts[parts.length - 1] = parts[parts.length - 1].replace(/\.git$/i, "");
  if (parts.some((p) => !p || p === "." || p === "..")) return null;
  const projectPath = parts.join("/");
  const origin = host === "gitlab.com" ? "https://gitlab.com" : target.origin;
  return {
    origin,
    host,
    namespace: parts.slice(0, -1).join("/"),
    project: parts[parts.length - 1],
    projectPath,
    webUrl: `${origin}/${projectPath}`,
  };
}

const KNOWN_GITEA_HOSTS = new Set([
  "codeberg.org",
  "gitea.com",
  "git.8gramlabs.com",
  "git.eden-emu.dev",
]);

const GITEA_STOP = new Set([
  "releases", "src", "raw", "commits", "commit", "tags", "branches",
  "issues", "pulls", "actions", "packages", "projects", "wiki",
  "activity", "archive", "settings", "compare", "forks", "stars",
  "watchers", "graph",
]);

function parseGiteaInput(rawUrl: string, allowAnyHost = false) {
  const target = assertPublicHttpUrl(rawUrl);
  const host = target.hostname.toLowerCase();
  if (
    host === "github.com" ||
    host === "www.github.com" ||
    host === "gitlab.com" ||
    host === "www.gitlab.com" ||
    host === "play.google.com"
  ) {
    return null;
  }
  const isExplicit =
    KNOWN_GITEA_HOSTS.has(host) ||
    (/^(?:git|gitea|forgejo)\./i.test(host) &&
      host !== "git.sr.ht" &&
      !/^gitlab\./i.test(host));
  if (!allowAnyHost && !isExplicit) return null;
  const parts: string[] = [];
  for (const seg of target.pathname.split("/").filter(Boolean)) {
    if (GITEA_STOP.has(seg.toLowerCase())) break;
    parts.push(seg);
  }
  if (parts.length < 2) return null;
  const owner = parts[0];
  const repo = parts[1].replace(/\.git$/i, "");
  if (
    !owner ||
    !repo ||
    owner === "." ||
    owner === ".." ||
    repo === "." ||
    repo === ".." ||
    ["explore", "user", "admin", "api", "assets", "attachments"].includes(owner.toLowerCase())
  ) {
    return null;
  }
  const fullName = `${owner}/${repo}`;
  return {
    origin: target.origin,
    host,
    owner,
    repo,
    fullName,
    repoUrl: `${target.origin}/${fullName}`,
  };
}

async function inspectGitlabUrl(rawUrl: string, allowAnyHost = false) {
  const parsed = parseGitlabInput(rawUrl, allowAnyHost);
  if (!parsed) throw new ClientInputError("URL de GitLab inválida.");

  const glJson = async (apiPath: string) => {
    const res = await fetchWithTimeout(`${parsed.origin}/api/v4${apiPath}`, {
      headers: { Accept: "application/json", "User-Agent": "NAPL-lookup-metadata" },
    });
    const text = await res.text();
    let data: any = {};
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      data = {};
    }
    return { res, data };
  };

  const encoded = encodeURIComponent(parsed.projectPath);
  const { res: projRes, data: projData } = await glJson(`/projects/${encoded}`);
  if (projRes.status === 404 || projRes.status === 410) {
    return {
      provider: "gitlab",
      syncProvider: "gitlab",
      status: "down",
      syncTarget: parsed.host === "gitlab.com" ? parsed.projectPath : parsed.webUrl,
      githubRepo: "",
      repoUrl: parsed.webUrl,
      error: `Repositorio de GitLab no disponible (HTTP ${projRes.status}).`,
      checkedAt: new Date().toISOString(),
    };
  }
  if (!projRes.ok) {
    throw new Error(projData?.message || `GitLab HTTP ${projRes.status}`);
  }

  const canonicalPath = String(projData.path_with_namespace || parsed.projectPath);
  const canonicalEncoded = encodeURIComponent(canonicalPath);
  const repoUrl = String(projData.web_url || `${parsed.origin}/${canonicalPath}`);
  const moved = canonicalPath.toLowerCase() !== parsed.projectPath.toLowerCase();

  const [rels, tags, commits] = await Promise.all([
    glJson(`/projects/${canonicalEncoded}/releases?per_page=1`),
    glJson(`/projects/${canonicalEncoded}/repository/tags?per_page=1`),
    glJson(`/projects/${canonicalEncoded}/repository/commits?per_page=1`),
  ]);

  const release = rels.res.ok && Array.isArray(rels.data) && rels.data.length > 0 ? rels.data[0] : null;
  const tagFallback = !release && tags.res.ok && Array.isArray(tags.data) && tags.data.length > 0 ? tags.data[0] : null;
  const commitFallback = !release && !tagFallback && commits.res.ok && Array.isArray(commits.data) && commits.data.length > 0 ? commits.data[0] : null;

  const assetLinks: any[] = Array.isArray(release?.assets?.links) ? release.assets.links : [];
  const apkAsset =
    assetLinks.find(
      (l) => /\.apk(?:$|[?#])/i.test(String(l?.name || l?.direct_asset_url || l?.url || "")) && !/debug/i.test(String(l?.name || ""))
    ) ||
    assetLinks.find((l) => /\.apk(?:$|[?#])/i.test(String(l?.name || l?.direct_asset_url || l?.url || "")));
  let apkUrl = String(apkAsset?.direct_asset_url || apkAsset?.url || "").trim();
  if (!apkUrl && release?.description) {
    const mdApk = String(release.description).match(/https?:\/\/[^\s)"']+\.apk/i);
    if (mdApk) apkUrl = mdApk[0];
  }
  const version = String(release?.tag_name || tagFallback?.name || "").trim();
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
    developer: String(projData.namespace?.name || projData.namespace?.full_path || parsed.namespace),
    version,
    lastUpdate: formatNaplDate(updatedIso),
    link: projData.archived ? "Free (Gitlab - Archived)" : "Free (Gitlab)",
    description: String(projData.description || ""),
    checkedAt: new Date().toISOString(),
  };
}

async function inspectGiteaUrl(rawUrl: string, allowAnyHost = false) {
  const parsed = parseGiteaInput(rawUrl, allowAnyHost);
  if (!parsed) throw new ClientInputError("URL de repositorio Gitea/Forgejo inválida.");

  const gtJson = async (apiPath: string) => {
    const res = await fetchWithTimeout(`${parsed.origin}/api/v1${apiPath}`, {
      headers: { Accept: "application/json", "User-Agent": "NAPL-lookup-metadata" },
    });
    const contentType = String(res.headers.get("content-type") || "").toLowerCase();
    const text = await res.text();
    let data: any = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    return { res, data, isJson: contentType.includes("application/json") || data !== null };
  };

  const { res: repoRes, data: repoData, isJson } = await gtJson(
    `/repos/${encodeURIComponent(parsed.owner)}/${encodeURIComponent(parsed.repo)}`
  );

  if (repoRes.status === 404 || repoRes.status === 410) {
    if (!isJson || (repoData && typeof repoData !== "object")) {
      throw new Error("El servidor no expone una API Gitea/Forgejo compatible.");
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
    throw new Error(repoData?.message || `Gitea HTTP ${repoRes.status}`);
  }

  const canonicalFullName = String(repoData.full_name || parsed.fullName);
  const [canonOwner, canonRepo] = canonicalFullName.split("/");
  const ownerSeg = encodeURIComponent(canonOwner || parsed.owner);
  const repoSeg = encodeURIComponent(canonRepo || parsed.repo);
  const repoUrl = String(repoData.html_url || `${parsed.origin}/${canonicalFullName}`).replace(/\/+$/, "");
  const moved = canonicalFullName.toLowerCase() !== parsed.fullName.toLowerCase();

  const [rels, tags, commits] = await Promise.all([
    gtJson(`/repos/${ownerSeg}/${repoSeg}/releases?limit=1`),
    gtJson(`/repos/${ownerSeg}/${repoSeg}/tags?limit=1`),
    gtJson(`/repos/${ownerSeg}/${repoSeg}/commits?limit=1`),
  ]);

  const release = rels.res.ok && Array.isArray(rels.data) && rels.data.length > 0 ? rels.data[0] : null;
  const tagFallback = !release && tags.res.ok && Array.isArray(tags.data) && tags.data.length > 0 ? tags.data[0] : null;
  const commitFallback = !release && !tagFallback && commits.res.ok && Array.isArray(commits.data) && commits.data.length > 0 ? commits.data[0] : null;

  const assets: any[] = Array.isArray(release?.assets) ? release.assets : [];
  const apkAsset =
    assets.find((a) => /\.apk(?:$|[?#])/i.test(String(a?.name || a?.browser_download_url || "")) && !/debug/i.test(String(a?.name || ""))) ||
    assets.find((a) => /\.apk(?:$|[?#])/i.test(String(a?.name || a?.browser_download_url || "")));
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
      (release?.tag_name ? `${repoUrl}/releases/tag/${encodeURIComponent(release.tag_name)}` : repoUrl)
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
      repoData.owner?.full_name || repoData.owner?.login || repoData.owner?.username || parsed.owner
    ).trim(),
    version,
    lastUpdate: formatNaplDate(updatedIso),
    link: repoData.archived ? `Free (${hostLabel} - Archived)` : `Free (${hostLabel})`,
    description: String(repoData.description || ""),
    checkedAt: new Date().toISOString(),
  };
}

const COVER_IMPORT_MAX_BYTES = 8 * 1024 * 1024;
const ALLOWED_RASTER_IMAGE_MIME_RE = /^image\/(?:jpeg|jpg|png|webp|gif|avif|bmp|x-icon|vnd\.microsoft\.icon)$/i;

function bytesToBase64Chunked(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

async function importRemoteCoverImage(rawUrl: string) {
  let currentUrl = assertPublicHttpUrl(rawUrl).toString();
  let response: Response | null = null;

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
      currentUrl = assertPublicHttpUrl(new URL(location, currentUrl).toString()).toString();
      continue;
    }
    break;
  }

  if (!response || !response.ok) {
    throw new Error(`El servidor de la imagen respondió HTTP ${response?.status || "error"}.`);
  }

  const rawType = String(response.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
  if (!ALLOWED_RASTER_IMAGE_MIME_RE.test(rawType)) {
    throw new ClientInputError("La URL no devolvió una imagen raster válida (PNG, JPG, WebP, GIF o AVIF).");
  }

  const contentLength = Number(response.headers.get("content-length") || 0);
  if (contentLength > COVER_IMPORT_MAX_BYTES) {
    throw new ClientInputError("La imagen supera el máximo permitido de 8 MB.");
  }

  const bytes = new Uint8Array(await response.arrayBuffer());
  if (!bytes.length || bytes.length > COVER_IMPORT_MAX_BYTES) {
    throw new ClientInputError("Tamaño de imagen inválido o superior a 8 MB.");
  }

  const mimeType = rawType === "image/jpg" ? "image/jpeg" : rawType;
  const base64 = bytesToBase64Chunked(bytes);
  return {
    mimeType,
    base64,
    dataUrl: `data:${mimeType};base64,${base64}`,
    sourceUrl: currentUrl,
    bytesLength: bytes.length,
  };
}

const WATCHER_SOURCE_MAX_BYTES = 2 * 1024 * 1024;

async function fetchPublicTextSafe(rawUrl: string) {
  let currentUrl = assertPublicHttpUrl(rawUrl).toString();
  let response: Response | null = null;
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
      currentUrl = assertPublicHttpUrl(new URL(location, currentUrl).toString()).toString();
      continue;
    }
    break;
  }
  if (!response || !response.ok) {
    throw new Error(`HTTP ${response?.status || "error"} al leer ${currentUrl}`);
  }
  const buf = new Uint8Array(await response.arrayBuffer());
  if (buf.length > WATCHER_SOURCE_MAX_BYTES) {
    throw new ClientInputError("El archivo remoto supera el máximo permitido de 2 MB.");
  }
  return {
    url: currentUrl,
    text: new TextDecoder().decode(buf),
    contentType: String(response.headers.get("content-type") || "text/plain"),
  };
}

async function fetchWatcherSourceText(rawUrl: string) {
  const target = assertPublicHttpUrl(rawUrl);
  const gitea = parseGiteaInput(target.toString(), false);
  if (gitea && target.pathname.replace(/^\/+|\/+$/g, "").split("/").length <= 2) {
    const repoRes = await fetchWithTimeout(
      `${gitea.origin}/api/v1/repos/${encodeURIComponent(gitea.owner)}/${encodeURIComponent(gitea.repo)}`,
      { headers: { Accept: "application/json", "User-Agent": "NAPL-Watcher/1.0" } }
    );
    const repoData = await repoRes.json().catch(() => null);
    if (!repoRes.ok || !repoData || typeof repoData !== "object") {
      throw new Error(`No se pudo consultar ${gitea.fullName} (HTTP ${repoRes.status}).`);
    }
    const canonFull = String(repoData.full_name || gitea.fullName);
    const branch = encodeURIComponent(String(repoData.default_branch || "main"));
    for (const filePath of [".github/README.md", "README.md", "readme.md"]) {
      try {
        const out = await fetchPublicTextSafe(`${gitea.origin}/${canonFull}/raw/branch/${branch}/${filePath}`);
        if (out.text && out.text.trim()) {
          return { ...out, urlHint: filePath };
        }
      } catch {
        // Try next candidate
      }
    }
    throw new Error(`No se encontró README.md ni .github/README.md en ${canonFull}.`);
  }

  const gitlab = parseGitlabInput(target.toString(), false);
  if (gitlab && target.pathname.replace(/^\/+|\/+$/g, "").split("/").length <= 2) {
    const encoded = encodeURIComponent(gitlab.projectPath);
    const projRes = await fetchWithTimeout(
      `${gitlab.origin}/api/v4/projects/${encoded}`,
      { headers: { Accept: "application/json", "User-Agent": "NAPL-Watcher/1.0" } }
    );
    const projData = await projRes.json().catch(() => null);
    if (!projRes.ok || !projData) {
      throw new Error(`No se pudo consultar ${gitlab.projectPath} en GitLab (HTTP ${projRes.status}).`);
    }
    const canonPath = String(projData.path_with_namespace || gitlab.projectPath);
    const branch = encodeURIComponent(String(projData.default_branch || "main"));
    for (const filePath of ["README.md", ".github/README.md", "readme.md"]) {
      try {
        const out = await fetchPublicTextSafe(`${gitlab.origin}/${canonPath}/-/raw/${branch}/${filePath}`);
        if (out.text && out.text.trim()) {
          return { ...out, urlHint: filePath };
        }
      } catch {
        // Try next candidate
      }
    }
    throw new Error(`No se encontró README.md en ${canonPath}.`);
  }

  const out = await fetchPublicTextSafe(target.toString());
  return { ...out, urlHint: out.url };
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders });
  }
  if (request.method !== "POST") {
    return json({ ok: false, error: "Method not allowed." }, 405, { Allow: "POST, OPTIONS" });
  }

  const authorized = await verifyGithubAdminPat(request);
  if (!authorized) {
    return json({ ok: false, error: "Autorización GitHub requerida." }, 401);
  }

  let body: { mode?: unknown; url?: unknown };
  try {
    body = await request.json();
  } catch {
    return json({ ok: false, error: "JSON inválido." }, 400);
  }

  const mode = String(body?.mode || "").trim().toLowerCase();
  const url = String(body?.url || "").trim();
  if (!mode || !url || url.length > 2000) {
    return json({ ok: false, error: "Parámetros inválidos." }, 400);
  }

  try {
    let data: unknown;
    if (mode === "launchbox") {
      data = await inspectLaunchboxUrl(url);
    } else if (mode === "steam") {
      data = await inspectSteamApp(url);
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
      data = await fetchWatcherSourceText(url);
    } else if (mode === "port_source" || mode === "source") {
      if (parsePlayStorePackage(url)) {
        data = await inspectPlayStoreApp(url);
      } else if (parseGitlabInput(url)) {
        data = await inspectGitlabUrl(url);
      } else if (parseGiteaInput(url)) {
        data = await inspectGiteaUrl(url);
      } else if (parseGiteaInput(url, true)) {
        try {
          data = await inspectGiteaUrl(url, true);
        } catch {
          if (parseGitlabInput(url, true)) {
            data = await inspectGitlabUrl(url, true);
          } else {
            throw new ClientInputError("No se pudieron leer metadatos de esa URL.");
          }
        }
      } else if (parseGitlabInput(url, true)) {
        data = await inspectGitlabUrl(url, true);
      } else {
        throw new ClientInputError("Fuente no admitida en este endpoint.");
      }
    } else {
      throw new ClientInputError(`Modo no soportado: ${mode}`);
    }
    return json({ ok: true, data }, 200);
  } catch (err) {
    const status = err instanceof ClientInputError ? err.status : 502;
    const message = err instanceof Error ? err.message : "Error consultando metadatos.";
    return json({ ok: false, error: message }, status);
  }
});
