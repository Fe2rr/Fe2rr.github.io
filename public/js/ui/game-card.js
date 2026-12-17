/*
 * NAPL — GAME CARD COMPONENT
 */

import { loadOptimizedCoverImage } from "../lib/cover-fallback.js";
import {
    clearHeroViewTransitions,
    extractGameGenres,
    isRenderableCoverUrl,
    normalizePlatformLabel,
    normalizeYearValue,
    parseDateAdded,
    parseLastUpdate,
} from "../lib/helpers.js";
import { createFavoriteButton } from "../lib/favorites.js";
import { getUnreadNotificationForGame } from "../lib/favorite-notifications.js";
import { createCardUpdateBadge } from "./notifications.js";
import { createPlatformIcon } from "./platform-icons.js";
import {
    collectGamePortSources,
    createSourceIcon,
    resolvePortSource,
} from "./source-icons.js?v=7";

const REDUCED_MOTION_QUERY =
    typeof window !== "undefined"
        ? window.matchMedia?.("(prefers-reduced-motion: reduce)")
        : null;

export function getRepresentativePort(game) {
    if (!game || !Array.isArray(game.ports)) {
        return null;
    }

    return (
        game.ports.find(
            (port) => port && String(port.project || "").trim()
        ) ||
        game.ports.find(
            (port) =>
                port &&
                (String(port.platform || "").trim() ||
                    String(port.developer || "").trim())
        ) ||
        null
    );
}

export function getPortDisplayName(port) {
    if (!port) return "Android port";

    const project = String(port.project || "").trim();
    if (project) return project;

    const platform = String(port.platform || "").trim();
    if (platform) return platform;

    const developer = String(port.developer || "").trim();
    if (developer) return developer;

    return "Android port";
}

function getPortTimestamp(candidatePort, isAdded) {
    if (!candidatePort) return NaN;
    const parsed = isAdded
        ? candidatePort._dateAdded !== undefined
            ? candidatePort._dateAdded
            : parseDateAdded(candidatePort.dateAdded)
        : candidatePort._lastUpdate !== undefined
          ? candidatePort._lastUpdate
          : parseLastUpdate(candidatePort.lastUpdate);
    return parsed ? parsed.getTime() : NaN;
}

function getActivityPortForSort(game, fallbackPort, sortMode) {
    if (sortMode !== "added" && sortMode !== "updated") {
        return fallbackPort || getRepresentativePort(game);
    }

    const isAdded = sortMode === "added";
    const ports = Array.isArray(game?.ports) ? game.ports : [];
    let bestPort = null;
    let bestTime = -Infinity;

    for (let i = 0; i < ports.length; i++) {
        const candidate = ports[i];
        if (!candidate || typeof candidate !== "object") continue;
        const time = getPortTimestamp(candidate, isAdded);
        if (!Number.isNaN(time) && time > bestTime) {
            bestTime = time;
            bestPort = candidate;
        }
    }

    return bestPort || fallbackPort || getRepresentativePort(game);
}

export function getGamePlatformLabel(game, port) {
    let platforms = [];

    if (Array.isArray(game?.platforms)) {
        platforms = game.platforms;
    }

    if (platforms.length === 0 && port?.platform) {
        platforms = [port.platform];
    }

    platforms = [
        ...new Set(
            platforms
                .map((platform) => String(platform || "").trim())
                .filter(Boolean)
        ),
    ];

    if (platforms.length === 0) return "";
    if (platforms.length <= 2) return platforms.join(" · ");

    return `${platforms[0]} · ${platforms[1]} +${platforms.length - 2}`;
}

