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
import { getAllTimeVisits, getPopularVisits } from "../lib/popularity.js";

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
    if (game.isAutoMultiGameApp === true) return true;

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
    "arm64 mod (opera-fan)",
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

export function buildAppRatingPortId(appSlug) {
    const rawApp = createSlug(String(appSlug || "app")) || "app";
    const cleanApp = rawApp.slice(0, 80);
    const needsHash = rawApp.length > 80;
    return needsHash
        ? `app:${cleanApp}-${hashShortHex(rawApp)}`
        : `app:${cleanApp}`;
}

export function aggregateRatingsForPortIds(ratingsMap, portIds) {
    if (!ratingsMap || typeof ratingsMap !== "object" || !Array.isArray(portIds)) {
        return { avg: 0, votes: 0, score: 0 };
    }
    const seen = new Set();
    let totalVotes = 0;
    let weightedAvgSum = 0;
    let weightedScoreSum = 0;

    for (const rawId of portIds) {
        const portId = String(rawId || "").trim();
        if (!portId || seen.has(portId)) continue;
        seen.add(portId);
        const entry = ratingsMap[portId];
        if (!entry || typeof entry !== "object") continue;
        const votes = Number(entry.votes) || 0;
        const avg = Number(entry.avg) || 0;
        const score = Number(entry.score) || 0;
        if (votes <= 0 || avg <= 0) continue;
        totalVotes += votes;
        weightedAvgSum += avg * votes;
        weightedScoreSum += (score > 0 ? score : avg) * votes;
    }

    if (totalVotes <= 0) {
        return { avg: 0, votes: 0, score: 0 };
    }

    return {
        avg: Math.round((weightedAvgSum / totalVotes) * 100) / 100,
        votes: totalVotes,
        score: Math.round((weightedScoreSum / totalVotes) * 100) / 100,
    };
}

export function getLinkedPortIdsForApp(appName, allRows, extraProjectNames = []) {
    const projectKeys = new Set();
    for (const candidate of [appName, ...(Array.isArray(extraProjectNames) ? extraProjectNames : [])]) {
        const key = normalizeProjectKey(candidate);
        if (key && !isNonUniqueProjectName(key) && !EXCLUDED_ALSO_PLAY_PROJECTS.has(key)) {
            projectKeys.add(key);
        }
    }
    if (!projectKeys.size || !Array.isArray(allRows)) {
        return [];
    }
    const ids = new Set();
    for (const row of allRows) {
        if (!row) continue;
        const portId = String(row.portId || "").trim();
        if (!portId) continue;
        const rowProjectKey = normalizeProjectKey(row.project);
        if (rowProjectKey && projectKeys.has(rowProjectKey)) {
            ids.add(portId);
        }
    }
    return Array.from(ids);
}

