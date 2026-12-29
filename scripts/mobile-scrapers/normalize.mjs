import { decodeHtmlEntities, norm, slugify, toPublicCatalog } from "../../lib/catalog-core.mjs";

export const NAPL_PLATFORMS = Object.freeze({
  android: "Android (32 to 64bits)",
  ios: "IOS",
  j2me: process.env.NAPL_J2ME_PLATFORM || "Java ME / J2ME",
});

export function cleanText(value) {
  return decodeHtmlEntities(String(value ?? ""))
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function extractYear(value) {
  const match = String(value ?? "").match(/\b(19\d\d|20\d\d)\b/);
  return match ? match[1] : "";
}

export function normalizePlatformTarget(rawPlatform) {
  const key = norm(rawPlatform);
  if (!key) return "";
  if (key.includes("android")) return NAPL_PLATFORMS.android;
  if (key === "ios" || key.includes("apple ios") || key.includes("iphone") || key.includes("ipad")) {
    return NAPL_PLATFORMS.ios;
  }
  if (key.includes("j2me") || key.includes("java me") || key === "java") {
    return NAPL_PLATFORMS.j2me;
  }
  return "";
}

export function buildDedupKey(name, platform) {
  return `${norm(name)}|${norm(platform)}`;
}

export function buildNaplPort({
  portId = "",
  project = "",
  developer = "",
  year = "",
  version = "",
  controller = "",
  files = "",
  works = "",
  link = "",
  url = "",
  dataUrl = "",
  lastUpdate = "",
  dateAdded = "",
  notes = "",
} = {}) {
  return {
    portId: String(portId || "").trim(),
    project: String(project || "").trim(),
    developer: String(developer || "").trim(),
    year: extractYear(year),
    version: String(version || "").trim(),
    controller: String(controller || "").trim(),
    files: String(files || "").trim(),
    works: String(works || "").trim(),
    link: String(link || "").trim(),
    url: String(url || "").trim(),
    dataUrl: String(dataUrl || "").trim(),
    lastUpdate: String(lastUpdate || "").trim(),
    dateAdded: String(dateAdded || "").trim(),
    notes: String(notes || "").trim(),
  };
}

export function buildNaplGame(raw = {}) {
  const name = cleanText(raw.name);
  const platform = normalizePlatformTarget(raw.platform);
  if (!name || !platform) return null;

  const year = extractYear(raw.year);
  const slug = slugify(name) || "juego";
  const rawPort = raw.port && typeof raw.port === "object" ? raw.port : {};
  const port = buildNaplPort({
    ...rawPort,
    portId: rawPort.portId || `${slug}-${slugify(platform) || "mobile"}-1`,
    year: rawPort.year || year,
  });

  const game = {
    name,
    slug,
    year,
    coverUrl: String(raw.coverUrl || "").trim(),
    genre: cleanText(raw.genre),
    description: cleanText(raw.description),
    platform,
    ports: [port],
  };

  if (raw.launchboxUrl) {
    game.launchboxUrl = String(raw.launchboxUrl).trim();
  }

  return game;
}

function preferLonger(existing, incoming) {
  const a = String(existing || "").trim();
  const b = String(incoming || "").trim();
  if (!a) return b;
  if (!b) return a;
  return b.length > a.length ? b : a;
}

function preferNonEmpty(existing, incoming) {
  const a = String(existing || "").trim();
  const b = String(incoming || "").trim();
  return a || b;
}

export function mergePortFields(existingPort, incomingPort) {
  return buildNaplPort({
    portId: preferNonEmpty(existingPort?.portId, incomingPort?.portId),
    project: preferNonEmpty(existingPort?.project, incomingPort?.project),
    developer: preferNonEmpty(existingPort?.developer, incomingPort?.developer),
    year: preferNonEmpty(existingPort?.year, incomingPort?.year),
    version: preferNonEmpty(existingPort?.version, incomingPort?.version),
    controller: preferNonEmpty(existingPort?.controller, incomingPort?.controller),
    files: preferNonEmpty(existingPort?.files, incomingPort?.files),
    works: preferNonEmpty(existingPort?.works, incomingPort?.works),
    link: preferNonEmpty(existingPort?.link, incomingPort?.link),
    url: preferNonEmpty(existingPort?.url, incomingPort?.url),
    dataUrl: preferNonEmpty(existingPort?.dataUrl, incomingPort?.dataUrl),
    lastUpdate: preferNonEmpty(existingPort?.lastUpdate, incomingPort?.lastUpdate),
    dateAdded: preferNonEmpty(existingPort?.dateAdded, incomingPort?.dateAdded),
    notes: preferLonger(existingPort?.notes, incomingPort?.notes),
  });
}

export function mergeGameIntoExisting(existing, incoming) {
  const merged = {
    ...existing,
    name: preferNonEmpty(existing.name, incoming.name),
    year: preferNonEmpty(existing.year, incoming.year),
    coverUrl: preferNonEmpty(existing.coverUrl, incoming.coverUrl),
    genre: preferNonEmpty(existing.genre, incoming.genre),
    description: preferLonger(existing.description, incoming.description),
    platform: preferNonEmpty(existing.platform, incoming.platform),
  };

  if (!merged.launchboxUrl && incoming.launchboxUrl) {
    merged.launchboxUrl = incoming.launchboxUrl;
  }

  const existingPorts = Array.isArray(existing.ports) ? existing.ports : [];
  const incomingPorts = Array.isArray(incoming.ports) ? incoming.ports : [];
  if (!existingPorts.length) {
    merged.ports = incomingPorts.map((p) => buildNaplPort(p));
  } else if (incomingPorts.length) {
    const incomingPort = incomingPorts[0];
    const sameUrlIndex = existingPorts.findIndex(
      (p) =>
        (incomingPort.url && p.url && p.url.toLowerCase() === incomingPort.url.toLowerCase()) ||
        (incomingPort.project && p.project && norm(p.project) === norm(incomingPort.project))
    );
    if (sameUrlIndex >= 0) {
      merged.ports = existingPorts.map((p, idx) =>
        idx === sameUrlIndex ? mergePortFields(p, incomingPort) : p
      );
    } else if (existingPorts.length === 1 && !existingPorts[0].url && incomingPort.url) {
      merged.ports = [mergePortFields(existingPorts[0], incomingPort)];
    } else {
      merged.ports = [mergePortFields(existingPorts[0], incomingPort), ...existingPorts.slice(1)];
    }
  }

  return merged;
}

export function deduplicateAndMerge(scrapedGames, baseCatalog = null) {
  const baseGames = Array.isArray(baseCatalog?.games) ? baseCatalog.games : [];
  const platformOrder = Array.isArray(baseCatalog?.platformOrder)
    ? [...baseCatalog.platformOrder]
    : [NAPL_PLATFORMS.ios, NAPL_PLATFORMS.android, NAPL_PLATFORMS.j2me];

  const usedSlugs = new Set();
  const baseByKey = new Map();
  for (const game of baseGames) {
    if (!game?.name) continue;
    if (game.slug) usedSlugs.add(game.slug);
    const key = buildDedupKey(game.name, game.platform || game.platforms?.[0] || "");
    if (!baseByKey.has(key)) baseByKey.set(key, game);
  }

  const resultsByKey = new Map();
  const stats = {
    raw: 0,
    accepted: 0,
    mergedDuplicates: 0,
    matchedExisting: 0,
    skippedInvalid: 0,
  };

  for (const raw of scrapedGames) {
    stats.raw++;
    const normalized = buildNaplGame(raw);
    if (!normalized) {
      stats.skippedInvalid++;
      continue;
    }
    const key = buildDedupKey(normalized.name, normalized.platform);

    if (resultsByKey.has(key)) {
      stats.mergedDuplicates++;
      resultsByKey.set(key, mergeGameIntoExisting(resultsByKey.get(key), normalized));
      continue;
    }

    const existing = baseByKey.get(key);
    if (existing) {
      stats.matchedExisting++;
      stats.accepted++;
      resultsByKey.set(key, mergeGameIntoExisting(existing, normalized));
      continue;
    }

    let slug = normalized.slug;
    if (usedSlugs.has(slug)) {
      slug = `${normalized.slug}-${slugify(normalized.platform) || "mobile"}`;
    }
    let suffix = 2;
    const baseSlug = slug;
    while (usedSlugs.has(slug)) {
      slug = `${baseSlug}-${suffix++}`;
    }
    usedSlugs.add(slug);
    normalized.slug = slug;
    if (normalized.ports[0]) {
      normalized.ports[0].portId = `${slug}-1`;
    }

    stats.accepted++;
    resultsByKey.set(key, normalized);
  }

  const games = Array.from(resultsByKey.values()).sort((a, b) =>
    a.name.localeCompare(b.name, "en", { sensitivity: "base" })
  );

  const catalog = toPublicCatalog({
    version: Number(baseCatalog?.version) || 1,
    updatedAt: new Date().toISOString(),
    platformOrder,
    games,
  });

  return { catalog, stats };
}
