/*
 * NAPL — FAVORITE GAME PORT NOTIFICATIONS STORE
 *
 * Tracks local snapshots of ports for favorited games and emits notifications
 * whenever a new port is added or an existing port is updated in the catalog.
 */

import {
    getFavoriteSlugs,
    isFavoriteGame,
    subscribeFavorites,
} from "./favorites.js?v=2";
import { normalizeText, parseLastUpdate } from "./helpers.js";

const SNAPSHOTS_STORAGE_KEY = "napl_favorite_snapshots_v1";
const NOTIFICATIONS_STORAGE_KEY = "napl_favorite_notifications_v1";
const BROWSER_ALERTS_STORAGE_KEY = "napl_favorite_browser_alerts_v1";
const MAX_NOTIFICATIONS = 50;

let activeScope = ""; // "" for guest, "user:<id>" for signed-in account

function normalizeScope(userId) {
    const clean = String(userId || "").trim();
    return clean ? `user:${clean}` : "";
}

function getSnapshotsStorageKey(scope = activeScope) {
    return scope ? `${SNAPSHOTS_STORAGE_KEY}:${scope}` : SNAPSHOTS_STORAGE_KEY;
}

function getNotificationsStorageKey(scope = activeScope) {
    return scope ? `${NOTIFICATIONS_STORAGE_KEY}:${scope}` : NOTIFICATIONS_STORAGE_KEY;
}

const UNKNOWN_VALUES = new Set([
    "",
    "-",
    "unknown",
    "n/a",
    "na",
    "none",
    "?",
    "tba",
    "tbd",
]);

function normalizeSlug(value) {
    return String(value ?? "").trim().toLowerCase();
}

function cleanDisplayValue(value) {
    return String(value ?? "").trim().replace(/\s+/g, " ");
}

function isMeaningfulValue(value) {
    const normalized = normalizeText(value);
    return Boolean(normalized && !UNKNOWN_VALUES.has(normalized));
}

function getPortTrackingKey(port) {
    if (!port || typeof port !== "object") return "";
    const portId = normalizeText(port.portId);
    if (portId) return `id:${portId}`;

    const project = normalizeText(port.project);
    const developer = normalizeText(port.developer);
    const platform = normalizeText(port.platform);
    const link = normalizeText(port.url || port.link);
    const fallback = `${project}|${developer}|${platform}`;
    if (project || developer || platform) {
        return `sig:${fallback}`;
    }
    return link ? `url:${link}` : "";
}

function getPortLabel(port) {
    const project = cleanDisplayValue(port?.project);
    if (project) return project;
    const developer = cleanDisplayValue(port?.developer);
    if (developer) return developer;
    const platform = cleanDisplayValue(port?.platform);
    if (platform) return `${platform} port`;
    return "Android port";
}

function buildGameSnapshot(game) {
    const portsMap = {};
    const ports = Array.isArray(game?.ports) ? game.ports : [];

    for (const port of ports) {
        const key = getPortTrackingKey(port);
        if (!key) continue;

        const version = cleanDisplayValue(port.version);
        const lastUpdate = cleanDisplayValue(port.lastUpdate);
        const existing = portsMap[key];

        if (!existing) {
            portsMap[key] = {
                project: cleanDisplayValue(port.project),
                developer: cleanDisplayValue(port.developer),
                platform: cleanDisplayValue(port.platform),
                version,
                lastUpdate,
            };
        } else {
            // Keep the freshest entry if duplicate keys exist
            const existingDate = parseLastUpdate(existing.lastUpdate);
            const nextDate = parseLastUpdate(lastUpdate);
            if (nextDate && (!existingDate || nextDate > existingDate)) {
                portsMap[key] = {
                    project: cleanDisplayValue(port.project) || existing.project,
                    developer: cleanDisplayValue(port.developer) || existing.developer,
                    platform: cleanDisplayValue(port.platform) || existing.platform,
                    version: version || existing.version,
                    lastUpdate,
                };
            }
        }
    }

    return {
        ports: portsMap,
        updatedAt: Date.now(),
    };
}

function readStoredSnapshots(storageKey = getSnapshotsStorageKey()) {
    try {
        const raw = localStorage.getItem(storageKey);
        if (!raw) return {};
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
            return {};
        }
        return parsed;
    } catch {
        return {};
    }
}

