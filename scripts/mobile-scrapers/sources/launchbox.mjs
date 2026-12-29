import { inspectLaunchboxUrl } from "../../../lib/catalog-core.mjs";
import { NAPL_PLATFORMS } from "../normalize.mjs";

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

const PLATFORM_CONFIGS = [
  {
    key: "android",
    naplPlatform: NAPL_PLATFORMS.android,
    listPath: "/platforms/games/4-android",
  },
  {
    key: "ios",
    naplPlatform: NAPL_PLATFORMS.ios,
    listPath: "/platforms/games/16-apple-ios",
  },
];

async function fetchHtml(url) {
  const res = await fetch(url, {
    headers: { "User-Agent": UA, Accept: "text/html,application/xhtml+xml" },
    signal: AbortSignal.timeout(12_000),
  });
  if (!res.ok) throw new Error(`LaunchBox HTTP ${res.status} for ${url}`);
  return res.text();
}

export function extractLaunchboxDetailPaths(html, limit = 50) {
  const paths = [];
  const seen = new Set();
  for (const match of String(html || "").matchAll(/href="(\/games\/details\/\d+-[^"?#]+)"/gi)) {
    const p = match[1];
    if (seen.has(p)) continue;
    seen.add(p);
    paths.push(p);
    if (paths.length >= limit) break;
  }
  return paths;
}

export async function scrapeLaunchbox({
  platforms = ["android", "ios"],
  pages = 1,
  limit = 10,
  query = "",
} = {}) {
  const results = [];
  const wanted = new Set(platforms.map((p) => String(p).toLowerCase()));

  if (query) {
    const searchUrl = `https://gamesdb.launchbox-app.com/games/results/${encodeURIComponent(query)}`;
    const html = await fetchHtml(searchUrl);
    const detailPaths = extractLaunchboxDetailPaths(html, limit);
    for (const detailPath of detailPaths) {
      const fullUrl = `https://gamesdb.launchbox-app.com${detailPath}`;
      try {
        const meta = await inspectLaunchboxUrl(fullUrl);
        if (!meta?.name) continue;
        // Detail page platform check avoids mixing console titles with mobile titles
        const detailHtml = await fetchHtml(fullUrl);
        const platMatch = detailHtml.match(/\/platforms\/games\/(4-android|16-apple-ios)\b/i);
        if (!platMatch) continue;
        const isAndroid = /^4-android$/i.test(platMatch[1]);
        const platformKey = isAndroid ? "android" : "ios";
        if (!wanted.has(platformKey)) continue;
        results.push({
          name: meta.name,
          year: meta.year || "",
          genre: meta.genre || "",
          description: meta.description || "",
          coverUrl: meta.coverUrl || "",
          platform: isAndroid ? NAPL_PLATFORMS.android : NAPL_PLATFORMS.ios,
          launchboxUrl: fullUrl,
          port: {
            project: "",
            developer: meta.developer || "",
            url: fullUrl,
            link: "Info (LaunchBox)",
          },
        });
      } catch {
        // Skip unreachable detail pages
      }
    }
    return results;
  }

  for (const cfg of PLATFORM_CONFIGS) {
    if (!wanted.has(cfg.key)) continue;
    let collectedForPlatform = 0;
    for (let page = 1; page <= pages && collectedForPlatform < limit; page++) {
      const listUrl =
        page === 1
          ? `https://gamesdb.launchbox-app.com${cfg.listPath}`
          : `https://gamesdb.launchbox-app.com${cfg.listPath}/page/${page}`;
      const html = await fetchHtml(listUrl);
      const detailPaths = extractLaunchboxDetailPaths(html, limit - collectedForPlatform);
      if (!detailPaths.length) break;

      for (const detailPath of detailPaths) {
        if (collectedForPlatform >= limit) break;
        const fullUrl = `https://gamesdb.launchbox-app.com${detailPath}`;
        try {
          const meta = await inspectLaunchboxUrl(fullUrl);
          if (!meta?.name) continue;
          results.push({
            name: meta.name,
            year: meta.year || "",
            genre: meta.genre || "",
            description: meta.description || "",
            coverUrl: meta.coverUrl || "",
            platform: cfg.naplPlatform,
            launchboxUrl: fullUrl,
            port: {
              project: "",
              developer: meta.developer || "",
              url: fullUrl,
              link: "Info (LaunchBox)",
            },
          });
          collectedForPlatform++;
        } catch {
          // Skip individual failures without aborting the batch
        }
      }
    }
  }

  return results;
}
