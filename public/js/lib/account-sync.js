/*
 * NAPL — OPTIONAL ACCOUNT CLOUD SYNC
 *
 * Runs only when the user is signed in. Zero background Supabase requests
 * are made in guest mode.
 *
 * Syncs:
 * - Favorite game slugs (non-destructive union merge on sign-in)
 * - Notification read IDs
 * - Saved device profiles (model, SoC, GPU, RAM, resolution, Android version)
 * - One-time legacy rating token linking (so past ratings & reports carry over)
 */

import { authorizedFetch, getAuthState, subscribeAuth } from "./auth.js?v=2";
import {
    getFavoriteSlugs,
    replaceFavoriteSlugs,
    subscribeFavorites,
} from "./favorites.js";
import {
    applyReadNotificationIds,
    getReadNotificationIds,
    subscribeFavoriteNotifications,
} from "./favorite-notifications.js";
import { getStoredUserDevice } from "./compatibility-api.js";
import { getStoredRatingToken } from "./ratings.js";

const LINKED_TOKEN_PREFIX = "napl_legacy_linked_v1:";

let deviceProfiles = [];
let syncing = false;
let lastSyncedAt = null;
let lastError = "";
let syncPushTimer = 0;
let suppressLocalPush = false;
let initialized = false;
let activeUserId = "";
let lastReadIdsSnapshot = "";

const profileListeners = new Set();
const syncStatusListeners = new Set();

function notifyProfileListeners() {
    const snapshot = getSavedDeviceProfiles();
    for (const listener of profileListeners) {
        try {
            listener(snapshot);
        } catch (error) {
            console.error("NAPL: device profile listener error.", error);
        }
    }
}

function notifySyncStatus() {
    const status = getSyncStatus();
    for (const listener of syncStatusListeners) {
        try {
            listener(status);
        } catch (error) {
            console.error("NAPL: sync status listener error.", error);
        }
    }
}

export function getSyncStatus() {
    return {
        syncing,
        lastSyncedAt,
        lastError,
    };
}

export function subscribeSyncStatus(listener) {
    if (typeof listener !== "function") return () => {};
    syncStatusListeners.add(listener);
    return () => syncStatusListeners.delete(listener);
}

export function getSavedDeviceProfiles() {
    return deviceProfiles.map((profile) => ({ ...profile }));
}

export function getDefaultDeviceProfile() {
    return (
        deviceProfiles.find((profile) => profile.is_default) ||
        deviceProfiles[0] ||
        null
    );
}

export function subscribeDeviceProfiles(listener) {
    if (typeof listener !== "function") return () => {};
    profileListeners.add(listener);
    return () => profileListeners.delete(listener);
}

function mergeOrderedSlugs(localSlugs, remoteSlugs) {
    const seen = new Set();
    const merged = [];
    for (const raw of [...(localSlugs || []), ...(remoteSlugs || [])]) {
        const clean = String(raw || "").trim().toLowerCase();
        if (!clean || seen.has(clean)) continue;
        seen.add(clean);
        merged.push(clean);
    }
    return merged;
}

function schedulePushSyncState() {
    if (suppressLocalPush || !getAuthState().isAuthenticated) return;
    if (syncPushTimer) window.clearTimeout(syncPushTimer);
    syncPushTimer = window.setTimeout(() => {
        syncPushTimer = 0;
        pushSyncState().catch(() => {});
    }, 800);
}

async function pushSyncState({ favorites, notifReadIds } = {}) {
    if (!getAuthState().isAuthenticated) return;
    const favPayload = Array.isArray(favorites) ? favorites : getFavoriteSlugs();
    const readPayload = Array.isArray(notifReadIds)
        ? notifReadIds
        : getReadNotificationIds();

    syncing = true;
    lastError = "";
    notifySyncStatus();
    try {
        const response = await authorizedFetch("/sync", {
            method: "PUT",
            body: JSON.stringify({
                favorites: favPayload,
                notif_read_ids: readPayload,
            }),
        });
        if (!response.ok) {
            throw new Error("Could not sync account preferences.");
        }
        const data = await response.json().catch(() => ({}));
        lastSyncedAt = data?.updated_at || new Date().toISOString();
    } catch (error) {
        lastError = error instanceof Error ? error.message : "Sync failed.";
    } finally {
        syncing = false;
        notifySyncStatus();
    }
}

async function linkLegacyTokenIfPresent(userId) {
    const token = getStoredRatingToken();
    if (!token || !userId) return;

    const markerKey = `${LINKED_TOKEN_PREFIX}${userId}:${token.slice(0, 12)}`;
    try {
        if (window.localStorage?.getItem(markerKey) === "1") return;
    } catch {
        // Proceed with best-effort link.
    }

    try {
        const response = await authorizedFetch("/link-legacy", {
            method: "POST",
            body: JSON.stringify({ token }),
        });
        if (response.ok) {
            try {
                window.localStorage?.setItem(markerKey, "1");
            } catch {
                // Ignore storage errors.
            }
        }
    } catch {
        // Non-blocking; can retry next session.
    }
}