export function getShortPlatformLabel(platform) {
    const raw = normalizePlatformLabel(platform);
    if (!raw) return "";

    const key = raw.toLowerCase();

    if (/\bps5\b/.test(key) || key.includes("playstation 5")) return "PS5";
    if (/\bps4\b/.test(key) || key.includes("playstation 4")) return "PS4";
    if (/\bps3\b/.test(key) || key.includes("playstation 3")) return "PS3";
    if (/\bps2\b/.test(key) || key.includes("playstation 2")) return "PS2";
    if (key.includes("vita")) return "Vita";
    if (key.includes("portable") || /\bpsp\b/.test(key)) return "PSP";
    if (
        /\bps1\b/.test(key) ||
        /\bpsx\b/.test(key) ||
        key.includes("playstation 1") ||
        key === "playstation" ||
        key === "sony playstation"
    ) {
        return "PS1";
    }

    if (key.includes("switch 2")) return "SW2";
    if (key.includes("switch")) return "NSW";
    if (key.includes("wii u") || key === "wiiu") return "Wii U";
    if (/\bwii\b/.test(key)) return "Wii";
    if (key.includes("gamecube") || key === "gc" || key === "gcn") return "GCN";
    if (key.includes("nintendo 64") || /\bn64\b/.test(key)) return "N64";
    if (
        key.includes("super nintendo") ||
        key.includes("super nes") ||
        key.includes("super famicom") ||
        /\bsnes\b/.test(key)
    ) {
        return "SNES";
    }
    if (
        key.includes("nintendo entertainment system") ||
        key === "famicom" ||
        /\bnes\b/.test(key)
    ) {
        return "NES";
    }
    if (key.includes("3ds")) return "3DS";
    if (key.includes("nintendo ds") || /\bnds\b/.test(key) || key === "ds") {
        return "NDS";
    }
    if (
        key.includes("game boy advance") ||
        key.includes("gameboy advance") ||
        /\bgba\b/.test(key)
    ) {
        return "GBA";
    }
    if (
        key.includes("game boy color") ||
        key.includes("gameboy color") ||
        /\bgbc\b/.test(key)
    ) {
        return "GBC";
    }
    if (
        key.includes("game boy") ||
        key.includes("gameboy") ||
        /\bgb\b/.test(key)
    ) {
        return "GB";
    }
    if (key.includes("virtual boy")) return "VB";

    if (key.includes("dreamcast")) return "DC";
    if (key.includes("saturn")) return "SAT";
    if (key.includes("genesis")) return "GEN";
    if (key.includes("mega drive") || key.includes("megadrive")) return "MD";
    if (key.includes("master system")) return "SMS";
    if (key.includes("game gear")) return "GG";
    if (key.includes("sega cd") || key.includes("mega-cd") || key.includes("mega cd")) {
        return "SCD";
    }
    if (key.includes("32x")) return "32X";

    if (key.includes("series x") || key.includes("series s")) return "XSX";
    if (key.includes("xbox one")) return "XONE";
    if (key.includes("xbox 360") || key.includes("360")) return "X360";
    if (key.includes("xbox")) return "Xbox";

    if (key === "ms-dos" || key === "msdos" || key === "dos" || key.includes("ms-dos")) {
        return "DOS";
    }
    if (
        key === "pc" ||
        key.startsWith("pc ") ||
        key.startsWith("pc(") ||
        key.includes("windows")
    ) {
        return "PC";
    }
    if (key.includes("linux")) return "Linux";
    if (key.includes("macos") || key === "mac" || key.startsWith("mac ")) {
        return "Mac";
    }

    if (key.includes("android")) return "AND";
    if (key === "ios" || key.startsWith("ios ") || key.includes("iphone") || key.includes("ipad")) {
        return "iOS";
    }
    if (key.includes("shield") || key.includes("nvidia")) return "Shield";
    if (key.includes("j2me") || key === "java" || key.startsWith("java ")) {
        return "J2ME";
    }

    if (key.includes("arcade")) return "ARC";
    if (key.includes("neo geo") || key.includes("neogeo")) return "NG";
    if (key.includes("turbografx") || key.includes("pc engine")) return "PCE";
    if (key.includes("commodore 64") || key === "c64") return "C64";
    if (key.includes("amiga")) return "Amiga";
    if (key.includes("zx spectrum")) return "ZX";
    if (key.includes("atari 2600")) return "2600";
    if (key.includes("atari 7800")) return "7800";
    if (key.includes("jaguar")) return "JAG";
    if (key.includes("lynx")) return "Lynx";
    if (key.includes("atari st")) return "ST";
    if (key.includes("3do")) return "3DO";
    if (key.includes("cd-i") || key === "cdi") return "CD-i";
    if (key.includes("msx")) return "MSX";
    if (key.includes("pico-8") || key === "pico8") return "PICO-8";
    if (key.includes("flash")) return "Flash";
    if (key.includes("browser") || key === "web") return "Web";

    const clean = raw.replace(/\s*\([^)]*\)\s*/g, " ").trim();
    return clean.length <= 6 ? clean : clean.slice(0, 6);
}

