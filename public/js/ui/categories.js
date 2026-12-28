/*
 * NAPL — ALL GAMES VIEW, FILTERS & SORTING
 */

import {
    compareText,
    compareTextNumeric,
    normalizeText,
    normalizeSearchText,
    normalizePlatformLabel,
    normalizeDeveloperName,
    normalizeYearValue,
    getMatchingDeveloperPort,
    getMatchingPlatformPort,
    extractGameGenres,
    parseLastUpdate,
    parseDateAdded,
    getLatestUpdate,
    getDateAdded,
    filterAndSortByQuery,
    isRenderableCoverUrl,
    isMultiGameAppsPlatform,
} from "../lib/helpers.js";
import { loadOptimizedCoverImage } from "../lib/cover-fallback.js";
import {
    ensurePopularPeriod,
    getPopularVisits,
    ensureAllTimePopular,
} from "../lib/popularity.js";
import { loadPortRatings, subscribeRatingUpdates } from "../lib/ratings.js?v=6";
import {
    loadAllCompatibilitySummaries,
    subscribeCompatibilityUpdates,
} from "../lib/compatibility-api.js?v=15";
import {
    createHomeGameCard,
    getRepresentativePort,
    getBestPortRating,
    getGameCompatibilityAggregate,
    updateHomeCardRating,
    updateHomeCardCompat,
} from "./game-card.js?v=23";
import { createPlatformIcon } from "./platform-icons.js";
import {
    isDualScreen,
    isMultiGameApp,
    getMultiGameApps,
    sortMultiGameApps,
    aggregateRatingsForPortIds,
    buildProjectToMultiAppMap,
    resolveMultiGameAppForPort,
} from "./multi-game-apps.js?v=15";
import {
    isFavoriteGame,
    subscribeFavorites,
} from "../lib/favorites.js?v=2";

const HOME_LAYOUT_STORAGE_KEY = "napl_home_layout_v1";

function readStoredHomeLayout() {
    try {
        return localStorage.getItem(HOME_LAYOUT_STORAGE_KEY) === "grid"
            ? "grid"
            : "list";
    } catch {
        return "list";
    }
}

function writeStoredHomeLayout(layout) {
    try {
        localStorage.setItem(
            HOME_LAYOUT_STORAGE_KEY,
            layout === "grid" ? "grid" : "list"
        );
    } catch {
        // Ignore storage write errors
    }
}

