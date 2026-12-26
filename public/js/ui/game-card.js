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
import { createFavoriteButton } from "../lib/favorites.js?v=2";
import { getUnreadNotificationForGame } from "../lib/favorite-notifications.js?v=2";
import { createCardUpdateBadge } from "./notifications.js?v=2";
import { createPlatformIcon } from "./platform-icons.js";
import {
    collectGamePortSources,
    createSourceIcon,
    resolvePortSource,
} from "./source-icons.js?v=10";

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

export function getBestPortRating(game, ratingsMap, resolvePortRating = null) {
    if (!game || !Array.isArray(game.ports) || !ratingsMap || typeof ratingsMap !== "object") {
        return null;
    }

    let best = null;
    for (const port of game.ports) {
        const portId = String(port?.portId || "").trim();
        if (!portId && typeof resolvePortRating !== "function") continue;
        const entry =
            typeof resolvePortRating === "function"
                ? resolvePortRating(port, ratingsMap)
                : ratingsMap[portId];
        const votes = Number(entry?.votes) || 0;
        const avg = Number(entry?.avg) || 0;
        const score = Number(entry?.score) || 0;
        if (votes <= 0 || avg <= 0) continue;

        if (
            !best ||
            avg > best.avg ||
            (avg === best.avg && votes > best.votes) ||
            (avg === best.avg && votes === best.votes && score > best.score)
        ) {
            best = { avg, votes, score, portId };
        }
    }

    return best;
}

function resolveNotificationPortId(game, notification) {
    if (!notification || !Array.isArray(game?.ports)) return "";
    const portKey = String(notification.portKey || "").trim();
    if (portKey.startsWith("id:")) {
        const rawId = portKey.slice(3).trim();
        if (rawId) return rawId;
    }
    const targetName = String(notification.portName || "").trim().toLowerCase();
    if (targetName) {
        const matched = game.ports.find(
            (p) => getPortDisplayName(p).toLowerCase() === targetName
        );
        if (matched?.portId) return String(matched.portId).trim();
    }
    return "";
}

function createCardRatingElement(bestRating) {
    const ratingEl = document.createElement("span");
    ratingEl.className = "home-game-rating";
    if (!bestRating) {
        ratingEl.hidden = true;
        return ratingEl;
    }

    const formatted = bestRating.avg.toFixed(1);
    const voteWord = bestRating.votes === 1 ? "vote" : "votes";
    ratingEl.title = `Top port rating: ${formatted} / 5 (${bestRating.votes} ${voteWord})`;
    ratingEl.setAttribute(
        "aria-label",
        `Top port rating ${formatted} out of 5 from ${bestRating.votes} ${voteWord}`
    );

    const star = document.createElement("span");
    star.className = "home-game-rating-star";
    star.setAttribute("aria-hidden", "true");
    star.textContent = "★";

    const value = document.createElement("span");
    value.className = "home-game-rating-value";
    value.textContent = formatted;

    ratingEl.append(star, value);
    return ratingEl;
}

export function updateHomeCardRating(cardElement, game, ratingsMap, resolvePortRating = null) {
    if (!cardElement || !game) return;
    const bestRating = getBestPortRating(game, ratingsMap, resolvePortRating);
    const existing = cardElement.querySelector(".home-game-rating");
    if (!existing) {
        if (!bestRating) return;
        const topActions = cardElement.querySelector(".home-game-top-actions");
        if (topActions) {
            topActions.prepend(createCardRatingElement(bestRating));
        }
        return;
    }

    if (!bestRating) {
        existing.hidden = true;
        return;
    }

    const replacement = createCardRatingElement(bestRating);
    existing.replaceWith(replacement);
}

