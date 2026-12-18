/*
 * NAPL — SINGLE-PAGE APPLICATION CONTROLLER (ALL GAMES + GAME DETAIL + COMPATIBILITY)
 */

import { checkForCatalogUpdates, loadCatalog } from "./lib/data.js?v=3";
import { preloadCoverManifest } from "./lib/cover-fallback.js";
import {
    markGameNotificationsRead,
    syncFavoriteNotificationsFromStorage,
    syncFavoriteNotificationsWithCatalog,
} from "./lib/favorite-notifications.js";
import { syncFavoritesFromStorage } from "./lib/favorites.js";
import { clearHeroViewTransitions } from "./lib/helpers.js";
import { initNavigation } from "./ui/navigation.js?v=7";
import { initNotifications, syncGameCardUpdateBadges } from "./ui/notifications.js";
import { initSearch } from "./ui/search.js?v=4";
import { initThemeToggle, syncThemeFromStorage } from "./ui/theme.js?v=5";
import { renderErrorBox, renderListSkeletons } from "./ui/loading.js";
import { createCategoryController } from "./ui/categories.js?v=15";
import { createSpotlightController } from "./ui/spotlight.js?v=2";

initThemeToggle();

// Start fetching catalog and cover manifest immediately in parallel with UI wiring
const initialCatalogPromise = loadCatalog();
const initialManifestPromise = preloadCoverManifest();

const DEFAULT_TITLE = "NAPL — Native Android Port List";
// Load AdSense after the initial route has rendered meaningful content.
// Game deep links hydrate asynchronously, so loading it in <head> scans an empty view.
let adSenseLoadPromise = null;
let adSeparatorsInitialized = false;

function loadAdSense() {
    if (!adSeparatorsInitialized) {
        adSeparatorsInitialized = true;
        import("./ui/ads.js?v=3")
            .then(({ initAdSeparators }) => initAdSeparators())
            .catch(() => {
                // Ignore non-critical ad separator init errors
            });
    }
    if (adSenseLoadPromise) return adSenseLoadPromise;
    adSenseLoadPromise = new Promise((resolve) => {
        const existing = document.querySelector(
            'script[src*="pagead2.googlesyndication.com/pagead/js/adsbygoogle.js"]'
        );
        if (existing) {
            resolve();
            return;
        }
        const script = document.createElement("script");
        script.async = true;
        script.crossOrigin = "anonymous";
        script.src = "https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=ca-pub-6826586907052847";
        script.addEventListener("load", resolve, { once: true });
        script.addEventListener("error", resolve, { once: true });
        document.head.appendChild(script);
    });
    return adSenseLoadPromise;
}

const state = {
    catalog: null,
    games: [],
    platformOrder: [],
    currentView: "category",
    activePage: "home", // 'home' | 'game' | 'compatibility'
    savedHomeScrollY: 0,
    homeInitializedOnce: false,
    hasHydratedRoute: false,
    selectedPlatform: "",
    selectedCategory: "all-games",
    selectedGenre: "",
    selectedYear: "",
    selectedDeveloper: "",
    selectedCategorySort: "added",
    categorySortDescending: false,
    selectedPopularPeriod: "week",
};

const homeViewEl = document.getElementById("home-view");
const gameViewEl = document.getElementById("game-view");
const compatViewEl = document.getElementById("compat-view");
const gameBackButton = document.getElementById("game-back-button");
const compatBackButton = document.getElementById("compat-back-button");

const gameList = document.getElementById("game-list");
const statusElement = document.getElementById("status");
const categoryControls = document.getElementById("category-controls");
const categorySearchInput = document.getElementById("category-search");
const showMoreContainer = document.getElementById("show-more-container");
const heroStatsEl = document.getElementById("home-hero-stats");

function renderHeroStats(catalog) {
    if (!heroStatsEl || !catalog) return;
    const games = Array.isArray(catalog.games) ? catalog.games : [];
    let totalPorts = 0;
    const platformSet = new Set();

    for (const game of games) {
        totalPorts += Array.isArray(game?.ports) ? game.ports.length : 0;
        const platforms = Array.isArray(game?.platforms) && game.platforms.length > 0
            ? game.platforms
            : game?.platform
            ? [game.platform]
            : [];
        for (const platform of platforms) {
            const clean = String(platform || "").trim();
            if (clean) platformSet.add(clean);
        }
    }

    const items = [
        [games.length.toLocaleString("en-US"), games.length === 1 ? "game" : "games"],
        [totalPorts.toLocaleString("en-US"), totalPorts === 1 ? "port" : "ports"],
        [platformSet.size.toLocaleString("en-US"), platformSet.size === 1 ? "platform" : "platforms"],
    ];

    heroStatsEl.replaceChildren();
    items.forEach(([num, label], index) => {
        if (index > 0) {
            const sep = document.createElement("span");
            sep.className = "home-hero-stat-sep";
            sep.setAttribute("aria-hidden", "true");
            sep.textContent = "·";
            heroStatsEl.appendChild(sep);
        }
        const span = document.createElement("span");
        span.className = "home-hero-stat";
        const strong = document.createElement("strong");
        strong.textContent = num;
        span.append(strong, ` ${label}`);
        heroStatsEl.appendChild(span);
    });
    heroStatsEl.hidden = games.length === 0;
}

const HOME_SNAPSHOT_STORAGE_KEY = "napl_home_snapshot_v1";
const HOME_RESTORE_PENDING_KEY = "napl_home_restore_pending_v1";
const HOME_SNAPSHOT_TTL_MS = 6 * 60 * 60 * 1000;

let isNavigatingAwayFromHome = false;
let cancelActiveScrollRestore = null;

function isBackForwardNavigation() {
    try {
        const navEntries = window.performance?.getEntriesByType?.("navigation");
        return Boolean(navEntries && navEntries[0]?.type === "back_forward");
    } catch {
        return false;
    }
}

