/*
 * NAPL — SIDE MENU & PAGE NAVIGATION COMPONENT
 *
 * Shared across NAPL SPA views.
 */

import {
    normalizeText,
    normalizePlatformLabel,
    isMultiGameAppsPlatform,
} from "../lib/helpers.js";
import { SIDE_MENU_LINKS } from "../lib/config.js?v=2";
import { getFavoriteCount, subscribeFavorites } from "../lib/favorites.js?v=2";
import { createPlatformIcon } from "./platform-icons.js";

const SVG_NS = "http://www.w3.org/2000/svg";

function createPlatformGroupIcon(group) {
    const key = normalizeText(group);
    if (key === "desktop") return createPlatformIcon("desktop");
    if (key === "mobile") return createPlatformIcon("mobile");
    if (key === "nintendo") return createPlatformIcon("switch");
    if (key === "sega") return createPlatformIcon("dreamcast");
    if (key === "sony") return createPlatformIcon("playstation");
    if (key === "xbox") return createPlatformIcon("xbox");
    return createPlatformIcon("generic");
}

function createCommunityIcon(iconKey) {
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("width", "15");
    svg.setAttribute("height", "15");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");

    if (iconKey === "reddit") {
        svg.setAttribute("fill", "currentColor");
        const path = document.createElementNS(SVG_NS, "path");
        path.setAttribute(
            "d",
            "M12 2a10 10 0 1 0 10 10A10 10 0 0 0 12 2Zm5.8 11.4a1.45 1.45 0 0 1-.48 1.07c.04.22.06.45.06.68 0 2.52-2.93 4.57-6.54 4.57-3.61 0-6.54-2.05-6.54-4.57 0-.23.02-.45.06-.67a1.45 1.45 0 0 1 1.66-2.36 7.5 7.5 0 0 1 4.46-1.45l.85-3.98a.36.36 0 0 1 .43-.28l2.75.58a1.05 1.05 0 1 1-.16.72l-2.42-.51-.75 3.5a7.45 7.45 0 0 1 4.4 1.44 1.45 1.45 0 0 1 2.24 1.26ZM9.65 13.1a1.05 1.05 0 1 0 0 2.1 1.05 1.05 0 0 0 0-2.1Zm4.7 0a1.05 1.05 0 1 0 0 2.1 1.05 1.05 0 0 0 0-2.1Zm-4.96 3.55a.38.38 0 0 1 .53 0c.63.61 1.49.91 2.08.91s1.45-.3 2.08-.91a.38.38 0 1 1 .53.54c-.77.75-1.78 1.12-2.61 1.12s-1.84-.37-2.61-1.12a.38.38 0 0 1 0-.54Z"
        );
        svg.appendChild(path);
        return svg;
    }

    if (iconKey === "contact") {
        svg.setAttribute("fill", "none");
        svg.setAttribute("stroke", "currentColor");
        svg.setAttribute("stroke-width", "2");
        svg.setAttribute("stroke-linecap", "round");
        svg.setAttribute("stroke-linejoin", "round");
        const path = document.createElementNS(SVG_NS, "path");
        path.setAttribute(
            "d",
            "M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"
        );
        svg.appendChild(path);
        return svg;
    }

    if (iconKey === "discord") {
        svg.setAttribute("fill", "currentColor");
        const path = document.createElementNS(SVG_NS, "path");
        path.setAttribute(
            "d",
            "M19.27 5.33A16.9 16.9 0 0 0 15.1 4a12.5 12.5 0 0 0-.54 1.11 15.6 15.6 0 0 0-5.12 0A12.5 12.5 0 0 0 8.9 4a16.9 16.9 0 0 0-4.18 1.33C2.08 9.33 1.36 13.23 1.72 17.08a17.1 17.1 0 0 0 5.12 2.61 12.8 12.8 0 0 0 1.1-1.8 11 11 0 0 1-1.73-.84c.14-.1.28-.21.42-.32a12.1 12.1 0 0 0 10.74 0c.14.11.28.22.42.32-.55.33-1.14.62-1.74.84.32.64.69 1.24 1.1 1.8a17 17 0 0 0 5.12-2.61c.43-4.46-.73-8.33-2.99-11.75ZM8.68 14.72c-1 0-1.82-.93-1.82-2.07s.8-2.08 1.82-2.08 1.84.93 1.82 2.08c0 1.14-.81 2.07-1.82 2.07Zm6.64 0c-1 0-1.82-.93-1.82-2.07s.8-2.08 1.82-2.08 1.84.93 1.82 2.08c0 1.14-.81 2.07-1.82 2.07Z"
        );
        svg.appendChild(path);
        return svg;
    }

    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "2");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    const circle = document.createElementNS(SVG_NS, "circle");
    circle.setAttribute("cx", "12");
    circle.setAttribute("cy", "12");
    circle.setAttribute("r", "9");
    const hLine = document.createElementNS(SVG_NS, "path");
    hLine.setAttribute("d", "M3.6 9h16.8M3.6 15h16.8");
    const vArc = document.createElementNS(SVG_NS, "path");
    vArc.setAttribute("d", "M12 3a13.5 13.5 0 0 0 0 18 13.5 13.5 0 0 0 0-18Z");
    svg.append(circle, hLine, vArc);
    return svg;
}