export function getGameCompatibilityAggregate(game, compatMap) {
    const empty = {
        total: 0,
        playable: 0,
        playablePct: null,
        dominantTier: "empty",
        portId: "",
        counts: {
            playable_60: 0,
            playable_30: 0,
            low_fps: 0,
            crash: 0,
        },
    };

    if (!game || !Array.isArray(game.ports) || !compatMap || typeof compatMap !== "object") {
        return empty;
    }

    let best = null;

    for (const port of game.ports) {
        const portId = String(port?.portId || "").trim();
        if (!portId) continue;
        const entry = compatMap[portId];
        if (!entry || typeof entry !== "object") continue;

        let playable_60 = 0;
        let playable_30 = 0;
        let low_fps = 0;
        let crash = 0;
        const counts = entry.counts;
        if (counts && typeof counts === "object") {
            playable_60 = Math.max(0, Number(counts.playable_60) || 0);
            playable_30 = Math.max(0, Number(counts.playable_30) || 0);
            low_fps = Math.max(0, Number(counts.low_fps) || 0);
            crash = Math.max(0, Number(counts.crash) || 0);
        } else {
            playable_30 = Math.max(0, Number(entry.yes) || 0);
            crash = Math.max(0, Number(entry.no) || 0);
        }

        const playable = playable_60 + playable_30;
        const total = playable + low_fps + crash;
        if (total <= 0) continue;

        const playableRatio = playable / total;
        const playablePct = Math.round(playableRatio * 100);
        const fps60Ratio = playable_60 / total;

        const isBetter =
            !best ||
            playablePct > best.playablePct ||
            (playablePct === best.playablePct && fps60Ratio > best.fps60Ratio) ||
            (playablePct === best.playablePct &&
                fps60Ratio === best.fps60Ratio &&
                total > best.total) ||
            (playablePct === best.playablePct &&
                fps60Ratio === best.fps60Ratio &&
                total === best.total &&
                playable > best.playable);

        if (isBetter) {
            best = {
                portId,
                total,
                playable,
                playablePct,
                fps60Ratio,
                counts: { playable_60, playable_30, low_fps, crash },
            };
        }
    }

    if (!best) {
        return empty;
    }

    const { playable_60, playable_30, low_fps } = best.counts;
    const { crash } = best.counts;
    let dominantTier = "playable-30";
    if (best.playablePct >= 70 && playable_60 >= playable_30) {
        dominantTier = "playable-60";
    } else if (best.playablePct >= 60) {
        dominantTier = "playable-30";
    } else if (low_fps >= crash && best.playablePct >= 30) {
        dominantTier = "low-fps";
    } else {
        dominantTier = "crash";
    }

    return {
        total: best.total,
        playable: best.playable,
        playablePct: best.playablePct,
        dominantTier,
        portId: best.portId,
        counts: { playable_60, playable_30, low_fps, crash },
    };
}

function createCardReportsBar(compatAggregate) {
    const agg = compatAggregate && compatAggregate.total > 0 ? compatAggregate : null;

    const footer = document.createElement("div");
    footer.className = `home-game-reports ${agg ? `has-reports is-tier-${agg.dominantTier}` : "is-empty"}`;

    const infoRow = document.createElement("div");
    infoRow.className = "home-game-reports-info";

    const statusWrap = document.createElement("span");
    statusWrap.className = "home-game-reports-status";

    const statusDot = document.createElement("span");
    statusDot.className = "home-game-reports-dot";
    statusDot.setAttribute("aria-hidden", "true");

    const statusLabel = document.createElement("span");
    statusLabel.className = "home-game-reports-label";

    const rightWrap = document.createElement("div");
    rightWrap.className = "home-game-reports-right";

    const countEl = document.createElement("span");
    countEl.className = "home-game-reports-count";

    const breakdownEl = document.createElement("span");
    breakdownEl.className = "home-game-reports-breakdown";
    breakdownEl.setAttribute("aria-hidden", "true");

    const meter = document.createElement("div");
    meter.className = `home-game-reports-meter${agg ? "" : " is-empty"}`;
    meter.setAttribute("aria-hidden", "true");

    if (agg) {
        const { playable_60, playable_30, low_fps, crash } = agg.counts;
        const reportWord = agg.total === 1 ? "report" : "reports";

        const labelFull = document.createElement("span");
        labelFull.className = "home-game-reports-text-full";
        labelFull.textContent = `${agg.playablePct}% playable`;

        const labelShort = document.createElement("span");
        labelShort.className = "home-game-reports-text-short";
        labelShort.textContent = `${agg.playablePct}%`;

        statusLabel.append(labelFull, labelShort);

        const countFull = document.createElement("span");
        countFull.className = "home-game-reports-text-full";
        countFull.textContent = `${agg.total} ${reportWord}`;

        const countShort = document.createElement("span");
        countShort.className = "home-game-reports-text-short";
        countShort.textContent = `${agg.total}`;

        countEl.append(countFull, countShort);

        const breakdownParts = [];
        if (playable_60 > 0) breakdownParts.push(`${playable_60} at 60fps`);
        if (playable_30 > 0) breakdownParts.push(`${playable_30} at 30fps`);
        if (low_fps > 0) breakdownParts.push(`${low_fps} low FPS`);
        if (crash > 0) breakdownParts.push(`${crash} crash`);

        const detailText = `${agg.playablePct}% playable (${agg.total} ${reportWord}): ${breakdownParts.join(", ")}`;
        footer.title = detailText;
        footer.setAttribute("aria-label", `Compatibility reports: ${detailText}`);

        const segments = [
            { cls: "is-playable-60", count: playable_60, label: "60fps" },
            { cls: "is-playable-30", count: playable_30, label: "30fps" },
            { cls: "is-low-fps", count: low_fps, label: "low" },
            { cls: "is-crash", count: crash, label: "crash" },
        ];
        for (const seg of segments) {
            if (seg.count <= 0) continue;
            const segEl = document.createElement("span");
            segEl.className = `home-game-reports-seg ${seg.cls}`;
            segEl.style.width = `${(seg.count / agg.total) * 100}%`;
            meter.appendChild(segEl);

            const chip = document.createElement("span");
            chip.className = `home-game-reports-legend-item ${seg.cls}`;
            const chipDot = document.createElement("span");
            chipDot.className = "home-game-reports-legend-dot";
            const chipText = document.createElement("span");
            chipText.className = "home-game-reports-legend-text";
            chipText.textContent = `${seg.label} ${seg.count}`;
            chip.append(chipDot, chipText);
            breakdownEl.appendChild(chip);
        }
    } else {
        const labelFull = document.createElement("span");
        labelFull.className = "home-game-reports-text-full";
        labelFull.textContent = "No reports yet";

        const labelShort = document.createElement("span");
        labelShort.className = "home-game-reports-text-short";
        labelShort.textContent = "No reports";

        statusLabel.append(labelFull, labelShort);
        footer.title = "No compatibility reports yet";
        footer.setAttribute("aria-label", "No compatibility reports yet");
    }

    statusWrap.append(statusDot, statusLabel);
    rightWrap.append(countEl);
    if (agg) {
        rightWrap.append(breakdownEl);
    }
    infoRow.append(statusWrap, rightWrap);
    footer.append(infoRow, meter);
    return footer;
}

