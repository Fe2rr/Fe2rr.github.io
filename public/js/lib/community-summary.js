/*
 * NAPL — STATIC COMMUNITY SUMMARY LOADER
 *
 * Reads the pre-aggregated snapshot bundled from Fe2rr/NAPL-Data by GitHub Actions.
 * Passive visits trigger zero Supabase or Cloudflare calls and zero database reads.
 */

const SUMMARY_TTL_MS = 30 * 60 * 1000;

let cachedSummary = null;
let cachedAt = 0;
let summaryPromise = null;

function resolveSummaryUrl() {
    return new URL(
        "../../assets/data/community-summary.json",
        import.meta.url
    ).toString();
}

function hasCommunitySummaryData(data) {
    if (!data || typeof data !== "object") return false;
    const ratingsPorts = Array.isArray(data.ratings?.ports)
        ? data.ratings.ports
        : [];
    const compatKeys =
        data.compatibility &&
        typeof data.compatibility === "object" &&
        !Array.isArray(data.compatibility)
            ? Object.keys(data.compatibility)
            : [];
    const pop = data.popularity || {};
    const hasPopularity =
        (Array.isArray(pop.week) && pop.week.length > 0) ||
        (Array.isArray(pop.month) && pop.month.length > 0) ||
        (Array.isArray(pop.alltime) && pop.alltime.length > 0);
    return ratingsPorts.length > 0 || compatKeys.length > 0 || hasPopularity;
}

export function getCommunitySummaryTimestamp() {
    const raw = cachedSummary?.generatedAt;
    if (!raw) return 0;
    const ms = Date.parse(raw);
    return Number.isFinite(ms) ? ms : 0;
}

export async function loadCommunitySummary(forceRefresh = false) {
    if (
        !forceRefresh &&
        cachedSummary &&
        Date.now() - cachedAt < SUMMARY_TTL_MS
    ) {
        return cachedSummary;
    }

    if (!forceRefresh && summaryPromise) {
        return summaryPromise;
    }

    const request = (async () => {
        try {
            const response = await fetch(resolveSummaryUrl(), {
                method: "GET",
                cache: forceRefresh ? "no-store" : "default",
            });
            if (!response.ok) return cachedSummary;

            const data = await response.json();
            if (
                !data ||
                typeof data !== "object" ||
                !data.ratings ||
                !data.popularity ||
                !hasCommunitySummaryData(data)
            ) {
                return cachedSummary;
            }

            cachedSummary = data;
            cachedAt = Date.now();
            return cachedSummary;
        } catch {
            return cachedSummary;
        } finally {
            if (summaryPromise === request) {
                summaryPromise = null;
            }
        }
    })();

    summaryPromise = request;
    return request;
}
