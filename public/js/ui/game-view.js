/*
 * NAPL — GAME DETAIL VIEW CONTROLLER (SPA)
 */

import { createSlug } from "../lib/helpers.js";
import { registerGameVisit } from "../lib/popularity.js";
import { getCommunitySummaryTimestamp } from "../lib/community-summary.js?v=3";
import { getAccountActivity } from "../lib/account-sync.js?v=15";
import {
    loadPortRatings,
    createRatingActions,
    reconcileMissingRatingsForAccount,
} from "../lib/ratings.js?v=7";
import {
    loadGameCompatibility,
    createCompatibilityActions,
    normalizeCompatSummary,
    reconcileMissingCompatForAccount,
} from "../lib/compatibility-api.js?v=16";
import { renderGameDetailSkeletons } from "./loading.js";
import {
    isMultiGameApp,
    findGamesUsingApp,
    getMultiGameApps,
    buildCompatGamePortId,
    buildVirtualMultiGameAppGame,
    getLinkedPortIdsForApp,
} from "./multi-game-apps.js?v=20";
import { displayGame } from "./game-render.js?v=64";

export function createGameViewController() {
    const gameHeader = document.getElementById("game-header");
    const portsHeader = document.getElementById("ports-header");
    const portList = document.getElementById("port-list");
    const status = document.getElementById("game-status");

    let activeRequestId = 0;
    let cancelPendingVisit = null;

    function stopPendingVisit() {
        if (typeof cancelPendingVisit === "function") {
            cancelPendingVisit();
            cancelPendingVisit = null;
        }
    }

    async function openGame(requestedSlug, catalog, { focusPortId = "" } = {}) {
        if (!gameHeader || !portList || !status) {
            console.error("NAPL: required game view elements are missing.");
            return;
        }

        stopPendingVisit();
        const requestId = ++activeRequestId;
        status.classList.remove("sr-only");

        if (!requestedSlug) {
            if (portsHeader) portsHeader.hidden = true;
            gameHeader.textContent = "No game selected.";
            status.textContent = "Return to the list and select a game.";
            portList.replaceChildren();
            document.title = "Game Details — NAPL";
            return;
        }

        const targetSlug = createSlug(requestedSlug);
        let game = catalog?.games?.find((item) => item.slug === targetSlug) || null;
        if (!game && Array.isArray(catalog?.games)) {
            const matchedApp = getMultiGameApps(catalog.games).find(
                (app) => app && app.slug === targetSlug
            );
            if (matchedApp) {
                game = buildVirtualMultiGameAppGame(matchedApp, catalog.allRows);
            }
        }

        if (!game) {
            if (portsHeader) portsHeader.hidden = true;
            gameHeader.textContent = "Game not found.";
            status.textContent =
                "This game could not be found in the spreadsheet.";
            portList.replaceChildren();
            document.title = "Game Not Found — NAPL";
            return;
        }

        document.title = `${game.name} — NAPL`;
        status.textContent = "";
        if (portsHeader) portsHeader.hidden = true;
        const skeletonStartedAt = performance.now();
        renderGameDetailSkeletons(gameHeader, portList, Math.max(1, Math.min(game.ports?.length || 2, 3)));
        cancelPendingVisit = registerGameVisit(game.popularityKey || game.name);

        try {
            const isAppEntry = isMultiGameApp(game);
            const portIds = Array.from(
                new Set(
                    (game.ports || [])
                        .map((port) => String(port?.portId || "").trim())
                        .filter(Boolean)
                )
            );
            const appProjectAliases = isAppEntry
                ? (game.ports || [])
                      .map((port) => String(port?.project || "").trim())
                      .filter(Boolean)
                : [];
            const linkedPortIds = isAppEntry
                ? Array.from(
                      new Set([
                          ...(Array.isArray(game.linkedPortIds) ? game.linkedPortIds : []),
                          ...getLinkedPortIdsForApp(
                              game.name,
                              catalog.allRows,
                              appProjectAliases
                          ),
                      ])
                  )
                : [];
            const compatTargetIds = isAppEntry
                ? Array.from(
                      new Set(
                          findGamesUsingApp(
                              game.name,
                              catalog.allRows,
                              game.compatibleGames,
                              game.slug,
                              appProjectAliases
                          )
                              .map((item) => String(item?.portId || "").trim())
                              .filter(Boolean)
                      )
                  )
                : Array.from(
                      new Set([
                          ...portIds,
                          ...getMultiGameApps(catalog.games)
                              .filter((app) =>
                                  app?.explicitApp &&
                                  Array.isArray(app.games) &&
                                  app.games.some((entry) =>
                                      entry?.slug && game.slug
                                          ? String(entry.slug) === String(game.slug)
                                          : String(entry?.name || "").trim().toLowerCase() ===
                                            String(game.name || "").trim().toLowerCase()
                                  )
                              )
                              .map((app) => buildCompatGamePortId(app.slug, game.name)),
                      ])
                  );
            const appRatingPortIds = isAppEntry
                ? Array.from(new Set([...portIds, ...linkedPortIds, ...compatTargetIds].filter(Boolean)))
                : [];

            let [ratings, compatibility] = await Promise.all([
                loadPortRatings(),
                loadGameCompatibility(compatTargetIds),
            ]);

            // If the signed-in user already has a rating or report newer than (or
            // missing from) the static snapshot, refresh those live entries once so
            // Rated/Reported buttons never sit next to empty counts.
            const accountActivity = getAccountActivity();
            const snapshotTime = getCommunitySummaryTimestamp();
            const ratingCandidateIds = new Set([...portIds, ...appRatingPortIds]);
            const compatCandidateIds = new Set(compatTargetIds);

            const staleRatingIds = accountActivity.ratings
                .filter((item) => {
                    const id = String(item?.port_id || "").trim();
                    if (!id || !ratingCandidateIds.has(id) || Number(item?.stars) < 1) {
                        return false;
                    }
                    const currentVotes = Number(ratings?.[id]?.votes) || 0;
                    const updatedMs = Date.parse(item?.updated_at || "") || 0;
                    return currentVotes === 0 || (snapshotTime > 0 && updatedMs > snapshotTime);
                })
                .map((item) => String(item.port_id).trim());

            const staleCompatIds = accountActivity.reports
                .filter((item) => {
                    const id = String(item?.port_id || "").trim();
                    if (!id || !compatCandidateIds.has(id)) return false;
                    const currentTotal = normalizeCompatSummary(compatibility?.[id]).total;
                    const updatedMs = Date.parse(item?.updated_at || "") || 0;
                    return currentTotal === 0 || (snapshotTime > 0 && updatedMs > snapshotTime);
                })
                .map((item) => String(item.port_id).trim());

            if (staleRatingIds.length > 0 || staleCompatIds.length > 0) {
                const [freshRatings, freshCompat] = await Promise.all([
                    staleRatingIds.length > 0
                        ? reconcileMissingRatingsForAccount(staleRatingIds)
                        : Promise.resolve(null),
                    staleCompatIds.length > 0
                        ? reconcileMissingCompatForAccount(staleCompatIds)
                        : Promise.resolve(null),
                ]);
                if (freshRatings) ratings = freshRatings;
                if (freshCompat && Object.keys(freshCompat).length > 0) {
                    compatibility = { ...compatibility, ...freshCompat };
                }
            }

            // Keep the game-detail placeholders visible long enough to be perceived,
            // even when cached API responses resolve almost immediately.
            const remainingSkeletonMs = 400 - (performance.now() - skeletonStartedAt);
            if (remainingSkeletonMs > 0) {
                await new Promise((resolve) => setTimeout(resolve, remainingSkeletonMs));
            }

            if (requestId !== activeRequestId) return;

            displayGame(
                game,
                catalog.allRows,
                ratings,
                createRatingActions(),
                compatibility,
                createCompatibilityActions(),
                { focusPortId, games: catalog.games, appRatingPortIds }
            );
        } catch (error) {
            if (requestId !== activeRequestId) return;
            console.error("NAPL: could not load selected game.", error);
            if (portsHeader) portsHeader.hidden = true;
            status.classList.remove("sr-only");
            gameHeader.textContent = "Could not load this game.";
            status.textContent =
                error instanceof Error
                    ? error.message
                    : "An unexpected error occurred.";
            portList.replaceChildren();
        }
    }

    function clear() {
        activeRequestId++;
        stopPendingVisit();
    }

    return {
        openGame,
        clear,
    };
}
