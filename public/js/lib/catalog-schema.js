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

    const baseKeyCounts = new Map();
    const allNameKeys = new Set();
    for (const rawGame of doc.games) {
        if (!rawGame || !rawGame.name) continue;
        const rawName = String(rawGame.name);
        const nameKey = createSlug(rawName);
        if (nameKey) allNameKeys.add(nameKey);
        const baseKey = createSlug(
            String(rawGame.popularityKey ?? "").trim() || rawName
        );
        if (baseKey) {
            baseKeyCounts.set(baseKey, (baseKeyCounts.get(baseKey) || 0) + 1);
        }
    }
    const usedSplitKeys = new Set();

    for (const rawGame of doc.games) {
        if (!rawGame || !rawGame.name) continue;
        const gameName = String(rawGame.name);
        const gameYear = String(rawGame.year || "");
        const gameCover = String(rawGame.coverUrl || "");
        const gameGenre = String(rawGame.genre || "");
        const gameDescription = String(rawGame.description || "");
        const slug = String(rawGame.slug || createSlug(gameName));
        const explicitPopularityKey = String(rawGame.popularityKey ?? "").trim();
        const basePopularityKey = createSlug(explicitPopularityKey || gameName);
        const primaryRawPlatform = String(
            rawGame.platform || rawGame.platforms?.[0] || ""
        );
        let popularityKey = basePopularityKey;
        let legacyPopularityKey = "";

        if (
            !explicitPopularityKey &&
            basePopularityKey &&
            (baseKeyCounts.get(basePopularityKey) || 0) > 1
        ) {
            legacyPopularityKey = basePopularityKey;
            const slugKey = createSlug(slug);
            const platformKey = createSlug(primaryRawPlatform) || "alt";
            const collidesWithBase =
                !slugKey ||
                slugKey === basePopularityKey ||
                allNameKeys.has(slugKey) ||
                usedSplitKeys.has(slugKey);
            let candidate = collidesWithBase
                ? `${slugKey || basePopularityKey}-plat-${platformKey}`
                : slugKey;
            candidate = candidate.slice(0, 180).replace(/-+$/g, "");
            if (
                !candidate ||
                candidate === basePopularityKey ||
                allNameKeys.has(candidate) ||
                usedSplitKeys.has(candidate)
            ) {
                const stem = (candidate || basePopularityKey)
                    .slice(0, 174)
                    .replace(/-+$/g, "");
                let suffix = 2;
                while (
                    !candidate ||
                    candidate === basePopularityKey ||
                    allNameKeys.has(candidate) ||
                    usedSplitKeys.has(candidate)
                ) {
                    candidate = `${stem}-${suffix++}`;
                }
            }
            usedSplitKeys.add(candidate);
            popularityKey = candidate;
        }

        const platform = String(rawGame.platform || rawGame.platforms?.[0] || "");
        const platforms = [];
        const seenPlatformLabels = new Set();
        const addGamePlatform = (value) => {
            const label = String(value || "").trim();
            if (!label) return;
            const norm = normalizeText(normalizePlatformLabel(label));
            if (!norm || seenPlatformLabels.has(norm)) return;
            seenPlatformLabels.add(norm);
            platforms.push(label);
        };
        addGamePlatform(platform);
        if (Array.isArray(rawGame.platforms)) {
            for (const item of rawGame.platforms) addGamePlatform(item);
        }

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
            const portPlatforms = [];
            const seenPortPlatformKeys = new Set();
            const addPortPlatform = (value) => {
                const label = String(value || "").trim();
                if (!label) return;
                const pKey = normalizeText(normalizePlatformLabel(label));
                if (!pKey || seenPortPlatformKeys.has(pKey)) return;
                seenPortPlatformKeys.add(pKey);
                portPlatforms.push(label);
                platformKeys.add(pKey);
                addGamePlatform(label);
            };
            addPortPlatform(portPlatform);
            if (Array.isArray(rawPort.platforms)) {
                for (const item of rawPort.platforms) addPortPlatform(item);
            }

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
                slug,
                platform: portPlatform,
                platforms: portPlatforms,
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
                _platformKeys: seenPortPlatformKeys,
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

        const compatibleGames = [];
        const seenCompatNames = new Set();
        if (Array.isArray(rawGame.compatibleGames)) {
            for (const entry of rawGame.compatibleGames) {
                const rawName =
                    typeof entry === "string"
                        ? entry
                        : entry && typeof entry === "object"
                          ? entry.name
                          : "";
                const name = String(rawName || "").trim();
                const nameKey = normalizeText(name);
                if (!name || !nameKey || seenCompatNames.has(nameKey)) continue;
                seenCompatNames.add(nameKey);
                if (typeof entry === "object" && entry) {
                    compatibleGames.push({
                        name,
                        subtitle: String(entry.subtitle || "").trim(),
                        version: String(entry.version || "").trim(),
                        platform: String(entry.platform || "").trim(),
                        gameSlug: String(entry.gameSlug || "").trim(),
                    });
                } else {
                    compatibleGames.push({
                        name,
                        subtitle: "",
                        version: "",
                        platform: "",
                        gameSlug: "",
                    });
                }
            }
        }

        games.push({
            name: gameName,
            year: gameYear,
            slug,
            popularityKey,
            legacyPopularityKey,
            coverUrl: gameCover,
            genre: gameGenre,
            description: gameDescription,
            platform,
            platforms,
            ports: hydratedPorts,
            compatibleGames,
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
