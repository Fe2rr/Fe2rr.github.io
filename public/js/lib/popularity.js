/* NAPL popularity service — GitHub snapshot for reads, dwell-gated & bot-filtered writes. */
import { createSlug } from "./helpers.js";
import { POPULARITY_API_BASE } from "./config.js?v=2";
import { loadCommunitySummary } from "./community-summary.js?v=2";

const POPULARITY_CACHE_TTL_MS = 30 * 60 * 1000;
const VISIT_CLIENT_RETRY_MS = 60 * 1000;
const VISIT_DWELL_MS = 4000;
const VISIT_DEDUP_STORAGE_KEY = "napl_popularity_visit_dedup_v1";
const VISIT_PENDING_STORAGE_KEY = "napl_popularity_visit_pending_v1";
const BOT_UA_PATTERN =
    /bot|crawl|spider|slurp|mediapartners|facebookexternalhit|bingpreview|headless|lighthouse|pagespeed|gtmetrix|pingdom|uptimerobot|curl|wget|python-requests|go-http-client|scrapy/i;

const LEGACY_SPLIT_AT_MS = Date.parse("2026-12-20T05:16:32.318Z");
const LEGACY_WEEK_DECAY_MS = 7 * 24 * 60 * 60 * 1000;
const LEGACY_MONTH_DECAY_MS = 30 * 24 * 60 * 60 * 1000;
// Frozen [week, month, alltime] totals captured right before splitting duplicate-name games per platform.
const LEGACY_POPULARITY_BASELINES = Object.freeze({
    "batman-arkham-asylum": [159, 159, 159],
    "bioshock": [70, 277, 1261],
    "borderlands-2": [151, 482, 1775],
    "broforce": [9, 48, 128],
    "brotato": [18, 33, 85],
    "call-of-duty-4-modern-warfare": [93, 503, 4440],
    "call-of-duty-black-ops": [85, 569, 579],
    "call-of-duty-black-ops-ii": [66, 349, 4139],
    "call-of-duty-modern-warfare-2": [40, 316, 354],
    "carmageddon": [7, 25, 334],
    "castlevania-symphony-of-the-night": [16, 66, 1199],
    "cult-of-the-lamb": [20, 125, 976],
    "devil-may-cry-3-special-edition": [173, 613, 2287],
    "dishonored": [340, 340, 340],
    "disney-s-aladdin": [0, 98, 98],
    "divinity-original-sin-ii-definitive-edition": [121, 195, 807],
    "doom-3": [17, 151, 272],
    "dragon-ball-fighterz": [143, 193, 193],
    "flatout-2": [87, 140, 286],
    "grand-theft-auto-liberty-city-stories": [20, 91, 567],
    "grand-theft-auto-san-andreas": [250, 1209, 1209],
    "grand-theft-auto-v": [699, 2634, 11494],
    "grand-theft-auto-vice-city-stories": [32, 140, 812],
    "hades": [158, 378, 1928],
    "hades-2": [50, 236, 1683],
    "heart-of-darkness": [18, 21, 0],
    "hollow-knight": [49, 224, 747],
    "hollow-knight-silksong": [71, 241, 815],
    "inscryption": [44, 60, 166],
    "left-4-dead-2": [369, 879, 2354],
    "lego-marvel-super-heroes": [93, 500, 2149],
    "luigi-s-mansion": [46, 88, 1061],
    "max-payne-2-the-fall-of-max-payne": [21, 95, 360],
    "mina-the-hollower": [18, 75, 272],
    "minecraft-dungeons": [87, 268, 884],
    "monster-hunter-3-ultimate": [15, 206, 366],
    "motorstorm-arctic-edge": [5, 122, 369],
    "naruto-shippuden-ultimate-ninja-storm-2": [102, 147, 675],
    "naruto-x-boruto-ultimate-ninja-storm-connections": [102, 231, 231],
    "need-for-speed-carbon": [155, 336, 2717],
    "need-for-speed-most-wanted-2005": [287, 808, 6256],
    "need-for-speed-the-run": [170, 172, 172],
    "need-for-speed-underground": [87, 171, 1563],
    "need-for-speed-underground-2": [117, 633, 4978],
    "nine-sols": [40, 176, 851],
    "operation-carnage": [0, 29, 0],
    "ori-and-the-blind-forest-definitive-edition": [185, 185, 185],
    "plants-vs-zombies": [10, 34, 338],
    "prince-of-persia": [22, 295, 606],
    "prince-of-persia-the-sands-of-time": [15, 85, 1274],
    "rayman-origins": [20, 164, 468],
    "resident-evil-4": [152, 715, 3314],
    "shadow-of-the-colossus": [148, 737, 3157],
    "shrek-2": [0, 26, 135],
    "sonic-shuffle": [0, 41, 0],
    "steven-universe-unleash-the-light": [55, 55, 0],
    "story-of-seasons-a-wonderful-life": [66, 66, 0],
    "the-amazing-spider-man": [133, 619, 1557],
    "top-gear-2": [15, 0, 0],
    "torchlight": [10, 46, 937],
    "ultra-street-fighter-iv": [90, 301, 967],
    "unicorn-overlord": [28, 149, 149],
    "untitled-goose-game": [11, 103, 185],
});

function getLegacyBaselineVisits(legacyKey, period) {
    const cleanLegacy = normalizePopularityKey(legacyKey);
    if (!cleanLegacy) return 0;
    const entry = LEGACY_POPULARITY_BASELINES[cleanLegacy];
    if (Array.isArray(entry)) {
        if (period === "alltime") return Number(entry[2]) || 0;
        const elapsed = Math.max(0, Date.now() - LEGACY_SPLIT_AT_MS);
        if (period === "week") {
            const factor = Math.max(0, 1 - elapsed / LEGACY_WEEK_DECAY_MS);
            return Math.round((Number(entry[0]) || 0) * factor);
        }
        if (period === "month") {
            const factor = Math.max(0, 1 - elapsed / LEGACY_MONTH_DECAY_MS);
            return Math.round((Number(entry[1]) || 0) * factor);
        }
        return 0;
    }
    // Fallback for future duplicate-name groups not in the initial snapshot.
    return popularByPeriod.get(period)?.get(cleanLegacy) || 0;
}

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

export function getPopularVisits(popularityKey, period = "alltime", legacyKey = "") {
    const normalizedPeriod = String(period || "alltime").trim().toLowerCase();
    const key = normalizePopularityKey(popularityKey);
    const currentVisits = popularByPeriod.get(normalizedPeriod)?.get(key) || 0;
    const cleanLegacy = normalizePopularityKey(legacyKey);
    if (cleanLegacy && cleanLegacy !== key) {
        return currentVisits + getLegacyBaselineVisits(cleanLegacy, normalizedPeriod);
    }
    return currentVisits;
}

export async function ensureAllTimePopular() {
    return ensurePopularPeriod("alltime");
}

export function getAllTimeVisits(popularityKey, legacyKey = "") {
    return getPopularVisits(popularityKey, "alltime", legacyKey);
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