function writeStoredSnapshots(snapshots, storageKey = getSnapshotsStorageKey()) {
    try {
        localStorage.setItem(storageKey, JSON.stringify(snapshots));
    } catch {
        // Ignore storage write errors (private mode / quota)
    }
}

function readStoredNotifications(storageKey = getNotificationsStorageKey()) {
    try {
        const raw = localStorage.getItem(storageKey);
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) return [];
        return parsed
            .filter(
                (item) =>
                    item &&
                    typeof item === "object" &&
                    typeof item.id === "string" &&
                    typeof item.slug === "string"
            )
            .slice(0, MAX_NOTIFICATIONS);
    } catch {
        return [];
    }
}

function writeStoredNotifications(items, storageKey = getNotificationsStorageKey()) {
    try {
        localStorage.setItem(
            storageKey,
            JSON.stringify(items.slice(0, MAX_NOTIFICATIONS))
        );
    } catch {
        // Ignore storage write errors
    }
}

function readBrowserAlertsPreference() {
    try {
        return localStorage.getItem(BROWSER_ALERTS_STORAGE_KEY) === "1";
    } catch {
        return false;
    }
}

function writeBrowserAlertsPreference(enabled) {
    try {
        localStorage.setItem(BROWSER_ALERTS_STORAGE_KEY, enabled ? "1" : "0");
    } catch {
        // Ignore storage write errors
    }
}

let snapshots = readStoredSnapshots();
let notifications = readStoredNotifications();
let browserAlertsPref = readBrowserAlertsPreference();
let catalogBySlug = new Map();
const listeners = new Set();

function notifyListeners() {
    const items = getFavoriteNotifications();
    const unreadCount = getUnreadFavoriteNotificationCount();
    for (const listener of listeners) {
        try {
            listener(items, unreadCount);
        } catch (error) {
            console.error("NAPL: favorite notification listener failed.", error);
        }
    }
}

function isPortUpdated(prevPort, nextPort) {
    const prevVersion = cleanDisplayValue(prevPort?.version);
    const nextVersion = cleanDisplayValue(nextPort?.version);

    const versionChanged =
        isMeaningfulValue(nextVersion) &&
        normalizeText(nextVersion) !== normalizeText(prevVersion);

    const prevUpdate = cleanDisplayValue(prevPort?.lastUpdate);
    const nextUpdate = cleanDisplayValue(nextPort?.lastUpdate);
    const prevDate = parseLastUpdate(prevUpdate);
    const nextDate = parseLastUpdate(nextUpdate);

    let dateAdvanced = false;
    if (nextDate) {
        dateAdvanced = !prevDate || nextDate.getTime() > prevDate.getTime();
    } else if (
        isMeaningfulValue(nextUpdate) &&
        !prevDate &&
        normalizeText(nextUpdate) !== normalizeText(prevUpdate)
    ) {
        dateAdvanced = true;
    }

    return versionChanged || dateAdvanced;
}

function dispatchBrowserNotifications(newItems) {
    if (!Array.isArray(newItems) || newItems.length === 0) return;
    if (!isBrowserAlertsEnabled()) return;

    try {
        if (newItems.length === 1) {
            const item = newItems[0];
            const title =
                item.type === "new-port"
                    ? `New port for ${item.gameName}`
                    : `Port updated: ${item.gameName}`;
            const versionPart =
                item.type === "port-update" &&
                isMeaningfulValue(item.previousVersion) &&
                isMeaningfulValue(item.version) &&
                normalizeText(item.previousVersion) !== normalizeText(item.version)
                    ? `${item.previousVersion} → ${item.version}`
                    : isMeaningfulValue(item.version)
                      ? item.version
                      : isMeaningfulValue(item.lastUpdate)
                        ? item.lastUpdate
                        : "";
            const body = versionPart
                ? `${item.portName} · ${versionPart}`
                : item.portName;

            const notif = new Notification(title, {
                body,
                icon: "assets/images/favicon-48.png",
                tag: `napl-fav-${item.id}`,
            });
            notif.onclick = () => {
                try {
                    window.focus();
                    const url = new URL("./", window.location.href);
                    url.searchParams.set("game", item.slug);
                    window.location.assign(url.href);
                } catch {
                    // Ignore navigation errors
                }
            };
            return;
        }

        const uniqueGames = [...new Set(newItems.map((item) => item.gameName))];
        const preview = uniqueGames.slice(0, 3).join(", ");
        const suffix =
            uniqueGames.length > 3 ? ` +${uniqueGames.length - 3} more` : "";
        const notif = new Notification(
            `${newItems.length} updates for your favorite games`,
            {
                body: `${preview}${suffix}`,
                icon: "assets/images/favicon-48.png",
                tag: "napl-fav-batch",
            }
        );
        notif.onclick = () => {
            try {
                window.focus();
            } catch {
                // Ignore focus errors
            }
        };
    } catch {
        // Ignore browser notification errors
    }
}

