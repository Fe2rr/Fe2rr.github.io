/*
 * NAPL — MULTI-GAME APPS & DUAL SCREEN COMPONENT
 *
 * Unifies game-apps.js and multi-game-apps.js into a single module.
 */

import {
    normalizeText,
    createSlug,
    parseLastUpdate,
    isMultiGameAppsPlatform,
    isRenderableCoverUrl,
    normalizePlatformLabel,
    normalizeDeveloperName,
} from "../lib/helpers.js";
import { getAllTimeVisits } from "../lib/popularity.js";

export function isDualScreen(game) {
    if (!game || !Array.isArray(game.ports)) {
        return false;
    }

    // Keep the same rule as the working V3 implementation:
    // Dual Screen is identified by the PROJECT column.
    return game.ports.some(
        (port) =>
            Boolean(port?.dualScreen) ||
            normalizeText(port?.project).includes("dual screen")
    );
}

export function isMultiGameApp(game) {
    if (!game) return false;

    // Public catalog projections may store the category at game level and omit
    // the redundant per-port platform field. Check every canonical location.
    if (isMultiGameAppsPlatform(game.platform)) return true;
    if (
        Array.isArray(game.platforms) &&
        game.platforms.some(isMultiGameAppsPlatform)
    ) {
        return true;
    }
    if (
        Array.isArray(game.compatibleGames) &&
        game.compatibleGames.length > 0
    ) {
        return true;
    }

    return (
        Array.isArray(game.ports) &&
        game.ports.some((port) =>
            isMultiGameAppsPlatform(port?.platform) ||
            (Array.isArray(port?.platforms) &&
                port.platforms.some(isMultiGameAppsPlatform))
        )
    );
}

const NON_UNIQUE_PROJECT_NAMES = new Set([
    "unofficial port",
    "unofficial ports",
    "android port",
    "android ports",
]);

const EXCLUDED_ALSO_PLAY_PROJECTS = new Set([
    "unofficial port",
    "arm64 mod (opera-fan)",
]);

function normalizeProjectKey(projectName) {
    return normalizeText(projectName).replace(/\s+/g, " ");
}

export function isNonUniqueProjectName(projectName) {
    const normalized = normalizeProjectKey(projectName);
    return NON_UNIQUE_PROJECT_NAMES.has(normalized);
}

