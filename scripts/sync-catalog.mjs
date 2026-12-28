import fs from "node:fs/promises";
import path from "node:path";
import {
  SHEET_URL,
  csvParse,
  fromRows,
  mergeImportedCatalog,
  toPublicCatalog,
  syncSinglePortWithSource,
} from "../lib/catalog-core.mjs";
import {
  optimizeSingleCover,
  writeCoverManifest,
} from "../lib/cover-optimizer.mjs";

const dataDir = path.resolve(process.env.NAPL_DATA_DIR || "data");
const privateStatePath = path.join(dataDir, "private", "catalog-state.json");
const publicCatalogPath = path.join(
  dataDir,
  "public",
  "assets",
  "data",
  "catalog.json"
);
const coversDir = path.join(dataDir, "public", "assets", "covers");

const IMPORT_SHEETS = String(process.env.IMPORT_SHEETS || "false") === "true";
const OPTIMIZE_COVERS =
  String(process.env.OPTIMIZE_COVERS || "true") !== "false";
const SYNC_CONCURRENCY = Math.min(
  Math.max(Number(process.env.SYNC_CONCURRENCY || 6) || 6, 1),
  12
);

const githubEnv = {
  GITHUB_TOKEN:
    process.env.GITHUB_TOKEN ||
    process.env.NAPL_DATA_GITHUB_TOKEN ||
    process.env.CATALOG_DATA_GITHUB_TOKEN ||
    "",
  GITLAB_TOKEN: process.env.GITLAB_TOKEN || "",
  STEAMGRIDDB_API_KEY: process.env.STEAMGRIDDB_API_KEY || "",
};

// Keep the catalog's intentional fallback labels for ports whose upstream
// repositories are unavailable while their user-facing mirrors/sites remain valid.
const PRESERVED_LINK_LABELS = new Map([
  ["metroid-prime-github-repo-down-1", "Mirror"],
  ["metroid-prime-2-echoes-github-repo-down-1", "Mirror (GDrive)"],
  ["the-dishwasher-dead-samurai-free-github-1", "Mirror (Apkvision)"],
  ["sonic-1-forever-free-github-1", "Free (Dev Site)"],
]);

async function retry(fn, label, attempts = 3) {
  let lastError;
  for (let i = 1; i <= attempts; i++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      const waitMs =
        Number(err?.retryAfterMs) > 0
          ? Math.min(Number(err.retryAfterMs), 30000)
          : 1200 * 2 ** (i - 1);
      console.warn(`${label} attempt ${i}/${attempts}: ${err.message}`);
      if (i < attempts) {
        await new Promise((resolve) => setTimeout(resolve, waitMs));
      }
    }
  }
  throw lastError;
}

async function readState() {
  try {
    const parsed = JSON.parse(await fs.readFile(privateStatePath, "utf8"));
    if (parsed?.catalog && Array.isArray(parsed.catalog.games)) {
      return {
        version: Number(parsed.version) || 1,
        catalog: parsed.catalog,
        syncCursor: Number(parsed.syncCursor) || 0,
        syncLog: Array.isArray(parsed.syncLog) ? parsed.syncLog : [],
        lastSync:
          parsed.lastSync && typeof parsed.lastSync === "object"
            ? parsed.lastSync
            : null,
      };
    }
  } catch (err) {
    if (err?.code !== "ENOENT") {
      throw new Error(`Could not read ${privateStatePath}: ${err.message}`);
    }
  }

  try {
    const pub = JSON.parse(await fs.readFile(publicCatalogPath, "utf8"));
    if (pub && Array.isArray(pub.games)) {
      return {
        version: 1,
        catalog: pub,
        syncCursor: 0,
        syncLog: [],
        lastSync: null,
      };
    }
  } catch {
    // Fall through to missing state error
  }

  throw new Error(
    `Missing catalog state in ${privateStatePath} and ${publicCatalogPath}.`
  );
}