function getNormalizedHomeKey(urlLike = window.location) {
    try {
        const url =
            urlLike instanceof URL
                ? new URL(urlLike.href)
                : new URL(String(urlLike || "./"), window.location.href);
        let path = url.pathname || "/";
        if (path.endsWith("/index.html")) {
            path = path.slice(0, -"index.html".length);
        }
        const params = new URLSearchParams(url.search);
        const category = params.get("category") || "";
        const view = params.get("view") || "";
        if (
            (category === "all-games" || view === "all-games") &&
            !params.get("platform") &&
            !params.get("genre") &&
            !params.get("year") &&
            !params.get("dev") &&
            !params.get("q")
        ) {
            params.delete("category");
            params.delete("view");
        }
        const search = params.toString();
        return search ? `${path}?${search}` : path;
    } catch {
        return "/";
    }
}

function readSavedHomeSnapshot() {
    try {
        const raw = window.sessionStorage?.getItem(HOME_SNAPSHOT_STORAGE_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== "object") return null;
        if (
            !Number.isFinite(parsed.savedAt) ||
            Date.now() - parsed.savedAt > HOME_SNAPSHOT_TTL_MS
        ) {
            window.sessionStorage.removeItem(HOME_SNAPSHOT_STORAGE_KEY);
            return null;
        }
        return parsed;
    } catch {
        return null;
    }
}

function saveHomeSnapshot({ clickedSlug = "", cardViewportTop = null } = {}) {
    if (state.activePage !== "home" || !state.homeInitializedOnce) return;
    try {
        const homeUrl = getNormalizedHomeKey(window.location);
        const existing = readSavedHomeSnapshot();
        const canReuseRecentClick =
            !clickedSlug &&
            existing &&
            existing.homeUrl === homeUrl &&
            Date.now() - Number(existing.savedAt || 0) < 2000 &&
            existing.clickedSlug;

        const snapshot = {
            homeUrl,
            scrollY: Math.max(0, Math.round(window.scrollY || 0)),
            clickedSlug: clickedSlug
                ? String(clickedSlug).trim()
                : canReuseRecentClick
                ? existing.clickedSlug
                : "",
            cardViewportTop: Number.isFinite(cardViewportTop)
                ? Math.round(cardViewportTop)
                : canReuseRecentClick && Number.isFinite(existing.cardViewportTop)
                ? existing.cardViewportTop
                : null,
            visibleLimit: Math.max(
                10,
                Number(categoryController?.getVisibleLimit?.() || 10)
            ),
            selectedCategory: state.selectedCategory || "all-games",
            selectedPlatform: state.selectedPlatform || "",
            selectedGenre: state.selectedGenre || "",
            selectedYear: state.selectedYear || "",
            selectedDeveloper: state.selectedDeveloper || "",
            query: String(categorySearchInput?.value || "").trim(),
            selectedCategorySort: state.selectedCategorySort || "added",
            categorySortDescending: Boolean(state.categorySortDescending),
            selectedPopularPeriod: state.selectedPopularPeriod || "week",
            filtersOpen: Boolean(categoryController?.isFiltersOpen?.()),
            savedAt: Date.now(),
        };
        window.sessionStorage?.setItem(
            HOME_SNAPSHOT_STORAGE_KEY,
            JSON.stringify(snapshot)
        );
    } catch {
        // Ignore sessionStorage errors
    }
}

function markHomeRestorePending(targetUrl = "./") {
    try {
        window.sessionStorage?.setItem(
            HOME_RESTORE_PENDING_KEY,
            getNormalizedHomeKey(targetUrl)
        );
    } catch {
        // Ignore sessionStorage errors
    }
}

function clearPendingHomeRestore() {
    try {
        window.sessionStorage?.removeItem(HOME_RESTORE_PENDING_KEY);
    } catch {
        // Ignore sessionStorage errors
    }
}

function consumeMatchingHomeSnapshot({ isInitialBoot = false } = {}) {
    if (getAdPageRoute(window.location) !== "home") return null;
    const currentKey = getNormalizedHomeKey(window.location);
    let pendingKey = "";
    try {
        pendingKey = window.sessionStorage?.getItem(HOME_RESTORE_PENDING_KEY) || "";
        if (pendingKey) {
            window.sessionStorage.removeItem(HOME_RESTORE_PENDING_KEY);
        }
    } catch {
        pendingKey = "";
    }

    const snapshot = readSavedHomeSnapshot();
    if (!snapshot || snapshot.homeUrl !== currentKey) {
        return null;
    }

    const hasPending = Boolean(pendingKey && pendingKey === currentKey);
    const hasBackForward = Boolean(isInitialBoot && isBackForwardNavigation());
    return hasPending || hasBackForward ? snapshot : null;
}

function findRenderedCardBySlug(slug) {
    if (!gameList || !slug) return null;
    const cards = gameList.querySelectorAll(".home-game[data-game-slug]");
    for (const card of cards) {
        if (card.dataset.gameSlug === slug) {
            return card;
        }
    }
    return null;
}