function getPlatformGroup(platform) {
    const normalized = normalizeText(platform);

    if (normalized === "others" || normalized === "other") {
        return "Others";
    }

    if (
        normalized === "pc" ||
        normalized.startsWith("pc ") ||
        normalized.startsWith("pc (") ||
        normalized === "ms-dos" ||
        normalized === "msdos" ||
        normalized === "dos" ||
        normalized.includes("ms-dos")
    ) {
        return "Desktop";
    }

    if (
        normalized.includes("android") ||
        normalized === "ios" ||
        normalized.startsWith("ios ") ||
        normalized.includes("iphone") ||
        normalized.includes("ipad") ||
        normalized.includes("shield") ||
        normalized.includes("nvidia") ||
        normalized === "java" ||
        normalized.startsWith("java ") ||
        normalized.includes("j2me")
    ) {
        return "Mobile";
    }

    if (
        normalized.includes("playstation") ||
        normalized.includes("sony") ||
        /\bps[1-5p]\b/.test(normalized) ||
        normalized.includes("vita")
    ) {
        return "Sony";
    }

    if (normalized.includes("sega")) {
        return "Sega";
    }

    if (normalized.startsWith("xbox")) {
        return "Xbox";
    }

    if (
        normalized.includes("nintendo") ||
        normalized.includes("game boy") ||
        normalized.includes("gameboy") ||
        normalized.includes("gamecube") ||
        normalized === "nes"
    ) {
        return "Nintendo";
    }

    return "Others";
}

function getGroupPlatformSortRank(group, platform) {
    const normalized = normalizeText(platform);

    if (group === "Desktop") {
        if (normalized === "pc" || normalized.startsWith("pc ") || normalized.startsWith("pc (")) return 0;
        if (normalized === "ms-dos" || normalized === "msdos" || normalized === "dos" || normalized.includes("ms-dos")) return 1;
        return 2;
    }

    if (group === "Mobile") {
        if (normalized.includes("android")) return 0;
        if (normalized === "ios" || normalized.startsWith("ios ") || normalized.includes("iphone") || normalized.includes("ipad")) return 1;
        if (normalized.includes("shield") || normalized.includes("nvidia")) return 2;
        if (normalized === "java" || normalized.startsWith("java ") || normalized.includes("j2me")) return 3;
        return 4;
    }

    if (group === "Sega") {
        if (normalized.includes("master system")) return 0;
        if (normalized.includes("mega drive") || normalized.includes("genesis")) return 1;
        if (normalized.includes("saturn")) return 2;
        if (normalized.includes("dreamcast")) return 3;
        return 4;
    }

    return 0;
}

