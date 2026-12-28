/*
 * NAPL — RATINGS SERVICE
 *
 * Uses the static GitHub community snapshot + local recent-vote overrides for
 * passive reads (zero Supabase invocations/egress) and only calls the Supabase
 * Edge Function when a user actively votes or restores an existing voter token.
 */

import {
    RATINGS_API_BASE,
    RATINGS_READ_API_URL,
    RATING_TOKEN_STORAGE_KEY,
} from "./config.js?v=2";
import { loadCommunitySummary } from "./community-summary.js?v=3";
import { getAccessToken } from "./auth.js?v=6";

const MY_VOTES_STORAGE_KEY = "napl_my_votes_v1";
const MY_VOTES_TTL_MS = 24 * 60 * 60 * 1000;
const RATING_OVERRIDES_STORAGE_KEY = "napl_rating_overrides_v1";
const RATING_OVERRIDES_TTL_MS = 24 * 60 * 60 * 1000;

let ratingTokenMemory = "";
let myVotesCache = null;
let myVotesPromise = null;
let ratingsCache = null;
let ratingsCacheComplete = false;
const reconciledRatingIds = new Set();
let reconcileRatingsPromise = null;

function normalizeRatingEntry(port) {
    const avg = Number(port?.avg);
    const votes = Number(port?.votes);
    const score = Number(port?.score);

    return {
        avg: Number.isFinite(avg) ? avg : 0,
        votes: Number.isFinite(votes) ? votes : 0,
        score: Number.isFinite(score) ? score : 0,
    };
}

function normalizeRatingsPayload(data) {
    const ratings = {};

    for (const port of data?.ports || []) {
        if (typeof port?.port_id !== "string" || !port.port_id.trim()) {
            continue;
        }
        ratings[port.port_id] = normalizeRatingEntry(port);
    }

    return ratings;
}

function getTokenFingerprint(token) {
    return typeof token === "string" ? token.slice(0, 16) : "";
}

function readStoredRatingToken() {
    if (ratingTokenMemory) {
        return ratingTokenMemory;
    }

    try {
        ratingTokenMemory =
            localStorage.getItem(RATING_TOKEN_STORAGE_KEY) || "";
    } catch {
        // Continue using the in-memory token.
    }

    return ratingTokenMemory;
}

export function getStoredRatingToken() {
    return readStoredRatingToken();
}

function storeRatingToken(token) {
    ratingTokenMemory = token;

    try {
        localStorage.setItem(RATING_TOKEN_STORAGE_KEY, token);
    } catch {
        // The token remains available for this page session.
    }
}

