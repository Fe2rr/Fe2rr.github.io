import { cleanText, NAPL_PLATFORMS } from "../normalize.mjs";

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

export function parseJavagamesListHtml(html) {
  const items = [];
  const seen = new Set();
  const cardRe =
    /<a\s+href="(\/play\/\d+)"[^>]*>[\s\S]*?background-image:\s*url\("([^"]+)"\)[\s\S]*?<p[^>]*>([^<]+)<\/p>\s*<p[^>]*>([^<]*)<\/p>\s*<\/div>\s*<\/a>/gi;
  for (const m of String(html || "").matchAll(cardRe)) {
    const playPath = m[1];
    if (seen.has(playPath)) continue;
    seen.add(playPath);
    const imgPath = m[2];
    const name = cleanText(m[3]);
    const genre = cleanText(m[4]);
    if (!name) continue;
    items.push({
      name,
      year: "",
      genre,
      description: "",
      coverUrl: imgPath.startsWith("http") ? imgPath : `https://javagames.cc${imgPath}`,
      platform: NAPL_PLATFORMS.j2me,
      port: {
        project: "",
        developer: "",
        url: `https://javagames.cc${playPath}`,
        link: "Info (JavaGames.cc)",
      },
    });
  }
  return items;
}

export async function scrapeJavagames({
  platforms = ["j2me"],
  pages = 1,
  limit = 20,
  query = "",
} = {}) {
  if (!platforms.map((p) => String(p).toLowerCase()).includes("j2me")) return [];

  const letters = query
    ? [String(query).trim()[0]?.toLowerCase() || "a"]
    : ["a", "b", "c", "h", "p"];
  const needle = String(query || "").trim().toLowerCase();

  const results = [];
  for (const letter of letters) {
    for (let page = 1; page <= pages && results.length < limit; page++) {
      const url = `https://javagames.cc/p/${page}?g=&t=${encodeURIComponent(letter)}`;
      const res = await fetch(url, {
        headers: { "User-Agent": UA, Accept: "text/html" },
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) break;
      const html = await res.text();
      const cards = parseJavagamesListHtml(html);
      if (!cards.length) break;
      for (const card of cards) {
        if (needle && !card.name.toLowerCase().includes(needle)) continue;
        results.push(card);
        if (results.length >= limit) break;
      }
    }
  }
  return results;
}