export function updateHomeCardCompat(cardElement, game, compatMap) {
    if (!cardElement || !game) return;
    const agg = getGameCompatibilityAggregate(game, compatMap);
    const existing = cardElement.querySelector(".home-game-reports");
    const replacement = createCardReportsBar(agg);
    if (existing) {
        existing.replaceWith(replacement);
    } else {
        const mainPane =
            cardElement.querySelector(".home-game-main") ||
            cardElement.querySelector(".home-game-link");
        if (mainPane) mainPane.appendChild(replacement);
    }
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

    const sortMode = String(options.sortMode || "").trim();
    const showPortsSummary = options.showPort !== false;
    const activityPort =
        showPortsSummary && (sortMode === "added" || sortMode === "updated")
            ? options.hasScopedPortFilter && port
                ? port
                : getActivityPortForSort(game, port, sortMode)
            : null;
    const unreadNotification = getUnreadNotificationForGame(game?.slug);
    const focusPortId =
        String(activityPort?.portId || "").trim() ||
        resolveNotificationPortId(game, unreadNotification);

    const link = document.createElement("a");
    link.className = "home-game-link";
    const gameUrl = new URL("./", window.location.href);
    gameUrl.searchParams.set("game", game.slug);
    if (focusPortId) {
        gameUrl.searchParams.set("port", focusPortId);
    }
    if (options.returnUrl && options.returnUrl !== "./") {
        gameUrl.searchParams.set("return", options.returnUrl);
    }
    link.href = gameUrl.href;

    const coverContainer = document.createElement("div");
    coverContainer.className = "home-game-cover-container";

    const coverUrl = String(game.coverUrl || "").trim();

    let ambientLayer = null;

    if (isRenderableCoverUrl(coverUrl)) {
        ambientLayer = document.createElement("div");
        ambientLayer.className = "home-game-ambient-layer";
        ambientLayer.setAttribute("aria-hidden", "true");
        element.appendChild(ambientLayer);

        const cover = document.createElement("img");
        cover.className = "home-game-cover";
        cover.alt = `${game.name} cover`;
        cover.loading = options.loading === "eager" ? "eager" : "lazy";
        cover.fetchPriority = options.loading === "eager" ? "high" : "low";
        cover.decoding = "async";
        cover.referrerPolicy = "no-referrer";
        const GRID_COVER_TARGET_RATIO = 130 / 183;
        const syncAmbientCover = () => {
            if (!ambientLayer || !ambientLayer.isConnected) return;
            const resolvedSrc = cover.currentSrc || cover.src;
            if (!resolvedSrc) return;
            if (ambientLayer.childElementCount > 0) return;
            const ambientImg = document.createElement("img");
            ambientImg.className = "home-game-ambient";
            ambientImg.alt = "";
            ambientImg.decoding = "async";
            ambientImg.referrerPolicy = "no-referrer";
            ambientImg.setAttribute("aria-hidden", "true");
            ambientImg.addEventListener(
                "load",
                () => ambientImg.classList.add("is-loaded"),
                { once: true }
            );
            ambientImg.addEventListener(
                "error",
                () => {
                    ambientImg.remove();
                    ambientLayer?.remove();
                    ambientLayer = null;
                },
                { once: true }
            );
            ambientImg.src = resolvedSrc;
            ambientLayer.appendChild(ambientImg);
            if (ambientImg.complete && ambientImg.naturalWidth > 0) {
                ambientImg.classList.add("is-loaded");
            }
        };
        const markLoaded = () => {
            const imgRatio =
                cover.naturalWidth > 0 && cover.naturalHeight > 0
                    ? cover.naturalWidth / cover.naturalHeight
                    : 0;
            const isWiderThanFrame = imgRatio > GRID_COVER_TARGET_RATIO * 1.02;

            coverContainer.classList.toggle("is-cover-contain", isWiderThanFrame);
            coverContainer.classList.toggle("is-cover-crop", !isWiderThanFrame);
            coverContainer.classList.add("is-loaded");
            syncAmbientCover();
        };
        cover.addEventListener("load", markLoaded, { once: true });

        coverContainer.appendChild(cover);

        loadOptimizedCoverImage(cover, coverUrl, () => {
            cover.remove();
            ambientLayer?.remove();
            ambientLayer = null;
            coverContainer.classList.remove(
                "is-loaded",
                "is-cover-contain",
                "is-cover-crop"
            );
            coverContainer.classList.add("cover-unavailable");
        }, 640);

        if (cover.complete && cover.naturalWidth > 0) {
            markLoaded();
        }
    } else {
        coverContainer.classList.add("cover-unavailable");
    }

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

    const headerRow = document.createElement("div");
    headerRow.className = "home-game-header-row";

    const name = document.createElement("span");
    name.className = "home-game-name";
    name.textContent = game.name;
    headerRow.appendChild(name);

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
            const uniqueShortPlatforms = [
                ...new Set(
                    (Array.isArray(game?.platforms) && game.platforms.length > 0
                        ? game.platforms
                        : [primaryPlatform || platformLabel]
                    )
                        .map((p) => getShortPlatformLabel(p) || String(p || "").trim())
                        .filter(Boolean)
                ),
            ];
            platformShort.textContent =
                uniqueShortPlatforms.length <= 2
                    ? uniqueShortPlatforms.join(" · ")
                    : `${uniqueShortPlatforms[0]} · ${uniqueShortPlatforms[1]} +${uniqueShortPlatforms.length - 2}`;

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

    const bestRating = showPortsSummary
        ? getBestPortRating(game, options.ratings, options.resolvePortRating)
        : null;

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

        content.appendChild(portRow);
    }

    const activityRowNode = (() => {
        if (!showPortsSummary || (sortMode !== "added" && sortMode !== "updated") || !activityPort) {
            return null;
        }
        const isAddedMode = sortMode === "added";
        const activityPortLabel = getPortDisplayName(activityPort);
        const activityRow = document.createElement("div");
        activityRow.className = `home-game-activity-row ${
            isAddedMode ? "is-added" : "is-updated"
        }`;
        activityRow.title = isAddedMode
            ? `New port: ${activityPortLabel}`
            : `Updated: ${activityPortLabel}`;

        const activityPrefix = document.createElement("span");
        activityPrefix.className = "home-game-activity-label";
        activityPrefix.textContent = isAddedMode ? "New" : "Updated";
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
                createSourceIcon(activitySource.key, 12)
            );
            activityRow.appendChild(activitySourceEl);
        }

        const activityPortName = document.createElement("span");
        activityPortName.className = "home-game-activity-port";
        activityPortName.textContent = activityPortLabel;
        activityRow.appendChild(activityPortName);

        const activityArrow = document.createElement("span");
        activityArrow.className = "home-game-activity-arrow";
        activityArrow.setAttribute("aria-hidden", "true");
        activityArrow.textContent = "→";
        activityRow.appendChild(activityArrow);

        return activityRow;
    })();

    if (activityRowNode) {
        content.appendChild(activityRowNode);
    }

    const mainPane = document.createElement("div");
    mainPane.className = "home-game-main";
    mainPane.appendChild(content);

    const compatAggregate = showPortsSummary
        ? getGameCompatibilityAggregate(game, options.compatibility)
        : null;
    const reportsBar = showPortsSummary
        ? createCardReportsBar(compatAggregate)
        : null;

    if (reportsBar) {
        mainPane.appendChild(reportsBar);
    }

    const body = document.createElement("div");
    body.className = "home-game-body";
    body.append(coverContainer, mainPane);

    link.appendChild(body);
    element.appendChild(link);

    const showFavoriteButton = options.showFavorite !== false && Boolean(game?.slug);
    if (showPortsSummary || showFavoriteButton) {
        const topActions = document.createElement("div");
        topActions.className = "home-game-top-actions";

        if (showPortsSummary) {
            topActions.appendChild(createCardRatingElement(bestRating));
        }

        if (showFavoriteButton) {
            const favoriteButton = createFavoriteButton(game, {
                variant: "card",
                iconSize: 16,
            });
            topActions.appendChild(favoriteButton);
        }

        element.appendChild(topActions);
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