function restoreHomeScrollPosition(snapshot) {
    if (!snapshot) return;
    if (typeof cancelActiveScrollRestore === "function") {
        cancelActiveScrollRestore();
        cancelActiveScrollRestore = null;
    }

    const targetY = Math.max(0, Number(snapshot.scrollY || 0));
    const clickedSlug = String(snapshot.clickedSlug || "").trim();
    const cardViewportTop = Number.isFinite(snapshot.cardViewportTop)
        ? Number(snapshot.cardViewportTop)
        : null;

    let cancelled = false;
    let rafId = 0;
    let settleTimerId = 0;
    let resizeObserver = null;

    const cleanup = () => {
        if (cancelled) return;
        cancelled = true;
        if (rafId) {
            window.cancelAnimationFrame(rafId);
            rafId = 0;
        }
        if (settleTimerId) {
            window.clearTimeout(settleTimerId);
            settleTimerId = 0;
        }
        if (resizeObserver) {
            resizeObserver.disconnect();
            resizeObserver = null;
        }
        window.removeEventListener("wheel", cleanup);
        window.removeEventListener("touchstart", cleanup);
        window.removeEventListener("pointerdown", cleanup);
        window.removeEventListener("keydown", onUserKeyDown);
    };

    const onUserKeyDown = (event) => {
        if (
            [
                "ArrowUp",
                "ArrowDown",
                "PageUp",
                "PageDown",
                "Home",
                "End",
                "Space",
                " ",
            ].includes(event.key)
        ) {
            cleanup();
        }
    };

    const applyAlignment = ({ allowCardAnchor = false } = {}) => {
        if (cancelled || state.activePage !== "home") return;
        if (!allowCardAnchor || !clickedSlug || cardViewportTop === null) {
            window.scrollTo({ top: targetY, behavior: "auto" });
            return;
        }
        const card = findRenderedCardBySlug(clickedSlug);
        if (!card) {
            window.scrollTo({ top: targetY, behavior: "auto" });
            return;
        }
        const rect = card.getBoundingClientRect();
        const diff = rect.top - cardViewportTop;
        if (Math.abs(diff) > 12) {
            const nextTop = Math.max(0, Math.round((window.scrollY || 0) + diff));
            window.scrollTo({ top: nextTop, behavior: "auto" });
        }
    };

    cancelActiveScrollRestore = cleanup;

    window.addEventListener("wheel", cleanup, { passive: true });
    window.addEventListener("touchstart", cleanup, { passive: true });
    window.addEventListener("pointerdown", cleanup, { passive: true });
    window.addEventListener("keydown", onUserKeyDown);

    // Apply initial scroll right after DOM mount
    window.scrollTo({ top: targetY, behavior: "auto" });
    rafId = window.requestAnimationFrame(() => {
        rafId = 0;
        applyAlignment({ allowCardAnchor: true });
    });

    if (typeof window.ResizeObserver === "function" && homeViewEl) {
        resizeObserver = new window.ResizeObserver(() => {
            applyAlignment({ allowCardAnchor: true });
        });
        resizeObserver.observe(homeViewEl);
    }

    settleTimerId = window.setTimeout(cleanup, 750);
}

try {
    if (getAdPageRoute(window.location) === "home") {
        const currentKey = getNormalizedHomeKey(window.location);
        const pendingKey =
            window.sessionStorage?.getItem(HOME_RESTORE_PENDING_KEY) || "";
        const snapshot = readSavedHomeSnapshot();
        const willRestore =
            snapshot &&
            snapshot.homeUrl === currentKey &&
            (pendingKey === currentKey || isBackForwardNavigation());
        if (willRestore && "scrollRestoration" in window.history) {
            window.history.scrollRestoration = "manual";
        }
    }
} catch {
    // Ignore history/sessionStorage errors
}

function updateHistoryUrl(relativeUrl, { push = false } = {}) {
    try {
        if (push) {
            window.history.pushState(null, "", relativeUrl);
        } else {
            window.history.replaceState(null, "", relativeUrl);
        }
    } catch {
        // Ignore history errors in restricted frames
    }
}

function setActiveSection(page) {
    const prevPage = state.activePage;
    if (prevPage === "home" && page !== "home") {
        state.savedHomeScrollY = window.scrollY || 0;
    }

    state.activePage = page;
    document.documentElement.removeAttribute("data-initial-view");

    if (homeViewEl) homeViewEl.hidden = page !== "home";
    if (gameViewEl) gameViewEl.hidden = page !== "game";
    if (compatViewEl) compatViewEl.hidden = page !== "compatibility";

    document.body.classList.toggle("home-page", page === "home");
    document.body.classList.toggle("compatibility-page", page === "compatibility");

    compatViewController?.setActive(page === "compatibility");
    if (page !== "game") {
        gameViewController?.clear();
    }
    if (page === "home") {
        clearHeroViewTransitions();
    }
    syncSpotlightVisibility();
}

function runWithViewTransition(updateFn, { animate = true } = {}) {
    const prefersReducedMotion = window.matchMedia?.(
        "(prefers-reduced-motion: reduce)"
    ).matches;

    if (
        animate &&
        !prefersReducedMotion &&
        typeof document.startViewTransition === "function"
    ) {
        const transition = document.startViewTransition(updateFn);
        transition?.ready?.catch?.(() => {});
        transition?.finished?.catch?.(() => {});
        return transition;
    }

    updateFn();
    return null;
}

const spotlightController = createSpotlightController();

let gameViewController = null;
let gameViewControllerPromise = null;
function getGameViewController() {
    if (gameViewController) return Promise.resolve(gameViewController);
    if (!gameViewControllerPromise) {
        gameViewControllerPromise = import("./ui/game-view.js?v=18")
            .then(({ createGameViewController }) => {
                gameViewController = createGameViewController();
                return gameViewController;
            })
            .catch((err) => {
                gameViewControllerPromise = null;
                throw err;
            });
    }
    return gameViewControllerPromise;
}

let compatViewController = null;
let compatViewControllerPromise = null;
function getCompatViewController() {
    if (compatViewController) return Promise.resolve(compatViewController);
    if (!compatViewControllerPromise) {
        compatViewControllerPromise = import("./ui/compat-view.js?v=7")
            .then(({ createCompatViewController }) => {
                compatViewController = createCompatViewController();
                if (state.catalog) {
                    compatViewController.syncCatalog(state.catalog);
                }
                return compatViewController;
            })
            .catch((err) => {
                compatViewControllerPromise = null;
                throw err;
            });
    }
    return compatViewControllerPromise;
}

