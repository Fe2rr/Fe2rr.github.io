/*
 * NAPL — CATALOG JSON HYDRATION
 */

import {
    createSlug,
    extractGameGenres,
    normalizeDeveloperName,
    normalizePlatformLabel,
    normalizeSearchText,
    normalizeText,
    normalizeYearValue,
    parseDateAdded,
    parseLastUpdate,
} from "./helpers.js";

const CATALOG_SCHEMA_VERSION = 1;

export function hydrateCatalog(doc) {
    if (!doc || !Array.isArray(doc.games)) {
        throw new Error("Invalid JSON catalog payload.");
    }

    const platformOrder = Array.isArray(doc.platformOrder)
        ? doc.platformOrder.filter(Boolean)
        : [];
    const allRows = [];
    const games = [];

    for (const rawGame of doc.games) {
        if (!rawGame || !rawGame.name) continue;
        const gameName = String(rawGame.name);
        const gameYear = String(rawGame.year || "");
        const gameCover = String(rawGame.coverUrl || "");
        const gameGenre = String(rawGame.genre || "");
        const gameDescription = String(rawGame.description || "");
        const slug = String(rawGame.slug || createSlug(gameName));
        const popularityKey = createSlug(
            String(rawGame.popularityKey ?? "").trim() || gameName
        );

        const platform = String(rawGame.platform || rawGame.platforms?.[0] || "");
        const platforms = Array.isArray(rawGame.platforms)
            ? rawGame.platforms.filter(Boolean)
            : platform
              ? [platform]
              : [];

        const rawPorts = Array.isArray(rawGame.ports) ? rawGame.ports : [];
        const hydratedPorts = [];
        const platformKeys = new Set();
        const devKeys = new Set();
        let latestUpdate = null;
        let dateAdded = null;

        for (let i = 0; i < platforms.length; i++) {
            const pKey = normalizeText(normalizePlatformLabel(platforms[i]));
            if (pKey) platformKeys.add(pKey);
        }

        for (const rawPort of rawPorts) {
            if (!rawPort) continue;
            const portPlatform = String(rawGame.platform || rawPort.platform || platform || "");
            const portDeveloper = String(rawPort.developer || "");
            const portLastUpdate = String(rawPort.lastUpdate || "");
            const portDateAdded = String(rawPort.dateAdded || "");

            const portPlatformKey = normalizeText(normalizePlatformLabel(portPlatform));
            const portDevKey = normalizeDeveloperName(portDeveloper);
            const parsedLastUpdate = parseLastUpdate(portLastUpdate);
            const parsedDateAdded = parseDateAdded(portDateAdded);

            if (portPlatformKey) platformKeys.add(portPlatformKey);
            if (portDevKey) devKeys.add(portDevKey);
            if (parsedLastUpdate && (!latestUpdate || parsedLastUpdate > latestUpdate)) {
                latestUpdate = parsedLastUpdate;
            }
            if (parsedDateAdded && (!dateAdded || parsedDateAdded > dateAdded)) {
                dateAdded = parsedDateAdded;
            }

            const port = {
                game: gameName,
                platform: portPlatform,
                year: String(rawPort.year || gameYear || ""),
                project: String(rawPort.project || ""),
                portId: String(rawPort.portId || ""),
                link: String(rawPort.link || ""),
                url: String(rawPort.url || ""),
                down: Boolean(rawPort.down),
                dualScreen: Boolean(rawPort.dualScreen),
                mirrorUrl: String(rawPort.mirrorUrl || ""),
                dataUrl: String(rawPort.dataUrl || ""),
                githubRepo: String(rawPort.githubRepo || ""),
                githubStatus: String(rawPort.githubStatus || ""),
                developer: portDeveloper,
                version: String(rawPort.version || ""),
                controller: String(rawPort.controller || ""),
                files: String(rawPort.files || ""),
                works: String(rawPort.works || ""),
                lastUpdate: portLastUpdate,
                dateAdded: portDateAdded,
                notes: String(rawPort.notes || ""),
                coverUrl: gameCover,
                genre: gameGenre,
                description: gameDescription,
                _platformKey: portPlatformKey,
                _devKey: portDevKey,
                _lastUpdate: parsedLastUpdate,
                _dateAdded: parsedDateAdded,
            };

            hydratedPorts.push(port);
            allRows.push(port);
        }

        const genres = extractGameGenres(gameGenre);
        const genreKeys = new Set();
        for (let i = 0; i < genres.length; i++) {
            const gKey = normalizeText(genres[i]);
            if (gKey) genreKeys.add(gKey);
        }
        const yearDisplay = normalizeYearValue(gameYear);
        const yearKey = normalizeText(yearDisplay);

        games.push({
            name: gameName,
            year: gameYear,
            slug,
            popularityKey,
            coverUrl: gameCover,
            genre: gameGenre,
            description: gameDescription,
            platform,
            platforms,
            ports: hydratedPorts,
            _normName: normalizeText(gameName),
            _searchName: normalizeSearchText(gameName),
            _genres: genres,
            _genreKeys: genreKeys,
            _yearDisplay: yearDisplay,
            _yearKey: yearKey,
            _platformKeys: platformKeys,
            _devKeys: devKeys,
            _latestUpdate: latestUpdate,
            _dateAdded: dateAdded,
        });
    }

    return {
        version: Number(doc.version) || CATALOG_SCHEMA_VERSION,
        updatedAt: String(doc.updatedAt || ""),
        platformOrder,
        games,
        allRows,
    };
}