async function importSheetsIfEnabled(state) {
  if (!IMPORT_SHEETS) {
    console.log("Google Sheets import skipped (safe default).");
    return;
  }
  console.log("Fetching Google Sheets CSV...");
  const csvRes = await retry(async () => {
    const r = await fetch(SHEET_URL, { signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw new Error(`Google Sheets HTTP ${r.status}`);
    return r.text();
  }, "Google Sheets CSV download");

  const rows = csvParse(csvRes);
  if (!rows.length) {
    throw new Error("Google Sheets CSV returned 0 rows.");
  }
  const { imported: merged, summary } = mergeImportedCatalog(
    state,
    fromRows(rows)
  );
  state.catalog = merged;
  console.log("Sheets import summary:", JSON.stringify(summary));
}

function collectSyncTargets(catalog) {
  const targets = [];
  for (const game of catalog.games || []) {
    for (const port of game.ports || []) {
      if (!port) continue;
      if (!port.gameSlug && game.slug) {
        port.gameSlug = game.slug;
      }
      targets.push(port);
    }
  }
  return targets;
}

async function runPortSync(targets) {
  let cursor = 0;
  let checked = 0;
  let skipped = 0;
  let updated = 0;
  let errors = 0;
  const entries = [];
  const results = [];
  const failedPorts = [];

  async function worker() {
    while (cursor < targets.length) {
      const port = targets[cursor++];
      const label = port.portId || port.project || "port";
      try {
        const result = await retry(
          () => syncSinglePortWithSource(githubEnv, port),
          `sync ${label}`,
          2
        );
        results.push({
          portId: port.portId || "",
          gameSlug: port.gameSlug || "",
          project: port.project || "",
          status: result.status || "checked",
          changed: Boolean(result.changed),
          message: result.message || "",
        });
        if (result.status === "skipped") {
          skipped++;
          continue;
        }
        checked++;
        if (result.changed) updated++;
        if (result.status === "down" || result.changed) {
          entries.push({ at: new Date().toISOString(), ...result });
        }
      } catch (err) {
        checked++;
        errors++;
        const failedResult = {
          portId: port.portId || "",
          gameSlug: port.gameSlug || "",
          project: port.project || "",
          status: "error",
          changed: false,
          message: err.message,
        };
        console.warn(`Sync error [${label}]: ${err.message}`);
        failedPorts.push(`${label}: ${err.message}`);
        results.push(failedResult);
        entries.push({ at: new Date().toISOString(), ...failedResult });
      }
    }
  }

  await Promise.all(Array.from({ length: SYNC_CONCURRENCY }, () => worker()));
  return { checked, skipped, updated, errors, entries, results, failedPorts };
}

function applyPreservedLinkLabels(catalog) {
  for (const game of catalog.games || []) {
    for (const port of game.ports || []) {
      const label = PRESERVED_LINK_LABELS.get(String(port?.portId || ""));
      if (!label) continue;
      const currentLink = String(port.link || "").trim();
      if (!currentLink || /^(repo|app)\s*down$/i.test(currentLink)) {
        port.link = label;
      }
      delete port.githubStatus;
    }
  }
}

async function writeCatalogOutputs(state) {
  await fs.mkdir(path.dirname(privateStatePath), { recursive: true });
  await fs.writeFile(
    privateStatePath,
    JSON.stringify(state, null, 2) + "\n",
    "utf8"
  );

  const publicCatalog = toPublicCatalog(state.catalog);
  await fs.mkdir(path.dirname(publicCatalogPath), { recursive: true });
  await fs.writeFile(
    publicCatalogPath,
    JSON.stringify(publicCatalog) + "\n",
    "utf8"
  );
  return publicCatalog;
}

async function optimizeCatalogCovers(publicCatalog) {
  const sources = new Set();
  for (const game of publicCatalog.games || []) {
    if (game.coverUrl) sources.add(String(game.coverUrl).trim());
    for (const port of game.ports || []) {
      if (port.coverUrl) sources.add(String(port.coverUrl).trim());
    }
  }

  await fs.mkdir(coversDir, { recursive: true });
  const coverQueue = [...sources].filter(Boolean);
  let coverCursor = 0;
  const covers = {};
  const activeFilenames = new Set();
  let generated = 0;
  let cached = 0;
  let ignored = 0;
  let failed = 0;

  async function worker() {
    while (coverCursor < coverQueue.length) {
      const source = coverQueue[coverCursor++];
      const res = await optimizeSingleCover(source, coversDir);
      if (res.status === "generated") {
        generated++;
        covers[source] = res.relativePath;
        activeFilenames.add(res.filename);
      } else if (res.status === "cached") {
        cached++;
        covers[source] = res.relativePath;
        activeFilenames.add(res.filename);
      } else if (res.status === "ignored") {
        ignored++;
      } else {
        failed++;
        console.warn(`Cover optimization skipped: ${source} (${res.error})`);
      }
    }
  }

  await Promise.all(Array.from({ length: 4 }, () => worker()));
  await writeCoverManifest(coversDir, covers);

  // Prune orphaned .webp files only when a healthy catalog cover set was processed
  let pruned = 0;
  if (sources.size >= 50 && activeFilenames.size > 0) {
    const existingFiles = await fs.readdir(coversDir);
    for (const file of existingFiles) {
      if (file.endsWith(".webp") && !activeFilenames.has(file)) {
        await fs.unlink(path.join(coversDir, file)).catch(() => {});
        pruned++;
      }
    }
  }

  console.log(
    `Cover pipeline: ${generated} generated, ${cached} cached, ${ignored} skipped-host, ${failed} failed, ${pruned} pruned (${sources.size} source URLs).`
  );
}

async function main() {
  const state = await readState();
  console.log(`Loaded catalog state: ${state.catalog.games.length} games.`);

  await importSheetsIfEnabled(state);

  const syncTargets = collectSyncTargets(state.catalog);
  const summary = await runPortSync(syncTargets);

  applyPreservedLinkLabels(state.catalog);

  if (summary.updated > 0 || IMPORT_SHEETS) {
    state.catalog.updatedAt = new Date().toISOString();
  }
  state.syncCursor = 0;
  state.lastSync = {
    at: new Date().toISOString(),
    total: syncTargets.length,
    checked: summary.checked,
    skipped: summary.skipped,
    updated: summary.updated,
    errors: summary.errors,
    ports: summary.results,
  };
  if (summary.entries.length > 0) {
    state.syncLog = [
      ...summary.entries.slice(0, 40),
      ...(state.syncLog || []),
    ].slice(0, 80);
  }

  const publicCatalog = await writeCatalogOutputs(state);
  console.log(
    `Sync finished: totalPorts=${syncTargets.length}, checked=${summary.checked}, skipped=${summary.skipped}, updated=${summary.updated}, errors=${summary.errors}`
  );

  if (OPTIMIZE_COVERS) {
    await optimizeCatalogCovers(publicCatalog);
  }

  if (summary.errors > 0) {
    const sample = summary.failedPorts.slice(0, 10).join(" | ");
    console.warn(
      `::warning::Sync completed with ${summary.errors} upstream error(s): ${sample}`
    );
  }
}

await main();