function reconcileWithFavorites(changedSlug = "") {
    let snapshotsChanged = false;
    let notificationsChanged = false;

    const activeFavorites = new Set(getFavoriteSlugs().map(normalizeSlug));

    if (changedSlug) {
        const slug = normalizeSlug(changedSlug);
        if (activeFavorites.has(slug)) {
            const game = catalogBySlug.get(slug);
            if (game && !snapshots[slug]) {
                snapshots[slug] = buildGameSnapshot(game);
                snapshotsChanged = true;
            }
        } else {
            if (Object.prototype.hasOwnProperty.call(snapshots, slug)) {
                delete snapshots[slug];
                snapshotsChanged = true;
            }
            const nextNotifications = notifications.filter(
                (item) => normalizeSlug(item.slug) !== slug
            );
            if (nextNotifications.length !== notifications.length) {
                notifications = nextNotifications;
                notificationsChanged = true;
            }
        }
    } else {
        for (const slug of Object.keys(snapshots)) {
            if (!activeFavorites.has(normalizeSlug(slug))) {
                delete snapshots[slug];
                snapshotsChanged = true;
            }
        }
        for (const slug of activeFavorites) {
            if (!snapshots[slug] && catalogBySlug.has(slug)) {
                snapshots[slug] = buildGameSnapshot(catalogBySlug.get(slug));
                snapshotsChanged = true;
            }
        }
        const nextNotifications = notifications.filter((item) =>
            activeFavorites.has(normalizeSlug(item.slug))
        );
        if (nextNotifications.length !== notifications.length) {
            notifications = nextNotifications;
            notificationsChanged = true;
        }
    }

    if (snapshotsChanged) writeStoredSnapshots(snapshots);
    if (notificationsChanged) writeStoredNotifications(notifications);
    if (notificationsChanged || changedSlug) {
        notifyListeners();
    }
}

subscribeFavorites((_, changedSlug) => {
    reconcileWithFavorites(changedSlug);
});

if (typeof window !== "undefined") {
    window.addEventListener("storage", (event) => {
        if (event.key === getNotificationsStorageKey()) {
            notifications = readStoredNotifications();
            notifyListeners();
        } else if (event.key === getSnapshotsStorageKey()) {
            snapshots = readStoredSnapshots();
        } else if (event.key === BROWSER_ALERTS_STORAGE_KEY) {
            browserAlertsPref = readBrowserAlertsPreference();
            notifyListeners();
        }
    });
}

