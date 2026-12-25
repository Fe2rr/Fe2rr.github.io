/*
 * NAPL — GLOBAL SEARCH COMPONENT
 *
 * Shared across NAPL SPA views.
 */

import {
    normalizeSearchText,
    filterAndSortByQuery,
    clearHeroViewTransitions,
} from "../lib/helpers.js";

const MAX_SUGGESTIONS = 8;

export function initSearch(options = {}) {
    const {
        onCloseFallback = null,
        onQueryChange = null,
        onShowMore = null,
    } = options;

    let games = [];
    let duplicateNameKeys = new Set();

    const searchButton = document.getElementById("search-button");
    const searchContainer = document.getElementById("search-container");
    const searchInput = document.getElementById("search");
    const searchResults = document.getElementById("search-results");

    function rebuildDuplicateNameIndex() {
        const counts = new Map();
        for (const game of games) {
            const key =
                game?._searchName !== undefined
                    ? game._searchName
                    : normalizeSearchText(game?.name || "");
            if (!key) continue;
            counts.set(key, (counts.get(key) || 0) + 1);
        }
        duplicateNameKeys = new Set(
            Array.from(counts.entries())
                .filter(([, count]) => count > 1)
                .map(([key]) => key)
        );
    }

    function resetSearchBar() {
        if (searchInput) searchInput.value = "";
        if (searchResults) {
            searchResults.replaceChildren();
            searchResults.hidden = true;
        }
        searchContainer?.setAttribute("hidden", "");
        searchButton?.setAttribute("aria-expanded", "false");
        onQueryChange?.(false);
    }

    function closeSearch(triggerCallback = true) {
        if (!searchContainer || searchContainer.hasAttribute("hidden")) {
            return;
        }

        resetSearchBar();

        if (triggerCallback && onCloseFallback) {
            onCloseFallback();
        }
    }

    function openSearch() {
        if (!searchContainer) return;
        searchContainer.removeAttribute("hidden");
        searchButton?.setAttribute("aria-expanded", "true");
        searchInput?.focus();
    }

    function toggleSearch() {
        if (!searchContainer) return;
        if (searchContainer.hasAttribute("hidden")) {
            openSearch();
        } else {
            closeSearch();
        }
    }

    function renderSuggestions() {
        if (!searchInput || !searchResults) return;

        const rawQuery = String(searchInput.value || "").trim();
        const query = normalizeSearchText(rawQuery);
        searchResults.replaceChildren();
        onQueryChange?.(Boolean(query));

        if (!query) {
            searchResults.hidden = true;
            return;
        }

        const allMatches = filterAndSortByQuery(
            games,
            (game) =>
                game._searchName !== undefined
                    ? game._searchName
                    : normalizeSearchText(game.name),
            query,
            (v) => v
        );
        const matches = allMatches.slice(0, MAX_SUGGESTIONS);

        if (matches.length === 0) {
            searchResults.hidden = true;
            return;
        }

        const visibleNameCounts = new Map();
        for (const game of matches) {
            const key =
                game?._searchName !== undefined
                    ? game._searchName
                    : normalizeSearchText(game?.name || "");
            if (!key) continue;
            visibleNameCounts.set(key, (visibleNameCounts.get(key) || 0) + 1);
        }

        const fragment = document.createDocumentFragment();
        matches.forEach((game, idx) => {
            const link = document.createElement("a");
            link.className = "search-result is-entering";
            link.style.setProperty("--enter-index", String(idx));
            link.setAttribute("role", "listitem");
            link.href = `./?game=${encodeURIComponent(game.slug)}`;

            const titleSpan = document.createElement("span");
            titleSpan.className = "search-result-title";
            titleSpan.textContent = game.name;
            link.appendChild(titleSpan);

            const nameKey =
                game?._searchName !== undefined
                    ? game._searchName
                    : normalizeSearchText(game?.name || "");
            const isDuplicate =
                duplicateNameKeys.has(nameKey) ||
                (visibleNameCounts.get(nameKey) || 0) > 1;
            const platformLabel = String(
                game.platform || game.platforms?.[0] || ""
            ).trim();

            if (isDuplicate && platformLabel) {
                const platformSpan = document.createElement("span");
                platformSpan.className = "search-result-platform";
                platformSpan.textContent = `(${platformLabel})`;
                link.appendChild(platformSpan);
            }

            link.addEventListener(
                "animationend",
                () => link.classList.remove("is-entering"),
                { once: true }
            );
            link.addEventListener("click", (event) => {
                if (
                    event.button !== 0 ||
                    event.metaKey ||
                    event.ctrlKey ||
                    event.shiftKey ||
                    event.altKey
                ) {
                    return;
                }
                clearHeroViewTransitions();
                link.style.viewTransitionName = "napl-hero-title";
            });
            fragment.appendChild(link);
        });

        if (allMatches.length > MAX_SUGGESTIONS) {
            const remaining = allMatches.length - MAX_SUGGESTIONS;
            const showMoreLink = document.createElement("a");
            showMoreLink.className = "search-result-show-more is-entering";
            showMoreLink.style.setProperty("--enter-index", String(matches.length));
            showMoreLink.setAttribute("role", "listitem");
            showMoreLink.href = `./?q=${encodeURIComponent(rawQuery)}`;

            const labelSpan = document.createElement("span");
            labelSpan.textContent = `Show more (${remaining} remaining)`;

            const arrowSpan = document.createElement("span");
            arrowSpan.className = "search-result-show-more-arrow";
            arrowSpan.setAttribute("aria-hidden", "true");
            arrowSpan.textContent = "→";

            showMoreLink.append(labelSpan, arrowSpan);
            showMoreLink.addEventListener(
                "animationend",
                () => showMoreLink.classList.remove("is-entering"),
                { once: true }
            );
            fragment.appendChild(showMoreLink);
        }

        searchResults.appendChild(fragment);
        searchResults.hidden = false;
    }

    searchButton?.addEventListener("click", (event) => {
        event.stopPropagation();
        toggleSearch();
    });

    let searchInputTimer = 0;
    searchInput?.addEventListener("input", () => {
        if (searchInputTimer) {
            clearTimeout(searchInputTimer);
            searchInputTimer = 0;
        }
        if (!String(searchInput.value || "").trim()) {
            renderSuggestions();
            return;
        }
        searchInputTimer = setTimeout(() => {
            searchInputTimer = 0;
            renderSuggestions();
        }, 80);
    });

    searchInput?.addEventListener("keydown", (event) => {
        if (event.key !== "Enter") return;
        const rawQuery = String(searchInput.value || "").trim();
        if (!rawQuery || typeof onShowMore !== "function") return;
        event.preventDefault();
        closeSearch(false);
        onShowMore(rawQuery);
    });

    document.addEventListener("click", (event) => {
        if (!searchContainer || searchContainer.hasAttribute("hidden")) return;
        const clickedInside = searchContainer.contains(event.target);
        const clickedBtn = searchButton?.contains(event.target);
        if (!clickedInside && !clickedBtn) {
            closeSearch();
        }
    });

    window.addEventListener("scroll", () => closeSearch(), { passive: true });

    document.addEventListener("keydown", (event) => {
        if (
            event.key === "Escape" &&
            searchContainer &&
            !searchContainer.hasAttribute("hidden")
        ) {
            closeSearch();
            searchButton?.focus();
        }
    });

    return {
        setGames(loadedGames) {
            const catalogGames = Array.isArray(loadedGames) ? loadedGames : [];
            const standaloneNames = new Set(
                catalogGames.map((game) => normalizeSearchText(game?.name || ""))
            );
            const fallbackEntries = new Map();

            for (const app of catalogGames) {
                if (!Array.isArray(app?.compatibleGames) || app.compatibleGames.length === 0) {
                    continue;
                }
                for (const entry of app.compatibleGames) {
                    const name = String(
                        typeof entry === "string" ? entry : entry?.name || ""
                    ).trim();
                    const key = normalizeSearchText(name);
                    if (!key || standaloneNames.has(key) || fallbackEntries.has(key)) {
                        continue;
                    }
                    fallbackEntries.set(key, {
                        name,
                        slug: app.slug,
                        platform:
                            typeof entry === "object" && entry
                                ? String(entry.platform || app.platforms?.[0] || "")
                                : String(app.platforms?.[0] || ""),
                        _searchName: key,
                        _multiGameAppFallback: true,
                    });
                }
            }

            games = [...catalogGames, ...fallbackEntries.values()];
            rebuildDuplicateNameIndex();
        },
        closeSearch,
        resetSearchBar,
    };
}