// Preload only the view chunk needed if landing directly on a deep link
try {
    const bootParams = new URLSearchParams(window.location.search);
    if (bootParams.get("game")) {
        getGameViewController().catch(() => {});
    } else if (
        bootParams.get("page") === "compatibility" ||
        bootParams.get("device") ||
        bootParams.get("soc")
    ) {
        getCompatViewController().catch(() => {});
    }
} catch {
    // Ignore URL parsing errors
}

let activeRouteToken = 0;

function syncSpotlightVisibility() {
    if (state.activePage !== "home") {
        spotlightController.syncVisibility(false);
        return;
    }

    const hasFilter = Boolean(
        state.selectedPlatform ||
            state.selectedGenre ||
            state.selectedYear ||
            state.selectedDeveloper
    );
    const isDefaultCategory =
        !state.selectedCategory || state.selectedCategory === "all-games";
    const hasCategorySearch = Boolean(
        String(categorySearchInput?.value || "").trim()
    );
    const searchContainer = document.getElementById("search-container");
    const globalSearchInput = document.getElementById("search");
    const hasHeaderSearch = Boolean(
        searchContainer &&
            !searchContainer.hidden &&
            String(globalSearchInput?.value || "").trim()
    );

    spotlightController.syncVisibility(
        isDefaultCategory &&
            !hasFilter &&
            !hasCategorySearch &&
            !hasHeaderSearch
    );
}

const categoryController = createCategoryController(state, {
    onFiltersChange: (nextUrl) => {
        if (state.activePage === "home") {
            updateHistoryUrl(nextUrl);
        }
    },
    onViewStateChange: () => {
        syncSpotlightVisibility();
    },
    onClearFilters: () => {
        clearPendingHomeRestore();
        if (state.selectedCategory === "dual-screen") {
            openCategory("dual-screen");
            updateHistoryUrl("./?category=dual-screen");
            return;
        }
        if (state.selectedCategory === "favorites") {
            openCategory("favorites");
            updateHistoryUrl("./?category=favorites");
            return;
        }
        openCategory("all-games");
        updateHistoryUrl("./");
    },
});

const searchController = initSearch({
    onCloseFallback: () => {
        if (state.activePage === "home") {
            categoryController.displayFilteredGames();
        }
    },
    onQueryChange: () => {
        syncSpotlightVisibility();
    },
    onShowMore: (rawQuery) => {
        const clean = String(rawQuery || "").trim();
        const targetUrl = clean ? `./?q=${encodeURIComponent(clean)}` : "./";
        navigateToRelativeUrl(targetUrl, { push: true });
    },
});

function openCategory(category, defaultSort = "added") {
    state.currentView = "category";
    state.selectedPlatform = "";
    state.selectedCategory = category;
    state.selectedGenre = "";
    state.selectedYear = "";
    state.selectedDeveloper = "";
    categoryController.resetCategoryControls(defaultSort);
    categoryController.showCategoryView();
    if (gameList) gameList.hidden = false;
    categoryController.displayFilteredGames();
    navController.setActiveCategory?.(category, { platform: "", page: "home" });
    state.homeInitializedOnce = true;
}

function openPlatform(platform) {
    state.currentView = "category";
    state.selectedPlatform = platform;
    state.selectedCategory = "all-games";
    state.selectedGenre = "";
    state.selectedYear = "";
    state.selectedDeveloper = "";
    categoryController.resetCategoryControls("added");
    categoryController.showCategoryView();
    if (gameList) gameList.hidden = false;
    categoryController.displayFilteredGames();
    navController.setActiveCategory?.("all-games", { platform, page: "home" });
    state.homeInitializedOnce = true;
}

function goHome() {
    openCategory("all-games", "added");
}

