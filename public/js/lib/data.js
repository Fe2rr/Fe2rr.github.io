/*
 * NAPL — PUBLIC CATALOG LOADER
 *
 * Metadata identifies the immutable catalog URL. The full response body,
 * including JSON parsing, is covered by the timeout so a stalled download
 * cannot leave the home page in skeleton state indefinitely.
 */

import { hydrateCatalog } from "./catalog-schema.js";
import { resolveCatalogApiBase } from "./config.js";

let catalogPromise = null;
let lastLoadedVersion = "";

async function fetchJsonWithTimeout(url, options = {}, timeoutMs = 20000) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const response = await fetch(url, {
            ...options,
            signal: controller.signal,
        });
        if (!response.ok) {
            throw new Error(`Request returned HTTP ${response.status}.`);
        }

        // Keep the timeout active while downloading and parsing the body.
        const data = await response.json();
        return { response, data };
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
    metadataUrl.searchParams.set("check", String(Date.now()));

    try {
        const { data: metadata } = await fetchJsonWithTimeout(
            metadataUrl.toString(),
            { method: "GET", cache: "no-store" },
            2500
        );
        const version = String(
            metadata?.catalogHash || metadata?.catalogVersion || ""
        ).trim();
        return version || null;
    } catch {
        return null;
    }
}

async function fetchStaticJsonCatalog({ forceRefresh = false } = {}) {
    const urls = getCatalogUrls();
    let lastError = null;

    // Resolve the version once; do not repeat the metadata request for fallback.
    const needsVersion = urls.some(
        (url) =>
            url.includes("/assets/data/catalog.json") ||
            url.includes("raw.githubusercontent.com")
    );
    const version = needsVersion ? await fetchCatalogVersion() : null;

    for (const originalUrl of urls) {
        try {
            const needsCatalogVersion =
                originalUrl.includes("/assets/data/catalog.json") ||
                originalUrl.includes("raw.githubusercontent.com");
            let url = originalUrl;
            let cache = forceRefresh ? "no-store" : "default";
            let fetchedVersion = "";

            if (needsCatalogVersion && version) {
                fetchedVersion = version;
                const versionedUrl = new URL(originalUrl);
                versionedUrl.searchParams.set("v", version);
                url = versionedUrl.toString();
                cache = forceRefresh ? "no-store" : "default";
            } else if (needsCatalogVersion) {
                cache = "no-store";
            }

            const { data: doc } = await fetchJsonWithTimeout(
                url,
                { method: "GET", cache },
                forceRefresh ? 25000 : 30000
            );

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