export function findGamesUsingApp(
    appName,
    allRows,
    extraCompatibleGames = [],
    appSlug = "",
    extraProjectNames = []
) {
    const appNameNormalized = normalizeProjectKey(appName);
    const projectKeys = new Set();
    for (const candidate of [appName, ...(Array.isArray(extraProjectNames) ? extraProjectNames : [])]) {
        const key = normalizeProjectKey(candidate);
        if (key && !isNonUniqueProjectName(key) && !EXCLUDED_ALSO_PLAY_PROJECTS.has(key)) {
            projectKeys.add(key);
        }
    }
    const hasExtras =
        Array.isArray(extraCompatibleGames) && extraCompatibleGames.length > 0;

    if (projectKeys.size === 0 && !hasExtras) {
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

            const linkedGameSlug =
                typeof entry === "object" && entry
                    ? String(entry.gameSlug ?? "").trim()
                    : "";
            const matchingRows = Array.isArray(allRows)
                ? allRows.filter(
                      (row) =>
                          (linkedGameSlug
                              ? String(row?.slug ?? "").trim() === linkedGameSlug
                              : normalizeText(row?.game) === normalizedGameName) &&
                          String(row?.portId ?? "").trim()
                  )
                : [];
            const appProjectMatches = matchingRows.filter((row) =>
                projectKeys.has(normalizeProjectKey(row?.project))
            );
            const platformMatches = entryPlatformKey
                ? matchingRows.filter((row) => {
                      const rowPlatforms = [
                          row?.platform,
                          ...(Array.isArray(row?.platforms) ? row.platforms : []),
                      ];
                      return rowPlatforms.some(
                          (platform) =>
                              normalizeText(normalizePlatformLabel(platform)) ===
                              entryPlatformKey
                      );
                  })
                : [];
            const platformAndProjectMatches =
                entryPlatformKey && appProjectMatches.length > 0
                    ? platformMatches.filter((row) =>
                          projectKeys.has(normalizeProjectKey(row?.project))
                      )
                    : [];
            const gameRow = matchingRows[0] || null;
            const matchingRow = linkedGameSlug
                ? platformAndProjectMatches[0] || appProjectMatches[0] || null
                : platformAndProjectMatches[0] ||
                  platformMatches[0] ||
                  appProjectMatches[0] ||
                  (!entryPlatformKey && matchingRows.length === 1
                      ? matchingRows[0]
                      : null);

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
                platform: entryPlatform || String(matchingRow?.platform ?? gameRow?.platform ?? "").trim(),
                year: String(gameRow?.year ?? "").trim(),
                slug: linkedGameSlug || String(matchingRow?.slug ?? createSlug(gameName)),
                portId: String(matchingRow?.portId ?? "").trim() ||
                    (appSlug ? buildCompatGamePortId(appSlug, gameName) : ""),
                coverUrl: String(gameRow?.coverUrl ?? "").trim(),
                linked: Boolean(linkedGameSlug || matchingRow),
            });
        }
        return Array.from(gamesUsingApp.values()).sort((a, b) =>
            a.name.localeCompare(b.name, "en", { sensitivity: "base" })
        );
    }

    if (projectKeys.size > 0 && Array.isArray(allRows)) {
        for (const row of allRows) {
            if (!row || !row.game || !row.project) {
                continue;
            }

            const gameName = String(row.game).trim();
            const projectName = normalizeProjectKey(row.project);
            const normalizedGameName = normalizeText(gameName);

            if (!normalizedGameName || normalizedGameName === appNameNormalized) continue;
            if (EXCLUDED_ALSO_PLAY_PROJECTS.has(projectName)) continue;
            if (!projectKeys.has(projectName)) continue;

            if (!gamesUsingApp.has(normalizedGameName)) {
                gamesUsingApp.set(normalizedGameName, {
                    name: gameName,
                    slug: String(row.slug || createSlug(gameName)),
                    year: String(row.year ?? "").trim(),
                    portId: String(row.portId ?? "").trim(),
                    version: String(row.version ?? "").trim(),
                    platform: String(row.platform ?? "").trim(),
                    coverUrl: String(row.coverUrl ?? "").trim(),
                    linked: true,
                });
            } else {
                const existing = gamesUsingApp.get(normalizedGameName);
                if (!existing.portId && row.portId) {
                    existing.portId = String(row.portId).trim();
                    if (!existing.version && row.version) {
                        existing.version = String(row.version).trim();
                    }
                }
                if (!existing.coverUrl && row.coverUrl) {
                    existing.coverUrl = String(row.coverUrl).trim();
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
                    projectAliases: new Set(),
                    linkedPortIds: new Set(),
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
                if (projectName && !isNonUniqueProjectName(projectName)) {
                    app.projectAliases.add(projectName);
                }
                if (game.slug && !app.slug) {
                    app.slug = String(game.slug).trim();
                }
                if (!app.popularityKey && (game.popularityKey || game.slug || game.name)) {
                    app.popularityKey = String(game.popularityKey || game.slug || game.name).trim();
                }
                if (!app.legacyPopularityKey && game.legacyPopularityKey) {
                    app.legacyPopularityKey = String(game.legacyPopularityKey).trim();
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

                const gameKey = normalizeText(game.slug || game.name);
                const linkedPid = String(port.portId || "").trim();
                if (linkedPid) {
                    app.linkedPortIds.add(linkedPid);
                }
                if (!app.games.has(gameKey)) {
                    app.games.set(gameKey, {
                        name: game.name,
                        slug: game.slug || createSlug(game.name),
                        popularityKey: String(game.popularityKey || game.slug || game.name).trim(),
                        legacyPopularityKey: String(game.legacyPopularityKey || "").trim(),
                        year: game.year || "",
                        platform: platformName || "",
                        coverUrl: gameCoverUrl,
                        portId: linkedPid,
                        linked: true,
                    });
                } else {
                    const existingEntry = app.games.get(gameKey);
                    if (gameCoverUrl && !existingEntry.coverUrl) {
                        existingEntry.coverUrl = gameCoverUrl;
                    }
                    if (linkedPid && !existingEntry.portId) {
                        existingEntry.portId = linkedPid;
                    }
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

    const explicitAliasToApp = new Map();
    for (const app of projects.values()) {
        if (!app.explicitlyMarked) continue;
        for (const alias of app.projectAliases) {
            const aliasKey = normalizeProjectKey(alias);
            if (aliasKey && !explicitAliasToApp.has(aliasKey)) {
                explicitAliasToApp.set(aliasKey, app);
            }
        }
    }

    // Merge auto-grouped games whose project matches an explicit app's port.project alias.
    for (const [key, app] of projects.entries()) {
        if (app.explicitlyMarked) continue;
        const targetApp = explicitAliasToApp.get(normalizeProjectKey(app.name));
        if (!targetApp || targetApp === app) continue;
        for (const [gKey, gVal] of app.games.entries()) {
            if (!targetApp.games.has(gKey)) {
                targetApp.games.set(gKey, gVal);
            }
        }
        for (const pid of app.linkedPortIds) {
            targetApp.linkedPortIds.add(pid);
        }
        for (const dev of app.developers) {
            targetApp.developers.add(dev);
        }
        for (const plat of app.platforms) {
            targetApp.platforms.add(plat);
        }
        if (app.latestUpdate && (!targetApp.latestUpdate || app.latestUpdate > targetApp.latestUpdate)) {
            targetApp.latestUpdate = app.latestUpdate;
        }
        projects.delete(key);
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
        app.portId = app.portId || buildAppRatingPortId(app.slug);
        app.gameCount = app.games.length;
        app.developers = Array.from(app.developers);
        app.platforms = Array.from(app.platforms);
        app.projectAliases = Array.from(app.projectAliases);
        app.explicitApp = Boolean(app.explicitlyMarked);

        // Also include linked port IDs matching explicit project aliases when game.name !== port.project.
        if (app.explicitApp && app.projectAliases.length > 0) {
            const aliasSet = new Set(app.projectAliases.map((a) => normalizeProjectKey(a)));
            for (const g of games) {
                if (!g || isMultiGameApp(g) || !Array.isArray(g.ports)) continue;
                for (const p of g.ports) {
                    if (!p?.portId) continue;
                    if (aliasSet.has(normalizeProjectKey(p.project))) {
                        app.linkedPortIds.add(String(p.portId).trim());
                    }
                }
            }
        }
        app.linkedPortIds = Array.from(app.linkedPortIds);
        app.ratingPortIds = Array.from(
            new Set([app.portId, ...app.linkedPortIds].filter(Boolean))
        );

        app.linkedGames = linkedGames;
        let totalVisits = getMultiGameAppVisits(app, "alltime");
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
            if (compatibleGame.coverUrl) {
                coverRankedGames.push({
                    url: compatibleGame.coverUrl,
                    name: compatibleGame.name,
                    visits,
                });
            }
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

export function buildProjectToMultiAppMap(multiApps) {
    const map = new Map();
    if (!Array.isArray(multiApps)) return map;

    for (const app of multiApps) {
        if (!app || !app.name) continue;
        const candidates = [
            app.name,
            ...(Array.isArray(app.projectAliases) ? app.projectAliases : []),
        ];
        for (const rawName of candidates) {
            const key = normalizeProjectKey(rawName);
            if (!key || isNonUniqueProjectName(key) || EXCLUDED_ALSO_PLAY_PROJECTS.has(key)) {
                continue;
            }
            if (!map.has(key)) {
                map.set(key, app);
            }
        }
    }

    return map;
}

export function resolveMultiGameAppForPort(port, projectToAppMapOrApps) {
    if (!port || !projectToAppMapOrApps) return null;
    const key = normalizeProjectKey(port.project);
    if (!key || isNonUniqueProjectName(key) || EXCLUDED_ALSO_PLAY_PROJECTS.has(key)) {
        return null;
    }
    const map =
        projectToAppMapOrApps instanceof Map
            ? projectToAppMapOrApps
            : buildProjectToMultiAppMap(projectToAppMapOrApps);
    return map.get(key) || null;
}

export function buildVirtualMultiGameAppGame(app, allRows = []) {
    if (!app || !app.name) return null;
    const appSlug = String(app.slug || createSlug(app.name)).trim();
    const appKey = normalizeProjectKey(app.name);
    const matchingRows = Array.isArray(allRows)
        ? allRows.filter((row) => normalizeProjectKey(row?.project) === appKey)
        : [];
    let bestRow = null;
    let bestTime = -1;
    for (const row of matchingRows) {
        const dt = row?.lastUpdate ? parseLastUpdate(row.lastUpdate) : null;
        const ts = dt ? dt.getTime() : 0;
        if (!bestRow || ts > bestTime) {
            bestRow = row;
            bestTime = ts;
        }
    }
    const appPortId = String(app.portId || buildAppRatingPortId(appSlug)).trim();
    const linkedPortIds = Array.from(
        new Set([
            ...(Array.isArray(app.linkedPortIds) ? app.linkedPortIds : []),
            ...matchingRows.map((row) => String(row?.portId || "").trim()).filter(Boolean),
        ])
    );
    const ratingPortIds = Array.from(new Set([appPortId, ...linkedPortIds].filter(Boolean)));
    const platforms = Array.isArray(app.platforms)
        ? app.platforms.filter((platform) => platform && !isMultiGameAppsPlatform(platform))
        : [];
    const displayPlatform = platforms[0] || String(bestRow?.platform || "").trim();

    const latestFallback =
        bestRow?.lastUpdate ||
        (app.latestUpdate instanceof Date && !Number.isNaN(app.latestUpdate.getTime())
            ? app.latestUpdate.toISOString().slice(0, 10)
            : "");
    return {
        name: app.name,
        slug: appSlug,
        platform: displayPlatform,
        platforms,
        year: "",
        genre: "",
        coverUrl: app.coverUrl || app.previewCovers?.[0] || "",
        description:
            app.description ||
            `Multi-game app supporting ${app.gameCount || matchingRows.length} catalog games.`,
        compatibleGames: [],
        linkedPortIds,
        ratingPortIds,
        gameCount: Number(app.gameCount) || matchingRows.length || 0,
        isAutoMultiGameApp: true,
        ports: [
            {
                portId: appPortId,
                project: app.name,
                developer: (app.developers || []).join(", "),
                version: String(bestRow?.version || "").trim(),
                lastUpdate: String(latestFallback || "").trim(),
                url: String(app.url || bestRow?.url || "").trim(),
                link: String(bestRow?.link || "").trim(),
                mirrorUrl: String(bestRow?.mirrorUrl || "").trim(),
                controller: String(bestRow?.controller || "").trim(),
                down: Boolean(bestRow?.down),
                dualScreen: Boolean(bestRow?.dualScreen),
                platform: displayPlatform,
            },
        ],
    };
}

export function getMultiGameAppVisits(app, period = "alltime") {
    if (!app) return 0;
    const seenKeys = new Set();
    let total = 0;
    const addVisits = (key, legacyKey = "") => {
        const cleanKey = createSlug(String(key || "").trim());
        if (!cleanKey || seenKeys.has(cleanKey)) return;
        seenKeys.add(cleanKey);
        total += Number(getPopularVisits(cleanKey, period, legacyKey)) || 0;
    };
    const linked = Array.isArray(app.linkedGames) ? app.linkedGames : [];
    for (const g of linked) {
        addVisits(g?.popularityKey || g?.slug || g?.name, g?.legacyPopularityKey || "");
    }
    if (app.popularityKey || app.slug || app.name) {
        addVisits(app.popularityKey || app.slug || app.name, app.legacyPopularityKey || "");
    }
    return total;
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
                const aIds = Array.isArray(a.ratingPortIds) && a.ratingPortIds.length > 0
                    ? a.ratingPortIds
                    : a.portId
                      ? [a.portId]
                      : [];
                const bIds = Array.isArray(b.ratingPortIds) && b.ratingPortIds.length > 0
                    ? b.ratingPortIds
                    : b.portId
                      ? [b.portId]
                      : [];
                const ra = aIds.length && ratingsMap ? aggregateRatingsForPortIds(ratingsMap, aIds) : null;
                const rb = bIds.length && ratingsMap ? aggregateRatingsForPortIds(ratingsMap, bIds) : null;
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