function getPlatformPortCounts(games) {
    const counts = new Map();

    for (const game of Array.isArray(games) ? games : []) {
        const ports = Array.isArray(game?.ports) ? game.ports : [];
        if (ports.length === 0) continue;

        const gamePlatforms =
            Array.isArray(game?.platforms) && game.platforms.length > 0
                ? game.platforms
                : game?.platform
                  ? [game.platform]
                  : [];

        const uniqueGamePlatformKeys = new Set();
        for (const raw of gamePlatforms) {
            const label = normalizePlatformLabel(raw);
            const key = normalizeText(label);
            if (key && !isMultiGameAppsPlatform(label)) {
                uniqueGamePlatformKeys.add(key);
            }
        }

        if (uniqueGamePlatformKeys.size > 0) {
            for (const key of uniqueGamePlatformKeys) {
                counts.set(key, (counts.get(key) || 0) + ports.length);
            }
        } else {
            for (const port of ports) {
                const label = normalizePlatformLabel(port?.platform);
                const key = normalizeText(label);
                if (!key || isMultiGameAppsPlatform(label)) continue;
                counts.set(key, (counts.get(key) || 0) + 1);
            }
        }
    }

    return counts;
}

function getUniquePlatforms(platformOrder, games) {
    const unique = new Map();

    const source =
        Array.isArray(platformOrder) && platformOrder.length > 0
            ? platformOrder
            : (games || []).flatMap((g) => g.platforms || []);

    for (const raw of source) {
        const platform = normalizePlatformLabel(raw);
        if (!platform) continue;

        const key = normalizeText(platform);
        if (isMultiGameAppsPlatform(platform)) continue;

        if (!unique.has(key)) {
            unique.set(key, platform);
        }
    }

    return Array.from(unique.values());
}

