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

// A stalled metadata request must not prevent the catalog from loading.
// Abort hung requests so the loader can fall back to the static catalog.
async function fetchWithTimeout(url, options = {}, timeoutMs = 12000) {
    const controller =
        !options.signal && typeof AbortController === "function"
            ? new AbortController()
            : null;
    let timeoutId = 0;
    const timeoutPromise = new Promise((_, reject) => {
        timeoutId = setTimeout(() => {
            controller?.abort();
            reject(new Error(`Request timed out after ${timeoutMs} ms: ${url}`));
        }, timeoutMs);
    });

    try {
        const request = fetch(url, {
            ...options,
            ...(options.signal
                ? { signal: options.signal }
                : controller
                  ? { signal: controller.signal }
                  : {}),
        });
        return await Promise.race([request, timeoutPromise]);
    } finally {
        if (timeoutId) clearTimeout(timeoutId);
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

    // GitHub Pages is the primary source. The data repository's raw file is
    // an independent fallback if the Pages artifact or its CDN is unavailable.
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
        }, 8000);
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
    const controllers = [];
    let lastError = null;

    // Start the Pages and raw GitHub requests together. The first valid
    // catalog wins; a slow metadata/CDN request can no longer serialize startup.
    const attempts = urls.map(async (originalUrl) => {
        const controller =
            typeof AbortController === "function" ? new AbortController() : null;
        if (controller) controllers.push(controller);

        const isStaticCatalog = originalUrl.includes("/assets/data/catalog.json");
        const response = await fetchWithTimeout(originalUrl, {
            method: "GET",
            cache: forceRefresh ? "no-store" : (isStaticCatalog ? "default" : "no-store"),
            ...(controller ? { signal: controller.signal } : {}),
        }, 12000);

        if (!response.ok) {
            throw new Error(`Catalog JSON returned HTTP ${response.status} from ${originalUrl}.`);
        }

        const doc = await response.json();
        if (!doc || !Array.isArray(doc.games)) {
            throw new Error("Catalog JSON is invalid.");
        }

        return doc;
    });

    // Keep version metadata warm for update checks, but never wait for it
    // before rendering the initial catalog.
    fetchCatalogVersion().then((version) => {
        if (version) lastLoadedVersion = version;
    }).catch(() => {});

    try {
        const doc = await Promise.any(attempts);
        return doc;
    } catch (error) {
        lastError = error;
        throw lastError || new Error("Could not load public catalog.");
    } finally {
        for (const controller of controllers) controller.abort();
    }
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
