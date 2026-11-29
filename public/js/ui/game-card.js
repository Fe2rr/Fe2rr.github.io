/*
 * NAPL — GAME CARD COMPONENT
 */

import { loadOptimizedCoverImage } from "../lib/cover-fallback.js";
import {
    clearHeroViewTransitions,
    normalizePlatformLabel,
    normalizeYearValue,
} from "../lib/helpers.js";
import { createPlatformIcon } from "./platform-icons.js";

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

export function createHomeGameCard(game, port, options = {}) {
    const element = document.createElement("a");
    element.className = "home-game";
    const gameUrl = new URL("./", window.location.href);
    gameUrl.searchParams.set("game", game.slug);
    if (options.returnUrl && options.returnUrl !== "./") {
        gameUrl.searchParams.set("return", options.returnUrl);
    }
    element.href = gameUrl.href;

    const backdropImg = document.createElement("img");
    backdropImg.className = "home-game-backdrop";
    backdropImg.alt = "";
    backdropImg.setAttribute("aria-hidden", "true");
    backdropImg.decoding = "async";
    backdropImg.referrerPolicy = "no-referrer";

    const syncBackdrop = (src) => {
        if (src) {
            backdropImg.src = src;
            backdropImg.classList.add("is-loaded");
        } else {
            backdropImg.classList.remove("is-loaded");
            backdropImg.removeAttribute("src");
        }
    };

    const coverContainer = document.createElement("div");
    coverContainer.className = "home-game-cover-container";

    const coverUrl = String(game.coverUrl || "").trim();

    if (/^https?:\/\/\S+$/i.test(coverUrl)) {
        const cover = document.createElement("img");
        cover.className = "home-game-cover";
        cover.alt = `${game.name} cover`;
        cover.loading = options.loading === "eager" ? "eager" : "lazy";
        cover.fetchPriority = options.loading === "eager" ? "high" : "low";
        cover.decoding = "async";
        cover.referrerPolicy = "no-referrer";
        const markLoaded = () => {
            coverContainer.classList.add("is-loaded");
            syncBackdrop(cover.currentSrc || cover.src);
        };
        cover.addEventListener("load", markLoaded, { once: true });

        coverContainer.appendChild(cover);

        loadOptimizedCoverImage(cover, coverUrl, () => {
            cover.remove();
            coverContainer.classList.remove("is-loaded");
            coverContainer.classList.add("cover-unavailable");
            syncBackdrop("");
        }, 180);

        if (cover.complete && cover.naturalWidth > 0) {
            markLoaded();
        }
    } else {
        coverContainer.classList.add("cover-unavailable");
    }

    const content = document.createElement("div");
    content.className = "home-game-content";

    if (Number.isFinite(options.rank)) {
        const rank = document.createElement("span");
        rank.className = "home-game-rank";
        rank.textContent = `#${options.rank}`;
        content.appendChild(rank);
    }

    const name = document.createElement("span");
    name.className = "home-game-name";
    name.textContent = game.name;
    content.appendChild(name);

    const platformLabel = getGamePlatformLabel(game, port);
    const primaryPlatform = normalizePlatformLabel(
        (Array.isArray(game?.platforms) && game.platforms[0]) ||
            game?.platform ||
            port?.platform ||
            platformLabel
    );
    const rawYear = game.year || port?.year;
    const yearDisplay =
        normalizeYearValue(rawYear) || String(rawYear || "").trim();

    if (platformLabel || yearDisplay) {
        const metaRow = document.createElement("div");
        metaRow.className = "home-game-meta-row";

        if (platformLabel) {
            const platformBadge = document.createElement("span");
            platformBadge.className = "home-game-platform";

            const emblem = document.createElement("span");
            emblem.className = "home-game-platform-emblem";
            emblem.setAttribute("aria-hidden", "true");
            emblem.appendChild(
                createPlatformIcon(primaryPlatform || platformLabel)
            );

            const platformText = document.createElement("span");
            platformText.className = "home-game-platform-name";
            platformText.textContent = platformLabel;

            platformBadge.append(emblem, platformText);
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

    if (options.showPort !== false) {
        const portName = document.createElement("span");
        portName.className = "home-game-port";
        portName.textContent = getPortDisplayName(port);
        content.appendChild(portName);
    }

    element.append(backdropImg, coverContainer, content);

    const reducedMotionQuery = window.matchMedia?.(
        "(prefers-reduced-motion: reduce)"
    );

    element.addEventListener("pointermove", (event) => {
        if (reducedMotionQuery?.matches) return;
        const rect = element.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        const x = ((event.clientX - rect.left) / rect.width) * 100;
        const y = ((event.clientY - rect.top) / rect.height) * 100;
        element.style.setProperty("--spot-x", `${x.toFixed(1)}%`);
        element.style.setProperty("--spot-y", `${y.toFixed(1)}%`);
    });

    element.addEventListener("pointerleave", () => {
        element.style.removeProperty("--spot-x");
        element.style.removeProperty("--spot-y");
    });

    element.addEventListener("click", (event) => {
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
