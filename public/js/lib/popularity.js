/* NAPL popularity service — GitHub snapshot for reads, dwell-gated & bot-filtered writes. */
import { createSlug } from "./helpers.js";
import { POPULARITY_API_BASE } from "./config.js";
import { loadCommunitySummary } from "./community-summary.js";

const POPULARITY_CACHE_TTL_MS = 30 * 60 * 1000;
const VISIT_CLIENT_RETRY_MS = 60 * 1000;
const VISIT_DWELL_MS = 4000;
const VISIT_DEDUP_STORAGE_KEY = "napl_popularity_visit_dedup_v1";
const VISIT_PENDING_STORAGE_KEY = "napl_popularity_visit_pending_v1";
const BOT_UA_PATTERN =
    /bot|crawl|spider|slurp|mediapartners|facebookexternalhit|bingpreview|headless|lighthouse|pagespeed|gtmetrix|pingdom|uptimerobot|curl|wget|python-requests|go-http-client|scrapy/i;

const popularByPeriod = new Map();
const popularFetchedAt = new Map();
const popularPromises = new Map();
const recentVisitSentAt = new Map();

function isLikelyAutomatedVisit() {
    if (typeof navigator !== "undefined") {
        if (navigator.webdriver === true) return true;
        const ua = String(navigator.userAgent || "");
        if (!ua || BOT_UA_PATTERN.test(ua)) return true;
    }
    if (
        typeof document !== "undefined" &&
        document.visibilityState === "prerender"
    ) {
        return true;
    }
    return false;
}

function hasStoredVisitToday(game) {
    try {
        const today = new Date().toISOString().slice(0, 10);
        const stored = JSON.parse(localStorage.getItem(VISIT_DEDUP_STORAGE_KEY) || "{}");
        return stored?.day === today && stored?.games?.[game] === true;
    } catch {
        return false;
    }
}

function markStoredVisitToday(game) {
    try {
        const today = new Date().toISOString().slice(0, 10);
        let stored = JSON.parse(localStorage.getItem(VISIT_DEDUP_STORAGE_KEY) || "{}");
        if (!stored || stored.day !== today || !stored.games || typeof stored.games !== "object") {
            stored = { day: today, games: {} };
        }
        stored.games[game] = true;
        const keys = Object.keys(stored.games);
        if (keys.length > 1500) {
            for (const key of keys.slice(0, keys.length - 1500)) delete stored.games[key];
        }
        localStorage.setItem(VISIT_DEDUP_STORAGE_KEY, JSON.stringify(stored));
    } catch {
        // Continue without persistent dedup when storage is unavailable.
    }
}


function reservePendingVisit(game) {
    try {
        const today = new Date().toISOString().slice(0, 10);
        const now = Date.now();
        const stored = JSON.parse(localStorage.getItem(VISIT_PENDING_STORAGE_KEY) || "{}");
        const games = stored?.day === today && stored?.games && typeof stored.games === "object"
            ? stored.games
            : {};
        const pendingAt = Number(games[game]) || 0;
        if (pendingAt && now - pendingAt < VISIT_CLIENT_RETRY_MS) return false;
        games[game] = now;
        for (const [key, value] of Object.entries(games)) {
            if (!Number.isFinite(Number(value)) || now - Number(value) >= VISIT_CLIENT_RETRY_MS) {
                delete games[key];
            }
        }
        games[game] = now;
        localStorage.setItem(VISIT_PENDING_STORAGE_KEY, JSON.stringify({ day: today, games }));
    } catch {
        // Continue without cross-tab dedup when storage is unavailable.
    }
    return true;
}

function releasePendingVisit(game) {
    try {
        const today = new Date().toISOString().slice(0, 10);
        const stored = JSON.parse(localStorage.getItem(VISIT_PENDING_STORAGE_KEY) || "{}");
        if (stored?.day !== today || !stored?.games || typeof stored.games !== "object") return;
        delete stored.games[game];
        if (Object.keys(stored.games).length) {
            localStorage.setItem(VISIT_PENDING_STORAGE_KEY, JSON.stringify(stored));
        } else {
            localStorage.removeItem(VISIT_PENDING_STORAGE_KEY);
        }
    } catch {
        // Ignore storage errors.
    }
}

function normalizePopularityKey(value) {
    const key = createSlug(value || "");
    return /^[a-z0-9][a-z0-9-]{0,179}$/.test(key) ? key : "";
}

function buildPopularityMap(items) {
    const map = new Map();
    for (const item of items || []) {
        const visits = Number(item?.visits) || 0;
        const key = normalizePopularityKey(item?.slug || item?.game_key);
        if (key) map.set(key, visits);
    }
    return map;
}

