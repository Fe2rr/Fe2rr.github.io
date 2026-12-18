/*
 * NAPL — PUBLIC CATALOG LOADER
 *
 * A tiny, uncached metadata request identifies the published catalog.
 * The large catalog remains browser-cacheable under its content hash URL,
 * so visitors download it again only when the catalog actually changes.
 */

import { hydrateCatalog } from "./catalog-schema.js";
import { resolveCatalogApiBase } from "./config.js";

let catalogPromise = null;
let lastLoadedVersion = "";

async function fetchWithTimeout(url, options = {}, timeoutMs = 20000) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
    try {
        return await fetch(url, { ...options, signal: controller.signal });
    } finally {
        clearTimeout(timeoutId);
    }
}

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
    return [
        staticCatalogUrl,
        "https://raw.githubusercontent.com/Fe2rr/NAPL-Data/main/public/assets/data/catalog.json",
    ];
}

async function fetchCatalogVersion() {
    const metadataUrl = new URL(
        "../../assets/data/catalog-meta.json",
        import.meta.url
    );
    // Avoid stale browser/intermediary metadata while keeping the request tiny.
    metadataUrl.searchParams.set("check", String(Date.now()));

    try {
        const response = await fetchWithTimeout(metadataUrl.toString(), {
            method: "GET",
            cache: "no-store",
        }, 2500);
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

async function fetchStaticJsonCatalog({ forceRefresh = false } = {}) {
    const urls = getCatalogUrls();
    let lastError = null;

    for (const originalUrl of urls) {
        try {
            const isStaticCatalog = originalUrl.includes("/assets/data/catalog.json");
            const isRawFallback = originalUrl.includes("raw.githubusercontent.com");
            let url = originalUrl;
            let cache = forceRefresh ? "no-store" : "default";
            let fetchedVersion = "";

            if (isStaticCatalog || isRawFallback) {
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

            const response = await fetchWithTimeout(url, {
                method: "GET",
                cache,
            }, forceRefresh ? 25000 : 30000);

            if (!response.ok) {
                throw new Error(`Catalog JSON returned HTTP ${response.status}.`);
            }

            const doc = await response.json();
            if (!doc || !Array.isArray(doc.games)) {
                throw new Error("Catalog JSON is invalid.");
            }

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