export function syncFavoriteNotificationsWithCatalog(games) {
    const nextMap = new Map();
    for (const game of Array.isArray(games) ? games : []) {
        const slug = normalizeSlug(game?.slug);
        if (!slug) continue;
        nextMap.set(slug, game);
    }
    catalogBySlug = nextMap;

    const activeFavorites = new Set(getFavoriteSlugs().map(normalizeSlug));
    let snapshotsChanged = false;
    let notificationsChanged = false;

    // Remove snapshots and notifications for games no longer favorited
    for (const slug of Object.keys(snapshots)) {
        if (!activeFavorites.has(normalizeSlug(slug))) {
            delete snapshots[slug];
            snapshotsChanged = true;
        }
    }

    const filteredNotifications = notifications.filter((item) =>
        activeFavorites.has(normalizeSlug(item.slug))
    );
    if (filteredNotifications.length !== notifications.length) {
        notifications = filteredNotifications;
        notificationsChanged = true;
    }

    const existingIds = new Set(notifications.map((item) => item.id));
    const newlyDetected = [];
    const now = Date.now();

    for (const slug of activeFavorites) {
        const game = catalogBySlug.get(slug);
        if (!game) continue;

        const currentSnapshot = buildGameSnapshot(game);
        const previousSnapshot = snapshots[slug];

        if (!previousSnapshot || typeof previousSnapshot.ports !== "object") {
            // Capture baseline without emitting alerts for pre-existing ports
            snapshots[slug] = currentSnapshot;
            snapshotsChanged = true;
            continue;
        }

        const prevPorts = previousSnapshot.ports || {};
        const currPorts = currentSnapshot.ports || {};
        let gameSnapshotDiffers = false;

        for (const [portKey, currPort] of Object.entries(currPorts)) {
            const prevPort = prevPorts[portKey];

            if (!prevPort) {
                gameSnapshotDiffers = true;
                const eventId = `${slug}|${portKey}|new-port|${normalizeText(currPort.version)}|${normalizeText(currPort.lastUpdate)}`;
                if (!existingIds.has(eventId)) {
                    existingIds.add(eventId);
                    newlyDetected.push({
                        id: eventId,
                        slug: game.slug,
                        gameName: String(game.name || game.slug),
                        coverUrl: String(game.coverUrl || ""),
                        portKey,
                        portName: getPortLabel(currPort),
                        developer: currPort.developer || "",
                        type: "new-port",
                        previousVersion: "",
                        version: currPort.version || "",
                        previousLastUpdate: "",
                        lastUpdate: currPort.lastUpdate || "",
                        detectedAt: now,
                        read: false,
                    });
                }
                continue;
            }

            if (isPortUpdated(prevPort, currPort)) {
                gameSnapshotDiffers = true;
                const eventId = `${slug}|${portKey}|port-update|${normalizeText(currPort.version)}|${normalizeText(currPort.lastUpdate)}`;
                if (!existingIds.has(eventId)) {
                    existingIds.add(eventId);
                    newlyDetected.push({
                        id: eventId,
                        slug: game.slug,
                        gameName: String(game.name || game.slug),
                        coverUrl: String(game.coverUrl || ""),
                        portKey,
                        portName: getPortLabel(currPort),
                        developer: currPort.developer || "",
                        type: "port-update",
                        previousVersion: prevPort.version || "",
                        version: currPort.version || "",
                        previousLastUpdate: prevPort.lastUpdate || "",
                        lastUpdate: currPort.lastUpdate || "",
                        detectedAt: now,
                        read: false,
                    });
                }
            } else if (
                prevPort.project !== currPort.project ||
                prevPort.developer !== currPort.developer ||
                prevPort.platform !== currPort.platform
            ) {
                gameSnapshotDiffers = true;
            }
        }

        if (
            !gameSnapshotDiffers &&
            Object.keys(prevPorts).length !== Object.keys(currPorts).length
        ) {
            gameSnapshotDiffers = true;
        }

        if (gameSnapshotDiffers) {
            snapshots[slug] = currentSnapshot;
            snapshotsChanged = true;
        }
    }

    if (newlyDetected.length > 0) {
        notifications = [...newlyDetected, ...notifications].slice(
            0,
            MAX_NOTIFICATIONS
        );
        notificationsChanged = true;
    }

    if (snapshotsChanged) writeStoredSnapshots(snapshots);
    if (notificationsChanged) writeStoredNotifications(notifications);

    if (newlyDetected.length > 0) {
        dispatchBrowserNotifications(newlyDetected);
    }

    notifyListeners();
    return newlyDetected;
}

export function getFavoriteNotifications() {
    return notifications.map((item) => ({ ...item }));
}

export function getUnreadFavoriteNotificationCount() {
    let count = 0;
    for (const item of notifications) {
        if (!item.read) count += 1;
    }
    return count;
}

export function getUnreadNotificationForGame(gameOrSlug) {
    const slug = normalizeSlug(
        typeof gameOrSlug === "string"
            ? gameOrSlug
            : gameOrSlug?.slug || gameOrSlug?.name
    );
    if (!slug || !isFavoriteGame(slug)) return null;

    let fallbackUpdate = null;
    for (const item of notifications) {
        if (item.read) continue;
        if (normalizeSlug(item.slug) !== slug) continue;
        if (item.type === "new-port") return { ...item };
        if (!fallbackUpdate) fallbackUpdate = { ...item };
    }
    return fallbackUpdate;
}