export function createHomeGameCard(game, port, options = {}) {
    const element = document.createElement("article");
    element.className = "home-game";
    if (game?.slug) {
        element.dataset.gameSlug = game.slug;
    }

    const link = document.createElement("a");
    link.className = "home-game-link";
    const gameUrl = new URL("./", window.location.href);
    gameUrl.searchParams.set("game", game.slug);
    if (options.returnUrl && options.returnUrl !== "./") {
        gameUrl.searchParams.set("return", options.returnUrl);
    }
    link.href = gameUrl.href;

    const coverContainer = document.createElement("div");
    coverContainer.className = "home-game-cover-container";

    const coverUrl = String(game.coverUrl || "").trim();

    if (isRenderableCoverUrl(coverUrl)) {
        const cover = document.createElement("img");
        cover.className = "home-game-cover";
        cover.alt = `${game.name} cover`;
        cover.loading = options.loading === "eager" ? "eager" : "lazy";
        cover.fetchPriority = options.loading === "eager" ? "high" : "low";
        cover.decoding = "async";
        cover.referrerPolicy = "no-referrer";
        const GRID_COVER_TARGET_RATIO = 130 / 183;
        const markLoaded = () => {
            const imgRatio =
                cover.naturalWidth > 0 && cover.naturalHeight > 0
                    ? cover.naturalWidth / cover.naturalHeight
                    : 0;
            const isWiderThanFrame = imgRatio > GRID_COVER_TARGET_RATIO * 1.02;

            coverContainer.classList.toggle("is-cover-contain", isWiderThanFrame);
            coverContainer.classList.toggle("is-cover-crop", !isWiderThanFrame);
            coverContainer.classList.add("is-loaded");
        };
        cover.addEventListener("load", markLoaded, { once: true });

        coverContainer.appendChild(cover);

        loadOptimizedCoverImage(cover, coverUrl, () => {
            cover.remove();
            coverContainer.classList.remove(
                "is-loaded",
                "is-cover-contain",
                "is-cover-crop"
            );
            coverContainer.classList.add("cover-unavailable");
        }, 320);

        if (cover.complete && cover.naturalWidth > 0) {
            markLoaded();
        }
    } else {
        coverContainer.classList.add("cover-unavailable");
    }

    const unreadNotification = getUnreadNotificationForGame(game?.slug);
    if (unreadNotification) {
        const updateBadge = createCardUpdateBadge(unreadNotification);
        if (updateBadge) {
            coverContainer.appendChild(updateBadge);
        }
    }

    const content = document.createElement("div");
    content.className = "home-game-content";

    if (Number.isFinite(options.rank)) {
        const rank = document.createElement("span");
        rank.className = "home-game-rank";
        rank.textContent = `#${options.rank}`;
        content.appendChild(rank);
    }

    const totalPorts = Array.isArray(game?.ports)
        ? game.ports.length
        : port
          ? 1
          : 0;
    const portSources = collectGamePortSources(game, {
        includeDuplicates: true,
    });
    const showPortsSummary = options.showPort !== false;

    const headerRow = document.createElement("div");
    headerRow.className = "home-game-header-row";

    const name = document.createElement("span");
    name.className = "home-game-name";
    name.textContent = game.name;
    headerRow.appendChild(name);

    if ((showPortsSummary && totalPorts > 0) || portSources.length > 0) {
        const portRow = document.createElement("div");
        portRow.className = "home-game-port-row";

        if (showPortsSummary && totalPorts > 0) {
            const portsCount = document.createElement("span");
            portsCount.className = "home-game-ports-count";
            portsCount.textContent = `Ports: ${totalPorts}`;
            portRow.appendChild(portsCount);
        }

        if (portSources.length > 0) {
            const sourcesEl = document.createElement("span");
            sourcesEl.className = "home-game-sources";
            const maxVisibleSources = 8;
            const visibleSources = portSources.slice(0, maxVisibleSources);
            const sourceNames = portSources.map((s) => s.label).join(", ");
            sourcesEl.title =
                portSources.length > 1
                    ? `Sources: ${sourceNames}`
                    : `Source: ${sourceNames}`;
            sourcesEl.setAttribute("aria-label", `Sources: ${sourceNames}`);

            for (const source of visibleSources) {
                const sourceItem = document.createElement("span");
                sourceItem.className = "home-game-source-item";
                sourceItem.dataset.source = source.key;
                sourceItem.title = source.label;
                sourceItem.appendChild(createSourceIcon(source.key, 14));
                sourcesEl.appendChild(sourceItem);
            }

            if (portSources.length > maxVisibleSources) {
                const extra = document.createElement("span");
                extra.className = "home-game-source-extra";
                extra.textContent = `+${portSources.length - maxVisibleSources}`;
                sourcesEl.appendChild(extra);
            }

            portRow.appendChild(sourcesEl);
        }

        headerRow.appendChild(portRow);
    }

    content.appendChild(headerRow);

    const platformLabel = getGamePlatformLabel(game, port);
    const primaryPlatform = normalizePlatformLabel(
        (Array.isArray(game?.platforms) && game.platforms[0]) ||
            game?.platform ||
            port?.platform ||
            platformLabel
    );
    const rawYear = game.year || port?.year;
    const yearDisplay =
        (game._yearDisplay !== undefined && game.year
            ? game._yearDisplay
            : normalizeYearValue(rawYear)) || String(rawYear || "").trim();

    if (platformLabel || yearDisplay) {
        const metaRow = document.createElement("div");
        metaRow.className = "home-game-meta-row";

        if (platformLabel) {
            const platformBadge = document.createElement("span");
            platformBadge.className = "home-game-platform";

            const emblem = document.createElement("span");
            emblem.className = "home-game-platform-emblem";
            emblem.title = platformLabel;
            emblem.setAttribute("aria-hidden", "true");
            emblem.appendChild(
                createPlatformIcon(primaryPlatform || platformLabel)
            );

            const platformText = document.createElement("span");
            platformText.className = "home-game-platform-name";
            platformText.textContent = platformLabel;

            const platformShort = document.createElement("span");
            platformShort.className = "home-game-platform-short";
            platformShort.textContent =
                getShortPlatformLabel(primaryPlatform || platformLabel) ||
                platformLabel;

            platformBadge.append(emblem, platformText, platformShort);
            metaRow.appendChild(platformBadge);
        }

        if (platformLabel && yearDisplay) {
            const sep = document.createElement("span");
            sep.className = "home-game-meta-sep";
            sep.setAttribute("aria-hidden", "true");
            sep.textContent = "·";
            metaRow.appendChild(sep);
        }

        if (yearDisplay) {
            const yearEl = document.createElement("span");
            yearEl.className = "home-game-year";
            yearEl.textContent = yearDisplay;
            metaRow.appendChild(yearEl);
        }

        content.appendChild(metaRow);
    }

    const genres = Array.isArray(game?._genres)
        ? game._genres
        : extractGameGenres(game?.genre);
    const genreLabel =
        genres.length > 0
            ? genres.slice(0, 3).join(", ")
            : String(game?.genre || "").trim();
    if (genreLabel) {
        const genreEl = document.createElement("span");
        genreEl.className = "home-game-genre";
        genreEl.textContent = genreLabel;
        content.appendChild(genreEl);
    }

    const sortMode = String(options.sortMode || "").trim();
    if (showPortsSummary && (sortMode === "added" || sortMode === "updated")) {
        const isAddedMode = sortMode === "added";
        const activityPort =
            options.hasScopedPortFilter && port
                ? port
                : getActivityPortForSort(game, port, sortMode);

        if (activityPort) {
            const activityRow = document.createElement("div");
            activityRow.className = `home-game-activity-row ${
                isAddedMode ? "is-added" : "is-updated"
            }`;

            const activityPrefix = document.createElement("span");
            activityPrefix.className = "home-game-activity-label";
            activityPrefix.textContent = isAddedMode ? "New port:" : "Updated:";
            activityRow.appendChild(activityPrefix);

            const activitySource = resolvePortSource(activityPort, {
                ignoreLabelWhenMirror: Boolean(
                    activityPort.down && activityPort.mirrorUrl
                ),
            });
            if (activitySource) {
                const activitySourceEl = document.createElement("span");
                activitySourceEl.className =
                    "home-game-source-item home-game-activity-source";
                activitySourceEl.dataset.source = activitySource.key;
                activitySourceEl.title = activitySource.label;
                activitySourceEl.appendChild(
                    createSourceIcon(activitySource.key, 13)
                );
                activityRow.appendChild(activitySourceEl);
            }

            const activityPortName = document.createElement("span");
            activityPortName.className = "home-game-activity-port";
            activityPortName.textContent = getPortDisplayName(activityPort);
            activityRow.appendChild(activityPortName);

            content.appendChild(activityRow);
        }
    }

    link.append(coverContainer, content);
    element.appendChild(link);

    if (options.showFavorite !== false && game?.slug) {
        const favoriteButton = createFavoriteButton(game, {
            variant: "card",
            iconSize: 17,
        });
        element.appendChild(favoriteButton);
    }

    let cachedRect = null;
    let spotRafId = 0;
    let pendingSpotX = 0;
    let pendingSpotY = 0;

    element.addEventListener("pointerenter", (event) => {
        if (REDUCED_MOTION_QUERY?.matches) return;
        if (event.pointerType && event.pointerType !== "mouse") return;
        cachedRect = element.getBoundingClientRect();
    });

    element.addEventListener("pointermove", (event) => {
        if (REDUCED_MOTION_QUERY?.matches) return;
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
        coverContainer.style.viewTransitionName = "napl-hero-cover";
        name.style.viewTransitionName = "napl-hero-title";
    });

    return element;
}
