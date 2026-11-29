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
    githubPermissionCache.set(token, { allowed, expiresAt: Date.now() + 60_000 });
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
  if (!mode || !url || url.length > 1000) {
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
    } else if (mode === "port_source" || mode === "source") {
      if (!parsePlayStorePackage(url)) {
        throw new ClientInputError("Solo se admite Play Store en este endpoint para fuentes de port.");
      }
      data = await inspectPlayStoreApp(url);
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