function hashShortHex(input) {
    let h = 2166136261;
    const str = String(input || "");
    for (let i = 0; i < str.length; i++) {
        h ^= str.charCodeAt(i);
        h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(16).padStart(8, "0");
}

export function buildCompatGamePortId(appSlug, gameName) {
    const rawApp = createSlug(String(appSlug || "app")) || "app";
    const rawGame = createSlug(String(gameName || "game")) || "game";
    const cleanApp = rawApp.slice(0, 36);
    const cleanGame = rawGame.slice(0, 62);
    const needsHash = rawApp.length > 36 || rawGame.length > 62;
    return needsHash
        ? `app:${cleanApp}:${cleanGame}-${hashShortHex(`${rawApp}:${rawGame}`)}`
        : `app:${cleanApp}:${cleanGame}`;
}

export function findGamesUsingApp(
    appName,
    allRows,
    extraCompatibleGames = [],
    appSlug = ""
) {
    const appNameNormalized = normalizeProjectKey(appName);
    const hasExtras =
        Array.isArray(extraCompatibleGames) && extraCompatibleGames.length > 0;

    if (
        (!appNameNormalized || isNonUniqueProjectName(appNameNormalized)) &&
        !hasExtras
    ) {
        return [];
    }

    const gamesUsingApp = new Map();

    // An explicit compatibleGames list is authoritative. Do not supplement it
    // with catalog games: list-based apps report compatibility per listed game.
    if (hasExtras) {
        for (const entry of extraCompatibleGames) {
            const gameName = String(
                typeof entry === "string" ? entry : entry?.name ?? ""
            ).trim();
            const normalizedGameName = normalizeText(gameName);
            if (!normalizedGameName) continue;
            if (appNameNormalized && normalizedGameName === appNameNormalized) continue;

            const entryPlatform =
                typeof entry === "object" && entry
                    ? String(entry.platform ?? "").trim()
                    : "";
            const entryPlatformKey = entryPlatform
                ? normalizeText(normalizePlatformLabel(entryPlatform))
                : "";
            const entryKey = `${normalizedGameName}::${entryPlatformKey}`;
            if (gamesUsingApp.has(entryKey)) continue;

            const matchingRows = Array.isArray(allRows)
                ? allRows.filter(
                      (row) =>
                          normalizeText(row?.game) === normalizedGameName &&
                          String(row?.portId ?? "").trim()
                  )
                : [];
            const matchingRow = entryPlatformKey
                ? matchingRows.find((row) => {
                      const rowPlatforms = [
                          row?.platform,
                          ...(Array.isArray(row?.platforms) ? row.platforms : []),
                      ];
                      return rowPlatforms.some(
                          (platform) =>
                              normalizeText(normalizePlatformLabel(platform)) ===
                              entryPlatformKey
                      );
                  }) || null
                : (() => {
                      const appProjectMatches = matchingRows.filter(
                          (row) =>
                              normalizeProjectKey(row?.project) === appNameNormalized
                      );
                      if (appProjectMatches.length === 1) return appProjectMatches[0];
                      return matchingRows.length === 1 ? matchingRows[0] : null;
                  })();

            gamesUsingApp.set(entryKey, {
                name: gameName,
                subtitle:
                    typeof entry === "object" && entry
                        ? String(entry.subtitle ?? "").trim()
                        : "",
                version:
                    typeof entry === "object" && entry
                        ? String(entry.version ?? "").trim()
                        : "",
                platform: entryPlatform || String(matchingRow?.platform ?? "").trim(),
                year: String(matchingRow?.year ?? "").trim(),
                slug: String(matchingRow?.slug ?? createSlug(gameName)),
                portId: String(matchingRow?.portId ?? "").trim() ||
                    (appSlug ? buildCompatGamePortId(appSlug, gameName) : ""),
                linked: Boolean(matchingRow),
            });
        }
        return Array.from(gamesUsingApp.values()).sort((a, b) =>
            a.name.localeCompare(b.name, "en", { sensitivity: "base" })
        );
    }

    if (
        appNameNormalized &&
        !isNonUniqueProjectName(appNameNormalized) &&
        Array.isArray(allRows)
    ) {
        for (const row of allRows) {
            if (!row || !row.game || !row.project) {
                continue;
            }

            const gameName = String(row.game).trim();
            const projectName = normalizeProjectKey(row.project);
            const normalizedGameName = normalizeText(gameName);

            if (!normalizedGameName || normalizedGameName === appNameNormalized) continue;
            if (EXCLUDED_ALSO_PLAY_PROJECTS.has(projectName)) continue;
            if (projectName !== appNameNormalized) continue;

            if (!gamesUsingApp.has(normalizedGameName)) {
                gamesUsingApp.set(normalizedGameName, {
                    name: gameName,
                    slug: String(row.slug || createSlug(gameName)),
                    year: String(row.year ?? "").trim(),
                    portId: String(row.portId ?? "").trim(),
                    version: String(row.version ?? "").trim(),
                    platform: String(row.platform ?? "").trim(),
                    linked: true,
                });
            } else if (!gamesUsingApp.get(normalizedGameName).portId && row.portId) {
                const existing = gamesUsingApp.get(normalizedGameName);
                existing.portId = String(row.portId).trim();
                if (!existing.version && row.version) {
                    existing.version = String(row.version).trim();
                }
            }
        }
    }

    return Array.from(gamesUsingApp.values()).sort((a, b) =>
        a.name.localeCompare(b.name, "en", { sensitivity: "base" })
    );
}

function normalizeExternalUrl(rawUrl) {
    const clean = String(rawUrl || "").trim();
    if (!clean) return "";
    try {
        const parsed = new URL(clean);
        if (parsed.protocol === "http:" || parsed.protocol === "https:") {
            return parsed.href;
        }
    } catch {
        // Ignore invalid URLs
    }
    return "";
}

export function getMultiGameApps(games) {
    if (!Array.isArray(games)) {
        return [];
    }

    const projects = new Map();

    for (const game of games) {
        if (!game || !Array.isArray(game.ports)) continue;

        const gameCoverUrl = isRenderableCoverUrl(game.coverUrl)
            ? String(game.coverUrl).trim()
            : "";

        for (const port of game.ports) {
            if (!port) continue;

            const projectName = String(port.project ?? "").trim();

            const isMarkedAsApp = isMultiGameApp(game);

            if (isNonUniqueProjectName(projectName)) {
                continue;
            }

            const appName = isMarkedAsApp
                ? String(game.name ?? "").trim()
                : projectName;

            if (!appName) continue;

            const key = normalizeText(appName);

            if (!projects.has(key)) {
                projects.set(key, {
                    name: appName,
                    slug: "",
                    portId: "",
                    coverUrl: "",
                    description: "",
                    url: "",
                    developers: new Set(),
                    platforms: new Set(),
                    games: new Map(),
                    compatibleGames: new Map(),
                    latestUpdate: null,
                    visits: 0,
                    explicitlyMarked: false,
                });
            }

            const app = projects.get(key);

            const devName = normalizeDeveloperName(port.developer);
            if (devName) {
                app.developers.add(devName);
            }

            const portUrl = normalizeExternalUrl(port.url);
            if (portUrl && (isMarkedAsApp || !app.url)) {
                app.url = portUrl;
            }

            if (isMarkedAsApp) {
                app.explicitlyMarked = true;
                if (game.slug && !app.slug) {
                    app.slug = String(game.slug).trim();
                }
                const pid = String(port.portId || "").trim();
                if (pid && !app.portId) {
                    app.portId = pid;
                }
                if (gameCoverUrl) {
                    app.coverUrl = gameCoverUrl;
                }
                const desc = String(game.description ?? "").trim();
                if (desc && desc !== "-" && !app.description) {
                    app.description = desc;
                }
                const extraPlats = [
                    ...(Array.isArray(port.platforms) ? port.platforms : []),
                    ...(Array.isArray(game.platforms) ? game.platforms : []),
                ];
                for (const rawPlat of extraPlats) {
                    const platformName = normalizePlatformLabel(rawPlat);
                    if (platformName && !isMultiGameAppsPlatform(platformName)) {
                        app.platforms.add(platformName);
                    }
                }
                if (Array.isArray(game.compatibleGames)) {
                    for (const entry of game.compatibleGames) {
                        const cName = String(
                            typeof entry === "string" ? entry : entry?.name ?? ""
                        ).trim();
                        const cKey = normalizeText(cName);
                        if (!cName || !cKey || cKey === key) continue;
                        const compatiblePlatform =
                            typeof entry === "object" && entry
                                ? String(entry.platform ?? "").trim()
                                : "";
                        const compatibleKey = `${cKey}::${normalizeText(compatiblePlatform)}`;
                        if (!app.compatibleGames.has(compatibleKey)) {
                            if (
                                compatiblePlatform &&
                                !isMultiGameAppsPlatform(compatiblePlatform)
                            ) {
                                app.platforms.add(normalizePlatformLabel(compatiblePlatform));
                            }
                            app.compatibleGames.set(compatibleKey, {
                                name: cName,
                                subtitle:
                                    typeof entry === "object" && entry
                                        ? String(entry.subtitle ?? "").trim()
                                        : "",
                                version:
                                    typeof entry === "object" && entry
                                        ? String(entry.version ?? "").trim()
                                        : "",
                                platform: compatiblePlatform,
                                linked: false,
                            });
                        }
                    }
                }
            } else if (projectName && game.name) {
                const platformName = normalizePlatformLabel(
                    port.platform || game.platform || ""
                );
                if (platformName && !isMultiGameAppsPlatform(platformName)) {
                    app.platforms.add(platformName);
                }

                const gameKey = normalizeText(game.name);
                if (!app.games.has(gameKey)) {
                    app.games.set(gameKey, {
                        name: game.name,
                        slug: game.slug || createSlug(game.name),
                        year: game.year || "",
                        platform: platformName || "",
                        coverUrl: gameCoverUrl,
                        linked: true,
                    });
                } else if (gameCoverUrl && !app.games.get(gameKey).coverUrl) {
                    app.games.get(gameKey).coverUrl = gameCoverUrl;
                }
            }

            if (port.lastUpdate) {
                const updateDate = parseLastUpdate(port.lastUpdate);
                if (
                    updateDate &&
                    (!app.latestUpdate || updateDate > app.latestUpdate)
                ) {
                    app.latestUpdate = updateDate;
                }
            }
        }
    }

    const result = [];

    for (const app of projects.values()) {
        if (app.games.size <= 1 && !app.explicitlyMarked) {
            continue;
        }

        const linkedGames = Array.from(app.games.values());
        const hasOwnList = app.compatibleGames.size > 0;
        const displayedGames = hasOwnList
            ? Array.from(app.compatibleGames.values())
            : linkedGames;

        app.linkedGameCount = hasOwnList ? 0 : linkedGames.length;
        app.games = displayedGames.sort((a, b) =>
            a.name.localeCompare(b.name, "en", { sensitivity: "base" })
        );

        app.slug = app.slug || createSlug(app.name);
        app.gameCount = app.games.length;
        app.developers = Array.from(app.developers);
        app.platforms = Array.from(app.platforms);
        app.explicitApp = Boolean(app.explicitlyMarked);

        let totalVisits = 0;
        const coverRankedGames = [];
        for (const compatibleGame of linkedGames) {
            const gameSlug = compatibleGame.slug || createSlug(compatibleGame.name);
            const visits =
                Number(
                    getAllTimeVisits(
                        compatibleGame.popularityKey || gameSlug,
                        compatibleGame.legacyPopularityKey
                    )
                ) || 0;
            totalVisits += visits;
            if (compatibleGame.coverUrl) {
                coverRankedGames.push({
                    url: compatibleGame.coverUrl,
                    name: compatibleGame.name,
                    visits,
                });
            }
        }
        if (app.explicitApp && app.slug) {
            totalVisits += Number(getAllTimeVisits(app.slug)) || 0;
        }
        app.visits = totalVisits;

        coverRankedGames.sort(
            (a, b) =>
                b.visits - a.visits ||
                a.name.localeCompare(b.name, "en", { sensitivity: "base" })
        );
        const previewCovers = [];
        const seenCoverUrls = new Set();
        for (const item of coverRankedGames) {
            if (!seenCoverUrls.has(item.url)) {
                seenCoverUrls.add(item.url);
                previewCovers.push(item.url);
                if (previewCovers.length >= 4) break;
            }
        }
        app.previewCovers = previewCovers;
        app.backdropUrl = app.coverUrl || previewCovers[0] || "";

        delete app.explicitlyMarked;
        delete app.compatibleGames;
        result.push(app);
    }

    return result;
}

export function sortMultiGameApps(list, sortBy, descending, ratingsMap = null) {
    const sorted = Array.isArray(list) ? [...list] : [];
    const dir = descending ? -1 : 1;

    switch (sortBy) {
        case "updated":
            sorted.sort((a, b) => {
                if (!a.latestUpdate && !b.latestUpdate) return 0;
                if (!a.latestUpdate) return 1;
                if (!b.latestUpdate) return -1;
                const res = b.latestUpdate - a.latestUpdate;
                return descending ? -res : res;
            });
            break;

        case "name":
            sorted.sort((a, b) => {
                const res = a.name.localeCompare(b.name, "en", {
                    sensitivity: "base",
                });
                return descending ? -res : res;
            });
            break;

        case "popular":
            sorted.sort((a, b) => {
                const res =
                    (Number(b.visits) || 0) - (Number(a.visits) || 0);
                if (res !== 0) return descending ? -res : res;
                return a.name.localeCompare(b.name, "en", {
                    sensitivity: "base",
                });
            });
            break;

        case "rating":
            sorted.sort((a, b) => {
                const ra = a.portId && ratingsMap ? ratingsMap[a.portId] : null;
                const rb = b.portId && ratingsMap ? ratingsMap[b.portId] : null;
                const aVotes = Number(ra?.votes) || 0;
                const bVotes = Number(rb?.votes) || 0;
                const aAvg = Number(ra?.avg) || 0;
                const bAvg = Number(rb?.avg) || 0;
                const aHas = aVotes > 0 && aAvg > 0;
                const bHas = bVotes > 0 && bAvg > 0;
                if (!aHas && !bHas) {
                    return a.name.localeCompare(b.name, "en", {
                        sensitivity: "base",
                    });
                }
                if (!aHas) return 1;
                if (!bHas) return -1;
                if (Math.abs(bAvg - aAvg) > 1e-6) return (bAvg - aAvg) * dir;
                if (bVotes !== aVotes) return (bVotes - aVotes) * dir;
                return a.name.localeCompare(b.name, "en", {
                    sensitivity: "base",
                });
            });
            break;
    }

    return sorted;
}

export function createGamesUsingAppSection(
    titleText,
    gamesList,
    options = {}
) {
    const {
        icon = null,
        showCount = true,
        searchable = false,
    } = options;

    const section = document.createElement("section");
    section.className = "games-using-app";

    const items = Array.isArray(gamesList) ? gamesList : [];

    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "games-using-app-toggle";
    toggle.setAttribute("aria-expanded", "false");

    const toggleLeft = document.createElement("span");
    toggleLeft.className = "games-using-app-toggle-left";

    if (icon === "gamepad") {
        const iconSpan = document.createElement("span");
        iconSpan.className = "games-using-app-toggle-icon";
        iconSpan.setAttribute("aria-hidden", "true");
        iconSpan.innerHTML =
            '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="6" y1="11" x2="10" y2="11"/><line x1="8" y1="9" x2="8" y2="13"/><line x1="15" y1="12" x2="15.01" y2="12"/><line x1="18" y1="10" x2="18.01" y2="10"/><path d="M17.32 5H6.68a4 4 0 0 0-3.978 3.59c-.006.052-.01.101-.017.152C2.604 9.416 2 14.456 2 16a3 3 0 0 0 3 3c1 0 1.5-.5 2-1l1.414-1.414A2 2 0 0 1 9.828 16h4.344a2 2 0 0 1 1.414.586L17 18c.5.5 1 1 2 1a3 3 0 0 0 3-3c0-1.545-.604-6.584-.685-7.258-.007-.05-.011-.1-.017-.151A4 4 0 0 0 17.32 5z"/></svg>';
        toggleLeft.appendChild(iconSpan);
    }

    const title = document.createElement("span");
    title.className = "games-using-app-toggle-title";
    title.textContent = titleText;
    toggleLeft.appendChild(title);

    const toggleMeta = document.createElement("span");
    toggleMeta.className = "games-using-app-toggle-meta";

    if (showCount) {
        const countBadge = document.createElement("span");
        countBadge.className = "games-using-app-toggle-count";
        countBadge.textContent = String(items.length);
        toggleMeta.appendChild(countBadge);
    }

    const arrow = document.createElement("span");
    arrow.className = "games-using-app-arrow";
    arrow.setAttribute("aria-hidden", "true");
    arrow.innerHTML =
        '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>';

    toggleMeta.appendChild(arrow);
    toggle.append(toggleLeft, toggleMeta);

    const drawer = document.createElement("div");
    drawer.className = "games-using-app-drawer";
    drawer.hidden = true;

    let filterInput = null;
    if (searchable && items.length >= 8) {
        const filterWrap = document.createElement("div");
        filterWrap.className = "games-using-app-filter";

        filterInput = document.createElement("input");
        filterInput.type = "search";
        filterInput.className = "games-using-app-filter-input";
        filterInput.placeholder = `Filter ${items.length} games...`;
        filterInput.setAttribute("aria-label", `Filter ${titleText}`);
        filterInput.autocomplete = "off";

        filterWrap.appendChild(filterInput);
        drawer.appendChild(filterWrap);
    }

    const viewport = document.createElement("div");
    viewport.className = "games-using-app-viewport";

    const list = document.createElement("div");
    list.className = "games-using-app-list";

    const rowRecords = [];
    for (const game of items) {
        const isLinked = game.linked !== false;
        const rowEl = document.createElement(isLinked ? "a" : "div");
        rowEl.className = isLinked
            ? "games-using-app-item"
            : "games-using-app-item is-unlinked";
        if (isLinked) {
            rowEl.href = `./?game=${encodeURIComponent(
                game.slug || createSlug(game.name)
            )}`;
        }

        const nameSpan = document.createElement("span");
        nameSpan.className = "games-using-app-item-name";
        nameSpan.textContent = game.name;
        rowEl.appendChild(nameSpan);

        const itemMeta = document.createElement("span");
        itemMeta.className = "games-using-app-item-meta";

        if (isLinked) {
            if (game.year) {
                const year = document.createElement("span");
                year.className = "games-using-app-item-year";
                year.textContent = String(game.year);
                itemMeta.appendChild(year);
            }

            const itemArrow = document.createElement("span");
            itemArrow.className = "games-using-app-item-arrow";
            itemArrow.setAttribute("aria-hidden", "true");
            itemArrow.textContent = "→";
            itemMeta.appendChild(itemArrow);
        } else {
            const metaText = [
                game.version ? String(game.version).trim() : "",
                game.subtitle ? String(game.subtitle).trim() : "",
                game.platform ? String(game.platform).trim() : "",
            ]
                .filter(Boolean)
                .join(" · ");
            if (metaText) {
                const metaSpan = document.createElement("span");
                metaSpan.className = "games-using-app-item-submeta";
                metaSpan.textContent = metaText;
                itemMeta.appendChild(metaSpan);
            }
        }

        if (itemMeta.childNodes.length > 0) {
            rowEl.appendChild(itemMeta);
        }
        list.appendChild(rowEl);
        rowRecords.push({
            element: rowEl,
            normalizedSearch: normalizeText(
                [game.name, game.version, game.subtitle, game.platform]
                    .filter(Boolean)
                    .join(" ")
            ),
        });
    }

    const emptyFilterMsg = document.createElement("div");
    emptyFilterMsg.className = "games-using-app-empty";
    emptyFilterMsg.textContent = "No matching games in this app.";
    emptyFilterMsg.hidden = true;
    list.appendChild(emptyFilterMsg);

    function updateScrollState() {
        if (drawer.hidden) return;
        const overflow = list.scrollHeight - list.clientHeight;
        const isScrollable = overflow > 4;
        const canScrollUp = isScrollable && list.scrollTop > 4;
        const canScrollDown =
            isScrollable &&
            list.scrollTop + list.clientHeight < list.scrollHeight - 4;

        viewport.classList.toggle("is-scrollable", isScrollable);
        viewport.classList.toggle("has-top-fade", canScrollUp);
        viewport.classList.toggle("has-bottom-fade", canScrollDown);
    }

    if (filterInput) {
        filterInput.addEventListener("input", () => {
            const query = normalizeText(filterInput.value);
            let visibleCount = 0;
            for (const row of rowRecords) {
                const match = !query || row.normalizedSearch.includes(query);
                row.element.hidden = !match;
                if (match) visibleCount++;
            }
            emptyFilterMsg.hidden = visibleCount > 0;
            list.scrollTop = 0;
            requestAnimationFrame(updateScrollState);
        });
    }

    list.addEventListener("scroll", updateScrollState, { passive: true });

    toggle.addEventListener("click", () => {
        const isOpen = toggle.getAttribute("aria-expanded") === "true";
        const nextOpen = !isOpen;
        toggle.setAttribute("aria-expanded", String(nextOpen));
        section.classList.toggle("is-open", nextOpen);
        drawer.hidden = !nextOpen;
        if (nextOpen) {
            requestAnimationFrame(updateScrollState);
        }
    });

    viewport.appendChild(list);
    drawer.appendChild(viewport);
    section.append(toggle, drawer);
    return section;
}
