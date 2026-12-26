/*
 * NAPL — GAME SPOTLIGHT COMPONENT
 *
 * Randomly cycles through trending and popular cover-backed ports
 * on idle while offering manual Previous / Next navigation.
 */

import { getRepresentativePort } from "./game-card.js?v=22";
import { createPlatformIcon } from "./platform-icons.js";
import {
    loadOptimizedCoverImage,
    getOptimizedCoverUrl,
} from "../lib/cover-fallback.js";
import {
    getCachedResolvedCoverUrl,
    getMemoryCachedImageSrc,
    isCacheableImageUrl,
    isCoverUrlFailed,
    getCachedOrFetchImageSrc,
} from "../lib/image-cache.js";
import {
    ensurePopularPeriod,
    ensureAllTimePopular,
    getPopularVisits,
} from "../lib/popularity.js";
import {
    getLatestUpdate,
    getDateAdded,
    clearHeroViewTransitions,
    isRenderableCoverUrl,
    normalizeText,
    normalizePlatformLabel,
    normalizeYearValue,
    extractGameGenres,
    isMultiGameAppsPlatform,
} from "../lib/helpers.js";
import {
    isMultiGameApp,
    getMultiGameApps,
    buildVirtualMultiGameAppGame,
    getMultiGameAppVisits,
} from "./multi-game-apps.js?v=15";

const SPOTLIGHT_INTERVAL_MS = 8000;
const MAX_SPOTLIGHT_POOL = 28;

function hasValidCoverUrl(game) {
    const url = String(game?.coverUrl || "").trim();
    return isRenderableCoverUrl(url) && !isCoverUrlFailed(url);
}

function shuffleInPlace(list) {
    for (let i = list.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [list[i], list[j]] = [list[j], list[i]];
    }
    return list;
}

function getSpotlightMosaicCovers(multiApp) {
    if (!multiApp || !Array.isArray(multiApp.previewCovers)) return [];
    const seen = new Set();
    const out = [];
    for (const raw of multiApp.previewCovers) {
        const url = String(raw || "").trim();
        if (!url || seen.has(url) || !isRenderableCoverUrl(url) || isCoverUrlFailed(url)) {
            continue;
        }
        seen.add(url);
        out.push(url);
        if (out.length >= 4) break;
    }
    return out;
}

function buildEligibleEntries(games) {
    const multiApps = getMultiGameApps(games);
    const multiAppsBySlug = new Map();
    for (const app of multiApps) {
        if (app?.slug) multiAppsBySlug.set(app.slug, app);
    }

    const entries = [];
    const includedSlugs = new Set();

    for (const game of games) {
        if (!Array.isArray(game.ports) || game.ports.length === 0) continue;
        const multiApp = isMultiGameApp(game) ? (multiAppsBySlug.get(game.slug) || null) : null;
        const hasMosaic = getSpotlightMosaicCovers(multiApp).length >= 2;
        if (!hasValidCoverUrl(game) && !hasMosaic) continue;
        const port = getRepresentativePort(game);
        if (!port) continue;
        if (game.slug) includedSlugs.add(game.slug);
        entries.push({ game, port, multiApp });
    }

    for (const app of multiApps) {
        if (!app || app.explicitApp || !app.slug || includedSlugs.has(app.slug)) continue;
        const virtualGame = buildVirtualMultiGameAppGame(app);
        if (!virtualGame || !virtualGame.ports?.length) continue;
        const hasMosaic = getSpotlightMosaicCovers(app).length >= 2;
        if (!hasValidCoverUrl(virtualGame) && !hasMosaic) continue;
        const port = getRepresentativePort(virtualGame);
        if (!port) continue;
        includedSlugs.add(app.slug);
        entries.push({ game: virtualGame, port, multiApp: app });
    }

    return entries;
}

function withCategory(items, category) {
    return items.map((item) => ({ ...item, category }));
}

function interleaveCategories(groups) {
    const maxLength = Math.max(0, ...groups.map((group) => group.length));
    const interleaved = [];
    for (let i = 0; i < maxLength; i++) {
        for (const group of groups) {
            if (i < group.length) {
                interleaved.push(group[i]);
            }
        }
    }
    return interleaved;
}

