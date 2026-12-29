import { cleanText, extractYear, NAPL_PLATFORMS } from "../normalize.mjs";

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

async function fetchHtml(url) {
  const res = await fetch(url, {
    headers: { "User-Agent": UA, Accept: "text/html,application/xhtml+xml" },
    signal: AbortSignal.timeout(12_000),
  });
  if (!res.ok) throw new Error(`MyAbandonware HTTP ${res.status} for ${url}`);
  return res.text();
}

export function extractMyAbandonwareGamePaths(html, limit = 50) {
  const paths = [];
  const seen = new Set();
  for (const match of String(html || "").matchAll(/href="(\/game\/[^"?#]+)"/gi)) {
    const p = match[1];
    if (seen.has(p)) continue;
    seen.add(p);
    paths.push(p);
    if (paths.length >= limit) break;
  }
  return paths;
}

export function parseMyAbandonwareGamePage(html, pageUrl) {
  const ldBlocks = [...String(html || "").matchAll(/<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/gi)];
  let videoGame = null;
  for (const block of ldBlocks) {
    try {
      const parsed = JSON.parse(block[1]);
      if (parsed && parsed["@type"] === "VideoGame") {
        videoGame = parsed;
        break;
      }
    } catch {
      // Ignore malformed JSON-LD block
    }
  }
  if (!videoGame?.name) return null;

  const platforms = Array.isArray(videoGame.gamePlatform)
    ? videoGame.gamePlatform
    : [videoGame.operatingSystem || ""];
  const isJ2me = platforms.some((p) => /j2me/i.test(String(p || "")));
  if (!isJ2me) return null;

  const metaDesc = (String(html || "").match(/<meta\s+name="description"\s+content="([^"]+)"/i) || [])[1] || "";
  const genre = Array.isArray(videoGame.genre)
    ? videoGame.genre.filter(Boolean).slice(0, 2).join(", ")
    : String(videoGame.genre || "");
  const developer =
    (Array.isArray(videoGame.author) ? videoGame.author[0]?.name : videoGame.author?.name) ||
    (Array.isArray(videoGame.publisher) ? videoGame.publisher[0]?.name : videoGame.publisher?.name) ||
    "";

  return {
    name: cleanText(videoGame.name),
    year: extractYear(videoGame.datePublished),
    genre: cleanText(genre),
    description: cleanText(videoGame.description || metaDesc),
    coverUrl: String(videoGame.image || "").trim(),
    platform: NAPL_PLATFORMS.j2me,
    port: {
      project: "",
      developer: cleanText(developer),
      url: String(videoGame.url || pageUrl || "").trim(),
      link: "Info (My Abandonware)",
    },
  };
}

export async function scrapeMyAbandonware({
  platforms = ["j2me"],
  pages = 1,
  limit = 10,
  query = "",
} = {}) {
  if (!platforms.map((p) => String(p).toLowerCase()).includes("j2me")) return [];

  const paths = [];
  if (query) {
    const html = await fetchHtml(`https://www.myabandonware.com/search?q=${encodeURIComponent(query)}`);
    paths.push(...extractMyAbandonwareGamePaths(html, limit));
  } else {
    for (let page = 1; page <= pages && paths.length < limit; page++) {
      const listUrl =
        page === 1
          ? "https://www.myabandonware.com/browse/platform/j2me/"
          : `https://www.myabandonware.com/browse/platform/j2me/page/${page}/`;
      const html = await fetchHtml(listUrl);
      const found = extractMyAbandonwareGamePaths(html, limit - paths.length);
      if (!found.length) break;
      for (const p of found) {
        if (!paths.includes(p)) paths.push(p);
      }
    }
  }

  const results = [];
  for (const gamePath of paths.slice(0, limit)) {
    const fullUrl = `https://www.myabandonware.com${gamePath}`;
    try {
      const html = await fetchHtml(fullUrl);
      const parsed = parseMyAbandonwareGamePage(html, fullUrl);
      if (parsed) results.push(parsed);
    } catch {
      // Skip individual failures
    }
  }
  return results;
}