function showHomeRoute(
    params = new URLSearchParams(),
    { restoreScroll = false, restoreSnapshot = null } = {}
) {
    document.title = DEFAULT_TITLE;
    const platform = params.get("platform") || "";
    const category = params.get("category") || "";
    const genre = params.get("genre") || "";
    const year = params.get("year") || "";
    const dev = params.get("dev") || "";
    const q = (params.get("q") || "").trim();
    const view = params.get("view") || "";
    const period = params.get("period") || "";

    const hasDefaultAllGamesOnly =
        !platform &&
        !genre &&
        !year &&
        !dev &&
        !q &&
        (!category || category === "all-games") &&
        (!view || view === "all-games");

    const applyHomeDom = () => {
        setActiveSection("home");

        if (restoreSnapshot) {
            searchController.resetSearchBar();
            state.currentView = "category";
            state.selectedCategory =
                restoreSnapshot.selectedCategory || "all-games";
            state.selectedPlatform = restoreSnapshot.selectedPlatform || "";
            state.selectedGenre = restoreSnapshot.selectedGenre || "";
            state.selectedYear = restoreSnapshot.selectedYear || "";
            state.selectedDeveloper = restoreSnapshot.selectedDeveloper || "";
            state.selectedCategorySort =
                restoreSnapshot.selectedCategorySort || "added";
            state.categorySortDescending = Boolean(
                restoreSnapshot.categorySortDescending
            );
            state.selectedPopularPeriod =
                restoreSnapshot.selectedPopularPeriod || "week";

            const shouldOpenFilters = Boolean(
                restoreSnapshot.filtersOpen ||
                    state.selectedPlatform ||
                    state.selectedGenre ||
                    state.selectedYear ||
                    state.selectedDeveloper
            );
            if (shouldOpenFilters) {
                categoryController.setFiltersOpen(
                    Boolean(restoreSnapshot.filtersOpen)
                );
            }
            categoryController.resetCategoryControls(
                state.selectedCategorySort,
                restoreSnapshot.query || "",
                state.categorySortDescending
            );
            categoryController.showCategoryView();
            if (gameList) gameList.hidden = false;

            const renderPromise = categoryController.displayFilteredGames({
                minVisibleLimit: restoreSnapshot.visibleLimit,
                skipAnimation: true,
            });
            navController.setActiveCategory?.(state.selectedCategory, {
                platform: state.selectedPlatform,
                page: "home",
            });
            state.homeInitializedOnce = true;
            syncSpotlightVisibility();

            if (
                window.location.pathname.endsWith("/index.html") ||
                (hasDefaultAllGamesOnly &&
                    (category === "all-games" || view === "all-games"))
            ) {
                updateHistoryUrl(
                    "./" +
                        (hasDefaultAllGamesOnly ? "" : window.location.search) +
                        window.location.hash
                );
            }

            Promise.resolve(renderPromise).then(() => {
                restoreHomeScrollPosition(restoreSnapshot);
            });
            return;
        }

        if (hasDefaultAllGamesOnly) {
            const hasCategorySearch = Boolean(
                String(categorySearchInput?.value || "").trim()
            );
            if (
                !state.homeInitializedOnce ||
                state.selectedPlatform ||
                state.selectedGenre ||
                state.selectedYear ||
                state.selectedDeveloper ||
                hasCategorySearch ||
                (state.selectedCategory && state.selectedCategory !== "all-games")
            ) {
                goHome();
            } else {
                syncSpotlightVisibility();
                navController.setActiveCategory?.(state.selectedCategory, {
                    platform: state.selectedPlatform,
                    page: "home",
                });
            }

            if (
                window.location.pathname.endsWith("/index.html") ||
                category === "all-games" ||
                view === "all-games"
            ) {
                updateHistoryUrl("./" + window.location.hash);
            }
        } else {
            if (window.location.pathname.endsWith("/index.html")) {
                updateHistoryUrl(
                    "./" + window.location.search + window.location.hash
                );
            }

            searchController.resetSearchBar();

            if (
                category === "multi-game-apps" &&
                !platform &&
                !genre &&
                !year &&
                !dev &&
                !q
            ) {
                openCategory("multi-game-apps", "updated");
            } else {
                let initialSort = "added";
                if (view === "last-updated") {
                    initialSort = "updated";
                } else if (view === "popular") {
                    initialSort = "popular";
                }

                if (
                    view === "popular" &&
                    (period === "week" ||
                        period === "month" ||
                        period === "alltime")
                ) {
                    state.selectedPopularPeriod = period;
                }

                state.currentView = "category";
                state.selectedCategory =
                    category === "dual-screen" || category === "favorites"
                        ? category
                        : "all-games";
                state.selectedPlatform = platform.trim();
                state.selectedGenre = genre.trim();
                state.selectedYear = year.trim();
                state.selectedDeveloper = dev.trim();
                if (
                    state.selectedPlatform ||
                    state.selectedGenre ||
                    state.selectedYear ||
                    state.selectedDeveloper
                ) {
                    categoryController.setFiltersOpen(true);
                }
                categoryController.resetCategoryControls(initialSort, q);
                categoryController.showCategoryView();
                if (gameList) gameList.hidden = false;
                categoryController.displayFilteredGames();
                navController.setActiveCategory?.(state.selectedCategory, {
                    platform: state.selectedPlatform,
                    page: "home",
                });
                state.homeInitializedOnce = true;
            }
        }

        window.scrollTo({
            top: restoreScroll ? state.savedHomeScrollY : 0,
            behavior: "auto",
        });
    };

    const shouldAnimate =
        state.hasHydratedRoute &&
        state.activePage !== "home" &&
        !restoreScroll &&
        !restoreSnapshot;
    state.hasHydratedRoute = true;
    runWithViewTransition(applyHomeDom, { animate: shouldAnimate });
    requestAnimationFrame(loadAdSense);
}

function showGameRoute(slug) {
    const token = ++activeRouteToken;
    markGameNotificationsRead(slug);
    const shouldAnimate = state.hasHydratedRoute && state.activePage !== "game";
    state.hasHydratedRoute = true;
    runWithViewTransition(
        () => {
            setActiveSection("game");
            navController.setActiveCategory?.("", { page: "game" });
            window.scrollTo({ top: 0, behavior: "auto" });
            if (state.catalog) {
                getGameViewController()
                    .then((ctrl) => {
                        if (token !== activeRouteToken || state.activePage !== "game") {
                            return;
                        }
                        return ctrl.openGame(slug, state.catalog);
                    })
                    .catch((err) => {
                        console.error("NAPL: could not load game view.", err);
                    })
                    .finally(() => {
                        if (token === activeRouteToken) {
                            requestAnimationFrame(loadAdSense);
                        }
                    });
            }
        },
        { animate: shouldAnimate }
    );
}

function showCompatRoute(params = new URLSearchParams()) {
    const token = ++activeRouteToken;
    const shouldAnimate =
        state.hasHydratedRoute && state.activePage !== "compatibility";
    state.hasHydratedRoute = true;
    runWithViewTransition(
        () => {
            setActiveSection("compatibility");
            navController.setActiveCategory?.("", { page: "compatibility" });
            window.scrollTo({ top: 0, behavior: "auto" });
            getCompatViewController()
                .then((ctrl) => {
                    if (
                        token !== activeRouteToken ||
                        state.activePage !== "compatibility"
                    ) {
                        return;
                    }
                    ctrl.setActive(true);
                    return ctrl.open(state.catalog, params);
                })
                .catch((err) => {
                    console.error("NAPL: could not load compatibility view.", err);
                })
                .finally(() => {
                    if (token === activeRouteToken) {
                        requestAnimationFrame(loadAdSense);
                    }
                });
        },
        { animate: shouldAnimate }
    );
}

