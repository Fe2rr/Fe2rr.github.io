/*
 * NAPL — GAME DETAIL VIEW CONTROLLER (SPA)
 */

import { createSlug } from "../lib/helpers.js";
import { registerGameVisit } from "../lib/popularity.js";
import { loadPortRatings, createRatingActions } from "../lib/ratings.js?v=5";
import {
    loadGameCompatibility,
    createCompatibilityActions,
} from "../lib/compatibility-api.js?v=14";
import { renderGameDetailSkeletons } from "./loading.js";
import {
    isMultiGameApp,
    findGamesUsingApp,
    getMultiGameApps,
    buildCompatGamePortId,
    buildVirtualMultiGameAppGame,
    getLinkedPortIdsForApp,
} from "./multi-game-apps.js?v=19";
import { displayGame } from "./game-render.js?v=62";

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

            const [ratings, compatibility] = await Promise.all([
                loadPortRatings(),
                loadGameCompatibility(compatTargetIds),
            ]);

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