async function hydrateCloudAccount(userId) {
    syncing = true;
    lastError = "";
    notifySyncStatus();

    try {
        const [syncResp, devicesResp] = await Promise.all([
            authorizedFetch("/sync"),
            authorizedFetch("/devices"),
        ]);

        if (syncResp.ok) {
            const syncData = await syncResp.json().catch(() => ({}));
            const localFavs = getFavoriteSlugs();
            const remoteFavs = Array.isArray(syncData?.favorites)
                ? syncData.favorites
                : [];
            const mergedFavs = mergeOrderedSlugs(localFavs, remoteFavs);

            const localReadIds = getReadNotificationIds();
            const remoteReadIds = Array.isArray(syncData?.notif_read_ids)
                ? syncData.notif_read_ids
                : [];
            const mergedReadIds = mergeOrderedSlugs(localReadIds, remoteReadIds);

            suppressLocalPush = true;
            try {
                if (mergedFavs.join(",") !== localFavs.join(",")) {
                    replaceFavoriteSlugs(mergedFavs);
                }
                if (mergedReadIds.length > localReadIds.length) {
                    applyReadNotificationIds(mergedReadIds);
                }
                lastReadIdsSnapshot = getReadNotificationIds().join(",");
            } finally {
                suppressLocalPush = false;
            }

            const remoteNeedsUpdate =
                mergedFavs.join(",") !== remoteFavs.join(",") ||
                mergedReadIds.join(",") !== remoteReadIds.join(",");

            if (remoteNeedsUpdate) {
                await authorizedFetch("/sync", {
                    method: "PUT",
                    body: JSON.stringify({
                        favorites: mergedFavs,
                        notif_read_ids: mergedReadIds,
                    }),
                });
            }
            lastSyncedAt = syncData?.updated_at || new Date().toISOString();
        }

        if (devicesResp.ok) {
            const devicesData = await devicesResp.json().catch(() => ({}));
            deviceProfiles = Array.isArray(devicesData?.devices)
                ? devicesData.devices
                : [];

            // Promote the visitor's existing local device selection on first login
            if (deviceProfiles.length === 0) {
                const legacyDevice = getStoredUserDevice();
                if (legacyDevice?.id && legacyDevice?.name) {
                    const created = await createDeviceProfile({
                        label: legacyDevice.model || legacyDevice.name.slice(0, 48),
                        device_id: legacyDevice.id,
                        device_name: legacyDevice.name,
                        model: legacyDevice.model || "",
                        soc: legacyDevice.soc || "",
                        is_default: true,
                    }).catch(() => null);
                    if (created) {
                        deviceProfiles = [created];
                    }
                }
            }
            notifyProfileListeners();
        }

        linkLegacyTokenIfPresent(userId).catch(() => {});
    } catch (error) {
        lastError =
            error instanceof Error ? error.message : "Could not load account data.";
    } finally {
        syncing = false;
        notifySyncStatus();
    }
}

export async function refreshAccountData() {
    const auth = getAuthState();
    if (!auth.isAuthenticated || !auth.user?.id) return;
    await hydrateCloudAccount(auth.user.id);
}

export async function createDeviceProfile(payload) {
    const response = await authorizedFetch("/devices", {
        method: "POST",
        body: JSON.stringify(payload || {}),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data?.device) {
        throw new Error(
            data?.error === "max_devices_reached"
                ? "You can save up to 12 device profiles."
                : data?.error === "label_required"
                ? "Enter a name for this device profile."
                : "Could not save device profile."
        );
    }
    const created = data.device;
    if (created.is_default) {
        deviceProfiles = deviceProfiles.map((item) => ({
            ...item,
            is_default: false,
        }));
    }
    deviceProfiles = [created, ...deviceProfiles.filter((d) => d.id !== created.id)];
    sortProfiles();
    notifyProfileListeners();
    return created;
}

export async function updateDeviceProfile(id, patch) {
    const response = await authorizedFetch("/devices", {
        method: "PATCH",
        body: JSON.stringify({ id, ...(patch || {}) }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data?.device) {
        throw new Error(
            data?.error === "label_required"
                ? "Enter a name for this device profile."
                : "Could not update device profile."
        );
    }
    const updated = data.device;
    deviceProfiles = deviceProfiles.map((item) => {
        if (item.id === updated.id) return updated;
        if (updated.is_default) return { ...item, is_default: false };
        return item;
    });
    sortProfiles();
    notifyProfileListeners();
    return updated;
}

export async function deleteDeviceProfile(id) {
    const response = await authorizedFetch(
        `/devices?id=${encodeURIComponent(id)}`,
        { method: "DELETE" }
    );
    if (!response.ok) {
        throw new Error("Could not delete device profile.");
    }
    deviceProfiles = deviceProfiles.filter((item) => item.id !== id);
    notifyProfileListeners();
}

export async function loadMyActivity() {
    const response = await authorizedFetch("/activity");
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
        throw new Error("Could not load your account activity.");
    }
    return {
        ratings: Array.isArray(data?.ratings) ? data.ratings : [],
        reports: Array.isArray(data?.reports) ? data.reports : [],
    };
}

function sortProfiles() {
    deviceProfiles.sort((a, b) => {
        if (Boolean(b.is_default) !== Boolean(a.is_default)) {
            return b.is_default ? 1 : -1;
        }
        return String(b.updated_at || "").localeCompare(String(a.updated_at || ""));
    });
}

export function initAccountSync() {
    if (initialized) return;
    initialized = true;

    lastReadIdsSnapshot = getReadNotificationIds().join(",");

    subscribeFavorites(() => {
        schedulePushSyncState();
    });

    subscribeFavoriteNotifications(() => {
        const nextSnapshot = getReadNotificationIds().join(",");
        if (nextSnapshot !== lastReadIdsSnapshot) {
            lastReadIdsSnapshot = nextSnapshot;
            schedulePushSyncState();
        }
    });

    subscribeAuth((auth) => {
        if (auth.isAuthenticated && auth.user?.id) {
            if (activeUserId !== auth.user.id) {
                activeUserId = auth.user.id;
                hydrateCloudAccount(auth.user.id);
            }
        } else {
            if (syncPushTimer) {
                window.clearTimeout(syncPushTimer);
                syncPushTimer = 0;
            }
            activeUserId = "";
            deviceProfiles = [];
            lastSyncedAt = null;
            lastError = "";
            notifyProfileListeners();
            notifySyncStatus();
        }
    });
}