function applyRouteFromLocation({
    restoreHomeScroll = false,
    isInitialBoot = false,
} = {}) {
    const params = new URLSearchParams(window.location.search);
    const requestedGame = params.get("game");
    const requestedPage = params.get("page");
    const hasCompatParams =
        requestedPage === "compatibility" ||
        Boolean(params.get("device") || params.get("soc"));

    if (requestedGame) {
        showGameRoute(requestedGame);
        return;
    }

    if (hasCompatParams) {
        showCompatRoute(params);
        return;
    }

    const restoreSnapshot = consumeMatchingHomeSnapshot({ isInitialBoot });
    showHomeRoute(params, {
        restoreScroll: restoreHomeScroll,
        restoreSnapshot,
    });
}

function getAdPageRoute(url) {
    const params = new URLSearchParams(url.search);
    const gameSlug = (params.get("game") || "").trim().toLowerCase();
    if (gameSlug) return `game:${gameSlug}`;
    if (
        params.get("page") === "compatibility" ||
        params.get("device") ||
        params.get("soc")
    ) {
        return "compatibility";
    }
    return "home";
}

const initialAdPageRoute = getAdPageRoute(window.location);

function navigateToRelativeUrl(relativeUrl, { push = true, restoreHomeScroll = false } = {}) {
    const target = new URL(relativeUrl, window.location.href);
    const nextUrl = target.pathname + target.search + target.hash;
    const currentUrl =
        window.location.pathname + window.location.search + window.location.hash;

    if (nextUrl !== currentUrl) {
        const currentRoute = getAdPageRoute(window.location);
        const targetRoute = getAdPageRoute(target);

        // Perform a full navigation whenever switching between index, game, and
        // compatibility (or between different games) so Google AdSense Auto Ads
        // evaluates the new page URL and renders fresh ads for each view.
        if (currentRoute !== targetRoute) {
            isNavigatingAwayFromHome = currentRoute === "home";
            window.location.assign(target.href);
            return;
        }

        updateHistoryUrl(nextUrl, { push });
    }

    applyRouteFromLocation({ restoreHomeScroll });
}

function hasSameOriginCompatibilityReferrer() {
    try {
        if (!document.referrer) return false;
        const ref = new URL(document.referrer);
        if (ref.origin !== window.location.origin) return false;
        return (
            ref.searchParams.get("page") === "compatibility" ||
            Boolean(ref.searchParams.get("device") || ref.searchParams.get("soc"))
        );
    } catch {
        return false;
    }
}

function handleSubpageBack() {
    const params = new URLSearchParams(window.location.search);
    const returnPath = params.get("return");

    if (returnPath) {
        try {
            const target = new URL(returnPath, window.location.href);
            const baseDirPathname = new URL("./", window.location.href).pathname;
            const isHomeReturn =
                target.pathname === baseDirPathname ||
                target.pathname === `${baseDirPathname}index.html` ||
                target.pathname.endsWith("/index.html");
            if (target.origin === window.location.origin && isHomeReturn) {
                const normalizedReturn =
                    "./" + target.search + target.hash;
                markHomeRestorePending(normalizedReturn);
                navigateToRelativeUrl(normalizedReturn, {
                    push: true,
                    restoreHomeScroll: state.homeInitializedOnce,
                });
                return;
            }
        } catch {
            // Fall through to saved snapshot or clean home navigation
        }
    }

    if (
        state.activePage === "game" &&
        hasSameOriginCompatibilityReferrer() &&
        window.history.length > 1
    ) {
        window.history.back();
        return;
    }

    let fallbackHomeUrl = "./";
    const snapshot = readSavedHomeSnapshot();
    if (snapshot?.homeUrl) {
        try {
            const parsed = new URL(snapshot.homeUrl, window.location.href);
            fallbackHomeUrl = "./" + parsed.search;
        } catch {
            fallbackHomeUrl = "./";
        }
    }

    markHomeRestorePending(fallbackHomeUrl);
    navigateToRelativeUrl(fallbackHomeUrl, {
        push: true,
        restoreHomeScroll: state.homeInitializedOnce,
    });
}

gameBackButton?.addEventListener("click", handleSubpageBack);
compatBackButton?.addEventListener("click", handleSubpageBack);

const navController = initNavigation({
    onGoHome: () => {
        clearPendingHomeRestore();
        if (state.activePage !== "home") {
            navigateToRelativeUrl("./", { push: true });
            return;
        }
        goHome();
        updateHistoryUrl("./");
    },
    onSelectAllGames: () => {
        clearPendingHomeRestore();
        if (state.activePage !== "home") {
            navigateToRelativeUrl("./", { push: true });
            return;
        }
        openCategory("all-games", "added");
        updateHistoryUrl("./");
    },
    onSelectCategory: (category) => {
        clearPendingHomeRestore();
        const nextUrl =
            category === "all-games"
                ? "./"
                : `./?category=${encodeURIComponent(category)}`;
        if (state.activePage !== "home") {
            navigateToRelativeUrl(nextUrl, { push: true });
            return;
        }
        openCategory(
            category,
            category === "multi-game-apps" ? "updated" : "added"
        );
        updateHistoryUrl(nextUrl);
    },
    onSelectPlatform: (platform) => {
        clearPendingHomeRestore();
        const nextUrl = `./?platform=${encodeURIComponent(platform)}`;
        if (state.activePage !== "home") {
            navigateToRelativeUrl(nextUrl, { push: true });
            return;
        }
        openPlatform(platform);
        updateHistoryUrl(nextUrl);
    },
    onOpenCompatibility: () => {
        if (state.activePage === "home") {
            saveHomeSnapshot();
        }
        navigateToRelativeUrl("./?page=compatibility", { push: true });
    },
    onBeforeOpenMenu: () => {
        searchController.closeSearch(false);
        notificationsController.close(false);
    },
    onActionResetSearch: () => searchController.resetSearchBar(),
});