function readStoredMyVotes(token) {
    if (!token) return null;
    try {
        const raw = localStorage.getItem(MY_VOTES_STORAGE_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (
            !parsed ||
            parsed.fp !== getTokenFingerprint(token) ||
            typeof parsed.savedAt !== "number" ||
            Date.now() - parsed.savedAt > MY_VOTES_TTL_MS ||
            !parsed.votes ||
            typeof parsed.votes !== "object" ||
            Array.isArray(parsed.votes)
        ) {
            localStorage.removeItem(MY_VOTES_STORAGE_KEY);
            return null;
        }
        return parsed.votes;
    } catch {
        return null;
    }
}

function writeStoredMyVotes(token, votes) {
    if (!token) return;
    try {
        localStorage.setItem(
            MY_VOTES_STORAGE_KEY,
            JSON.stringify({
                fp: getTokenFingerprint(token),
                savedAt: Date.now(),
                votes,
            })
        );
    } catch {
        // Storage may be unavailable or full.
    }
}

const ratingUpdateListeners = new Set();

export function subscribeRatingUpdates(listener) {
    if (typeof listener !== "function") return () => {};
    ratingUpdateListeners.add(listener);
    return () => {
        ratingUpdateListeners.delete(listener);
    };
}

function notifyRatingUpdated(portId, rating) {
    if (!portId || !rating || typeof rating !== "object") return;
    for (const listener of ratingUpdateListeners) {
        try {
            listener(portId, rating);
        } catch {
            // Keep other listeners running
        }
    }
}

export function applyExternalRatingUpdate(portId, rating = null, myVote = undefined) {
    if (!portId) return;
    if (myVote !== undefined) {
        if (!myVotesCache) myVotesCache = {};
        const numericVote = Number(myVote);
        if (Number.isInteger(numericVote) && numericVote >= 1 && numericVote <= 5) {
            myVotesCache[portId] = numericVote;
        } else {
            delete myVotesCache[portId];
        }
        const token = readStoredRatingToken();
        if (token) writeStoredMyVotes(token, myVotesCache);
    }
    if (rating && typeof rating === "object") {
        const normalizedRating = normalizeRatingEntry(rating);
        if (!ratingsCache) ratingsCache = {};
        ratingsCache[portId] = normalizedRating;
        saveRatingOverride(portId, normalizedRating);
        notifyRatingUpdated(portId, normalizedRating);
    }
}

function parseSnapshotTimestamp(snapshot) {
    const raw = snapshot?.generatedAt;
    if (!raw) return 0;
    const ms = Date.parse(raw);
    return Number.isFinite(ms) ? ms : 0;
}

function readRatingOverrides(snapshotTimestampMs = 0) {
    try {
        const raw = localStorage.getItem(RATING_OVERRIDES_STORAGE_KEY);
        if (!raw) return {};
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
            return {};
        }

        const now = Date.now();
        const active = {};
        let pruned = false;
        for (const [portId, entry] of Object.entries(parsed)) {
            if (
                entry &&
                typeof entry.savedAt === "number" &&
                now - entry.savedAt <= RATING_OVERRIDES_TTL_MS &&
                entry.rating &&
                typeof entry.rating === "object"
            ) {
                if (snapshotTimestampMs > 0 && entry.savedAt < snapshotTimestampMs) {
                    pruned = true;
                    continue;
                }
                active[portId] = normalizeRatingEntry(entry.rating);
            } else {
                pruned = true;
            }
        }

        if (pruned) {
            const compact = {};
            for (const [portId, entry] of Object.entries(parsed)) {
                if (active[portId]) compact[portId] = entry;
            }
            if (Object.keys(compact).length > 0) {
                localStorage.setItem(RATING_OVERRIDES_STORAGE_KEY, JSON.stringify(compact));
            } else {
                localStorage.removeItem(RATING_OVERRIDES_STORAGE_KEY);
            }
        }

        return active;
    } catch {
        return {};
    }
}

function saveRatingOverride(portId, rating) {
    if (!portId || !rating || typeof rating !== "object") return;
    try {
        const raw = localStorage.getItem(RATING_OVERRIDES_STORAGE_KEY);
        const parsed = raw ? JSON.parse(raw) : {};
        const map =
            parsed && typeof parsed === "object" && !Array.isArray(parsed)
                ? parsed
                : {};
        const now = Date.now();
        map[portId] = {
            savedAt: now,
            rating: normalizeRatingEntry(rating),
        };
        const entries = Object.entries(map).filter(
            ([, entry]) =>
                entry &&
                typeof entry.savedAt === "number" &&
                now - entry.savedAt <= RATING_OVERRIDES_TTL_MS
        );
        const trimmed = entries.slice(-60);
        localStorage.setItem(
            RATING_OVERRIDES_STORAGE_KEY,
            JSON.stringify(Object.fromEntries(trimmed))
        );
    } catch {
        // Ignore storage write errors.
    }
}

async function postRatingRequest(endpoint, payload) {
    const accessToken = await getAccessToken().catch(() => null);
    const headers = { "Content-Type": "application/json" };
    if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
    const response = await fetch(RATINGS_API_BASE + endpoint, {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
        cache: "no-store",
    });

    const raw = await response.text();
    let data = {};

    try {
        data = raw ? JSON.parse(raw) : {};
    } catch {
        throw new Error("The ratings server returned an invalid response.");
    }

    if (!response.ok) {
        throw new Error(
            data.error ||
                data.message ||
                `Ratings server error (HTTP ${response.status}).`
        );
    }

    return data;
}

export async function getRatingToken() {
    const existingToken = readStoredRatingToken();
    if (existingToken) {
        return existingToken;
    }

    const data = await postRatingRequest("/token", {});

    if (!data || typeof data.token !== "string" || !data.token.trim()) {
        throw new Error(
            "The ratings server did not provide a valid voter token."
        );
    }

    storeRatingToken(data.token);
    return data.token;
}