function hydrateAllPeriodsFromSummary(summary) {
    const now = Date.now();
    for (const p of ["week", "month", "alltime"]) {
        if (Array.isArray(summary?.popularity?.[p])) {
            popularByPeriod.set(p, buildPopularityMap(summary.popularity[p]));
            popularFetchedAt.set(p, now);
        }
    }
}

export async function ensurePopularPeriod(period = "alltime") {
    const normalized = String(period || "alltime").trim().toLowerCase();
    if (!["week", "month", "alltime"].includes(normalized)) return new Map();

    const cached = popularByPeriod.get(normalized);
    if (
        cached &&
        Date.now() - (popularFetchedAt.get(normalized) || 0) <
            POPULARITY_CACHE_TTL_MS
    ) {
        return cached;
    }

    if (popularPromises.has(normalized)) return popularPromises.get(normalized);

    const previous = cached || new Map();
    const promise = (async () => {
        const summary = await loadCommunitySummary();
        if (Array.isArray(summary?.popularity?.[normalized])) {
            hydrateAllPeriodsFromSummary(summary);
            return popularByPeriod.get(normalized) || previous;
        }

        // Popularity is a GitHub-hosted static snapshot. Never read the full
        // ranking from Supabase on a passive visit.
        return previous;
    })()
        .catch((error) => {
            console.warn(`Could not load ${normalized} popularity:`, error);
            return previous;
        })
        .finally(() => popularPromises.delete(normalized));

    popularPromises.set(normalized, promise);
    return promise;
}

export function getPopularVisits(popularityKey, period = "alltime") {
    const key = normalizePopularityKey(popularityKey);
    return (
        popularByPeriod
            .get(String(period || "alltime").trim().toLowerCase())
            ?.get(key) || 0
    );
}

export async function ensureAllTimePopular() {
    return ensurePopularPeriod("alltime");
}

export function getAllTimeVisits(popularityKey) {
    return getPopularVisits(popularityKey, "alltime");
}

export function registerGameVisit(popularityKey) {
    const game = normalizePopularityKey(popularityKey);
    if (!game) return () => {};
    if (isLikelyAutomatedVisit()) return () => {};
    if (hasStoredVisitToday(game)) return () => {};
    if (!reservePendingVisit(game)) return () => {};

    const now = Date.now();
    const lastSent = recentVisitSentAt.get(game) || 0;
    if (now - lastSent < VISIT_CLIENT_RETRY_MS) return () => {};

    let cancelled = false;
    let requestStarted = false;
    let timerId = null;

    const cleanup = () => {
        cancelled = true;
        if (timerId !== null) {
            clearTimeout(timerId);
            timerId = null;
        }
        if (!requestStarted) releasePendingVisit(game);
        if (typeof window !== "undefined") {
            window.removeEventListener("pagehide", cleanup);
        }
    };

    const sendVisit = () => {
        timerId = null;
        if (typeof window !== "undefined") {
            window.removeEventListener("pagehide", cleanup);
        }
        if (cancelled) return;
        if (
            typeof document !== "undefined" &&
            document.visibilityState === "hidden"
        ) {
            return;
        }
        if (hasStoredVisitToday(game)) {
            releasePendingVisit(game);
            return;
        }

        const sendAt = Date.now();
        const prevSent = recentVisitSentAt.get(game) || 0;
        if (sendAt - prevSent < VISIT_CLIENT_RETRY_MS) {
            releasePendingVisit(game);
            return;
        }
        recentVisitSentAt.set(game, sendAt);
        requestStarted = true;

        fetch(POPULARITY_API_BASE, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ game }),
            cache: "no-store",
            keepalive: true,
        })
            .then((response) => {
                if (!response.ok) throw new Error(`HTTP ${response.status}`);
                return response.json();
            })
            .then((result) => {
                markStoredVisitToday(game);
                releasePendingVisit(game);
                if (result?.counted) {
                    for (const period of ["week", "month", "alltime"]) {
                        const map = popularByPeriod.get(period);
                        if (map) map.set(game, (map.get(game) || 0) + 1);
                    }
                }
            })
            .catch((error) => {
                releasePendingVisit(game);
                console.warn("NAPL: could not register the game visit.", error);
            });
    };

    if (typeof window !== "undefined") {
        window.addEventListener("pagehide", cleanup, { once: true });
    }
    timerId = setTimeout(sendVisit, VISIT_DWELL_MS);

    return cleanup;
}
