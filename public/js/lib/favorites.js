/*
 * NAPL — LOCAL FAVORITES STORE & HEART BUTTON COMPONENT
 */

const FAVORITES_STORAGE_KEY = "napl_favorites_v1";

let activeScope = ""; // "" for guest, "user:<id>" for signed-in account

function normalizeScope(userId) {
    const clean = String(userId || "").trim();
    return clean ? `user:${clean}` : "";
}

function getFavoritesStorageKey(scope = activeScope) {
    return scope ? `${FAVORITES_STORAGE_KEY}:${scope}` : FAVORITES_STORAGE_KEY;
}

function normalizeSlug(gameOrSlug) {
    if (!gameOrSlug) return "";
    const raw =
        typeof gameOrSlug === "string"
            ? gameOrSlug
            : gameOrSlug.slug || gameOrSlug.name || "";
    return String(raw).trim().toLowerCase();
}

function readStoredFavorites(storageKey = getFavoritesStorageKey()) {
    try {
        const raw = localStorage.getItem(storageKey);
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) return [];
        const seen = new Set();
        const result = [];
        for (const item of parsed) {
            const slug = normalizeSlug(item);
            if (!slug || seen.has(slug)) continue;
            seen.add(slug);
            result.push(slug);
        }
        return result;
    } catch {
        return [];
    }
}

function writeStoredFavorites(slugs, storageKey = getFavoritesStorageKey()) {
    try {
        localStorage.setItem(storageKey, JSON.stringify(slugs));
    } catch {
        // Ignore storage write errors (private mode / quota)
    }
}

let favoriteOrder = readStoredFavorites();
let favoriteSet = new Set(favoriteOrder);
const listeners = new Set();

function syncAllRenderedFavoriteButtons(changedSlug = "") {
    if (typeof document === "undefined") return;
    const selector = changedSlug
        ? `[data-favorite-slug="${CSS.escape ? CSS.escape(changedSlug) : changedSlug}"]`
        : "[data-favorite-slug]";
    document.querySelectorAll(selector).forEach((button) => {
        const slug = normalizeSlug(button.dataset.favoriteSlug);
        if (!slug) return;
        const name = button.dataset.favoriteName || "this game";
        syncFavoriteButtonState(button, favoriteSet.has(slug), name);
    });
}

function notifyListeners(changedSlug = "") {
    syncAllRenderedFavoriteButtons(changedSlug);
    const snapshot = [...favoriteOrder];
    for (const listener of listeners) {
        try {
            listener(snapshot, changedSlug);
        } catch (error) {
            console.error("NAPL: favorite listener failed.", error);
        }
    }
}

if (typeof window !== "undefined") {
    window.addEventListener("storage", (event) => {
        if (event.key !== getFavoritesStorageKey()) return;
        favoriteOrder = readStoredFavorites();
        favoriteSet = new Set(favoriteOrder);
        notifyListeners("");
    });
}

export function setFavoritesScope(userId = "") {
    const nextScope = normalizeScope(userId);
    if (nextScope === activeScope) return false;
    activeScope = nextScope;
    favoriteOrder = readStoredFavorites();
    favoriteSet = new Set(favoriteOrder);
    notifyListeners("");
    return true;
}

export function getFavoritesScope() {
    return activeScope;
}

export function getGuestFavoriteSlugs() {
    return readStoredFavorites(FAVORITES_STORAGE_KEY);
}

export function syncFavoritesFromStorage() {
    favoriteOrder = readStoredFavorites();
    favoriteSet = new Set(favoriteOrder);
    notifyListeners("");
}

export function getFavoriteSlugs() {
    return [...favoriteOrder];
}

export function getFavoriteCount(catalogGames = null) {
    if (Array.isArray(catalogGames) && catalogGames.length > 0) {
        let count = 0;
        for (const game of catalogGames) {
            if (isFavoriteGame(game)) count += 1;
        }
        return count;
    }
    return favoriteSet.size;
}

export function isFavoriteGame(gameOrSlug) {
    const slug = normalizeSlug(gameOrSlug);
    return slug ? favoriteSet.has(slug) : false;
}

export function toggleFavoriteGame(gameOrSlug) {
    const slug = normalizeSlug(gameOrSlug);
    if (!slug) return false;

    let nextState = false;
    if (favoriteSet.has(slug)) {
        favoriteSet.delete(slug);
        favoriteOrder = favoriteOrder.filter((item) => item !== slug);
        nextState = false;
    } else {
        favoriteSet.add(slug);
        favoriteOrder = [slug, ...favoriteOrder];
        nextState = true;
    }

    writeStoredFavorites(favoriteOrder);
    notifyListeners(slug);
    return nextState;
}

export function replaceFavoriteSlugs(slugs = []) {
    const seen = new Set();
    const next = [];
    for (const item of Array.isArray(slugs) ? slugs : []) {
        const slug = normalizeSlug(item);
        if (!slug || seen.has(slug)) continue;
        seen.add(slug);
        next.push(slug);
    }
    favoriteOrder = next;
    favoriteSet = new Set(next);
    writeStoredFavorites(favoriteOrder);
    notifyListeners("");
}

export function subscribeFavorites(listener) {
    if (typeof listener !== "function") return () => {};
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

export function createFavoriteHeartIcon(size = 17) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("class", "favorite-heart-icon");
    svg.setAttribute("width", String(size));
    svg.setAttribute("height", String(size));
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "2.1");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("aria-hidden", "true");

    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute(
        "d",
        "M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"
    );
    svg.appendChild(path);
    return svg;
}

export function syncFavoriteButtonState(button, isFavorited, gameName = "this game") {
    if (!button) return;
    button.classList.toggle("is-favorited", Boolean(isFavorited));
    button.setAttribute("aria-pressed", String(Boolean(isFavorited)));
    const label = isFavorited
        ? `Remove ${gameName} from favorites`
        : `Add ${gameName} to favorites`;
    button.setAttribute("aria-label", label);
    button.title = isFavorited ? "Remove from favorites" : "Add to favorites";
}

export function createFavoriteButton(game, options = {}) {
    const { variant = "card", iconSize = 17 } = options;
    const slug = normalizeSlug(game);
    const gameName = String(game?.name || "this game").trim() || "this game";

    const button = document.createElement("button");
    button.type = "button";
    button.className = `favorite-heart-button favorite-heart-button--${variant}`;
    button.dataset.favoriteSlug = slug;
    button.dataset.favoriteName = gameName;

    button.appendChild(createFavoriteHeartIcon(iconSize));
    syncFavoriteButtonState(button, isFavoriteGame(slug), gameName);

    button.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();

        const isNowFav = toggleFavoriteGame(slug);
        if (isNowFav) {
            button.classList.remove("is-popping");
            void button.offsetWidth;
            button.classList.add("is-popping");
            button.addEventListener(
                "animationend",
                () => button.classList.remove("is-popping"),
                { once: true }
            );
        }
    });

    return button;
}
