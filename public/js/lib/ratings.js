/*
 * NAPL — RATINGS SERVICE
 *
 * Connects to the Supabase Edge Function ratings API.
 */

import {
    RATINGS_API_BASE,
    RATINGS_READ_API_URL,
    RATING_TOKEN_STORAGE_KEY,
} from "./config.js";
import { loadCommunitySummary } from "./community-summary.js";

let ratingTokenMemory = "";
let myVotesCache = null;
let myVotesPromise = null;
let ratingsCache = null;

function normalizeRatingsPayload(data) {
    const ratings = {};

    for (const port of data?.ports || []) {
        if (typeof port?.port_id !== "string" || !port.port_id.trim()) {
            continue;
        }

        const avg = Number(port.avg);
        const votes = Number(port.votes);
        const score = Number(port.score);

        ratings[port.port_id] = {
            avg: Number.isFinite(avg) ? avg : 0,
            votes: Number.isFinite(votes) ? votes : 0,
            score: Number.isFinite(score) ? score : 0,
        };
    }

    return ratings;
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

function storeRatingToken(token) {
    ratingTokenMemory = token;

    try {
        localStorage.setItem(RATING_TOKEN_STORAGE_KEY, token);
    } catch {
        // The token remains available for this page session.
    }
}

async function postRatingRequest(endpoint, payload) {
    const response = await fetch(RATINGS_API_BASE + endpoint, {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
        },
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

    // The API returns the voter's complete vote map. Fetch it once per page,
    // not once for every port displayed in a game.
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
    if (!fresh && ratingsCache) return ratingsCache;

    // One authoritative read per page session keeps aggregates current after reloads.
    try {
        const response = await fetch(RATINGS_READ_API_URL, {
            method: "GET",
            headers: { Accept: "application/json" },
            cache: "no-store",
        });
        if (!response.ok) throw new Error(`Ratings read failed (HTTP ${response.status}).`);
        const payload = await response.json();
        if (!payload || !Array.isArray(payload.ports)) {
            throw new Error("The ratings server returned an invalid public summary.");
        }
        ratingsCache = normalizeRatingsPayload(payload);
        return ratingsCache;
    } catch (error) {
        console.warn("NAPL: live ratings unavailable; using the last static snapshot.", error);
    }

    try {
        const summary = await loadCommunitySummary();
        if (summary?.ratings && Array.isArray(summary.ratings.ports)) {
            ratingsCache = normalizeRatingsPayload(summary.ratings);
            return ratingsCache;
        }
    } catch (error) {
        console.warn("NAPL: could not load the static ratings summary.", error);
    }

    ratingsCache = ratingsCache || {};
    return ratingsCache;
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

            if (result?.rating) {
                if (!ratingsCache) ratingsCache = {};
                ratingsCache[portId] = result.rating;
                return { myVote: stars, rating: result.rating };
            }

            const updatedRatings = await loadPortRatings(true);
            return { myVote: stars, rating: updatedRatings[portId] || null };
        },
    };
}