const notificationsController = initNotifications({
    onBeforeOpen: () => {
        searchController.closeSearch(false);
        navController.closeMenu();
    },
});

document.getElementById("search-button")?.addEventListener("click", () => {
    notificationsController.close(false);
});

// Intercept all same-origin SPA links (game cards, search results, spotlight, metadata filters, compatibility links)
document.addEventListener("click", (event) => {
    if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
    ) {
        return;
    }

    const link = event.target?.closest?.("a[href]");
    if (!link) return;
    if (link.target && link.target !== "_self") return;
    if (link.hasAttribute("download")) return;

    let targetUrl;
    try {
        targetUrl = new URL(link.href, window.location.href);
    } catch {
        return;
    }

    if (targetUrl.origin !== window.location.origin) return;

    const baseDirPathname = new URL("./", window.location.href).pathname;
    const isRootAppLink =
        targetUrl.pathname === baseDirPathname ||
        targetUrl.pathname === `${baseDirPathname}index.html` ||
        targetUrl.pathname.endsWith("/index.html");

    if (!isRootAppLink) return;

    event.preventDefault();
    searchController.closeSearch(false);
    notificationsController.close(false);

    if (
        link.classList.contains("favorites-view-banner-back") ||
        link.classList.contains("no-results-action")
    ) {
        clearPendingHomeRestore();
    } else if (
        state.activePage === "home" &&
        getAdPageRoute(targetUrl) !== "home"
    ) {
        const cardEl = link.closest(".home-game[data-game-slug]");
        saveHomeSnapshot({
            clickedSlug: cardEl?.dataset?.gameSlug || "",
            cardViewportTop: cardEl
                ? cardEl.getBoundingClientRect().top
                : null,
        });
    }

    navigateToRelativeUrl("./" + targetUrl.search + targetUrl.hash, {
        push: true,
    });
});

window.addEventListener("popstate", () => {
    if (getAdPageRoute(window.location) !== initialAdPageRoute) {
        if (getAdPageRoute(window.location) === "home") {
            markHomeRestorePending(window.location.href);
        }
        window.location.reload();
        return;
    }

    const params = new URLSearchParams(window.location.search);
    const isReturningHome =
        !params.get("game") &&
        params.get("page") !== "compatibility" &&
        !params.get("device") &&
        !params.get("soc");
    applyRouteFromLocation({
        restoreHomeScroll: isReturningHome && state.homeInitializedOnce,
    });
});

let scrollSnapshotTimer = 0;
window.addEventListener(
    "scroll",
    () => {
        if (
            isNavigatingAwayFromHome ||
            state.activePage !== "home" ||
            !state.homeInitializedOnce
        ) {
            return;
        }
        if (scrollSnapshotTimer) window.clearTimeout(scrollSnapshotTimer);
        scrollSnapshotTimer = window.setTimeout(() => {
            scrollSnapshotTimer = 0;
            if (!isNavigatingAwayFromHome) {
                saveHomeSnapshot();
            }
        }, 250);
    },
    { passive: true }
);

window.addEventListener("pagehide", () => {
    if (state.activePage === "home" && state.homeInitializedOnce) {
        saveHomeSnapshot();
    }
});

async function initHomePage() {
    if (!statusElement || !gameList) return;

    statusElement.textContent = "";
    gameList.hidden = false;
    if (showMoreContainer) showMoreContainer.hidden = true;
    if (!gameList.querySelector(".skeleton-card")) {
        renderListSkeletons(gameList, 10);
    }

    try {
        const applyCatalog = (catalog, { isBackgroundUpdate = false } = {}) => {
            state.catalog = catalog;
            state.games = catalog.games;
            state.platformOrder = catalog.platformOrder;

            notificationsController.setCatalogGames(state.games);
            syncFavoriteNotificationsWithCatalog(state.games);

            renderHeroStats(catalog);
            searchController.setGames(state.games);
            categoryController.populateFilterOptions(
                state.platformOrder,
                state.games
            );
            compatViewController?.syncCatalog(catalog);

            if (!isBackgroundUpdate) {
                applyRouteFromLocation({ isInitialBoot: true });
            } else if (state.activePage === "home" && state.homeInitializedOnce) {
                const previousLimit = categoryController.getVisibleLimit();
                categoryController.displayFilteredGames({
                    minVisibleLimit: previousLimit,
                    skipAnimation: true,
                });
            }

            spotlightController.setGames(state.games);
            syncSpotlightVisibility();

            if (state.activePage === "home") {
                requestAnimationFrame(loadAdSense);
            }

            if (typeof window.requestAnimationFrame === "function") {
                window.requestAnimationFrame(() => {
                    navController.renderPlatforms(
                        state.platformOrder,
                        state.games
                    );
                });
            } else {
                navController.renderPlatforms(state.platformOrder, state.games);
            }
        };

        // The catalog is required to render the page; the cover manifest is
        // optional and must never keep the entire index stuck on skeletons.
        // Cover loaders await the manifest independently when they need it.
        const catalog = await initialCatalogPromise.catch(() => loadCatalog());
        applyCatalog(catalog);

        const CATALOG_RECHECK_MS = 10 * 60 * 1000;
        let lastCatalogCheckAt = Date.now();
        let catalogCheckInFlight = false;

        document.addEventListener("visibilitychange", async () => {
            if (document.visibilityState !== "visible") return;
            if (catalogCheckInFlight) return;
            if (Date.now() - lastCatalogCheckAt < CATALOG_RECHECK_MS) return;

            catalogCheckInFlight = true;
            lastCatalogCheckAt = Date.now();
            try {
                const updatedCatalog = await checkForCatalogUpdates();
                if (updatedCatalog) {
                    applyCatalog(updatedCatalog, { isBackgroundUpdate: true });
                }
            } catch {
                // Ignore background refresh errors
            } finally {
                catalogCheckInFlight = false;
            }
        });
    } catch (error) {
        console.error("NAPL: could not load games.", error);
        document.documentElement.removeAttribute("data-initial-view");
        statusElement.textContent = "";
        if (showMoreContainer) showMoreContainer.hidden = true;
        renderErrorBox(
            gameList,
            "Could not load the games.",
            error instanceof Error
                ? error.message
                : "An unexpected error occurred.",
            initHomePage
        );
    }
}

