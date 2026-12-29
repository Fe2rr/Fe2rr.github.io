import fs from "node:fs/promises";
import path from "node:path";
import { hydrateCatalog } from "../../public/js/lib/catalog-schema.js";
import { deduplicateAndMerge } from "./normalize.mjs";
import { scrapeLaunchbox } from "./sources/launchbox.mjs";
import { scrapeMyAbandonware } from "./sources/myabandonware.mjs";
import { scrapeDedomil } from "./sources/dedomil.mjs";
import { scrapeJavagames } from "./sources/javagames.mjs";

const SCRAPERS = {
  launchbox: scrapeLaunchbox,
  myabandonware: scrapeMyAbandonware,
  dedomil: scrapeDedomil,
  javagames: scrapeJavagames,
};

function parseArgs(argv) {
  const args = {
    sources: ["launchbox", "myabandonware", "dedomil", "javagames"],
    platforms: ["android", "ios", "j2me"],
    pages: 1,
    limit: 10,
    query: "",
    baseCatalog: "",
    out: ".local/mobile-candidates.json",
  };
  for (const raw of argv) {
    if (!raw.startsWith("--")) continue;
    const eq = raw.indexOf("=");
    const key = eq >= 0 ? raw.slice(2, eq) : raw.slice(2);
    const val = eq >= 0 ? raw.slice(eq + 1) : "true";
    if (key === "sources") args.sources = val.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
    else if (key === "platforms") args.platforms = val.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
    else if (key === "pages") args.pages = Math.max(1, Number(val) || 1);
    else if (key === "limit") args.limit = Math.max(1, Number(val) || 10);
    else if (key === "query") args.query = val.trim();
    else if (key === "base-catalog") args.baseCatalog = val.trim();
    else if (key === "out") args.out = val.trim();
  }
  return args;
}

async function loadBaseCatalog(baseCatalogPath) {
  if (!baseCatalogPath) return null;
  if (/^https?:\/\//i.test(baseCatalogPath)) {
    const res = await fetch(baseCatalogPath, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(`Base catalog HTTP ${res.status}`);
    return res.json();
  }
  const text = await fs.readFile(path.resolve(baseCatalogPath), "utf8");
  return JSON.parse(text);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const baseCatalog = await loadBaseCatalog(opts.baseCatalog);

  const collected = [];
  const sourceStats = {};
  for (const sourceName of opts.sources) {
    const scraper = SCRAPERS[sourceName];
    if (!scraper) {
      console.warn(`Unknown source ignored: ${sourceName}`);
      continue;
    }
    try {
      const items = await scraper({
        platforms: opts.platforms,
        pages: opts.pages,
        limit: opts.limit,
        query: opts.query,
      });
      sourceStats[sourceName] = { ok: true, count: items.length };
      collected.push(...items);
      console.log(`[${sourceName}] collected ${items.length} item(s)`);
    } catch (err) {
      sourceStats[sourceName] = { ok: false, error: err?.message || String(err) };
      console.warn(`[${sourceName}] failed: ${err?.message || err}`);
    }
  }

  const { catalog, stats } = deduplicateAndMerge(collected, baseCatalog);

  // Verify strict compatibility with NAPL's real client hydrator
  const hydrated = hydrateCatalog(catalog);
  if (!Array.isArray(hydrated.games) || hydrated.games.length !== catalog.games.length) {
    throw new Error("Generated catalog failed hydrateCatalog verification.");
  }

  const outPath = path.resolve(opts.out);
  await fs.mkdir(path.dirname(outPath), { recursive: true });
  await fs.writeFile(outPath, JSON.stringify(catalog, null, 2) + "\n", "utf8");

  console.log(
    JSON.stringify(
      {
        output: opts.out,
        sourceStats,
        mergeStats: stats,
        hydratedGames: hydrated.games.length,
        hydratedPorts: hydrated.allRows.length,
      },
      null,
      2
    )
  );
}

main().catch((err) => {
  console.error(err?.message || err);
  process.exit(1);
});