export function initNavigation(options = {}) {
    const {
        onGoHome = null,
        onSelectAllGames = null,
        onSelectCategory = null,
        onSelectPlatform = null,
        onOpenCompatibility = null,
        onBeforeOpenMenu = null,
        onActionResetSearch = null,
    } = options;

    const menuButton = document.getElementById("menu-button");
    const menuClose = document.getElementById("menu-close");
    const sideMenu = document.getElementById("side-menu");
    const menuOverlay = document.getElementById("menu-overlay");
    const platformList = document.getElementById("platform-list");
    const sideMenuLinks = document.getElementById("side-menu-links");
    const allGamesButton = document.getElementById("all-games-button");
    const favoritesMenuButton = document.getElementById("favorites-menu-button");
    const favoritesMenuCount = document.getElementById("favorites-menu-count");
    const checkCompatibilityLink = document.getElementById("check-compatibility-link");
    const homeButton = document.getElementById("home-button");

    let openGroups = new Set();
    let knownCatalogGames = null;
    let activeNavState = {
        category: "all-games",
        platform: "",
        page: "home",
    };

    function syncFavoritesMenuCount() {
        if (!favoritesMenuCount) return;
        const count = getFavoriteCount(knownCatalogGames);
        favoritesMenuCount.textContent = count.toLocaleString("en-US");
        favoritesMenuCount.classList.toggle("has-favorites", count > 0);
        favoritesMenuCount.setAttribute(
            "aria-label",
            `${count} ${count === 1 ? "favorite game" : "favorite games"}`
        );
    }

    function applyActiveNavState() {
        const { category, platform, page } = activeNavState;
        const activePlatformKey = normalizeText(platform);
        const isHome = page === "home";

        const toggleActive = (el, isActive) => {
            if (!el) return;
            el.classList.toggle("is-active", isActive);
            if (isActive) {
                el.setAttribute("aria-current", "page");
            } else {
                el.removeAttribute("aria-current");
            }
        };

        toggleActive(favoritesMenuButton, isHome && category === "favorites");
        toggleActive(checkCompatibilityLink, page === "compatibility");
        toggleActive(
            allGamesButton,
            isHome && category === "all-games" && !activePlatformKey
        );

        document
            .querySelectorAll("#side-menu [data-category]:not(#favorites-menu-button)")
            .forEach((btn) => {
                const btnCategory = btn.dataset.category || "";
                toggleActive(
                    btn,
                    isHome && btnCategory === category && !activePlatformKey
                );
            });

        if (platformList) {
            platformList
                .querySelectorAll(".platform-sub-button[data-platform-key]")
                .forEach((btn) => {
                    toggleActive(
                        btn,
                        isHome &&
                            Boolean(activePlatformKey) &&
                            btn.dataset.platformKey === activePlatformKey
                    );
                });
        }
    }

    function setActiveCategory(category, { platform = "", page = "home" } = {}) {
        activeNavState = {
            category: category || "all-games",
            platform: platform || "",
            page: page || "home",
        };
        applyActiveNavState();
    }

    syncFavoritesMenuCount();
    subscribeFavorites(syncFavoritesMenuCount);

    function renderCommunityLinks() {
        if (!sideMenuLinks) return;
        sideMenuLinks.replaceChildren();

        const items = Array.isArray(SIDE_MENU_LINKS) ? SIDE_MENU_LINKS : [];
        if (items.length === 0) {
            sideMenuLinks.hidden = true;
            return;
        }
        sideMenuLinks.hidden = false;

        const heading = document.createElement("h2");
        heading.className = "side-menu-section-title";
        heading.textContent = "Community & Links";

        const list = document.createElement("div");
        list.className = "side-menu-community-list";

        for (const item of items) {
            const cleanUrl = String(item?.url || "").trim();
            const isValidUrl = /^https?:\/\/\S+$/i.test(cleanUrl);
            const row = document.createElement(isValidUrl ? "a" : "div");
            row.className = `side-menu-community-link${isValidUrl ? "" : " is-pending"}`;

            if (isValidUrl) {
                row.href = cleanUrl;
                row.target = "_blank";
                row.rel = "noopener noreferrer";
                row.addEventListener("click", () => closeMenu());
            } else {
                row.setAttribute("aria-disabled", "true");
            }

            const iconBox = document.createElement("span");
            iconBox.className = "side-menu-community-icon";
            iconBox.setAttribute("aria-hidden", "true");
            iconBox.appendChild(createCommunityIcon(item?.icon));

            const textWrap = document.createElement("span");
            textWrap.className = "side-menu-community-text";

            const labelEl = document.createElement("span");
            labelEl.className = "side-menu-community-label";
            labelEl.textContent = String(item?.label || "").trim();
            textWrap.appendChild(labelEl);

            if (item?.subtitle) {
                const subEl = document.createElement("span");
                subEl.className = "side-menu-community-subtitle";
                subEl.textContent = isValidUrl
                    ? String(item.subtitle)
                    : "Link pending";
                textWrap.appendChild(subEl);
            }

            row.append(iconBox, textWrap);

            if (isValidUrl) {
                const extArrow = document.createElementNS(SVG_NS, "svg");
                extArrow.setAttribute("class", "side-menu-community-arrow");
                extArrow.setAttribute("width", "12");
                extArrow.setAttribute("height", "12");
                extArrow.setAttribute("viewBox", "0 0 24 24");
                extArrow.setAttribute("fill", "none");
                extArrow.setAttribute("stroke", "currentColor");
                extArrow.setAttribute("stroke-width", "2.2");
                extArrow.setAttribute("stroke-linecap", "round");
                extArrow.setAttribute("stroke-linejoin", "round");
                extArrow.setAttribute("aria-hidden", "true");
                const p = document.createElementNS(SVG_NS, "path");
                p.setAttribute("d", "M7 17 17 7M8 7h9v9");
                extArrow.appendChild(p);
                row.appendChild(extArrow);
            }

            list.appendChild(row);
        }

        sideMenuLinks.append(heading, list);
    }

    renderCommunityLinks();

    checkCompatibilityLink?.addEventListener("click", (event) => {
        if (
            onOpenCompatibility &&
            event.button === 0 &&
            !event.metaKey &&
            !event.ctrlKey &&
            !event.shiftKey &&
            !event.altKey
        ) {
            event.preventDefault();
            onActionResetSearch?.();
            onOpenCompatibility();
        }
        closeMenu();
    });

    const DESKTOP_RAIL_QUERY =
        typeof window !== "undefined"
            ? window.matchMedia?.("(min-width: 1080px)")
            : null;

    function syncDesktopRailAria() {
        if (!sideMenu) return;
        if (DESKTOP_RAIL_QUERY?.matches) {
            sideMenu.setAttribute("aria-hidden", "false");
            menuOverlay?.setAttribute("aria-hidden", "true");
            menuOverlay?.classList.remove("visible");
            menuButton?.setAttribute("aria-expanded", "false");
        } else if (!sideMenu.classList.contains("open")) {
            sideMenu.setAttribute("aria-hidden", "true");
        }
    }

    syncDesktopRailAria();
    DESKTOP_RAIL_QUERY?.addEventListener?.("change", syncDesktopRailAria);

    function openMenu() {
        if (DESKTOP_RAIL_QUERY?.matches) return;
        onBeforeOpenMenu?.();
        sideMenu?.classList.add("open");
        menuOverlay?.classList.add("visible");
        sideMenu?.setAttribute("aria-hidden", "false");
        menuOverlay?.setAttribute("aria-hidden", "false");
        menuButton?.setAttribute("aria-expanded", "true");
        menuClose?.focus();
    }

    function closeMenu() {
        sideMenu?.classList.remove("open");
        menuOverlay?.classList.remove("visible");
        sideMenu?.setAttribute(
            "aria-hidden",
            DESKTOP_RAIL_QUERY?.matches ? "false" : "true"
        );
        menuOverlay?.setAttribute("aria-hidden", "true");
        menuButton?.setAttribute("aria-expanded", "false");
    }

    function createPlatformMenuItem(label, portCount, onClick) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "platform-button platform-sub-button";
        button.dataset.platformKey = normalizeText(label);

        const mainSpan = document.createElement("span");
        mainSpan.className = "platform-sub-main";

        const iconSpan = document.createElement("span");
        iconSpan.className = "platform-sub-icon";
        iconSpan.setAttribute("aria-hidden", "true");
        iconSpan.appendChild(createPlatformIcon(label));

        const labelSpan = document.createElement("span");
        labelSpan.className = "platform-sub-label";
        labelSpan.textContent = label;

        mainSpan.append(iconSpan, labelSpan);
        button.appendChild(mainSpan);

        if (typeof portCount === "number" && portCount >= 0) {
            const countSpan = document.createElement("span");
            countSpan.className = "platform-sub-count";
            countSpan.textContent = portCount.toLocaleString("en-US");
            countSpan.setAttribute(
                "aria-label",
                `${portCount} ${portCount === 1 ? "port" : "ports"}`
            );
            button.appendChild(countSpan);
        }

        button.addEventListener("click", () => {
            onActionResetSearch?.();
            onClick?.();
            closeMenu();
        });
        return button;
    }

    function renderPlatforms(platformOrder, loadedGames) {
        knownCatalogGames = Array.isArray(loadedGames) ? loadedGames : null;
        syncFavoritesMenuCount();
        if (!platformList) return;

        platformList.replaceChildren();

        const platforms = getUniquePlatforms(platformOrder, loadedGames);
        const portCounts = getPlatformPortCounts(loadedGames);
        const groupOrder = [
            "Desktop",
            "Nintendo",
            "Sega",
            "Sony",
            "Xbox",
            "Mobile",
            "Others",
        ];
        const grouped = new Map(groupOrder.map((group) => [group, []]));

        for (const platform of platforms) {
            const group = getPlatformGroup(platform);
            if (!grouped.has(group)) {
                grouped.set(group, []);
                groupOrder.push(group);
            }
            grouped.get(group).push(platform);
        }

        const populatedGroups = groupOrder.filter(
            (group) => (grouped.get(group) || []).length > 0
        );

        if (populatedGroups.length === 0) {
            const msg = document.createElement("div");
            msg.className = "menu-separator";
            msg.textContent = "No platforms available";
            platformList.appendChild(msg);
            return;
        }

        // If the page loaded with ?platform=..., open its group automatically.
        const urlPlatform = new URLSearchParams(window.location.search).get("platform");
        if (urlPlatform) {
            const urlGroup = getPlatformGroup(normalizePlatformLabel(urlPlatform));
            if (populatedGroups.includes(urlGroup)) {
                openGroups.add(urlGroup);
            }
        }

        const fragment = document.createDocumentFragment();

        for (const group of populatedGroups) {
            const entries = (grouped.get(group) || [])
                .map((platform, index) => ({
                    platform,
                    index,
                    rank: getGroupPlatformSortRank(group, platform),
                }))
                .sort((a, b) => a.rank - b.rank || a.index - b.index)
                .map((item) => item.platform);
            const slug = group.toLowerCase().replace(/[^a-z0-9]+/g, "-");
            const panelId = `platform-group-panel-${slug}`;
            const isOpen = openGroups.has(group);

            const groupEl = document.createElement("div");
            groupEl.className = `platform-group${isOpen ? " is-open" : ""}`;

            const toggle = document.createElement("button");
            toggle.type = "button";
            toggle.className = "platform-group-toggle";
            toggle.setAttribute("aria-expanded", String(isOpen));
            toggle.setAttribute("aria-controls", panelId);

            const groupPortTotal = entries.reduce(
                (sum, platform) => sum + (portCounts.get(normalizeText(platform)) ?? 0),
                0
            );

            const groupMainSpan = document.createElement("span");
            groupMainSpan.className = "platform-group-main";

            const groupIconSpan = document.createElement("span");
            groupIconSpan.className = "side-menu-item-icon platform-group-icon";
            groupIconSpan.setAttribute("aria-hidden", "true");
            groupIconSpan.appendChild(createPlatformGroupIcon(group));

            const labelSpan = document.createElement("span");
            labelSpan.className = "platform-group-label";
            labelSpan.textContent = group;

            groupMainSpan.append(groupIconSpan, labelSpan);

            const metaSpan = document.createElement("span");
            metaSpan.className = "platform-group-meta";

            if (groupPortTotal > 0) {
                const totalSpan = document.createElement("span");
                totalSpan.className = "platform-group-count";
                totalSpan.textContent = groupPortTotal.toLocaleString("en-US");
                metaSpan.appendChild(totalSpan);
            }

            const arrowSpan = document.createElement("span");
            arrowSpan.className = "platform-group-arrow";
            arrowSpan.setAttribute("aria-hidden", "true");
            arrowSpan.innerHTML =
                '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>';

            metaSpan.appendChild(arrowSpan);
            toggle.append(groupMainSpan, metaSpan);

            const panel = document.createElement("div");
            panel.id = panelId;
            panel.className = "platform-group-panel";
            panel.hidden = !isOpen;

            for (const platform of entries) {
                const portCount = portCounts.get(normalizeText(platform)) ?? 0;
                panel.appendChild(
                    createPlatformMenuItem(platform, portCount, () =>
                        onSelectPlatform?.(platform)
                    )
                );
            }

            toggle.addEventListener("click", () => {
                const nextOpen = panel.hidden;
                if (nextOpen) {
                    openGroups.add(group);
                } else {
                    openGroups.delete(group);
                }
                groupEl.classList.toggle("is-open", nextOpen);
                toggle.setAttribute("aria-expanded", String(nextOpen));
                panel.hidden = !nextOpen;
            });

            groupEl.append(toggle, panel);
            fragment.appendChild(groupEl);
        }

        platformList.appendChild(fragment);
        applyActiveNavState();
    }

    menuButton?.addEventListener("click", () => {
        if (sideMenu?.classList.contains("open")) {
            closeMenu();
        } else {
            openMenu();
        }
    });

    menuClose?.addEventListener("click", closeMenu);
    menuOverlay?.addEventListener("click", closeMenu);

    document.addEventListener("keydown", (event) => {
        if (event.key === "Escape" && sideMenu?.classList.contains("open")) {
            closeMenu();
            menuButton?.focus();
        }
    });

    if (homeButton) {
        const triggerHome = () => {
            onActionResetSearch?.();
            onGoHome?.();
            closeMenu();
        };

        homeButton.addEventListener("click", triggerHome);
        homeButton.addEventListener("keydown", (event) => {
            if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                triggerHome();
            }
        });
    }

    allGamesButton?.addEventListener("click", () => {
        onActionResetSearch?.();
        onSelectAllGames?.();
        closeMenu();
    });

    document.querySelectorAll("#side-menu [data-category]").forEach((button) => {
        const category = button.dataset.category;
        if (!category) return;

        button.addEventListener("click", () => {
            onActionResetSearch?.();
            onSelectCategory?.(category);
            closeMenu();
        });
    });

    return {
        renderPlatforms,
        closeMenu,
        setActiveCategory,
    };
}