const COMPAT_BANNER_STORAGE_KEY = "napl_compat_banner_dismissed_v2";
const RATE_BANNER_STORAGE_KEY = "napl_rate_banner_dismissed_v2";

const homeBannersContainer = document.getElementById("home-banners");
const homeFeatureBanner = document.getElementById("home-feature-banner");
const homeFeatureDismiss = document.getElementById("home-feature-dismiss");
const homeRateBanner = document.getElementById("home-rate-banner");
const homeRateDismiss = document.getElementById("home-rate-dismiss");
const homeRateCta = document.getElementById("home-rate-cta");

function syncHomeBannersContainer() {
    if (!homeBannersContainer) return;
    const anyVisible = Array.from(
        homeBannersContainer.querySelectorAll(".home-feature-banner")
    ).some((banner) => !banner.hidden);
    homeBannersContainer.hidden = !anyVisible;
    if (anyVisible) {
        document.documentElement.removeAttribute("data-all-banners");
    } else {
        document.documentElement.setAttribute("data-all-banners", "dismissed");
    }
}

function applyBannerDismissedState(bannerEl, storageKey, rootAttr) {
    if (!bannerEl) return;
    let dismissed = false;
    try {
        dismissed = localStorage.getItem(storageKey) === "1";
    } catch {
        // Ignore storage read errors
    }

    if (dismissed) {
        bannerEl.dataset.dismissed = "true";
        bannerEl.hidden = true;
        if (rootAttr) {
            document.documentElement.setAttribute(rootAttr, "dismissed");
        }
    }
}

function setupDismissibleBanner(bannerEl, dismissBtn, storageKey, rootAttr) {
    if (!bannerEl) return;
    applyBannerDismissedState(bannerEl, storageKey, rootAttr);

    dismissBtn?.addEventListener("click", () => {
        bannerEl.dataset.dismissed = "true";
        bannerEl.hidden = true;
        if (rootAttr) {
            document.documentElement.setAttribute(rootAttr, "dismissed");
        }
        syncHomeBannersContainer();
        try {
            localStorage.setItem(storageKey, "1");
        } catch {
            // Ignore storage write errors
        }
    });
}

function syncAllFeatureBannersFromStorage() {
    applyBannerDismissedState(
        homeFeatureBanner,
        COMPAT_BANNER_STORAGE_KEY,
        "data-compat-banner"
    );
    applyBannerDismissedState(
        homeRateBanner,
        RATE_BANNER_STORAGE_KEY,
        "data-rate-banner"
    );
    syncHomeBannersContainer();
}

function initFeatureBanners() {
    setupDismissibleBanner(
        homeFeatureBanner,
        homeFeatureDismiss,
        COMPAT_BANNER_STORAGE_KEY,
        "data-compat-banner"
    );
    setupDismissibleBanner(
        homeRateBanner,
        homeRateDismiss,
        RATE_BANNER_STORAGE_KEY,
        "data-rate-banner"
    );
    syncHomeBannersContainer();

    window.addEventListener("pageshow", (event) => {
        isNavigatingAwayFromHome = false;
        if (event.persisted) {
            if (getAdPageRoute(window.location) !== "home") {
                window.location.reload();
                return;
            }
            clearHeroViewTransitions();
            syncThemeFromStorage();
            syncAllFeatureBannersFromStorage();
            syncFavoritesFromStorage();
            syncFavoriteNotificationsFromStorage();
            categoryController.syncLayoutFromStorage();
            syncGameCardUpdateBadges();
            notificationsController.refresh();
            return;
        }
        clearHeroViewTransitions();
        syncAllFeatureBannersFromStorage();
    });

    homeRateCta?.addEventListener("click", () => {
        clearPendingHomeRestore();
        if (state.selectedCategory === "multi-game-apps") {
            openCategory("all-games", "added");
            updateHistoryUrl("./");
        }
        categoryControls?.scrollIntoView({ behavior: "smooth", block: "start" });
        categorySearchInput?.focus({ preventScroll: true });
    });
}

function initScrollTopButton() {
    const scrollTopButton = document.getElementById("scroll-top-button");
    if (!scrollTopButton) return;

    const SCROLL_TOP_THRESHOLD = 420;
    let rafId = 0;

    function updateVisibility() {
        rafId = 0;
        const isVisible = window.scrollY >= SCROLL_TOP_THRESHOLD;
        scrollTopButton.classList.toggle("is-visible", isVisible);
        scrollTopButton.setAttribute("aria-hidden", String(!isVisible));
        if (isVisible) {
            scrollTopButton.removeAttribute("tabindex");
        } else {
            scrollTopButton.setAttribute("tabindex", "-1");
        }
    }

    function scheduleUpdate() {
        if (rafId) return;
        rafId = window.requestAnimationFrame(updateVisibility);
    }

    window.addEventListener("scroll", scheduleUpdate, { passive: true });
    window.addEventListener("pageshow", updateVisibility);

    scrollTopButton.addEventListener("click", () => {
        const prefersReducedMotion = window.matchMedia?.(
            "(prefers-reduced-motion: reduce)"
        ).matches;
        window.scrollTo({
            top: 0,
            behavior: prefersReducedMotion ? "auto" : "smooth",
        });
    });

    updateVisibility();
}

initFeatureBanners();
initScrollTopButton();
initHomePage();
