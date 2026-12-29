import { cleanText, extractYear, NAPL_PLATFORMS } from "../normalize.mjs";

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

function formatDedomilDate(rawDate) {
  const m = String(rawDate || "").match(/^(\d{2})\.(\d{2})\.(\d{4})$/);
  if (!m) return "";
  const months = [
    "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December",
  ];
  const monthIdx = Number(m[2]) - 1;
  if (monthIdx < 0 || monthIdx > 11) return "";
  return `${m[3]}, ${months[monthIdx]} ${Number(m[1])}`;
}

export function parseDedomilDetailHtml(html, screensUrl) {
  const text = cleanText(
    String(html || "")
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
  );
  const titleMatch = String(html || "").match(/<title[^>]*>Download\s+(.+?)\s+(?:\d+x\d+\s+)?Java Game/i);
  const name = cleanText(titleMatch?.[1] || "");
  if (!name) return null;

  const vendor = cleanText((text.match(/Vendor\s*:\s*([^]+?)\s+(?:Description|Added|Downloads)\s*:/i) || [])[1] || "");
  const addedRaw = (text.match(/Added\s*:\s*(\d{2}\.\d{2}\.\d{4})/i) || [])[1] || "";
  const description = cleanText(
    (text.match(/Description\s*:\s*([\s\S]+?)(?:supplied by\b|The game's characteristics\b|Nokia\b|JAD\s*\|)/i) || [])[1] || ""
  );
  const screenMatch = String(html || "").match(/<img[^>]+src="(\/hry_scr\/[^"]+)"/i);
  const coverUrl = screenMatch ? `http://dedomil.net${screenMatch[1]}` : "";

  return {
    name,
    year: extractYear(addedRaw),
    genre: "",
    description,
    coverUrl,
    platform: NAPL_PLATFORMS.j2me,
    port: {
      project: "",
      developer: vendor,
      lastUpdate: formatDedomilDate(addedRaw),
      url: screensUrl,
      link: "Info (Dedomil)",
    },
  };
}

export async function scrapeDedomil({
  platforms = ["j2me"],
  limit = 10,
  query = "",
} = {}) {
  if (!platforms.map((p) => String(p).toLowerCase()).includes("j2me")) return [];
  if (!query) return [];

  const searchRes = await fetch("http://dedomil.net/games/search", {
    method: "POST",
    headers: {
      "User-Agent": UA,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({ q: query }).toString(),
    signal: AbortSignal.timeout(10_000),
  });
  if (!searchRes.ok) throw new Error(`Dedomil HTTP ${searchRes.status}`);
  const searchHtml = await searchRes.text();

  const matches = [];
  const seen = new Set();
  for (const m of searchHtml.matchAll(/<a[^>]+href="(\/games\/(\d+)\/screens)"[^>]*>([\s\S]*?)<\/a>/gi)) {
    const id = m[2];
    if (seen.has(id)) continue;
    seen.add(id);
    matches.push({ id, screensPath: m[1] });
    if (matches.length >= limit) break;
  }

  const results = [];
  for (const entry of matches) {
    const screensUrl = `http://dedomil.net${entry.screensPath}`;
    try {
      const screensHtml = await fetch(screensUrl, {
        headers: { "User-Agent": UA },
        signal: AbortSignal.timeout(10_000),
      }).then((r) => r.text());
      const subMatch = screensHtml.match(new RegExp(`href="(/games/${entry.id}/screen/\\d+)"`, "i"));
      const detailUrl = subMatch ? `http://dedomil.net${subMatch[1]}` : screensUrl;
      const detailHtml = await fetch(detailUrl, {
        headers: { "User-Agent": UA },
        signal: AbortSignal.timeout(10_000),
      }).then((r) => r.text());
      const parsed = parseDedomilDetailHtml(detailHtml, screensUrl);
      if (parsed) results.push(parsed);
    } catch {
      // Skip individual failures
    }
  }

  return results;
}