function buildSpotlightQueue(games) {
    const eligible = buildEligibleEntries(games);
    const visits = (item, period) =>
        item.multiApp
            ? getMultiGameAppVisits(item.multiApp, period)
            : getPopularVisits(
                  item.game.popularityKey || item.game.name,
                  period,
                  item.game.legacyPopularityKey
              );
    const score = (item) => visits(item, "week") * 4 + visits(item, "alltime");

    // Trending: los cinco mejores según visitas semanales (x4) + históricas.
    const trending = [...eligible]
        .map((item) => ({ ...item, score: score(item) }))
        .filter((item) => item.score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, 5);

    const now = Date.now();
    const risingWindowMs = 5 * 24 * 60 * 60 * 1000;

    // Rising: ranking de los juegos agregados en los últimos 5 días, ponderando semana y mes.
    const recentAdded = [...eligible]
        .map((item) => ({ ...item, addedAt: getDateAdded(item.game) }))
        .filter(
            (item) =>
                item.addedAt &&
                item.addedAt.getTime() <= now + 24 * 60 * 60 * 1000 &&
                now - item.addedAt.getTime() <= risingWindowMs
        );
    const rising = recentAdded
        .map((item) => ({
            ...item,
            score: visits(item, "week") * 4 + visits(item, "month"),
        }))
        .filter((item) => item.score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, 5);

    // Top 100 histórico (Popular usa los primeros 50; Recently Updated evalúa los 100).
    const top100 = [...eligible]
        .map((item) => ({ ...item, score: visits(item, "alltime") }))
        .filter((item) => item.score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, 100);
    const popular = shuffleInPlace(top100.slice(0, 50)).slice(0, 5);

    // Recently Updated: solo juegos del Top 100 histórico; ventana 24 h y fallback hasta 48 h.
    const updatedCandidates = top100
        .map((item) => ({ ...item, updatedAt: getLatestUpdate(item.game) }))
        .filter((item) => item.updatedAt && item.updatedAt.getTime() <= now)
        .sort((a, b) => b.updatedAt - a.updatedAt);
    const within24h = updatedCandidates.filter((item) => now - item.updatedAt.getTime() <= 24 * 60 * 60 * 1000);
    const recentlyUpdated = (within24h.length >= 5
        ? within24h
        : updatedCandidates.filter((item) => now - item.updatedAt.getTime() <= 48 * 60 * 60 * 1000)
    ).slice(0, 5);

    const interleaved = interleaveCategories([
        withCategory(trending, "Trending"),
        withCategory(rising, "Rising"),
        withCategory(popular, "Popular"),
        withCategory(recentlyUpdated, "Recently Updated"),
    ]);

    const seenSlugs = new Set();
    const uniquePool = [];
    for (const item of interleaved) {
        const slug = item?.game?.slug;
        if (!slug || seenSlugs.has(slug)) continue;
        seenSlugs.add(slug);
        uniquePool.push(item);
    }

    return shuffleInPlace(uniquePool);
}

function buildFallbackPool(games) {
    const candidates = buildEligibleEntries(games).map((item) => {
        const hasDescription = Boolean(String(item.game.description || "").trim());
        const portCount = item.game.ports.length;
        const latestDate = getLatestUpdate(item.game) || getDateAdded(item.game);
        const recencyScore = latestDate ? latestDate.getTime() / 1e12 : 0;
        return {
            ...item,
            score: (hasDescription ? 10 : 0) + Math.min(portCount, 5) * 2 + recencyScore,
        };
    });
    candidates.sort((a, b) => b.score - a.score);
    return shuffleInPlace(
        withCategory(candidates.slice(0, MAX_SPOTLIGHT_POOL), "Featured")
    );
}

function preloadCoverUrl(rawUrl, width = 560) {
    const clean = String(rawUrl || "").trim();
    if (!clean || isCoverUrlFailed(clean)) return;

    const effectiveUrl =
        getOptimizedCoverUrl(clean, width) ||
        getCachedResolvedCoverUrl(clean) ||
        clean;
    if (getMemoryCachedImageSrc(effectiveUrl)) return;

    if (isCacheableImageUrl(effectiveUrl)) {
        getCachedOrFetchImageSrc(effectiveUrl);
        return;
    }

    const preloader = new Image();
    preloader.referrerPolicy = "no-referrer";
    preloader.decoding = "async";
    preloader.src = effectiveUrl;
}

function preloadSpotlightEntry(entry) {
    if (!entry) return;
    const mosaicCovers = entry.multiApp ? getSpotlightMosaicCovers(entry.multiApp) : [];
    if (mosaicCovers.length >= 2) {
        for (const url of mosaicCovers) preloadCoverUrl(url, 320);
        return;
    }
    preloadCoverUrl(entry.game?.coverUrl, 560);
}