export function createCategoryController(state, options = {}) {
    const {
        onFiltersChange = null,
        onClearFilters = null,
        onViewStateChange = null,
    } = options;
    const gameList = document.getElementById("game-list");
    const statusElement = document.getElementById("status");
    const categoryControls = document.getElementById("category-controls");
    const categoryFiltersAccordion = document.getElementById(
        "category-filters-accordion"
    );
    const categoryFiltersToggle = document.getElementById(
        "category-filters-toggle"
    );
    const categoryFiltersPanel = document.getElementById(
        "category-filters-panel"
    );
    const categoryFiltersActiveSummary = document.getElementById(
        "category-filters-active-summary"
    );
    const categoryFiltersContainer = document.getElementById("category-filters");
    const filterTriggerButtons = Array.from(
        document.querySelectorAll(".category-filter-trigger[data-filter-key]")
    );
    const filterSingleClearButtons = Array.from(
        document.querySelectorAll(".category-filter-single-clear[data-clear-filter]")
    );
    const filterValueElements = {
        platform: document.getElementById("filter-platform-value"),
        genre: document.getElementById("filter-genre-value"),
        year: document.getElementById("filter-year-value"),
        developer: document.getElementById("filter-developer-value"),
    };
    const filterTray = document.getElementById("category-filter-tray");
    const filterTrayTitle = document.getElementById("category-filter-tray-title");
    const filterTrayCount = document.getElementById("category-filter-tray-count");
    const filterTrayReset = document.getElementById("category-filter-tray-reset");
    const filterTrayClose = document.getElementById("category-filter-tray-close");
    const filterTraySearchWrap = document.getElementById(
        "category-filter-tray-search-wrap"
    );
    const filterTraySearch = document.getElementById("category-filter-tray-search");
    const filterTrayGrid = document.getElementById("category-filter-tray-grid");
    const activeFilterClear = document.getElementById("active-filter-clear");
    const categorySearchInput = document.getElementById("category-search");
    const categorySortDropdown = document.getElementById("category-sort-dropdown");
    const categorySortTrigger = document.getElementById("category-sort-trigger");
    const categorySortValue = document.getElementById("category-sort-value");
    const categorySortMenu = document.getElementById("category-sort-menu");
    const categorySortOptions = document.querySelectorAll(".category-sort-option");
    const categorySortDirection = document.getElementById("category-sort-direction");
    const SORT_LABELS = {
        added: "Added",
        updated: "Updated",
        popular: "Popular",
        rating: "Top rated",
        reports: "Most reported",
        name: "A–Z",
    };
    const homeLayoutToggle = document.getElementById("home-layout-toggle");
    const homeLayoutOptions = document.querySelectorAll(".home-layout-option[data-layout]");
    const favoritesViewBanner = document.getElementById("favorites-view-banner");
    const popularPeriodRow = document.getElementById("popular-period-row");
    const popularTabs = document.querySelectorAll(".popular-tab[data-period]");
    const multiAppsFilterRow = document.getElementById("multi-apps-filter-row");
    const multiAppsFilterTabs = document.querySelectorAll("[data-apps-filter]");
    const showMoreContainer = document.getElementById("show-more-container");
    const showMoreButton = document.getElementById("show-more-button");

    let selectedAppsSegment = "all";

    const LIST_PAGE_SIZE = 30;
    const GRID_PAGE_SIZE = 60;
    let homeLayout = readStoredHomeLayout();
    let visibleLimit = homeLayout === "grid" ? GRID_PAGE_SIZE : LIST_PAGE_SIZE;
    let currentList = [];
    let currentMode = "games";
    let renderedCount = 0;
    let renderedCards = [];
    let activeMasonryColumnCount = 0;

    function getMasonryColumnCount() {
        return (window.innerWidth || 1200) >= 900 ? 6 : 3;
    }

    function pickShortestIndex(heights) {
        let bestIdx = 0;
        let minHeight = heights[0] ?? 0;
        for (let i = 1; i < heights.length; i++) {
            if (heights[i] < minHeight) {
                minHeight = heights[i];
                bestIdx = i;
            }
        }
        return bestIdx;
    }

    function estimateCardHeight(card) {
        const measured = Number(card?.dataset?.estHeight || 0);
        return measured > 0 ? measured : 260;
    }

    function syncMasonryGrid(_enable) {
        if (!gameList) return;
        const wasMasonry = gameList.classList.contains("is-masonry-grid");
        gameList.classList.remove("is-masonry-grid");
        activeMasonryColumnCount = 0;
        if (wasMasonry && renderedCards.length > 0) {
            const fragment = document.createDocumentFragment();
            for (const card of renderedCards) {
                fragment.appendChild(card);
            }
            gameList.replaceChildren(fragment);
        }
    }

    function getPageSize() {
        return currentMode === "games" && homeLayout === "grid"
            ? GRID_PAGE_SIZE
            : LIST_PAGE_SIZE;
    }

    function syncHomeLayoutUI(isAppsMode = currentMode === "apps") {
        const useGrid = homeLayout === "grid" && !isAppsMode;
        document.documentElement.setAttribute("data-home-layout", homeLayout);

        if (gameList) {
            gameList.classList.toggle("is-grid-layout", useGrid);
            gameList.classList.toggle("is-apps-mode", Boolean(isAppsMode));
        }

        if (homeLayoutToggle) {
            homeLayoutToggle.hidden = Boolean(isAppsMode);
        }

        homeLayoutOptions.forEach((button) => {
            const isSelected = button.dataset.layout === homeLayout;
            button.classList.toggle("active", isSelected);
            button.setAttribute("aria-pressed", String(isSelected));
        });

        syncMasonryGrid(useGrid && currentMode === "games");
    }

    function setHomeLayout(nextLayout, { persist = true } = {}) {
        const normalized = nextLayout === "grid" ? "grid" : "list";
        if (homeLayout === normalized) {
            syncHomeLayoutUI();
            return;
        }
        homeLayout = normalized;
        if (persist) {
            writeStoredHomeLayout(homeLayout);
        }
        syncHomeLayoutUI();

        if (currentMode === "games" && currentList.length > 0) {
            const minBatch = getPageSize();
            if (visibleLimit < minBatch) {
                visibleLimit = minBatch;
                appendNextBatch();
            }
        }
    }
    let catalogPlatformOrder = [];
    let catalogGames = [];
    let multiGameDevKeys = new Set();
    let multiGameDevIndexBuilt = false;
    let filterOptionsDirty = false;
    let idleFilterHandle = 0;
    let activePickerKey = "";
    const dynamicFilterOptions = {
        platform: [],
        genre: [],
        year: [],
        developer: [],
    };

    const FILTER_CONFIG = {
        platform: {
            stateKey: "selectedPlatform",
            defaultLabel: "All Platforms",
            trayTitle: "Select Platform",
            nounSingular: "platform",
            nounPlural: "platforms",
            searchable: true,
            searchPlaceholder: "Filter platforms...",
            normalizer: normalizePlatformForFilter,
        },
        genre: {
            stateKey: "selectedGenre",
            defaultLabel: "All Genres",
            trayTitle: "Select Genre",
            nounSingular: "genre",
            nounPlural: "genres",
            searchable: true,
            searchPlaceholder: "Filter genres...",
            normalizer: normalizeText,
        },
        year: {
            stateKey: "selectedYear",
            defaultLabel: "All Years",
            trayTitle: "Select Year",
            nounSingular: "year",
            nounPlural: "years",
            searchable: false,
            normalizer: normalizeYearForFilter,
        },
        developer: {
            stateKey: "selectedDeveloper",
            defaultLabel: "All Developers",
            trayTitle: "Select Developer",
            nounSingular: "developer",
            nounPlural: "developers",
            searchable: true,
            searchPlaceholder: "Filter developers...",
            normalizer: normalizeDeveloperName,
        },
    };

    function setFiltersOpen(isOpen) {
        const nextOpen = Boolean(isOpen);
        categoryFiltersAccordion?.classList.toggle("is-open", nextOpen);
        categoryFiltersToggle?.classList.toggle("is-open", nextOpen);
        categoryFiltersToggle?.setAttribute("aria-expanded", String(nextOpen));
        if (categoryFiltersPanel) {
            categoryFiltersPanel.hidden = !nextOpen;
        }
        if (nextOpen && filterOptionsDirty && catalogGames.length > 0) {
            rebuildDynamicFilterOptions();
            syncTriggerStates();
            renderActiveFilterTray();
        }
        if (!nextOpen) {
            activePickerKey = "";
            renderActiveFilterTray();
            syncTriggerStates();
        }
    }

    function prepareFilterCriteria({
        category = state.selectedCategory,
        platform = "",
        genre = "",
        year = "",
        developer = "",
        query = "",
    } = {}) {
        const devKey = normalizeDeveloperName(developer);
        const rawQuery = String(query || "");
        const searchKey = rawQuery ? normalizeSearchText(rawQuery) : "";
        const textKey = rawQuery && !searchKey ? normalizeText(rawQuery) : "";
        return {
            category,
            hasInvalidDeveloper: Boolean(developer && !devKey),
            devKey,
            genreKey: normalizeText(genre),
            yearKey: normalizeYearForFilter(year),
            platformKey: normalizePlatformForFilter(platform),
            searchKey,
            textKey,
        };
    }

    function gameMatchesCriteria(game, criteria) {
        if (
            criteria.category !== "multi-game-apps" &&
            criteria.category !== "favorites" &&
            !isMultiGameAppsPlatform(criteria.platformKey) &&
            isMultiGameApp(game)
        ) {
            return false;
        }

        if (criteria.category === "dual-screen" && !isDualScreen(game)) {
            return false;
        }

        if (criteria.category === "favorites" && !isFavoriteGame(game)) {
            return false;
        }

        if (criteria.hasInvalidDeveloper) return false;

        const { devKey, platformKey, genreKey, yearKey, searchKey, textKey } = criteria;

        if (devKey && platformKey) {
            if (game._devKeys && !game._devKeys.has(devKey)) return false;
            if (game._platformKeys && !game._platformKeys.has(platformKey)) return false;
            const ports = game.ports || [];
            let hasMatchingPort = false;
            for (let i = 0; i < ports.length; i++) {
                const port = ports[i];
                const pDev =
                    port?._devKey !== undefined
                        ? port._devKey
                        : normalizeDeveloperName(port?.developer);
                if (pDev !== devKey) continue;
                const pPlat =
                    port?._platformKey !== undefined
                        ? port._platformKey
                        : normalizePlatformForFilter(port?.platform);
                if (pPlat === platformKey) {
                    hasMatchingPort = true;
                    break;
                }
            }
            if (!hasMatchingPort) return false;
        } else if (devKey) {
            if (game._devKeys) {
                if (!game._devKeys.has(devKey)) return false;
            } else {
                const hasDeveloperPort = (game.ports || []).some(
                    (port) => normalizeDeveloperName(port?.developer) === devKey
                );
                if (!hasDeveloperPort) return false;
            }
        } else if (platformKey) {
            if (game._platformKeys) {
                if (!game._platformKeys.has(platformKey)) return false;
            } else {
                const hasPlatform =
                    (game.platforms || []).some(
                        (p) => normalizePlatformForFilter(p) === platformKey
                    ) ||
                    (game.ports || []).some(
                        (port) =>
                            normalizePlatformForFilter(port?.platform) === platformKey
                    );
                if (!hasPlatform) return false;
            }
        }

        if (genreKey) {
            if (game._genreKeys) {
                if (!game._genreKeys.has(genreKey)) return false;
            } else {
                const gameGenres = extractGameGenres(game.genre);
                const hasGenre = gameGenres.some(
                    (g) => normalizeText(g) === genreKey
                );
                if (!hasGenre) return false;
            }
        }

        if (yearKey) {
            const gameYearKey =
                game?._yearKey !== undefined
                    ? game._yearKey
                    : normalizeYearForFilter(game?.year);
            if (gameYearKey !== yearKey) {
                return false;
            }
        }

        if (searchKey) {
            const nameKey =
                game._searchName !== undefined
                    ? game._searchName
                    : normalizeSearchText(game.name);
            if (!nameKey.includes(searchKey)) {
                return false;
            }
        } else if (textKey) {
            const normName =
                game._normName !== undefined
                    ? game._normName
                    : normalizeText(game.name);
            if (!normName.includes(textKey)) {
                return false;
            }
        }

        return true;
    }

    function rebuildDynamicFilterOptions() {
        ensureMultiGameDevKeys();
        const games = Array.isArray(catalogGames) ? catalogGames : [];
        const rawQuery = String(categorySearchInput?.value || "").trim();
        const selectedDevKey = normalizeDeveloperName(state.selectedDeveloper);
        const selectedPlatformKey = normalizePlatformForFilter(
            state.selectedPlatform
        );

        const criteriaForPlatforms = prepareFilterCriteria({
            category: state.selectedCategory,
            genre: state.selectedGenre,
            year: state.selectedYear,
            developer: state.selectedDeveloper,
            query: rawQuery,
        });
        const criteriaForGenres = prepareFilterCriteria({
            category: state.selectedCategory,
            platform: state.selectedPlatform,
            year: state.selectedYear,
            developer: state.selectedDeveloper,
            query: rawQuery,
        });
        const criteriaForYears = prepareFilterCriteria({
            category: state.selectedCategory,
            platform: state.selectedPlatform,
            genre: state.selectedGenre,
            developer: state.selectedDeveloper,
            query: rawQuery,
        });
        const criteriaForDevs = prepareFilterCriteria({
            category: state.selectedCategory,
            platform: state.selectedPlatform,
            genre: state.selectedGenre,
            year: state.selectedYear,
            query: rawQuery,
        });

        const platformCounts = new Map();
        const platformLabelsFromGames = [];
        const genreMap = new Map();
        const yearMap = new Map();
        const devMap = new Map();

        for (let i = 0; i < games.length; i++) {
            const game = games[i];

            if (gameMatchesCriteria(game, criteriaForPlatforms)) {
                if (selectedDevKey) {
                    const gamePlatformKeys = new Set();
                    const ports = game?.ports || [];
                    for (let j = 0; j < ports.length; j++) {
                        const port = ports[j];
                        const pDev =
                            port?._devKey !== undefined
                                ? port._devKey
                                : normalizeDeveloperName(port?.developer);
                        if (pDev !== selectedDevKey) continue;
                        const key =
                            port?._platformKey !== undefined
                                ? port._platformKey
                                : normalizePlatformForFilter(port?.platform);
                        if (key) gamePlatformKeys.add(key);
                    }
                    for (const key of gamePlatformKeys) {
                        platformCounts.set(key, (platformCounts.get(key) || 0) + 1);
                    }
                } else if (game._platformKeys) {
                    for (const key of game._platformKeys) {
                        platformCounts.set(key, (platformCounts.get(key) || 0) + 1);
                    }
                } else {
                    const gamePlatformKeys = new Set();
                    for (const raw of game?.platforms || []) {
                        const key = normalizePlatformForFilter(raw);
                        if (key) gamePlatformKeys.add(key);
                    }
                    for (const key of gamePlatformKeys) {
                        platformCounts.set(key, (platformCounts.get(key) || 0) + 1);
                    }
                }
                const gamePlatforms = game?.platforms || [];
                for (let j = 0; j < gamePlatforms.length; j++) {
                    platformLabelsFromGames.push(gamePlatforms[j]);
                }
            }

            if (gameMatchesCriteria(game, criteriaForGenres)) {
                const genres = Array.isArray(game?._genres)
                    ? game._genres
                    : extractGameGenres(game?.genre);
                for (let j = 0; j < genres.length; j++) {
                    const genre = genres[j];
                    const key = normalizeText(genre);
                    if (!key) continue;
                    const entry = genreMap.get(key);
                    if (entry) {
                        entry.count += 1;
                    } else {
                        genreMap.set(key, { label: genre, count: 1 });
                    }
                }
            }

            if (gameMatchesCriteria(game, criteriaForYears)) {
                const displayYear =
                    game?._yearDisplay !== undefined
                        ? game._yearDisplay
                        : normalizeYearValue(game?.year);
                const key =
                    game?._yearKey !== undefined
                        ? game._yearKey
                        : normalizeYearForFilter(displayYear);
                if (key) {
                    const entry = yearMap.get(key);
                    if (entry) {
                        entry.count += 1;
                    } else {
                        yearMap.set(key, { label: displayYear, count: 1 });
                    }
                }
            }

            if (gameMatchesCriteria(game, criteriaForDevs)) {
                const seenInGame = new Set();
                const ports = game?.ports || [];
                for (let j = 0; j < ports.length; j++) {
                    const port = ports[j];
                    if (selectedPlatformKey) {
                        const pPlat =
                            port?._platformKey !== undefined
                                ? port._platformKey
                                : normalizePlatformForFilter(port?.platform);
                        if (pPlat !== selectedPlatformKey) continue;
                    }
                    const key =
                        port?._devKey !== undefined
                            ? port._devKey
                            : normalizeDeveloperName(port?.developer);
                    if (!key || !multiGameDevKeys.has(key) || seenInGame.has(key)) {
                        continue;
                    }
                    seenInGame.add(key);

                    const entry = devMap.get(key);
                    if (entry) {
                        entry.count += 1;
                    } else {
                        const display = String(port?.developer || "")
                            .trim()
                            .replace(/\s+/g, " ");
                        devMap.set(key, { label: display, count: 1 });
                    }
                }
            }
        }

        const seenPlatforms = new Set();
        const orderedPlatforms = [];
        const addPlatformOption = (raw) => {
            const label = normalizePlatformLabel(raw);
            if (!label) return;
            const key = normalizeText(label);
            if (
                key === "multi-game apps" ||
                key === "multi game apps" ||
                !platformCounts.has(key) ||
                seenPlatforms.has(key)
            ) {
                return;
            }
            seenPlatforms.add(key);
            orderedPlatforms.push({
                value: label,
                label,
                count: platformCounts.get(key) || 0,
            });
        };

        if (Array.isArray(catalogPlatformOrder)) {
            for (let i = 0; i < catalogPlatformOrder.length; i++) {
                addPlatformOption(catalogPlatformOrder[i]);
            }
        }
        for (let i = 0; i < platformLabelsFromGames.length; i++) {
            addPlatformOption(platformLabelsFromGames[i]);
        }
        dynamicFilterOptions.platform = orderedPlatforms;

        dynamicFilterOptions.genre = Array.from(genreMap.values())
            .sort((a, b) => compareText(a.label, b.label))
            .map((entry) => ({
                value: entry.label,
                label: entry.label,
                count: entry.count,
            }));

        dynamicFilterOptions.year = Array.from(yearMap.values())
            .sort((a, b) => {
                const numA = Number.parseInt(a.label, 10);
                const numB = Number.parseInt(b.label, 10);
                if (
                    Number.isFinite(numA) &&
                    Number.isFinite(numB) &&
                    numA !== numB
                ) {
                    return numB - numA;
                }
                return compareTextNumeric(b.label, a.label);
            })
            .map((entry) => ({
                value: entry.label,
                label: entry.label,
                count: entry.count,
            }));

        dynamicFilterOptions.developer = Array.from(devMap.values())
            .sort((a, b) => compareText(a.label, b.label))
            .map((entry) => ({
                value: entry.label,
                label: entry.label,
                count: entry.count,
            }));
        filterOptionsDirty = false;
    }

    function ensureMultiGameDevKeys() {
        if (multiGameDevIndexBuilt) return;
        multiGameDevIndexBuilt = true;

        const globalDevCounts = new Map();
        for (let i = 0; i < catalogGames.length; i++) {
            const game = catalogGames[i];
            if (game?._devKeys) {
                for (const key of game._devKeys) {
                    globalDevCounts.set(key, (globalDevCounts.get(key) || 0) + 1);
                }
                continue;
            }
            const seenInGame = new Set();
            for (const port of game?.ports || []) {
                const key = normalizeDeveloperName(port?.developer);
                if (!key || seenInGame.has(key)) continue;
                seenInGame.add(key);
                globalDevCounts.set(key, (globalDevCounts.get(key) || 0) + 1);
            }
        }

        multiGameDevKeys = new Set(
            Array.from(globalDevCounts.entries())
                .filter(([, count]) => count > 1)
                .map(([key]) => key)
        );
    }

    function scheduleIdleFilterWarmup() {
        if (idleFilterHandle || !filterOptionsDirty || catalogGames.length === 0) {
            return;
        }
        const runWarmup = () => {
            idleFilterHandle = 0;
            if (!filterOptionsDirty || catalogGames.length === 0) return;
            rebuildDynamicFilterOptions();
            syncTriggerStates();
        };
        if (typeof window !== "undefined" && typeof window.requestIdleCallback === "function") {
            idleFilterHandle = window.requestIdleCallback(runWarmup, { timeout: 1200 });
        } else if (typeof window !== "undefined") {
            idleFilterHandle = window.setTimeout(runWarmup, 180);
        }
    }

    function populateFilterOptions(platformOrder, games) {
        catalogPlatformOrder = Array.isArray(platformOrder) ? platformOrder : [];
        catalogGames = Array.isArray(games) ? games : [];
        multiGameDevIndexBuilt = false;
        filterOptionsDirty = true;

        if (categoryFiltersAccordion?.classList.contains("is-open")) {
            rebuildDynamicFilterOptions();
        } else {
            scheduleIdleFilterWarmup();
        }
        syncFilterControls();
    }

    function setSortMenuOpen(isOpen, { restoreFocus = false } = {}) {
        if (!categorySortDropdown || !categorySortTrigger || !categorySortMenu) return;
        const nextOpen = Boolean(isOpen);
        categorySortDropdown.classList.toggle("is-open", nextOpen);
        categorySortMenu.hidden = !nextOpen;
        categorySortTrigger.setAttribute("aria-expanded", String(nextOpen));
        if (!nextOpen && restoreFocus) {
            categorySortTrigger.focus();
        }
    }

    function syncSortControls() {
        if (categorySortValue) {
            categorySortValue.textContent =
                SORT_LABELS[state.selectedCategorySort] || "Added";
        }
        categorySortOptions.forEach((option) => {
            const active = option.dataset.sort === state.selectedCategorySort;
            option.classList.toggle("active", active);
            option.setAttribute("aria-selected", String(active));
        });

        popularTabs.forEach((tab) => {
            const active = tab.dataset.period === state.selectedPopularPeriod;
            tab.classList.toggle("active", active);
            tab.setAttribute("aria-pressed", String(active));
        });

        const hasAnyFilter = Boolean(
            String(state.selectedPlatform || "").trim() ||
                String(state.selectedGenre || "").trim() ||
                String(state.selectedYear || "").trim() ||
                String(state.selectedDeveloper || "").trim()
        );
        const isMultiGameAppsView =
            state.selectedCategory === "multi-game-apps" && !hasAnyFilter;

        categorySortOptions.forEach((option) => {
            if (option.dataset.sort === "reports") {
                option.hidden = isMultiGameAppsView;
            }
        });

        if (isMultiGameAppsView && state.selectedCategorySort === "reports") {
            state.selectedCategorySort = "updated";
            if (categorySortValue) {
                categorySortValue.textContent = SORT_LABELS.updated || "Updated";
            }
            categorySortOptions.forEach((option) => {
                const active = option.dataset.sort === "updated";
                option.classList.toggle("active", active);
                option.setAttribute("aria-selected", String(active));
            });
        }

        if (popularPeriodRow) {
            popularPeriodRow.hidden =
                state.selectedCategorySort !== "popular" || isMultiGameAppsView;
        }
        if (multiAppsFilterRow) {
            multiAppsFilterRow.hidden = !isMultiGameAppsView;
        }
        multiAppsFilterTabs.forEach((tab) => {
            const active = tab.dataset.appsFilter === selectedAppsSegment;
            tab.classList.toggle("active", active);
            tab.setAttribute("aria-pressed", String(active));
        });
    }

    function getDisplayValueForFilter(key) {
        const config = FILTER_CONFIG[key];
        if (!config) return "";
        const raw = String(state[config.stateKey] || "").trim();
        if (!raw) return "";

        const normalized = config.normalizer(raw);
        const match = (dynamicFilterOptions[key] || []).find(
            (opt) => config.normalizer(opt.value) === normalized
        );
        return match ? match.label : raw;
    }

    function syncTriggerStates() {
        for (const trigger of filterTriggerButtons) {
            const key = trigger.dataset.filterKey;
            const config = FILTER_CONFIG[key];
            if (!config) continue;

            const displayValue = getDisplayValueForFilter(key);
            const isActive = Boolean(displayValue);
            const isOpen = activePickerKey === key;

            trigger.classList.toggle("is-active", isActive);
            trigger.classList.toggle("is-open", isOpen);
            trigger.setAttribute("aria-expanded", String(isOpen));

            const valueEl = filterValueElements[key];
            if (valueEl) {
                if (key === "platform" && displayValue) {
                    const iconWrap = document.createElement("span");
                    iconWrap.className = "category-filter-value-icon";
                    iconWrap.setAttribute("aria-hidden", "true");
                    iconWrap.appendChild(createPlatformIcon(displayValue));

                    const textSpan = document.createElement("span");
                    textSpan.className = "category-filter-value-text";
                    textSpan.textContent = displayValue;

                    valueEl.classList.add("has-icon");
                    valueEl.replaceChildren(iconWrap, textSpan);
                } else {
                    valueEl.classList.remove("has-icon");
                    valueEl.textContent = displayValue || config.defaultLabel;
                }
            }
        }

        for (const clearBtn of filterSingleClearButtons) {
            const key = clearBtn.dataset.clearFilter;
            const config = FILTER_CONFIG[key];
            if (!config) continue;
            const hasValue = Boolean(String(state[config.stateKey] || "").trim());
            clearBtn.hidden = !hasValue;
        }
    }

    function renderActiveFilterTray() {
        if (!filterTray || !filterTrayGrid) return;

        if (
            !activePickerKey ||
            !FILTER_CONFIG[activePickerKey] ||
            categoryFiltersAccordion?.hidden ||
            categoryFiltersPanel?.hidden
        ) {
            filterTray.hidden = true;
            filterTrayGrid.replaceChildren();
            return;
        }

        const config = FILTER_CONFIG[activePickerKey];
        const optionsList = dynamicFilterOptions[activePickerKey] || [];
        const currentRaw = String(state[config.stateKey] || "").trim();
        const currentNormalized = config.normalizer(currentRaw);

        if (filterTrayTitle) {
            filterTrayTitle.textContent = config.trayTitle;
        }
        if (filterTrayCount) {
            filterTrayCount.textContent = `${optionsList.length} ${
                optionsList.length === 1
                    ? config.nounSingular
                    : config.nounPlural
            }`;
        }
        if (filterTrayReset) {
            filterTrayReset.hidden = !currentRaw;
        }
        if (filterTraySearchWrap) {
            filterTraySearchWrap.hidden = !config.searchable;
        }
        if (filterTraySearch && config.searchable) {
            const placeholder = config.searchPlaceholder || "Filter options...";
            filterTraySearch.placeholder = placeholder;
            filterTraySearch.setAttribute("aria-label", placeholder);
        }

        const filterQuery = config.searchable
            ? normalizeText(filterTraySearch?.value || "")
            : "";
        const visibleOptions = filterQuery
            ? optionsList.filter((opt) =>
                  normalizeText(opt.label).includes(filterQuery)
              )
            : optionsList;

        filterTrayGrid.dataset.picker = activePickerKey;
        filterTrayGrid.replaceChildren();

        if (visibleOptions.length === 0) {
            const empty = document.createElement("p");
            empty.className = "filter-grid-empty";
            empty.textContent = `No matching ${config.nounPlural}.`;
            filterTrayGrid.appendChild(empty);
            filterTray.hidden = false;
            return;
        }

        const fragment = document.createDocumentFragment();
        for (const opt of visibleOptions) {
            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = "filter-grid-option";

            const isSelected = Boolean(
                currentNormalized &&
                    config.normalizer(opt.value) === currentNormalized
            );
            if (isSelected) {
                btn.classList.add("is-selected");
            }
            btn.setAttribute("aria-pressed", String(isSelected));

            const labelSpan = document.createElement("span");
            labelSpan.className = "filter-grid-option-label";
            labelSpan.textContent = opt.label;
            labelSpan.title = `${opt.label} (${opt.count})`;

            const countSpan = document.createElement("span");
            countSpan.className = "filter-grid-option-count";
            countSpan.textContent = String(opt.count);

            if (activePickerKey === "platform") {
                const mainSpan = document.createElement("span");
                mainSpan.className = "filter-grid-option-main";

                const iconSpan = document.createElement("span");
                iconSpan.className = "filter-grid-option-icon";
                iconSpan.setAttribute("aria-hidden", "true");
                iconSpan.appendChild(createPlatformIcon(opt.label));

                mainSpan.append(iconSpan, labelSpan);
                btn.append(mainSpan, countSpan);
            } else {
                btn.append(labelSpan, countSpan);
            }
            btn.addEventListener("click", () => {
                applyFilterSelection(
                    activePickerKey,
                    isSelected ? "" : opt.value,
                    true
                );
            });
            fragment.appendChild(btn);
        }

        filterTrayGrid.appendChild(fragment);
        filterTray.hidden = false;
    }

    function openFilterTray(key) {
        if (!FILTER_CONFIG[key]) return;
        activePickerKey = key;
        if (filterTraySearch) {
            filterTraySearch.value = "";
        }
        syncTriggerStates();
        renderActiveFilterTray();
    }

    function closeFilterTray(restoreFocus = false) {
        const previousKey = activePickerKey;
        activePickerKey = "";
        syncTriggerStates();
        renderActiveFilterTray();
        if (restoreFocus && previousKey) {
            const trigger = filterTriggerButtons.find(
                (btn) => btn.dataset.filterKey === previousKey
            );
            trigger?.focus({ preventScroll: true });
        }
    }

    function syncFilterControls() {
        const activeFilterCount = [
            state.selectedPlatform,
            state.selectedGenre,
            state.selectedYear,
            state.selectedDeveloper,
        ].filter((val) => Boolean(String(val || "").trim())).length;
        const hasAnyFilter = activeFilterCount > 0;

        const isMultiGameAppsView =
            state.selectedCategory === "multi-game-apps" && !hasAnyFilter;
        const isFavoritesView = state.selectedCategory === "favorites";

        if (favoritesViewBanner) {
            favoritesViewBanner.hidden = !isFavoritesView;
        }
        syncHomeLayoutUI(isMultiGameAppsView);

        if (categoryFiltersAccordion) {
            categoryFiltersAccordion.hidden = isMultiGameAppsView;
        }
        if (categoryFiltersToggle) {
            categoryFiltersToggle.hidden = isMultiGameAppsView;
            categoryFiltersToggle.classList.toggle("has-active", hasAnyFilter);
        }
        if (categoryFiltersContainer) {
            categoryFiltersContainer.hidden = isMultiGameAppsView;
            categoryFiltersContainer.classList.toggle("has-clear", hasAnyFilter);
        }

        if (categoryFiltersActiveSummary) {
            categoryFiltersActiveSummary.hidden = !hasAnyFilter;
            categoryFiltersActiveSummary.textContent = hasAnyFilter
                ? String(activeFilterCount)
                : "";
            categoryFiltersActiveSummary.setAttribute(
                "aria-label",
                hasAnyFilter
                    ? `${activeFilterCount} active ${
                          activeFilterCount === 1 ? "filter" : "filters"
                      }`
                    : ""
            );
        }

        const filtersVisible =
            Boolean(categoryFiltersAccordion?.classList.contains("is-open")) ||
            Boolean(activePickerKey);

        if (!isMultiGameAppsView && catalogGames.length > 0) {
            if (filtersVisible || hasAnyFilter) {
                rebuildDynamicFilterOptions();
            } else {
                filterOptionsDirty = true;
                scheduleIdleFilterWarmup();
            }
        } else {
            activePickerKey = "";
        }

        if (activeFilterClear) {
            activeFilterClear.hidden = !hasAnyFilter;
        }

        syncTriggerStates();
        if (activePickerKey) {
            renderActiveFilterTray();
        } else if (filterTray) {
            filterTray.hidden = true;
        }
        syncSortControls();
    }

    function updateCategorySortDirection() {
        if (!categorySortDirection) return;
        categorySortDirection.textContent = state.categorySortDescending ? "↑" : "↓";
    }

    function showCategoryView() {
        if (categoryControls) categoryControls.hidden = false;
        syncFilterControls();
    }

    function resetCategoryControls(
        defaultSort = "added",
        initialQuery = "",
        descending = false
    ) {
        if (categorySearchInput) {
            categorySearchInput.value = String(initialQuery || "");
        }
        activePickerKey = "";
        state.selectedCategorySort = defaultSort;
        state.categorySortDescending = Boolean(descending);
        updateCategorySortDirection();
        syncFilterControls();
    }

    function sortGames(list) {
        if (!Array.isArray(list) || list.length <= 1) {
            return Array.isArray(list) ? [...list] : [];
        }

        const dir = state.categorySortDescending ? -1 : 1;

        switch (state.selectedCategorySort) {
            case "added":
            case "updated": {
                const isAdded = state.selectedCategorySort === "added";
                const devFilter = state.selectedDeveloper;
                const platFilter = state.selectedPlatform;
                const decorated = new Array(list.length);

                for (let i = 0; i < list.length; i++) {
                    const game = list[i];
                    let date = null;
                    if (devFilter || platFilter) {
                        const matchedPort = devFilter
                            ? getMatchingDeveloperPort(game, devFilter, platFilter)
                            : getMatchingPlatformPort(game, platFilter);
                        if (matchedPort) {
                            date = isAdded
                                ? matchedPort._dateAdded !== undefined
                                    ? matchedPort._dateAdded
                                    : parseDateAdded(matchedPort.dateAdded)
                                : matchedPort._lastUpdate !== undefined
                                  ? matchedPort._lastUpdate
                                  : parseLastUpdate(matchedPort.lastUpdate);
                        }
                    }
                    if (!date) {
                        date = isAdded ? getDateAdded(game) : getLatestUpdate(game);
                    }
                    decorated[i] = {
                        game,
                        time: date ? date.getTime() : NaN,
                    };
                }

                decorated.sort((a, b) => {
                    const aValid = !Number.isNaN(a.time);
                    const bValid = !Number.isNaN(b.time);
                    if (!aValid && !bValid) return 0;
                    if (!aValid) return 1;
                    if (!bValid) return -1;
                    return (b.time - a.time) * dir;
                });

                return decorated.map((entry) => entry.game);
            }

            case "name": {
                const sorted = [...list];
                sorted.sort((a, b) => compareText(a.name, b.name) * dir);
                return sorted;
            }

            case "popular": {
                const period = state.selectedPopularPeriod;
                const decorated = new Array(list.length);
                for (let i = 0; i < list.length; i++) {
                    const game = list[i];
                    decorated[i] = {
                        game,
                        visits: getPopularVisits(
                            game.popularityKey || game.name,
                            period,
                            game.legacyPopularityKey
                        ),
                    };
                }
                decorated.sort((a, b) => {
                    const diff = b.visits - a.visits;
                    if (diff !== 0) return diff * dir;
                    return compareText(a.game.name, b.game.name);
                });
                return decorated.map((entry) => entry.game);
            }

            case "rating": {
                const decorated = new Array(list.length);
                let totalWeightedSum = 0;
                let totalVotes = 0;

                for (let i = 0; i < list.length; i++) {
                    const game = list[i];
                    const best = getBestPortRating(game, portRatingsMap, resolveHomePortRating);
                    const votes = best ? Number(best.votes) || 0 : 0;
                    const avg = best ? Number(best.avg) || 0 : 0;
                    if (votes > 0 && avg > 0) {
                        totalWeightedSum += avg * votes;
                        totalVotes += votes;
                    }
                    decorated[i] = { game, avg, votes };
                }

                const priorMean = totalVotes > 0 ? totalWeightedSum / totalVotes : 3.8;
                const minVotes = 5;

                for (let i = 0; i < decorated.length; i++) {
                    const entry = decorated[i];
                    entry.weighted =
                        entry.votes > 0 && entry.avg > 0
                            ? (entry.votes / (entry.votes + minVotes)) * entry.avg +
                              (minVotes / (entry.votes + minVotes)) * priorMean
                            : -1;
                }

                decorated.sort((a, b) => {
                    const aHas = a.votes > 0 && a.avg > 0;
                    const bHas = b.votes > 0 && b.avg > 0;
                    if (!aHas && !bHas) return compareText(a.game.name, b.game.name);
                    if (!aHas) return 1;
                    if (!bHas) return -1;
                    const diff = b.weighted - a.weighted;
                    if (Math.abs(diff) > 1e-6) return diff * dir;
                    if (b.votes !== a.votes) return (b.votes - a.votes) * dir;
                    if (b.avg !== a.avg) return (b.avg - a.avg) * dir;
                    return compareText(a.game.name, b.game.name);
                });

                return decorated.map((entry) => entry.game);
            }

            case "reports": {
                const decorated = new Array(list.length);
                for (let i = 0; i < list.length; i++) {
                    const game = list[i];
                    const agg = getGameCompatibilityAggregate(game, portCompatMap);
                    decorated[i] = {
                        game,
                        total: agg.total,
                        playable: agg.playable,
                        playablePct: agg.playablePct ?? -1,
                    };
                }

                decorated.sort((a, b) => {
                    const aHas = a.total > 0;
                    const bHas = b.total > 0;
                    if (!aHas && !bHas) return compareText(a.game.name, b.game.name);
                    if (!aHas) return 1;
                    if (!bHas) return -1;
                    if (b.total !== a.total) return (b.total - a.total) * dir;
                    if (b.playable !== a.playable) return (b.playable - a.playable) * dir;
                    if (b.playablePct !== a.playablePct) return (b.playablePct - a.playablePct) * dir;
                    return compareText(a.game.name, b.game.name);
                });

                return decorated.map((entry) => entry.game);
            }

            default:
                return [...list];
        }
    }

    function buildActiveReturnUrl() {
        const returnParams = new URLSearchParams();

        if (state.selectedCategory && state.selectedCategory !== "all-games") {
            returnParams.set("category", state.selectedCategory);
        }

        if (state.selectedPlatform) {
            returnParams.set("platform", state.selectedPlatform);
        }
        if (state.selectedGenre) {
            returnParams.set("genre", state.selectedGenre);
        }
        if (state.selectedYear) {
            returnParams.set("year", state.selectedYear);
        }
        if (state.selectedDeveloper) {
            returnParams.set("dev", state.selectedDeveloper);
        }
        const searchQ = String(categorySearchInput?.value || "").trim();
        if (searchQ) {
            returnParams.set("q", searchQ);
        }

        const qs = returnParams.toString();
        return qs ? `./?${qs}` : "./";
    }

    let portRatingsMap = null;
    let portRatingsPromise = null;
    let portCompatMap = null;
    let portCompatPromise = null;

    let cachedProjectToAppRef = null;
    let cachedProjectToAppMap = null;
    function getProjectToAppMap() {
        const sourceGames = Array.isArray(state.games) ? state.games : null;
        if (sourceGames !== cachedProjectToAppRef) {
            cachedProjectToAppRef = sourceGames;
            cachedProjectToAppMap = sourceGames
                ? buildProjectToMultiAppMap(getMultiGameApps(sourceGames))
                : new Map();
        }
        return cachedProjectToAppMap || new Map();
    }

    function resolveHomePortRating(port, ratingsMap) {
        if (!ratingsMap || typeof ratingsMap !== "object") return null;
        const portId = String(port?.portId || "").trim();
        const app = resolveMultiGameAppForPort(port, getProjectToAppMap());
        if (app && Array.isArray(app.ratingPortIds) && app.ratingPortIds.length > 0) {
            return aggregateRatingsForPortIds(ratingsMap, app.ratingPortIds);
        }
        return portId ? ratingsMap[portId] : null;
    }

    function patchRenderedCardRatings() {
        if (!portRatingsMap || renderedCards.length === 0) {
            return;
        }
        if (currentMode === "apps") {
            const appsBySlug = new Map();
            for (const appItem of currentList) {
                if (appItem?.slug) appsBySlug.set(appItem.slug, appItem);
            }
            for (const card of renderedCards) {
                const appSlug = card?.dataset?.appSlug || "";
                const portId = card?.dataset?.appPortId || "";
                const slot = card.querySelector("[data-app-rating-slot]");
                const sep = card.querySelector("[data-app-rating-sep]");
                if (!slot) continue;
                const appEntry = appSlug ? appsBySlug.get(appSlug) : null;
                const ratingIds =
                    appEntry && Array.isArray(appEntry.ratingPortIds) && appEntry.ratingPortIds.length > 0
                        ? appEntry.ratingPortIds
                        : portId
                          ? [portId]
                          : [];
                if (!ratingIds.length) continue;
                renderMultiAppRatingSlot(slot, aggregateRatingsForPortIds(portRatingsMap, ratingIds));
                if (sep) sep.hidden = slot.hidden;
            }
            return;
        }
        if (currentMode !== "games") {
            return;
        }
        const bySlug = new Map();
        for (const item of currentList) {
            if (item?.slug) bySlug.set(item.slug, item);
        }
        for (const card of renderedCards) {
            const slug = card?.dataset?.gameSlug;
            if (!slug) continue;
            const game = bySlug.get(slug);
            if (game) {
                updateHomeCardRating(card, game, portRatingsMap, resolveHomePortRating);
            }
        }
    }

    function renderMultiAppRatingSlot(slot, rating) {
        if (!slot) return;
        const avg = Number(rating?.avg) || 0;
        const votes = Number(rating?.votes) || 0;
        if (votes <= 0 || avg <= 0) {
            slot.replaceChildren();
            slot.hidden = true;
            return;
        }
        const star = document.createElement("span");
        star.className = "multi-game-app-rating-star";
        star.setAttribute("aria-hidden", "true");
        star.textContent = "★";

        const val = document.createElement("span");
        val.textContent = avg.toFixed(1);

        const count = document.createElement("span");
        count.className = "multi-game-app-rating-votes";
        count.textContent = `(${votes})`;

        slot.replaceChildren(star, val, count);
        slot.hidden = false;
    }

    function patchRenderedCardCompat() {
        if (!portCompatMap || renderedCards.length === 0 || currentMode !== "games") {
            return;
        }
        const bySlug = new Map();
        for (const item of currentList) {
            if (item?.slug) bySlug.set(item.slug, item);
        }
        for (const card of renderedCards) {
            const slug = card?.dataset?.gameSlug;
            if (!slug) continue;
            const game = bySlug.get(slug);
            if (game) {
                updateHomeCardCompat(card, game, portCompatMap);
            }
        }
    }

    function ensurePortRatingsLoaded() {
        if (portRatingsMap) return Promise.resolve(portRatingsMap);
        if (!portRatingsPromise) {
            portRatingsPromise = loadPortRatings()
                .then((ratings) => {
                    const next = ratings && typeof ratings === "object" ? ratings : {};
                    if (Object.keys(next).length > 0) {
                        portRatingsMap = next;
                        patchRenderedCardRatings();
                        return portRatingsMap;
                    }
                    portRatingsPromise = null;
                    return {};
                })
                .catch(() => {
                    portRatingsPromise = null;
                    return null;
                });
        }
        return portRatingsPromise;
    }

    function ensurePortCompatLoaded() {
        if (portCompatMap) return Promise.resolve(portCompatMap);
        if (!portCompatPromise) {
            portCompatPromise = loadAllCompatibilitySummaries()
                .then((compat) => {
                    const next = compat && typeof compat === "object" ? compat : {};
                    if (Object.keys(next).length > 0) {
                        portCompatMap = next;
                        patchRenderedCardCompat();
                        return portCompatMap;
                    }
                    portCompatPromise = null;
                    return {};
                })
                .catch(() => {
                    portCompatPromise = null;
                    return null;
                });
        }
        return portCompatPromise;
    }

    subscribeRatingUpdates((portId, rating) => {
        if (!portId || !rating || !portRatingsMap) return;
        portRatingsMap[portId] = rating;
        patchRenderedCardRatings();
    });

    subscribeCompatibilityUpdates((portId, summary) => {
        if (!portId || !summary || !portCompatMap) return;
        portCompatMap[portId] = summary;
        patchRenderedCardCompat();
    });

    function buildGameCardElement(game, returnUrl, loading = "lazy") {
        const hasScopedPortFilter = Boolean(
            state.selectedDeveloper || state.selectedPlatform
        );
        const port = state.selectedDeveloper
            ? getMatchingDeveloperPort(
                  game,
                  state.selectedDeveloper,
                  state.selectedPlatform
              ) || getRepresentativePort(game)
            : state.selectedPlatform
            ? getMatchingPlatformPort(game, state.selectedPlatform) ||
              getRepresentativePort(game)
            : getRepresentativePort(game);
        return createHomeGameCard(game, port, {
            returnUrl,
            loading,
            sortMode: state.selectedCategorySort,
            hasScopedPortFilter,
            ratings: portRatingsMap,
            compatibility: portCompatMap,
            resolvePortRating: resolveHomePortRating,
        });
    }

    const APP_CARD_REDUCED_MOTION =
        typeof window !== "undefined"
            ? window.matchMedia?.("(prefers-reduced-motion: reduce)")
            : null;

    function buildAppMonogramInitials(name) {
        const words = String(name || "")
            .replace(/[^\p{L}\p{N}\s-]+/gu, " ")
            .trim()
            .split(/[\s-]+/)
            .filter(Boolean);
        if (words.length >= 2) {
            return (words[0][0] + words[1][0]).toUpperCase();
        }
        return String(words[0] || "NA").slice(0, 2).toUpperCase();
    }

    function attachCardSpotlight(element) {
        let cachedRect = null;
        let spotRafId = 0;
        let pendingSpotX = 0;
        let pendingSpotY = 0;

        element.addEventListener("pointerenter", (event) => {
            if (APP_CARD_REDUCED_MOTION?.matches) return;
            if (event.pointerType && event.pointerType !== "mouse") return;
            cachedRect = element.getBoundingClientRect();
        });

        element.addEventListener("pointermove", (event) => {
            if (APP_CARD_REDUCED_MOTION?.matches) return;
            if (event.pointerType && event.pointerType !== "mouse") return;
            const rect = cachedRect || (cachedRect = element.getBoundingClientRect());
            if (!rect.width || !rect.height) return;
            pendingSpotX = ((event.clientX - rect.left) / rect.width) * 100;
            pendingSpotY = ((event.clientY - rect.top) / rect.height) * 100;
            if (!spotRafId) {
                spotRafId = requestAnimationFrame(() => {
                    spotRafId = 0;
                    element.style.setProperty("--spot-x", `${pendingSpotX.toFixed(1)}%`);
                    element.style.setProperty("--spot-y", `${pendingSpotY.toFixed(1)}%`);
                });
            }
        });

        element.addEventListener("pointerleave", () => {
            cachedRect = null;
            if (spotRafId) {
                cancelAnimationFrame(spotRafId);
                spotRafId = 0;
            }
            element.style.removeProperty("--spot-x");
            element.style.removeProperty("--spot-y");
        });
    }

    function buildMultiGameAppElement(app) {
        const element = document.createElement("article");
        element.className = "game multi-game-app-card";
        if (app.slug) {
            element.dataset.appSlug = String(app.slug).trim();
        }
        if (app.portId) {
            element.dataset.appPortId = String(app.portId).trim();
        }
        attachCardSpotlight(element);

        const attachCompleteCheck = (imgEl, onLoaded) => {
            if (imgEl.complete && imgEl.naturalWidth > 0) {
                onLoaded();
            } else if (typeof imgEl.decode === "function") {
                imgEl.decode().then(onLoaded).catch(() => {});
            }
        };

        const backdropUrl = String(app.backdropUrl || "").trim();
        if (isRenderableCoverUrl(backdropUrl)) {
            const backdropLayer = document.createElement("div");
            backdropLayer.className = "multi-game-app-backdrop-layer";
            backdropLayer.setAttribute("aria-hidden", "true");

            const backdropImg = document.createElement("img");
            backdropImg.className = "multi-game-app-backdrop";
            backdropImg.alt = "";
            backdropImg.loading = "lazy";
            backdropImg.decoding = "async";
            backdropImg.referrerPolicy = "no-referrer";
            const markBackdropLoaded = () => {
                backdropImg.classList.add("is-loaded");
            };
            backdropImg.addEventListener("load", markBackdropLoaded, { once: true });
            backdropLayer.appendChild(backdropImg);
            element.appendChild(backdropLayer);

            loadOptimizedCoverImage(
                backdropImg,
                backdropUrl,
                () => {
                    backdropImg.remove();
                },
                240
            );
            attachCompleteCheck(backdropImg, markBackdropLoaded);
        }

        const top = document.createElement("div");
        top.className = "multi-game-app-top";

        const visual = document.createElement("div");
        visual.className = "multi-game-app-visual";

        const renderMonogramFallback = () => {
            visual.replaceChildren();
            visual.className = "multi-game-app-visual is-fallback";
            const monogram = document.createElement("span");
            monogram.className = "multi-game-app-monogram";
            monogram.textContent = buildAppMonogramInitials(app.name);
            visual.appendChild(monogram);
        };

        const renderCoversMosaic = () => {
            const covers = Array.isArray(app.previewCovers)
                ? app.previewCovers.filter((u) => isRenderableCoverUrl(u)).slice(0, 4)
                : [];
            if (covers.length === 0) {
                renderMonogramFallback();
                return;
            }
            visual.replaceChildren();
            visual.className = `multi-game-app-visual is-mosaic is-mosaic-${covers.length}`;
            let loadedCount = 0;
            let failedCount = 0;

            covers.forEach((coverUrl, idx) => {
                const tile = document.createElement("div");
                tile.className = "multi-game-app-mosaic-tile";
                const img = document.createElement("img");
                img.className = "multi-game-app-mosaic-img";
                img.alt = idx === 0 ? `${app.name} featured cover` : "";
                img.loading = "lazy";
                img.decoding = "async";
                img.referrerPolicy = "no-referrer";
                let tileMarkedLoaded = false;
                const markTileLoaded = () => {
                    if (tileMarkedLoaded) return;
                    tileMarkedLoaded = true;
                    loadedCount++;
                    tile.classList.add("is-loaded");
                };
                img.addEventListener("load", markTileLoaded, { once: true });
                tile.appendChild(img);
                visual.appendChild(tile);

                loadOptimizedCoverImage(
                    img,
                    coverUrl,
                    () => {
                        failedCount++;
                        img.remove();
                        tile.classList.add("is-missing");
                        if (failedCount >= covers.length && loadedCount === 0) {
                            renderMonogramFallback();
                        }
                    },
                    320
                );
                attachCompleteCheck(img, markTileLoaded);
            });
        };

        const rawCoverUrl = String(app.coverUrl || "").trim();
        const isShadowHubApp = /shadow\s*hub/i.test(String(app.name || ""));
        const appCoverUrl = isRenderableCoverUrl(rawCoverUrl)
            ? rawCoverUrl
            : isShadowHubApp
              ? new URL("../../assets/aistudio/WZ_0abda060.png", import.meta.url).href
              : "";
        if (appCoverUrl) {
            visual.classList.add("is-icon");
            const iconImg = document.createElement("img");
            iconImg.className = "multi-game-app-icon";
            iconImg.alt = `${app.name} icon`;
            iconImg.loading = "lazy";
            iconImg.decoding = "async";
            iconImg.referrerPolicy = "no-referrer";
            const markIconLoaded = () => {
                visual.classList.add("is-loaded");
            };
            iconImg.addEventListener("load", markIconLoaded, { once: true });
            visual.appendChild(iconImg);

            if (isRenderableCoverUrl(rawCoverUrl)) {
                loadOptimizedCoverImage(
                    iconImg,
                    appCoverUrl,
                    () => {
                        iconImg.remove();
                        renderCoversMosaic();
                    },
                    360
                );
            } else {
                iconImg.addEventListener(
                    "error",
                    () => {
                        iconImg.remove();
                        renderCoversMosaic();
                    },
                    { once: true }
                );
                iconImg.src = appCoverUrl;
            }
            attachCompleteCheck(iconImg, markIconLoaded);
        } else {
            renderCoversMosaic();
        }

        const info = document.createElement("div");
        info.className = "multi-game-app-info";

        const titleRow = document.createElement("div");
        titleRow.className = "multi-game-app-title-row";

        const name = document.createElement("h2");
        name.className = "game-name";
        let titleLink = null;
        if (app.slug) {
            titleLink = document.createElement("a");
            titleLink.className = "multi-game-app-title-link";
            titleLink.href = `./?game=${encodeURIComponent(app.slug)}`;
            titleLink.textContent = app.name;
            name.appendChild(titleLink);

            element.classList.add("is-clickable");
            element.addEventListener("click", (event) => {
                if (event.defaultPrevented) return;
                if (event.target.closest("a, button, input, select, textarea")) {
                    return;
                }
                const selectedText = window.getSelection?.()?.toString().trim();
                if (selectedText) return;
                titleLink.click();
            });
        } else {
            name.textContent = app.name;
        }

        const count = document.createElement("span");
        count.className = "multi-game-app-count";
        count.textContent =
            app.gameCount > 0
                ? `${app.gameCount} game${app.gameCount !== 1 ? "s" : ""}`
                : "App";

        titleRow.append(name, count);
        info.appendChild(titleRow);

        const developers = Array.isArray(app.developers) ? app.developers : [];
        const platforms = Array.isArray(app.platforms) ? app.platforms : [];
        const primaryPlatform = platforms[0] || "Multi-Game Apps";

        if (developers.length > 0 || platforms.length > 0) {
            const metaRow = document.createElement("div");
            metaRow.className = "multi-game-app-meta-row";

            const platformWrap = document.createElement("span");
            platformWrap.className = "multi-game-app-platform";

            const emblem = document.createElement("span");
            emblem.className = "home-game-platform-emblem";
            emblem.setAttribute("aria-hidden", "true");
            emblem.appendChild(createPlatformIcon(primaryPlatform));
            platformWrap.appendChild(emblem);

            if (platforms.length > 0) {
                const platformLabel = document.createElement("span");
                platformLabel.className = "multi-game-app-platform-label";
                platformLabel.textContent =
                    platforms.length <= 2
                        ? platforms.join(" · ")
                        : `${platforms[0]} +${platforms.length - 1}`;
                platformWrap.appendChild(platformLabel);
            } else {
                const appLabel = document.createElement("span");
                appLabel.className = "multi-game-app-platform-label";
                appLabel.textContent = "Multi-Game App";
                platformWrap.appendChild(appLabel);
            }

            metaRow.appendChild(platformWrap);

            if (developers.length > 0) {
                const sep = document.createElement("span");
                sep.className = "multi-game-app-meta-sep";
                sep.setAttribute("aria-hidden", "true");
                sep.textContent = "·";

                const devEl = document.createElement("span");
                devEl.className = "multi-game-app-developer";
                devEl.textContent = developers.slice(0, 2).join(", ");
                metaRow.append(sep, devEl);
            }

            info.appendChild(metaRow);
        }

        const hasValidDate =
            app.latestUpdate instanceof Date &&
            !Number.isNaN(app.latestUpdate.getTime());
        const externalUrl = String(app.url || "").trim();
        const ratingPortIds =
            Array.isArray(app.ratingPortIds) && app.ratingPortIds.length > 0
                ? app.ratingPortIds
                : app.portId
                  ? [app.portId]
                  : [];
        const appRating =
            ratingPortIds.length > 0 && portRatingsMap
                ? aggregateRatingsForPortIds(portRatingsMap, ratingPortIds)
                : null;
        const hasAppRating =
            Number(appRating?.votes) > 0 && Number(appRating?.avg) > 0;

        if (hasValidDate || externalUrl || ratingPortIds.length > 0) {
            const subRow = document.createElement("div");
            subRow.className = "multi-game-app-subrow";

            if (hasValidDate) {
                const meta = document.createElement("span");
                meta.className = "multi-game-app-meta";
                meta.textContent = `Updated ${app.latestUpdate.toLocaleDateString(
                    "en-US",
                    { month: "short", day: "numeric", year: "numeric" }
                )}`;
                subRow.appendChild(meta);
            }

            if (ratingPortIds.length > 0) {
                const ratingSlot = document.createElement("span");
                ratingSlot.className = "multi-game-app-rating";
                ratingSlot.dataset.appRatingSlot = "true";
                if (hasValidDate) {
                    const sep = document.createElement("span");
                    sep.className = "multi-game-app-meta-sep";
                    sep.dataset.appRatingSep = "true";
                    sep.setAttribute("aria-hidden", "true");
                    sep.textContent = "·";
                    sep.hidden = !hasAppRating;
                    ratingSlot.hidden = !hasAppRating;
                    renderMultiAppRatingSlot(ratingSlot, appRating);
                    subRow.append(sep, ratingSlot);
                } else {
                    renderMultiAppRatingSlot(ratingSlot, appRating);
                    subRow.appendChild(ratingSlot);
                }
            }

            if ((hasValidDate || hasAppRating) && externalUrl) {
                const sep = document.createElement("span");
                sep.className = "multi-game-app-meta-sep";
                sep.setAttribute("aria-hidden", "true");
                sep.textContent = "·";
                subRow.appendChild(sep);
            }

            if (externalUrl) {
                const link = document.createElement("a");
                link.className = "multi-game-app-source-link";
                link.href = externalUrl;
                link.target = "_blank";
                link.rel = "noopener noreferrer";
                link.textContent = "Project ↗";
                link.setAttribute("aria-label", `Open ${app.name} project link`);
                subRow.appendChild(link);
            }

            info.appendChild(subRow);
        }

        top.append(visual, info);
        element.appendChild(top);

        if (Array.isArray(app.games) && app.games.length > 0) {
            const preview = document.createElement("p");
            preview.className = "multi-game-app-preview";
            const sample = app.games.slice(0, 3).map((g) => g.name);
            const remaining = app.games.length - sample.length;
            preview.textContent =
                remaining > 0
                    ? `${sample.join(" · ")} +${remaining} more`
                    : sample.join(" · ");
            element.appendChild(preview);
        } else if (app.description) {
            const preview = document.createElement("p");
            preview.className = "multi-game-app-preview";
            preview.textContent = app.description;
            element.appendChild(preview);
        }

        return element;
    }

    function updatePaginationUI() {
        if (!statusElement) return;
        const total = currentList.length;
        const shown = Math.min(renderedCount, total);
        const isFavoritesView =
            currentMode === "games" && state.selectedCategory === "favorites";
        const noun =
            currentMode === "apps"
                ? "Multi-game App"
                : isFavoritesView
                ? "favorite"
                : "game";
        const plural = total !== 1 ? "s" : "";

        if (total === 0) {
            statusElement.textContent = `0 ${noun}s`;
        } else if (shown < total) {
            statusElement.textContent = `Showing ${shown} of ${total} ${noun}${plural}`;
        } else {
            statusElement.textContent = `${total} ${noun}${plural}`;
        }

        if (showMoreContainer && showMoreButton) {
            const remaining = total - shown;
            if (remaining > 0) {
                showMoreContainer.hidden = false;
                showMoreButton.textContent = `Show more (${remaining} remaining)`;
            } else {
                showMoreContainer.hidden = true;
            }
        }
    }

    function appendNextBatch({ skipAnimation = false } = {}) {
        if (!gameList) return;
        const targetCount = Math.min(visibleLimit, currentList.length);
        if (targetCount <= renderedCount) {
            updatePaginationUI();
            return;
        }

        const returnUrl = currentMode === "games" ? buildActiveReturnUrl() : "";
        const newCards = [];

        const isInitialBatch = renderedCount === 0;
        const eagerCount = currentMode === "games" && homeLayout === "grid" ? 12 : 6;
        for (let i = renderedCount; i < targetCount; i++) {
            const item = currentList[i];
            const loadingMode = isInitialBatch && i < eagerCount ? "eager" : "lazy";
            const card =
                currentMode === "apps"
                    ? buildMultiGameAppElement(item)
                    : buildGameCardElement(item, returnUrl, loadingMode);
            if (!skipAnimation) {
                const batchIndex = Math.min(i - renderedCount, 10);
                card.style.setProperty("--enter-index", String(batchIndex));
                card.classList.add("is-entering");
                card.addEventListener(
                    "animationend",
                    () => card.classList.remove("is-entering"),
                    { once: true }
                );
            }
            newCards.push(card);
            renderedCards.push(card);
        }

        const fragment = document.createDocumentFragment();
        for (const card of newCards) {
            fragment.appendChild(card);
        }
        gameList.appendChild(fragment);

        renderedCount = targetCount;
        updatePaginationUI();
    }

    function displayGames(list, { skipAnimation = false } = {}) {
        if (!gameList || !statusElement) return;
        gameList.hidden = false;
        gameList.classList.remove("is-masonry-grid");
        gameList.replaceChildren();

        currentMode = "games";
        renderedCards = [];
        activeMasonryColumnCount = 0;
        syncHomeLayoutUI(false);
        currentList = Array.isArray(list) ? list : [];
        renderedCount = 0;

        if (currentList.length === 0) {
            const message = document.createElement("div");
            message.className = "no-results";
            const hasActiveSearchOrFilter = Boolean(
                String(categorySearchInput?.value || "").trim() ||
                    state.selectedPlatform ||
                    state.selectedGenre ||
                    state.selectedYear ||
                    state.selectedDeveloper
            );

            if (
                state.selectedCategory === "favorites" &&
                !hasActiveSearchOrFilter
            ) {
                const text = document.createElement("p");
                text.className = "no-results-text";
                text.textContent =
                    "No favorite games yet. Tap the heart on any game to save it here.";

                const browseLink = document.createElement("a");
                browseLink.className = "no-results-action";
                browseLink.href = "./";
                browseLink.textContent = "Browse all games";

                message.append(text, browseLink);
            } else {
                message.textContent =
                    state.selectedCategory === "favorites"
                        ? "No favorite games match your filters."
                        : "No games found.";
            }

            gameList.appendChild(message);
            updatePaginationUI();
            return;
        }

        appendNextBatch({ skipAnimation });
    }

    function displayMultiGameApps(list, { skipAnimation = false } = {}) {
        if (!gameList || !statusElement) return;
        gameList.hidden = false;
        gameList.classList.remove("is-masonry-grid");
        gameList.replaceChildren();

        currentMode = "apps";
        renderedCards = [];
        activeMasonryColumnCount = 0;
        syncHomeLayoutUI(true);
        currentList = Array.isArray(list) ? list : [];
        renderedCount = 0;

        if (currentList.length === 0) {
            const message = document.createElement("div");
            message.className = "no-results";
            message.textContent =
                selectedAppsSegment === "apps"
                    ? "No matching apps found."
                    : selectedAppsSegment === "collections"
                      ? "No matching collections found."
                      : "No Multi-game Apps found.";
            gameList.appendChild(message);
            updatePaginationUI();
            return;
        }

        appendNextBatch({ skipAnimation });
    }

    function normalizePlatformForFilter(value) {
        return normalizeText(normalizePlatformLabel(value));
    }

    function normalizeYearForFilter(value) {
        return normalizeText(normalizeYearValue(value));
    }

    function displayFilteredGames(options = {}) {
        const minVisibleLimit = Number.isFinite(options?.minVisibleLimit)
            ? Math.max(0, Math.floor(options.minVisibleLimit))
            : 0;
        const skipAnimation = Boolean(options?.skipAnimation);
        const defaultPageSize =
            homeLayout === "grid" &&
            state.selectedCategory !== "multi-game-apps"
                ? GRID_PAGE_SIZE
                : LIST_PAGE_SIZE;
        visibleLimit = Math.max(defaultPageSize, minVisibleLimit);
        syncFilterControls();
        onViewStateChange?.();
        const rawQuery = String(categorySearchInput?.value || "").trim();
        const searchQuery = normalizeSearchText(rawQuery);
        const query = searchQuery || normalizeText(rawQuery);
        const queryNormalizer = searchQuery ? normalizeSearchText : normalizeText;
        const hasAnyFilter = Boolean(
            state.selectedPlatform ||
                state.selectedGenre ||
                state.selectedYear ||
                state.selectedDeveloper
        );

        if (state.selectedCategory === "multi-game-apps" && !hasAnyFilter) {
            const renderApps = () => {
                let apps = getMultiGameApps(state.games);
                if (selectedAppsSegment === "apps") {
                    apps = apps.filter((a) => Boolean(a.explicitApp));
                } else if (selectedAppsSegment === "collections") {
                    apps = apps.filter((a) => !a.explicitApp);
                }
                if (query) {
                    displayMultiGameApps(
                        filterAndSortByQuery(apps, (a) => a.name, query, queryNormalizer),
                        { skipAnimation }
                    );
                } else {
                    const effectiveSort =
                        state.selectedCategorySort === "added" ||
                        state.selectedCategorySort === "reports"
                            ? "updated"
                            : state.selectedCategorySort;
                    displayMultiGameApps(
                        sortMultiGameApps(
                            apps,
                            effectiveSort,
                            state.categorySortDescending,
                            portRatingsMap
                        ),
                        { skipAnimation }
                    );
                }
            };

            if (!query && state.selectedCategorySort === "popular") {
                return ensureAllTimePopular().then(renderApps);
            }
            if (!query && state.selectedCategorySort === "rating") {
                return ensurePortRatingsLoaded().then(renderApps);
            }

            renderApps();
            return Promise.resolve();
        }

        const activeCriteria = prepareFilterCriteria({
            category: state.selectedCategory,
            platform: state.selectedPlatform,
            genre: state.selectedGenre,
            year: state.selectedYear,
            developer: state.selectedDeveloper,
            query: rawQuery,
        });
        const filtered = [];
        for (let i = 0; i < state.games.length; i++) {
            const game = state.games[i];
            if (gameMatchesCriteria(game, activeCriteria)) {
                filtered.push(game);
            }
        }

        const sortedByQuery = query
            ? filterAndSortByQuery(
                  filtered,
                  (g) =>
                      searchQuery
                          ? g._searchName !== undefined
                              ? g._searchName
                              : normalizeSearchText(g.name)
                          : g._normName !== undefined
                            ? g._normName
                            : normalizeText(g.name),
                  query,
                  (v) => v
              )
            : null;

        if (!query && state.selectedCategorySort === "popular") {
            return ensurePopularPeriod(state.selectedPopularPeriod).then(() => {
                displayGames(sortGames(filtered), { skipAnimation });
            });
        }

        if (!query && state.selectedCategorySort === "rating") {
            return ensurePortRatingsLoaded().then(() => {
                displayGames(sortGames(filtered), { skipAnimation });
            });
        }

        if (!query && state.selectedCategorySort === "reports") {
            return ensurePortCompatLoaded().then(() => {
                displayGames(sortGames(filtered), { skipAnimation });
            });
        }

        displayGames(query ? sortedByQuery : sortGames(filtered), {
            skipAnimation,
        });
        return Promise.resolve();
    }

    function applyFilterSelection(key, value, shouldCloseTray = true) {
        const config = FILTER_CONFIG[key];
        if (!config) return;

        state[config.stateKey] = String(value || "").trim();

        if (!state.selectedCategory) {
            state.selectedCategory = "all-games";
        }

        if (shouldCloseTray) {
            activePickerKey = "";
        }

        onFiltersChange?.(buildActiveReturnUrl());
        displayFilteredGames();
    }

    categoryFiltersToggle?.addEventListener("click", () => {
        setFiltersOpen(Boolean(categoryFiltersPanel?.hidden));
    });

    for (const trigger of filterTriggerButtons) {
        trigger.addEventListener("click", () => {
            const key = trigger.dataset.filterKey;
            if (!key) return;
            if (activePickerKey === key) {
                closeFilterTray(false);
            } else {
                openFilterTray(key);
            }
        });
    }

    for (const clearBtn of filterSingleClearButtons) {
        clearBtn.addEventListener("click", (event) => {
            event.stopPropagation();
            const key = clearBtn.dataset.clearFilter;
            if (!key) return;
            applyFilterSelection(key, "", activePickerKey === key);
        });
    }

    filterTrayReset?.addEventListener("click", () => {
        if (!activePickerKey) return;
        applyFilterSelection(activePickerKey, "", true);
    });

    filterTrayClose?.addEventListener("click", () => {
        closeFilterTray(false);
    });

    let filterTraySearchTimer = 0;
    filterTraySearch?.addEventListener("input", () => {
        if (filterTraySearchTimer) {
            clearTimeout(filterTraySearchTimer);
            filterTraySearchTimer = 0;
        }
        if (!String(filterTraySearch.value || "").trim()) {
            renderActiveFilterTray();
            return;
        }
        filterTraySearchTimer = setTimeout(() => {
            filterTraySearchTimer = 0;
            renderActiveFilterTray();
        }, 90);
    });

    document.addEventListener("keydown", (event) => {
        if (event.key === "Escape" && activePickerKey) {
            closeFilterTray(true);
        }
    });

    activeFilterClear?.addEventListener("click", () => {
        activePickerKey = "";
        if (typeof onClearFilters === "function") {
            onClearFilters();
            return;
        }
        state.selectedPlatform = "";
        state.selectedGenre = "";
        state.selectedYear = "";
        state.selectedDeveloper = "";
        displayFilteredGames();
    });

    let categorySearchTimer = 0;
    categorySearchInput?.addEventListener("input", () => {
        if (categorySearchTimer) {
            clearTimeout(categorySearchTimer);
            categorySearchTimer = 0;
        }
        const runFilter = () => {
            onFiltersChange?.(buildActiveReturnUrl());
            displayFilteredGames();
        };
        if (!String(categorySearchInput.value || "").trim()) {
            runFilter();
            return;
        }
        categorySearchTimer = setTimeout(() => {
            categorySearchTimer = 0;
            runFilter();
        }, 110);
    });

    categorySortTrigger?.addEventListener("click", (event) => {
        event.stopPropagation();
        const isOpen = categorySortDropdown?.classList.contains("is-open");
        setSortMenuOpen(!isOpen);
    });

    categorySortTrigger?.addEventListener("keydown", (event) => {
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            setSortMenuOpen(true);
            const activeOption =
                Array.from(categorySortOptions).find((opt) =>
                    opt.classList.contains("active")
                ) || categorySortOptions[0];
            activeOption?.focus();
        }
    });

    categorySortMenu?.addEventListener("keydown", (event) => {
        const options = Array.from(categorySortOptions);
        if (!options.length) return;
        const currentIndex = options.indexOf(document.activeElement);

        if (event.key === "ArrowDown") {
            event.preventDefault();
            const next = options[(currentIndex + 1 + options.length) % options.length];
            next?.focus();
        } else if (event.key === "ArrowUp") {
            event.preventDefault();
            const prev = options[(currentIndex - 1 + options.length) % options.length];
            prev?.focus();
        } else if (event.key === "Escape") {
            event.preventDefault();
            setSortMenuOpen(false, { restoreFocus: true });
        }
    });

    categorySortOptions.forEach((option) => {
        option.addEventListener("click", () => {
            const newSort = option.dataset.sort;
            setSortMenuOpen(false);
            if (!newSort || state.selectedCategorySort === newSort) return;

            state.selectedCategorySort = newSort;
            state.categorySortDescending = false;

            syncSortControls();
            updateCategorySortDirection();
            displayFilteredGames();
        });
    });

    document.addEventListener("click", (event) => {
        if (!categorySortDropdown?.classList.contains("is-open")) return;
        if (categorySortDropdown.contains(event.target)) return;
        setSortMenuOpen(false);
    });

    document.addEventListener("keydown", (event) => {
        if (event.key === "Escape" && categorySortDropdown?.classList.contains("is-open")) {
            setSortMenuOpen(false, { restoreFocus: true });
        }
    });

    popularTabs.forEach((tab) => {
        tab.addEventListener("click", () => {
            const period = tab.dataset.period;
            if (!period || state.selectedPopularPeriod === period) return;
            state.selectedPopularPeriod = period;
            syncSortControls();
            displayFilteredGames();
        });
    });

    multiAppsFilterTabs.forEach((tab) => {
        tab.addEventListener("click", () => {
            const segment = tab.dataset.appsFilter;
            if (!segment || selectedAppsSegment === segment) return;
            selectedAppsSegment = segment;
            syncSortControls();
            displayFilteredGames();
        });
    });

    categorySortDirection?.addEventListener("click", () => {
        setSortMenuOpen(false);
        state.categorySortDescending = !state.categorySortDescending;
        updateCategorySortDirection();
        displayFilteredGames();
    });

    homeLayoutOptions.forEach((button) => {
        button.addEventListener("click", () => {
            setHomeLayout(button.dataset.layout);
        });
    });

    window.addEventListener("storage", (event) => {
        if (event.key !== HOME_LAYOUT_STORAGE_KEY) return;
        setHomeLayout(readStoredHomeLayout(), { persist: false });
    });

    let resizeMasonryTimer = 0;
    window.addEventListener(
        "resize",
        () => {
            if (currentMode !== "games" || homeLayout !== "grid") return;
            if (getMasonryColumnCount() === activeMasonryColumnCount) return;
            if (resizeMasonryTimer) clearTimeout(resizeMasonryTimer);
            resizeMasonryTimer = setTimeout(() => {
                resizeMasonryTimer = 0;
                if (currentMode === "games" && homeLayout === "grid") {
                    syncMasonryGrid(true);
                }
            }, 120);
        },
        { passive: true }
    );

    subscribeFavorites(() => {
        if (state.selectedCategory === "favorites" && state.activePage === "home") {
            const previousLimit = visibleLimit;
            displayFilteredGames();
            if (previousLimit > visibleLimit && currentList.length > visibleLimit) {
                visibleLimit = Math.min(previousLimit, currentList.length);
                appendNextBatch();
            }
        }
    });

    showMoreButton?.addEventListener("click", () => {
        visibleLimit += getPageSize();
        appendNextBatch();
    });

    updateCategorySortDirection();
    syncSortControls();
    syncHomeLayoutUI();
    ensurePortRatingsLoaded();
    ensurePortCompatLoaded();

    return {
        populateFilterOptions,
        showCategoryView,
        resetCategoryControls,
        displayFilteredGames,
        setFiltersOpen,
        setHomeLayout,
        getVisibleLimit: () => visibleLimit,
        isFiltersOpen: () =>
            Boolean(categoryFiltersAccordion?.classList.contains("is-open")),
        syncLayoutFromStorage: () =>
            setHomeLayout(readStoredHomeLayout(), { persist: false }),
    };
}
