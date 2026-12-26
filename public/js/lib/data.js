/*
 * NAPL — PUBLIC CATALOG LOADER
 *
 * A tiny, uncached metadata request identifies the published catalog.
 * The large catalog remains browser-cacheable under its content hash URL,
 * so visitors download it again only when the catalog actually changes.
 */

import { hydrateCatalog } from "./catalog-schema.js?v=3";
import { resolveCatalogApiBase } from "./config.js?v=2";

let catalogPromise = null;
let lastLoadedVersion = "";

function isLocalPreviewHost() {
    if (typeof window === "undefined") return false;
    const host = String(window.location.hostname || "").toLowerCase();
    return (
        host === "localhost" ||
        host === "127.0.0.1" ||
        host.endsWith(".run.app")
    );
}

function getCatalogUrls() {
    const staticCatalogUrl = new URL(
        "../../assets/data/catalog.json",
        import.meta.url
    ).toString();
    const mode = resolveCatalogApiBase();
    if (!mode || isLocalPreviewHost()) {
        return ["/api/public-catalog", staticCatalogUrl];
    }
    return [staticCatalogUrl];
}

async function fetchCatalogVersion() {
    const metadataUrl = new URL(
        "../../assets/data/catalog-meta.json",
        import.meta.url
    );
    // Avoid stale browser/intermediary metadata while keeping the request tiny.
    metadataUrl.searchParams.set("check", String(Date.now()));

    try {
        const response = await fetch(metadataUrl.toString(), {
            method: "GET",
            cache: "no-store",
        });
        if (!response.ok) return null;

        const metadata = await response.json();
        const version = String(
            metadata?.catalogHash ||
            metadata?.catalogVersion ||
            ""
        ).trim();

        return version ? version : null;
    } catch {
        return null;
    }
}

async function mergePeanutsNativeRestore(doc) {
    const shards = await Promise.all(
        [1, 2, 3, 4].map(async (index) => {
            const url = new URL(
                `../../assets/data/peanuts-native-restore-${index}.json`,
                import.meta.url
            );
            const response = await fetch(url.toString(), { cache: "default" });
            if (!response.ok) return [];
            const entries = await response.json();
            return Array.isArray(entries) ? entries : [];
        })
    );

    const games = Array.isArray(doc.games) ? doc.games : [];
    for (const entry of shards.flat()) {
        if (!entry?.slug) continue;

        // These records are being restored to the catalog, not newly published.
        // Keep their historical update metadata, but prevent the restoration date
        // from making them appear in the public "new games" feed.
        const publicEntry = {
            ...entry,
            ports: (entry.ports || []).map((port) =>
                port.project === "peanuts-native"
                    ? { ...port, dateAdded: "" }
                    : port
            ),
        };

        const current = games.find((game) => game.slug === publicEntry.slug);
        if (!current) {
            games.push(publicEntry);
            continue;
        }
        const ids = new Set((current.ports || []).map((port) => port.portId));
        const restored = (publicEntry.ports || []).filter(
            (port) => port.project === "peanuts-native" && !ids.has(port.portId)
        );
        if (restored.length) current.ports = [...(current.ports || []), ...restored];
    }
    doc.games = games;
}

function hideAdminOnlyMultiGameCategory(doc) {
    const isAdminCategory = (value) =>
        /^multi[\s-]?game apps$/i.test(String(value || "").trim());
    for (const game of doc.games || []) {
        const candidates = [
            ...(Array.isArray(game.platforms) ? game.platforms : []),
            ...(Array.isArray(game.ports) ? game.ports.map((port) => port.platform) : []),
        ].filter((value) => value && !isAdminCategory(value));
        if (isAdminCategory(game.platform)) game.platform = candidates[0] || "";
        if (Array.isArray(game.platforms)) {
            game.platforms = game.platforms.filter((value) => !isAdminCategory(value));
        }
        if (/^multi[\s-]?game app$/i.test(String(game.genre || "").trim())) {
            game.genre = "";
        }
        for (const port of game.ports || []) {
            if (isAdminCategory(port.platform)) {
                port.platform = game.platform || candidates[0] || "";
            }
        }
    }
    if (Array.isArray(doc.platformOrder)) {
        doc.platformOrder = doc.platformOrder.filter((value) => !isAdminCategory(value));
    }
}

async function fetchStaticJsonCatalog({ forceRefresh = false } = {}) {
    const urls = getCatalogUrls();
    let lastError = null;

    for (const originalUrl of urls) {
        try {
            const isStaticCatalog = originalUrl.includes("/assets/data/catalog.json");
            let url = originalUrl;
            let cache = forceRefresh ? "no-store" : "default";
            let fetchedVersion = "";

            if (isStaticCatalog) {
                const version = await fetchCatalogVersion();
                if (version) {
                    fetchedVersion = version;
                    const versionedUrl = new URL(originalUrl);
                    versionedUrl.searchParams.set("v", version);
                    url = versionedUrl.toString();
                    // Content hash changes on every catalog edit, so this URL is immutable.
                    cache = "default";
                } else {
                    cache = "no-store";
                }
            }

            const response = await fetch(url, {
                method: "GET",
                cache,
            });

            if (!response.ok) {
                throw new Error(`Catalog JSON returned HTTP ${response.status}.`);
            }

            const doc = await response.json();
            if (!doc || !Array.isArray(doc.games)) {
                throw new Error("Catalog JSON is invalid.");
            }

            await mergePeanutsNativeRestore(doc);
            hideAdminOnlyMultiGameCategory(doc);

            lastLoadedVersion =
                fetchedVersion || String(doc.updatedAt || "").trim();

            return doc;
        } catch (error) {
            lastError = error;
        }
    }

    throw lastError || new Error("Could not load public catalog.");
}

export async function loadCatalog() {
    if (catalogPromise) return catalogPromise;

    catalogPromise = fetchStaticJsonCatalog()
        .then((doc) => hydrateCatalog(doc))
        .catch((error) => {
            catalogPromise = null;
            throw error;
        });

    return catalogPromise;
}

export async function checkForCatalogUpdates() {
    const latestVersion = await fetchCatalogVersion();
    if (latestVersion && lastLoadedVersion && latestVersion === lastLoadedVersion) {
        return null;
    }

    const doc = await fetchStaticJsonCatalog({ forceRefresh: true });
    const hydrated = hydrateCatalog(doc);
    catalogPromise = Promise.resolve(hydrated);
    return hydrated;
}