export function createSpotlightController() {
    const section = document.getElementById("game-spotlight");
    const skeleton = document.getElementById("spotlight-skeleton");
    const card = document.getElementById("spotlight-card");
    const backdropImg = document.getElementById("spotlight-backdrop");
    const coverFrame = document.getElementById("spotlight-cover-frame");
    const coverImg = document.getElementById("spotlight-cover");
    const kickerEl = card?.querySelector(".spotlight-kicker") || null;
    const platformsEl = document.getElementById("spotlight-platforms");
    const metaEl = document.getElementById("spotlight-meta");
    const titleLink = document.getElementById("spotlight-title-link");
    const portLineEl = document.getElementById("spotlight-port-line");
    const prevButton = document.getElementById("spotlight-prev");
    const nextButton = document.getElementById("spotlight-next");
    const progressTrack = document.getElementById("spotlight-progress");
    const progressBar = document.getElementById("spotlight-progress-bar");

    let catalogGames = [];
    let queue = [];
    let currentIndex = 0;
    let isVisible =
        document.documentElement.getAttribute("data-spotlight") !== "hidden";
    let isHovering = false;
    let hasFocusWithin = false;
    let isInViewport = true;
    let timerId = 0;
    let remainingMs = SPOTLIGHT_INTERVAL_MS;
    let cycleStartedAt = 0;
    let progressAnimation = null;
    let renderToken = 0;
    let hasResolvedPool = false;
    let swapResetTimer = 0;

    const reducedMotionQuery = window.matchMedia?.(
        "(prefers-reduced-motion: reduce)"
    );

    function syncProgressVisibility() {
        if (!progressTrack) return;
        const shouldHide = Boolean(
            !section ||
                !card ||
                card.hidden ||
                !isVisible ||
                queue.length <= 1 ||
                reducedMotionQuery?.matches
        );
        progressTrack.hidden = shouldHide;
        if (shouldHide) {
            progressTrack.classList.remove("is-paused");
        }
    }

    function stopProgressAnimation() {
        if (progressAnimation) {
            progressAnimation.cancel();
            progressAnimation = null;
        }
        if (progressBar) {
            progressBar.style.transform = "scaleX(0)";
        }
        progressTrack?.classList.remove("is-paused");
    }

    function startProgressAnimation(startFraction, durationMs) {
        if (!progressBar) return;
        if (progressAnimation) {
            progressAnimation.cancel();
            progressAnimation = null;
        }
        progressTrack?.classList.remove("is-paused");

        if (typeof progressBar.animate === "function") {
            progressAnimation = progressBar.animate(
                [
                    { transform: `scaleX(${startFraction})` },
                    { transform: "scaleX(1)" },
                ],
                {
                    duration: durationMs,
                    easing: "linear",
                    fill: "forwards",
                }
            );
        } else {
            progressBar.style.transform = `scaleX(${startFraction})`;
        }
    }

    function clearIdleTimer({ resetProgress = false } = {}) {
        if (timerId) {
            window.clearTimeout(timerId);
            timerId = 0;
        }
        cycleStartedAt = 0;
        if (resetProgress) {
            remainingMs = SPOTLIGHT_INTERVAL_MS;
            stopProgressAnimation();
        }
    }

    function pauseIdleCycle() {
        if (timerId && cycleStartedAt > 0) {
            const elapsed = performance.now() - cycleStartedAt;
            remainingMs = Math.max(250, remainingMs - elapsed);
        }
        clearIdleTimer();
        if (progressAnimation) {
            progressAnimation.pause();
        }
        if (progressTrack && !progressTrack.hidden) {
            progressTrack.classList.add("is-paused");
        }
    }

    function canAutoCycle() {
        return Boolean(
            section &&
                card &&
                !card.hidden &&
                isVisible &&
                !isHovering &&
                !hasFocusWithin &&
                isInViewport &&
                !document.hidden &&
                queue.length > 1 &&
                !reducedMotionQuery?.matches
        );
    }

    function scheduleIdleCycle() {
        clearIdleTimer();
        syncProgressVisibility();
        if (!canAutoCycle()) {
            if (reducedMotionQuery?.matches || queue.length <= 1 || !isVisible) {
                stopProgressAnimation();
                remainingMs = SPOTLIGHT_INTERVAL_MS;
            }
            return;
        }

        const waitMs = Math.max(
            250,
            Math.min(SPOTLIGHT_INTERVAL_MS, remainingMs)
        );
        const startFraction = Math.max(
            0,
            Math.min(1, 1 - waitMs / SPOTLIGHT_INTERVAL_MS)
        );

        cycleStartedAt = performance.now();
        startProgressAnimation(startFraction, waitMs);

        timerId = window.setTimeout(() => {
            timerId = 0;
            cycleStartedAt = 0;
            remainingMs = SPOTLIGHT_INTERVAL_MS;
            if (!canAutoCycle()) return;
            stepSlide(1);
        }, waitMs);
    }

    function syncNavButtons() {
        const disabled = queue.length <= 1;
        if (prevButton) prevButton.disabled = disabled;
        if (nextButton) nextButton.disabled = disabled;
        syncProgressVisibility();
    }

    function triggerSwapMotion(direction) {
        if (!card || reducedMotionQuery?.matches) return;

        if (swapResetTimer) {
            window.clearTimeout(swapResetTimer);
            swapResetTimer = 0;
        }

        card.classList.remove("is-swapping-next", "is-swapping-prev");
        // Force style flush so repeated rapid clicks replay cleanly
        void card.offsetWidth;
        card.classList.add(
            direction < 0 ? "is-swapping-prev" : "is-swapping-next"
        );
        swapResetTimer = window.setTimeout(() => {
            card.classList.remove("is-swapping-next", "is-swapping-prev");
            swapResetTimer = 0;
        }, 220);
    }

    function applyDetailTransition() {
        clearHeroViewTransitions();
        if (coverFrame) coverFrame.style.viewTransitionName = "napl-hero-cover";
        const titleHeading = card?.querySelector(".spotlight-title");
        if (titleHeading) {
            titleHeading.style.viewTransitionName = "napl-hero-title";
        }
    }

    function syncBackdropCover(src) {
        if (!backdropImg) return;
        if (src) {
            backdropImg.src = src;
            backdropImg.classList.add("is-loaded");
        } else {
            backdropImg.classList.remove("is-loaded");
            backdropImg.removeAttribute("src");
        }
    }

    function preloadAdjacentEntries() {
        if (queue.length <= 1) return;
        const prevIndex = (currentIndex - 1 + queue.length) % queue.length;
        const nextIndex = (currentIndex + 1) % queue.length;
        preloadSpotlightEntry(queue[nextIndex]);
        if (prevIndex !== nextIndex) {
            preloadSpotlightEntry(queue[prevIndex]);
        }
    }

    function handleBrokenCurrentEntry(failedSlug, direction) {
        const idx = queue.findIndex((entry) => entry.game.slug === failedSlug);
        if (idx !== -1) {
            queue.splice(idx, 1);
            if (currentIndex >= queue.length) {
                currentIndex = 0;
            }
        }

        if (queue.length === 0) {
            hasResolvedPool = true;
            if (section) section.hidden = true;
            clearIdleTimer({ resetProgress: true });
            syncProgressVisibility();
            return;
        }

        syncNavButtons();
        renderCurrentEntry(direction >= 0 ? 1 : -1, false);
    }

    function renderCurrentEntry(direction = 1, animate = true) {
        if (!section || !card || queue.length === 0) {
            if (skeleton) skeleton.hidden = true;
            if (card) card.hidden = true;
            if (section && hasResolvedPool) {
                section.hidden = true;
            }
            syncNavButtons();
            clearIdleTimer({ resetProgress: true });
            return;
        }

        const entry = queue[currentIndex];
        if (!entry) return;

        const { game, port } = entry;
        const gameUrl = new URL("./", window.location.href);
        gameUrl.searchParams.set("game", game.slug);

        if (coverFrame) {
            coverFrame.classList.remove("cover-unavailable", "is-loaded");
        }
        if (titleLink) {
            titleLink.href = gameUrl.href;
            titleLink.textContent = game.name;
        }
        if (kickerEl) {
            kickerEl.textContent = entry.category || "Trending";
        }

        if (platformsEl) {
            platformsEl.replaceChildren();
            const seen = new Set();
            const platforms = [];
            const candidates = [
                game?.platform,
                ...(Array.isArray(game?.platforms) ? game.platforms : []),
                port?.platform,
                ...(Array.isArray(game?.ports)
                    ? game.ports.map((item) => item?.platform)
                    : []),
            ];
            for (const raw of candidates) {
                const label = normalizePlatformLabel(raw);
                if (!label) continue;
                const key = normalizeText(label);
                if (!key || seen.has(key)) continue;
                seen.add(key);
                platforms.push(label);
            }

            for (const platformLabel of platforms) {
                const isMultiAppsTag = isMultiGameAppsPlatform(platformLabel);
                const platformLink = document.createElement("a");
                platformLink.className = "spotlight-platform-link";
                platformLink.href = isMultiAppsTag
                    ? "./?category=multi-game-apps"
                    : `./?platform=${encodeURIComponent(platformLabel)}`;

                const emblem = document.createElement("span");
                emblem.className = "spotlight-platform-emblem";
                emblem.setAttribute("aria-hidden", "true");
                emblem.appendChild(createPlatformIcon(platformLabel));

                const platformName = document.createElement("span");
                platformName.className = "spotlight-platform-name";
                platformName.textContent = platformLabel;

                platformLink.append(emblem, platformName);
                platformLink.title = isMultiAppsTag
                    ? "View all Multi-Game Apps"
                    : `View all ${platformLabel} games`;
                platformLink.setAttribute(
                    "aria-label",
                    isMultiAppsTag
                        ? "Open Multi-Game Apps"
                        : `Filter games by platform ${platformLabel}`
                );
                platformsEl.appendChild(platformLink);
            }
            platformsEl.hidden = platforms.length === 0;
        }

        if (metaEl) {
            metaEl.replaceChildren();
            const metaNodes = [];
            const rawYear = game.year || port?.year;
            if (rawYear) {
                const cleanYear = normalizeYearValue(rawYear);
                if (cleanYear) {
                    const yearLink = document.createElement("a");
                    yearLink.className = "spotlight-meta-link";
                    yearLink.href = `./?year=${encodeURIComponent(cleanYear)}`;
                    yearLink.textContent = cleanYear;
                    yearLink.title = `View all games from ${cleanYear}`;
                    yearLink.setAttribute(
                        "aria-label",
                        `Filter games released in ${cleanYear}`
                    );
                    metaNodes.push(yearLink);
                } else {
                    const yearSpan = document.createElement("span");
                    yearSpan.textContent = String(rawYear).trim();
                    metaNodes.push(yearSpan);
                }
            }

            if (game.genre) {
                const genres = extractGameGenres(game.genre);
                const genreWrap = document.createElement("span");
                genreWrap.className = "spotlight-meta-genre";

                if (genres.length > 0) {
                    genres.forEach((genreLabel, idx) => {
                        if (idx > 0) {
                            genreWrap.appendChild(document.createTextNode(", "));
                        }
                        const genreLink = document.createElement("a");
                        genreLink.className = "spotlight-meta-link";
                        genreLink.href = `./?genre=${encodeURIComponent(
                            genreLabel
                        )}`;
                        genreLink.textContent = genreLabel;
                        genreLink.title = `View all ${genreLabel} games`;
                        genreLink.setAttribute(
                            "aria-label",
                            `Filter games by genre ${genreLabel}`
                        );
                        genreWrap.appendChild(genreLink);
                    });
                } else {
                    genreWrap.textContent = String(game.genre).trim();
                }

                metaNodes.push(genreWrap);
            }

            metaNodes.forEach((node, idx) => {
                if (idx > 0) {
                    const sep = document.createElement("span");
                    sep.className = "spotlight-meta-sep";
                    sep.setAttribute("aria-hidden", "true");
                    sep.textContent = "·";
                    metaEl.appendChild(sep);
                }
                metaEl.appendChild(node);
            });

            metaEl.hidden = metaNodes.length === 0;
        }

        if (portLineEl) {
            if (entry.multiApp) {
                const appGameCount = Number(entry.multiApp.gameCount) || 0;
                portLineEl.textContent =
                    appGameCount > 0
                        ? `${appGameCount} ${appGameCount === 1 ? "compatible game" : "compatible games"}`
                        : "Multi-game app";
            } else {
                const portCount = Array.isArray(game.ports) ? game.ports.length : 0;
                portLineEl.textContent = `${portCount} ${
                    portCount === 1 ? "port available" : "ports available"
                }`;
            }
        }

        const mosaicCovers = entry.multiApp
            ? getSpotlightMosaicCovers(entry.multiApp)
            : [];

        // Remove any previous collage element before rendering the next slide
        coverFrame?.querySelector(".spotlight-mosaic")?.remove();
        coverFrame?.classList.remove("is-mosaic");

        if (mosaicCovers.length >= 2 && coverFrame) {
            const token = ++renderToken;
            if (coverImg) {
                coverImg.hidden = true;
                coverImg.removeAttribute("src");
            }
            coverFrame.classList.remove("is-loaded", "cover-unavailable");
            coverFrame.classList.add("is-mosaic");
            syncBackdropCover("");

            const mosaic = document.createElement("div");
            mosaic.className = `spotlight-mosaic is-mosaic-${mosaicCovers.length}`;
            let loadedCount = 0;
            let failedCount = 0;
            let backdropSet = false;

            mosaicCovers.forEach((coverUrl, idx) => {
                const tile = document.createElement("div");
                tile.className = "spotlight-mosaic-tile";
                const tileImg = document.createElement("img");
                tileImg.className = "spotlight-mosaic-img";
                tileImg.alt = idx === 0 ? `${game.name} featured cover` : "";
                tileImg.decoding = "async";
                tileImg.referrerPolicy = "no-referrer";

                const onTileLoaded = () => {
                    if (token !== renderToken) return;
                    if (tile.classList.contains("is-loaded")) return;
                    loadedCount++;
                    tile.classList.add("is-loaded");
                    coverFrame.classList.add("is-loaded");
                    if (!backdropSet) {
                        backdropSet = true;
                        syncBackdropCover(tileImg.currentSrc || tileImg.src);
                    }
                };
                tileImg.addEventListener("load", onTileLoaded, { once: true });
                tile.appendChild(tileImg);
                mosaic.appendChild(tile);

                loadOptimizedCoverImage(
                    tileImg,
                    coverUrl,
                    () => {
                        if (token !== renderToken) return;
                        failedCount++;
                        tileImg.remove();
                        tile.classList.add("is-missing");
                        if (failedCount >= mosaicCovers.length && loadedCount === 0) {
                            mosaic.remove();
                            coverFrame.classList.remove("is-mosaic", "is-loaded");
                            if (String(game.coverUrl || "").trim() && coverImg) {
                                coverImg.hidden = false;
                                loadOptimizedCoverImage(
                                    coverImg,
                                    String(game.coverUrl).trim(),
                                    () => {
                                        if (token !== renderToken) return;
                                        coverImg.hidden = true;
                                        coverFrame.classList.add("cover-unavailable");
                                        if (queue.length > 1) {
                                            handleBrokenCurrentEntry(game.slug, direction);
                                        }
                                    },
                                    560
                                );
                            } else {
                                coverFrame.classList.add("cover-unavailable");
                                if (queue.length > 1) {
                                    handleBrokenCurrentEntry(game.slug, direction);
                                }
                            }
                        }
                    },
                    320
                );

                if (tileImg.complete && tileImg.naturalWidth > 0) {
                    onTileLoaded();
                }
            });

            coverFrame.appendChild(mosaic);
        } else if (coverImg) {
            const token = ++renderToken;
            coverImg.alt = `${game.name} cover`;
            coverImg.hidden = false;
            coverImg.removeAttribute("src");
            coverFrame?.classList.remove("is-loaded", "cover-unavailable");
            syncBackdropCover("");

            const onLoaded = () => {
                if (token !== renderToken) return;
                coverFrame?.classList.add("is-loaded");
                syncBackdropCover(coverImg.currentSrc || coverImg.src);
            };
            coverImg.addEventListener("load", onLoaded, { once: true });

            loadOptimizedCoverImage(
                coverImg,
                String(game.coverUrl || "").trim(),
                () => {
                    if (token !== renderToken) return;
                    coverImg.hidden = true;
                    coverFrame?.classList.remove("is-loaded");
                    coverFrame?.classList.add("cover-unavailable");
                    syncBackdropCover("");
                    if (queue.length > 1) {
                        handleBrokenCurrentEntry(game.slug, direction);
                    }
                },
                560
            );

            if (coverImg.complete && coverImg.naturalWidth > 0) {
                onLoaded();
            }
        }

        if (skeleton) skeleton.hidden = true;
        card.hidden = false;
        section.hidden = !isVisible;
        remainingMs = SPOTLIGHT_INTERVAL_MS;
        stopProgressAnimation();
        syncNavButtons();

        if (animate) {
            triggerSwapMotion(direction);
        }

        preloadAdjacentEntries();
        scheduleIdleCycle();
    }

    function stepSlide(delta) {
        if (queue.length <= 1) return;
        currentIndex = (currentIndex + delta + queue.length) % queue.length;
        renderCurrentEntry(delta, true);
    }


    async function setGames(games) {
        catalogGames = Array.isArray(games) ? games : [];
        if (catalogGames.length === 0) {
            hasResolvedPool = true;
            queue = [];
            renderCurrentEntry(1, false);
            return;
        }

        // Load all periods required by the four Spotlight categories.
        await Promise.allSettled([
            ensurePopularPeriod("week"),
            ensurePopularPeriod("month"),
            ensureAllTimePopular(),
        ]);

        const categoryQueue = buildSpotlightQueue(catalogGames);
        queue = categoryQueue.length > 0 ? categoryQueue : buildFallbackPool(catalogGames);
        currentIndex = 0;
        hasResolvedPool = true;
        renderCurrentEntry(1, false);
    }

    function syncVisibility(shouldShow) {
        isVisible = Boolean(shouldShow);
        if (!section) return;

        if (isVisible) {
            document.documentElement.removeAttribute("data-spotlight");
            section.hidden = hasResolvedPool && queue.length === 0;
            syncProgressVisibility();
            scheduleIdleCycle();
        } else {
            document.documentElement.setAttribute("data-spotlight", "hidden");
            section.hidden = true;
            pauseIdleCycle();
            syncProgressVisibility();
        }
    }

    prevButton?.addEventListener("click", (event) => {
        event.stopPropagation();
        stepSlide(-1);
    });

    nextButton?.addEventListener("click", (event) => {
        event.stopPropagation();
        stepSlide(1);
    });

    section?.addEventListener("keydown", (event) => {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        if (event.metaKey || event.ctrlKey || event.altKey) return;
        event.preventDefault();
        stepSlide(event.key === "ArrowLeft" ? -1 : 1);
    });

    titleLink?.addEventListener("click", (event) => {
        if (
            event.button !== 0 ||
            event.metaKey ||
            event.ctrlKey ||
            event.shiftKey ||
            event.altKey
        ) {
            return;
        }
        applyDetailTransition();
    });

    card?.addEventListener("click", (event) => {
        if (event.target?.closest?.("button, .spotlight-nav, a")) return;
        if (event.button !== 0) return;
        if (window.getSelection?.()?.toString()) return;
        if (!titleLink?.getAttribute("href")) return;

        titleLink.dispatchEvent(
            new MouseEvent("click", {
                bubbles: true,
                cancelable: true,
                view: window,
                ctrlKey: event.ctrlKey,
                metaKey: event.metaKey,
                shiftKey: event.shiftKey,
                altKey: event.altKey,
            })
        );
    });

    section?.addEventListener("pointerenter", () => {
        isHovering = true;
        pauseIdleCycle();
    });

    section?.addEventListener("pointerleave", () => {
        isHovering = false;
        scheduleIdleCycle();
    });

    section?.addEventListener("focusin", () => {
        hasFocusWithin = true;
        pauseIdleCycle();
    });

    section?.addEventListener("focusout", (event) => {
        const nextFocus = event.relatedTarget;
        hasFocusWithin = Boolean(nextFocus && section.contains(nextFocus));
        if (!hasFocusWithin) {
            scheduleIdleCycle();
        }
    });

    document.addEventListener("visibilitychange", () => {
        if (document.hidden) {
            pauseIdleCycle();
        } else {
            scheduleIdleCycle();
        }
    });

    if (
        section &&
        typeof window !== "undefined" &&
        typeof window.IntersectionObserver === "function"
    ) {
        const observer = new IntersectionObserver(
            (entries) => {
                const entry = entries[0];
                isInViewport = Boolean(entry?.isIntersecting);
                if (isInViewport) {
                    scheduleIdleCycle();
                } else {
                    pauseIdleCycle();
                }
            },
            { threshold: 0.15 }
        );
        observer.observe(section);
    }

    reducedMotionQuery?.addEventListener?.("change", () => {
        syncProgressVisibility();
        if (reducedMotionQuery.matches) {
            clearIdleTimer({ resetProgress: true });
        } else {
            scheduleIdleCycle();
        }
    });

    return {
        setGames,
        syncVisibility,
    };
}