export function markNotificationRead(id) {
    let changed = false;
    notifications = notifications.map((item) => {
        if (item.id === id && !item.read) {
            changed = true;
            return { ...item, read: true };
        }
        return item;
    });
    if (changed) {
        writeStoredNotifications(notifications);
        notifyListeners();
    }
}

export function markGameNotificationsRead(slug) {
    const target = normalizeSlug(slug);
    if (!target) return;

    let changed = false;
    notifications = notifications.map((item) => {
        if (normalizeSlug(item.slug) === target && !item.read) {
            changed = true;
            return { ...item, read: true };
        }
        return item;
    });
    if (changed) {
        writeStoredNotifications(notifications);
        notifyListeners();
    }
}

export function markAllNotificationsRead() {
    let changed = false;
    notifications = notifications.map((item) => {
        if (!item.read) {
            changed = true;
            return { ...item, read: true };
        }
        return item;
    });
    if (changed) {
        writeStoredNotifications(notifications);
        notifyListeners();
    }
}

export function dismissNotification(id) {
    const next = notifications.filter((item) => item.id !== id);
    if (next.length !== notifications.length) {
        notifications = next;
        writeStoredNotifications(notifications);
        notifyListeners();
    }
}

export function clearAllNotifications() {
    if (notifications.length === 0) return;
    notifications = [];
    writeStoredNotifications(notifications);
    notifyListeners();
}

export function isBrowserAlertsSupported() {
    return (
        typeof window !== "undefined" &&
        typeof window.Notification === "function"
    );
}

export function getBrowserAlertsPermission() {
    if (!isBrowserAlertsSupported()) return "unsupported";
    return window.Notification.permission || "default";
}

export function isBrowserAlertsEnabled() {
    return (
        isBrowserAlertsSupported() &&
        browserAlertsPref &&
        window.Notification.permission === "granted"
    );
}

export async function toggleBrowserAlerts() {
    if (!isBrowserAlertsSupported()) {
        return { enabled: false, permission: "unsupported" };
    }

    if (isBrowserAlertsEnabled()) {
        browserAlertsPref = false;
        writeBrowserAlertsPreference(false);
        notifyListeners();
        return { enabled: false, permission: window.Notification.permission };
    }

    let permission = window.Notification.permission;
    if (permission === "default") {
        try {
            permission = await window.Notification.requestPermission();
        } catch {
            permission = window.Notification.permission;
        }
    }

    if (permission === "granted") {
        browserAlertsPref = true;
        writeBrowserAlertsPreference(true);
        notifyListeners();
        return { enabled: true, permission };
    }

    browserAlertsPref = false;
    writeBrowserAlertsPreference(false);
    notifyListeners();
    return { enabled: false, permission };
}

export function subscribeFavoriteNotifications(listener) {
    if (typeof listener !== "function") return () => {};
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

export function getReadNotificationIds() {
    return notifications
        .filter((item) => item && item.read && item.id)
        .map((item) => String(item.id));
}

export function applyReadNotificationIds(ids = []) {
    const idSet = new Set(
        (Array.isArray(ids) ? ids : [])
            .map((id) => String(id || "").trim())
            .filter(Boolean)
    );
    if (idSet.size === 0) return;

    let changed = false;
    notifications = notifications.map((item) => {
        if (item && !item.read && idSet.has(String(item.id || ""))) {
            changed = true;
            return { ...item, read: true };
        }
        return item;
    });
    if (changed) {
        writeStoredNotifications(notifications);
        notifyListeners();
    }
}

export function getGuestReadNotificationIds() {
    return readStoredNotifications(NOTIFICATIONS_STORAGE_KEY)
        .filter((item) => item && item.read && item.id)
        .map((item) => String(item.id));
}

export function setFavoriteNotificationsScope(userId = "") {
    const nextScope = normalizeScope(userId);
    if (nextScope === activeScope) return false;
    activeScope = nextScope;
    snapshots = readStoredSnapshots();
    notifications = readStoredNotifications();
    if (catalogBySlug.size > 0) {
        reconcileWithFavorites("");
    }
    notifyListeners();
    return true;
}

export function syncFavoriteNotificationsFromStorage() {
    snapshots = readStoredSnapshots();
    notifications = readStoredNotifications();
    browserAlertsPref = readBrowserAlertsPreference();
    notifyListeners();
}
