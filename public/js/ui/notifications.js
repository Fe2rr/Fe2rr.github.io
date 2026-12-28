/*
 * NAPL — FAVORITE NOTIFICATIONS BELL, POPOVER & CARD BADGE SYNC
 */

import { loadOptimizedCoverImage } from "../lib/cover-fallback.js";
import { getFavoriteCount, subscribeFavorites } from "../lib/favorites.js?v=2";
import {
    clearAllNotifications,
    dismissNotification,
    getBrowserAlertsPermission,
    getFavoriteNotifications,
    getUnreadFavoriteNotificationCount,
    getUnreadNotificationForGame,
    isBrowserAlertsEnabled,
    isBrowserAlertsSupported,
    markAllNotificationsRead,
    markNotificationRead,
    subscribeFavoriteNotifications,
    toggleBrowserAlerts,
} from "../lib/favorite-notifications.js?v=2";
import {
    clearAllAccountNotifications,
    dismissAccountNotification,
    getAccountNotifications,
    markAccountNotificationRead,
    markAllAccountNotificationsRead,
    subscribeAccountNotifications,
} from "../lib/account-sync.js?v=14";
import { isRenderableCoverUrl, normalizeText } from "../lib/helpers.js";

const UNKNOWN_DETAIL_VALUES = new Set([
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

function isMeaningful(value) {
    const normalized = normalizeText(value);
    return Boolean(normalized && !UNKNOWN_DETAIL_VALUES.has(normalized));
}

function formatRelativeTime(timestamp) {
    const numeric = Number(timestamp);
    if (!Number.isFinite(numeric) || numeric <= 0) return "";

    const diffMs = Math.max(0, Date.now() - numeric);
    const diffMins = Math.floor(diffMs / 60000);
    if (diffMins < 1) return "Just now";
    if (diffMins < 60) return `${diffMins}m ago`;

    const diffHours = Math.floor(diffMins / 60);
    if (diffHours < 24) return `${diffHours}h ago`;

    const diffDays = Math.floor(diffHours / 24);
    if (diffDays < 7) return `${diffDays}d ago`;

    try {
        return new Date(numeric).toLocaleDateString("en-US", {
            month: "short",
            day: "numeric",
        });
    } catch {
        return "";
    }
}

function formatNotificationDetail(item) {
    const portName = String(item.portName || "Android port").trim();
    const prevVer = String(item.previousVersion || "").trim();
    const nextVer = String(item.version || "").trim();
    const lastUpdate = String(item.lastUpdate || "").trim();

    if (item.type === "new-port") {
        if (isMeaningful(nextVer)) return `${portName} · ${nextVer}`;
        if (isMeaningful(item.developer)) return `${portName} · by ${item.developer}`;
        if (isMeaningful(lastUpdate)) return `${portName} · ${lastUpdate}`;
        return `${portName} added`;
    }

    if (
        isMeaningful(prevVer) &&
        isMeaningful(nextVer) &&
        normalizeText(prevVer) !== normalizeText(nextVer)
    ) {
        return `${portName} · ${prevVer} → ${nextVer}`;
    }

    if (isMeaningful(nextVer)) {
        return `${portName} · ${nextVer}`;
    }

    if (isMeaningful(lastUpdate)) {
        return `${portName} · ${lastUpdate}`;
    }

    return `${portName} updated`;
}

export function createCardUpdateBadge(notification) {
    if (!notification) return null;
    const badge = document.createElement("span");
    const isNewPort = notification.type === "new-port";
    badge.className = `home-game-update-badge ${
        isNewPort ? "is-new-port" : "is-port-update"
    }`;
    badge.textContent = isNewPort ? "NEW PORT" : "UPDATED";
    badge.title = isNewPort
        ? `New port available: ${notification.portName || "Android port"}`
        : `Port updated: ${notification.portName || "Android port"}`;
    return badge;
}

export function syncGameCardUpdateBadges() {
    if (typeof document === "undefined") return;
    document.querySelectorAll(".home-game[data-game-slug]").forEach((card) => {
        const slug = card.dataset.gameSlug;
        const coverContainer = card.querySelector(".home-game-cover-container");
        if (!coverContainer) return;

        const existing = coverContainer.querySelector(".home-game-update-badge");
        const unread = getUnreadNotificationForGame(slug);

        if (!unread) {
            existing?.remove();
            return;
        }

        const expectedTypeClass =
            unread.type === "new-port" ? "is-new-port" : "is-port-update";
        if (existing && existing.classList.contains(expectedTypeClass)) {
            return;
        }

        existing?.remove();
        const badge = createCardUpdateBadge(unread);
        if (badge) {
            coverContainer.appendChild(badge);
        }
    });
}

export function initNotifications(options = {}) {
    const { onBeforeOpen = null } = options;

    const wrapper = document.getElementById("header-notifications");
    const button = document.getElementById("notifications-button");
    const badge = document.getElementById("notifications-badge");
    const popover = document.getElementById("notifications-popover");
    const listEl = document.getElementById("notifications-list");
    const markAllBtn = document.getElementById("notifications-mark-all");
    const clearBtn = document.getElementById("notifications-clear");
    const browserToggleBtn = document.getElementById(
        "notifications-browser-toggle"
    );
    const browserStatusEl = document.getElementById(
        "notifications-browser-status"
    );
    const browserWrap = document.getElementById("notifications-footer");
    const favoritesMenuUpdates = document.getElementById(
        "favorites-menu-updates"
    );

    if (!button || !popover || !listEl) {
        return {
            open: () => {},
            close: () => {},
            refresh: () => {},
        };
    }

    let isOpen = false;
    let knownCatalogGames = null;

    function getMergedNotifications() {
        const favItems = getFavoriteNotifications().map((item) => ({
            ...item,
            source: "favorite",
        }));
        const accountItems = getAccountNotifications();
        return [...accountItems, ...favItems].sort(
            (a, b) => (Number(b.detectedAt) || 0) - (Number(a.detectedAt) || 0)
        );
    }

    function syncBadge() {
        const accountUnread = getAccountNotifications().filter((item) => !item.read).length;
        const unreadCount = getUnreadFavoriteNotificationCount() + accountUnread;
        const hasUnread = unreadCount > 0;

        button.classList.toggle("has-unread", hasUnread);
        button.setAttribute(
            "aria-label",
            hasUnread
                ? `Favorite notifications (${unreadCount} unread)`
                : "Favorite notifications"
        );

        if (badge) {
            badge.hidden = !hasUnread;
            badge.textContent = unreadCount > 9 ? "9+" : String(unreadCount);
        }

        if (favoritesMenuUpdates) {
            favoritesMenuUpdates.hidden = !hasUnread;
            favoritesMenuUpdates.textContent =
                unreadCount > 9 ? "+9" : `+${unreadCount}`;
            favoritesMenuUpdates.title = `${unreadCount} unread favorite ${
                unreadCount === 1 ? "update" : "updates"
            }`;
        }
    }

    function syncBrowserAlertsControl() {
        if (!browserWrap || !browserToggleBtn || !browserStatusEl) return;

        if (!isBrowserAlertsSupported()) {
            browserWrap.hidden = true;
            return;
        }

        browserWrap.hidden = false;
        const permission = getBrowserAlertsPermission();
        const enabled = isBrowserAlertsEnabled();

        browserToggleBtn.classList.toggle("is-enabled", enabled);
        browserToggleBtn.classList.toggle("is-blocked", permission === "denied");
        browserToggleBtn.disabled = permission === "denied";
        browserToggleBtn.setAttribute("aria-pressed", String(enabled));

        if (permission === "denied") {
            browserStatusEl.textContent = "Blocked";
            browserToggleBtn.title =
                "Browser notifications are blocked in your browser site settings";
        } else if (enabled) {
            browserStatusEl.textContent = "On";
            browserToggleBtn.title = "Disable browser notifications";
        } else {
            browserStatusEl.textContent = "Off";
            browserToggleBtn.title =
                "Enable browser notifications when favorite games get new or updated ports";
        }
    }

    function renderNotificationList() {
        const items = getMergedNotifications();
        const accountUnread = getAccountNotifications().filter((item) => !item.read).length;
        const unreadCount = getUnreadFavoriteNotificationCount() + accountUnread;

        if (markAllBtn) {
            markAllBtn.hidden = unreadCount === 0;
        }
        if (clearBtn) {
            clearBtn.hidden = items.length === 0;
        }

        listEl.replaceChildren();

        if (items.length === 0) {
            const favCount = getFavoriteCount(knownCatalogGames);
            const empty = document.createElement("div");
            empty.className = "notifications-empty";

            const title = document.createElement("p");
            title.className = "notifications-empty-title";
            title.textContent =
                favCount > 0 ? "You're all caught up" : "No favorite alerts yet";

            const text = document.createElement("p");
            text.className = "notifications-empty-text";
            text.textContent =
                favCount > 0
                    ? `Tracking ${favCount.toLocaleString("en-US")} favorite ${
                          favCount === 1 ? "game" : "games"
                      }. New ports and port updates will show up here automatically.`
                    : "Tap the heart icon on any game to get notified when it receives a new port or an update.";

            empty.append(title, text);
            listEl.appendChild(empty);
            return;
        }

        const fragment = document.createDocumentFragment();

        for (const item of items) {
            const isAccountReply = item.source === "account";
            const row = document.createElement("div");
            row.className = `notification-item${item.read ? " is-read" : " is-unread"}${isAccountReply ? " is-report-reply" : ""}`;

            const link = document.createElement(isAccountReply && !item.slug ? "div" : "a");
            link.className = "notification-item-link";
            if (link.tagName === "A") {
                const gameUrl = new URL("./", window.location.href);
                gameUrl.searchParams.set("game", item.slug);
                const rawPortKey = String(item.portKey || "").trim();
                const targetPortId = isAccountReply
                    ? String(item.portId || "").trim()
                    : rawPortKey.startsWith("id:")
                    ? rawPortKey.slice(3).trim()
                    : "";
                if (targetPortId) {
                    gameUrl.searchParams.set("port", targetPortId);
                }
                link.href = gameUrl.href;
            }

            const thumb = document.createElement("div");
            thumb.className = "notification-item-thumb";

            if (isAccountReply) {
                thumb.classList.add("is-report-reply");
                thumb.setAttribute("aria-hidden", "true");
                thumb.textContent = "✓";
            } else if (isRenderableCoverUrl(item.coverUrl)) {
                const img = document.createElement("img");
                img.className = "notification-item-cover";
                img.alt = "";
                img.loading = "lazy";
                img.decoding = "async";
                img.referrerPolicy = "no-referrer";
                thumb.appendChild(img);
                loadOptimizedCoverImage(
                    img,
                    item.coverUrl,
                    () => {
                        img.remove();
                        thumb.classList.add("is-fallback");
                    },
                    240
                );
            } else {
                thumb.classList.add("is-fallback");
            }

            const body = document.createElement("div");
            body.className = "notification-item-body";

            const topMeta = document.createElement("div");
            topMeta.className = "notification-item-top";

            const typeTag = document.createElement("span");
            if (isAccountReply) {
                typeTag.className = "notification-type-tag is-report-reply";
                typeTag.textContent = "Report Closed";
            } else {
                const isNewPort = item.type === "new-port";
                typeTag.className = `notification-type-tag ${
                    isNewPort ? "is-new-port" : "is-port-update"
                }`;
                typeTag.textContent = isNewPort ? "New Port" : "Port Update";
            }

            topMeta.appendChild(typeTag);

            const timeLabel = formatRelativeTime(item.detectedAt);
            if (timeLabel) {
                const timeEl = document.createElement("span");
                timeEl.className = "notification-item-time";
                timeEl.textContent = timeLabel;
                topMeta.appendChild(timeEl);
            }

            const gameNameEl = document.createElement("span");
            gameNameEl.className = "notification-item-game";
            gameNameEl.textContent = isAccountReply
                ? item.gameName || item.title || "Report resolved"
                : item.gameName || item.slug;

            const detailEl = document.createElement("span");
            detailEl.className = `notification-item-detail${isAccountReply ? " is-wrapped" : ""}`;
            detailEl.textContent = isAccountReply
                ? item.message || item.title || "Your report has been reviewed and closed."
                : formatNotificationDetail(item);

            body.append(topMeta, gameNameEl, detailEl);
            link.append(thumb, body);

            link.addEventListener("click", () => {
                if (isAccountReply) {
                    void markAccountNotificationRead(item.id);
                    if (link.tagName === "A") close(false);
                } else {
                    markNotificationRead(item.id);
                    close(false);
                }
            });

            const dismissBtn = document.createElement("button");
            dismissBtn.type = "button";
            dismissBtn.className = "notification-item-dismiss";
            dismissBtn.setAttribute(
                "aria-label",
                `Dismiss notification for ${item.gameName || item.title || item.slug}`
            );
            dismissBtn.title = "Dismiss";
            dismissBtn.textContent = "×";
            dismissBtn.addEventListener("click", (event) => {
                event.preventDefault();
                event.stopPropagation();
                if (isAccountReply) {
                    void dismissAccountNotification(item.id);
                } else {
                    dismissNotification(item.id);
                }
            });

            row.append(link, dismissBtn);
            fragment.appendChild(row);
        }

        listEl.appendChild(fragment);
    }

    function refresh() {
        syncBadge();
        syncBrowserAlertsControl();
        if (isOpen) {
            renderNotificationList();
        }
        syncGameCardUpdateBadges();
    }

    function open() {
        if (isOpen) return;
        onBeforeOpen?.();
        isOpen = true;
        renderNotificationList();
        syncBrowserAlertsControl();
        popover.hidden = false;
        button.classList.add("is-open");
        button.setAttribute("aria-expanded", "true");
    }

    function close(returnFocus = false) {
        if (!isOpen) return;
        isOpen = false;
        popover.hidden = true;
        button.classList.remove("is-open");
        button.setAttribute("aria-expanded", "false");
        if (returnFocus) {
            button.focus();
        }
    }

    button.addEventListener("click", (event) => {
        event.stopPropagation();
        if (isOpen) {
            close(false);
        } else {
            open();
        }
    });

    markAllBtn?.addEventListener("click", () => {
        markAllNotificationsRead();
        void markAllAccountNotificationsRead();
    });

    clearBtn?.addEventListener("click", () => {
        clearAllNotifications();
        void clearAllAccountNotifications();
    });

    browserToggleBtn?.addEventListener("click", async () => {
        await toggleBrowserAlerts();
        syncBrowserAlertsControl();
    });

    document.addEventListener("click", (event) => {
        if (!isOpen) return;
        if (wrapper && wrapper.contains(event.target)) return;
        close(false);
    });

    document.addEventListener("keydown", (event) => {
        if (event.key === "Escape" && isOpen) {
            event.preventDefault();
            close(true);
        }
    });

    subscribeFavoriteNotifications(() => {
        refresh();
    });

    subscribeAccountNotifications(() => {
        refresh();
    });

    subscribeFavorites(() => {
        if (isOpen) {
            renderNotificationList();
        }
        syncGameCardUpdateBadges();
    });

    refresh();

    return {
        open,
        close,
        refresh,
        setCatalogGames(games) {
            knownCatalogGames = Array.isArray(games) ? games : null;
            if (isOpen) {
                renderNotificationList();
            }
        },
    };
}