function clearStoredRatingToken() {
    ratingTokenMemory = "";
    myVotesCache = null;
    myVotesPromise = null;

    try {
        localStorage.removeItem(RATING_TOKEN_STORAGE_KEY);
        localStorage.removeItem(MY_VOTES_STORAGE_KEY);
    } catch {
        // Continue using the in-memory token.
    }
}

async function postWithTokenRefresh(endpoint, payload) {
    let token = await getRatingToken();

    try {
        return await postRatingRequest(endpoint, { ...payload, token });
    } catch (error) {
        if (!(error instanceof Error) || error.message !== "invalid_token") {
            throw error;
        }

        clearStoredRatingToken();
        token = await getRatingToken();
        return postRatingRequest(endpoint, { ...payload, token });
    }
}

async function loadMyVotes(portId) {
    if (!portId) return myVotesCache || {};
    if (myVotesCache) return myVotesCache;

    // Never issue a new voter token or query Supabase just to check votes for
    // someone who has never voted on this browser.
    const existingToken = readStoredRatingToken();
    if (!existingToken) {
        myVotesCache = {};
        return myVotesCache;
    }

    const storedVotes = readStoredMyVotes(existingToken);
    if (storedVotes) {
        myVotesCache = storedVotes;
        return myVotesCache;
    }

    // The API returns the voter's complete vote map. Fetch it once and persist
    // locally so returning voters do not trigger repeated Supabase calls.
    if (!myVotesPromise) {
        myVotesPromise = postWithTokenRefresh("/my-votes", {})
            .then((data) => {
                if (!data || !data.votes || typeof data.votes !== "object" || Array.isArray(data.votes)) {
                    throw new Error("The ratings server returned an invalid vote response.");
                }

                const votes = {};
                for (const [id, rawValue] of Object.entries(data.votes)) {
                    const value = Number(rawValue);
                    if (typeof id === "string" && Number.isInteger(value) && value >= 1 && value <= 5) {
                        votes[id] = value;
                    }
                }
                myVotesCache = votes;
                writeStoredMyVotes(readStoredRatingToken(), votes);
                return myVotesCache;
            })
            .catch((error) => {
                myVotesPromise = null;
                throw error;
            });
    }

    return myVotesPromise;
}

export async function loadPortRatings(fresh = false) {
    if (!fresh && ratingsCacheComplete && ratingsCache) return ratingsCache;

    // Static GitHub snapshot first: passive game page loads make zero Supabase
    // calls and zero database egress. Local overrides keep recent votes instant.
    if (!fresh) {
        try {
            const summary = await loadCommunitySummary();
            if (
                summary?.ratings &&
                Array.isArray(summary.ratings.ports) &&
                summary.ratings.ports.length > 0
            ) {
                const overrides = readRatingOverrides(parseSnapshotTimestamp(summary));
                ratingsCache = {
                    ...normalizeRatingsPayload(summary.ratings),
                    ...overrides,
                };
                ratingsCacheComplete = true;
                return ratingsCache;
            }
        } catch (error) {
            console.warn("NAPL: could not load the static ratings summary.", error);
        }
    }

    const overrides = readRatingOverrides();

    // Fallback to live Supabase endpoint only if explicitly forced or snapshot is unavailable.
    try {
        const response = await fetch(RATINGS_READ_API_URL, {
            method: "GET",
            headers: { Accept: "application/json" },
            cache: fresh ? "no-store" : "default",
        });
        if (!response.ok) throw new Error(`Ratings read failed (HTTP ${response.status}).`);
        const payload = await response.json();
        if (!payload || !Array.isArray(payload.ports)) {
            throw new Error("The ratings server returned an invalid public summary.");
        }
        ratingsCache = {
            ...normalizeRatingsPayload(payload),
            ...overrides,
        };
        ratingsCacheComplete = payload.ports.length > 0;
        return ratingsCache;
    } catch (error) {
        console.warn("NAPL: live ratings unavailable; using cached values.", error);
    }

    return { ...(ratingsCache || {}), ...overrides };
}

export async function reconcileMissingRatingsForAccount(portIds = []) {
    const cleanIds = Array.from(
        new Set(
            (portIds || [])
                .map((id) => String(id || "").trim())
                .filter((id) => id && !reconciledRatingIds.has(id))
        )
    );
    if (cleanIds.length === 0) return ratingsCache || {};
    for (const id of cleanIds) reconciledRatingIds.add(id);

    if (!reconcileRatingsPromise) {
        reconcileRatingsPromise = loadPortRatings(true)
            .catch(() => ratingsCache || {})
            .finally(() => {
                reconcileRatingsPromise = null;
            });
    }

    const latest = await reconcileRatingsPromise;
    if (latest && typeof latest === "object") {
        for (const id of cleanIds) {
            const entry = latest[id];
            if (entry && entry.votes > 0) {
                saveRatingOverride(id, entry);
                notifyRatingUpdated(id, entry);
            }
        }
    }
    return latest || {};
}

export function createRatingActions() {
    return {
        async getMyVote(portId) {
            const votes = await loadMyVotes(portId);
            const value = Number(votes[portId]);

            return Number.isInteger(value) && value >= 1 && value <= 5
                ? value
                : 0;
        },

        async submitVote(portId, stars) {
            const result = await postWithTokenRefresh("/vote", {
                port_id: portId,
                stars,
            });

            if (!myVotesCache) myVotesCache = {};
            myVotesCache[portId] = stars;
            writeStoredMyVotes(readStoredRatingToken(), myVotesCache);

            if (result?.rating) {
                const normalizedRating = normalizeRatingEntry(result.rating);
                if (!ratingsCache) ratingsCache = {};
                ratingsCache[portId] = normalizedRating;
                saveRatingOverride(portId, normalizedRating);
                notifyRatingUpdated(portId, normalizedRating);
                return { myVote: stars, rating: normalizedRating };
            }

            const existing = ratingsCache?.[portId] || null;
            return { myVote: stars, rating: existing };
        },

        async removeVote(portId, previousStars = 0) {
            const result = await postWithTokenRefresh("/unvote", {
                port_id: portId,
            });

            if (!myVotesCache) myVotesCache = {};
            delete myVotesCache[portId];
            writeStoredMyVotes(readStoredRatingToken(), myVotesCache);

            if (result?.rating && typeof result.rating === "object") {
                const normalizedRating = normalizeRatingEntry(result.rating);
                if (!ratingsCache) ratingsCache = {};
                ratingsCache[portId] = normalizedRating;
                saveRatingOverride(portId, normalizedRating);
                notifyRatingUpdated(portId, normalizedRating);
                return { myVote: 0, rating: normalizedRating };
            }

            const existing = ratingsCache?.[portId];
            if (existing && existing.votes > 0) {
                const nextVotes = Math.max(0, existing.votes - 1);
                const removedStars =
                    Number.isInteger(previousStars) &&
                    previousStars >= 1 &&
                    previousStars <= 5
                        ? previousStars
                        : existing.avg;
                const nextAvg =
                    nextVotes > 0
                        ? Math.max(
                              1,
                              Math.min(
                                  5,
                                  Math.round(
                                      ((existing.avg * existing.votes - removedStars) /
                                          nextVotes) *
                                          100
                                  ) / 100
                              )
                          )
                        : 0;
                const fallbackRating = normalizeRatingEntry({
                    avg: nextAvg,
                    votes: nextVotes,
                    score: nextVotes > 0 ? existing.score : 0,
                });
                if (!ratingsCache) ratingsCache = {};
                ratingsCache[portId] = fallbackRating;
                saveRatingOverride(portId, fallbackRating);
                notifyRatingUpdated(portId, fallbackRating);
                return { myVote: 0, rating: fallbackRating };
            }

            const emptyRating = normalizeRatingEntry({ avg: 0, votes: 0, score: 0 });
            if (!ratingsCache) ratingsCache = {};
            ratingsCache[portId] = emptyRating;
            saveRatingOverride(portId, emptyRating);
            notifyRatingUpdated(portId, emptyRating);
            return { myVote: 0, rating: emptyRating };
        },
    };
}
