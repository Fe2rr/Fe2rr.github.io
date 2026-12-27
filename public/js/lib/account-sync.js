/*
 * NAPL — OPTIONAL ACCOUNT CLOUD SYNC
 *
 * Runs only when the user is signed in. Zero background Supabase requests
 * are made in guest mode.
 *
 * Syncs:
 * - Favorite game slugs (non-destructive union merge on sign-in)
 * - Notification read IDs
 * - Saved device profiles (model, SoC and RAM)
 * - One-time legacy rating token linking (so past ratings & reports carry over)
 */

import {
    authorizedFetch,
    getAuthState,
    getStoredSessionUser,
    subscribeAuth,
    hasPendingNewAccountCreation,
    clearPendingNewAccountCreation,
} from "./auth.js?v=6";
import {
    getFavoriteSlugs,
    getGuestFavoriteSlugs,
    replaceFavoriteSlugs,
    setFavoritesScope,
    subscribeFavorites,
} from "./favorites.js?v=2";
import {
    applyReadNotificationIds,
    getGuestReadNotificationIds,
    getReadNotificationIds,
    setFavoriteNotificationsScope,
    subscribeFavoriteNotifications,
} from "./favorite-notifications.js?v=2";
import {
    applyExternalCompatibilityUpdate,
    getStoredUserDevice,
} from "./compatibility-api.js?v=14";
import {
    applyExternalRatingUpdate,
    getStoredRatingToken,
} from "./ratings.js?v=5";

const LINKED_TOKEN_PREFIX = "napl_legacy_linked_v2:";
const ACCOUNT_SEEDED_PREFIX = "napl_account_seeded_v1:";
const PUSH_DEBOUNCE_MS = 250;
const MIN_REFRESH_INTERVAL_MS = 5 * 60_000;

let deviceProfiles = [];
let accountActivityCache = { ratings: [], reports: [] };
let accountNotificationsCache = [];
let syncing = false;
let lastSyncedAt = null;
let lastHydratedAt = 0;
let lastError = "";
let syncPushTimer = 0;
let suppressLocalPush = false;
let initialized = false;
let activeUserId = "";
let hydratedForUserId = "";
let hasSyncedState = false;
let lastReadIdsSnapshot = "";
let lastSyncedFavsSnapshot = "";
let lastSyncedReadIdsSnapshot = "";
let localChangeSeq = 0;
let hydratePromise = null;

const profileListeners = new Set();
const syncStatusListeners = new Set();
const accountActivityListeners = new Set();
const accountNotificationListeners = new Set();

function notifyAccountNotifications() {
    const snapshot = getAccountNotifications();
    for (const listener of accountNotificationListeners) {
        try {
            listener(snapshot);
        } catch (error) {
            console.error("NAPL: account notification listener error.", error);
        }
    }
}

export function getAccountNotifications() {
    return accountNotificationsCache.map((item) => ({ ...item }));
}

export function subscribeAccountNotifications(listener) {
    if (typeof listener !== "function") return () => {};
    accountNotificationListeners.add(listener);
    return () => accountNotificationListeners.delete(listener);
}

function setAccountNotifications(rawList) {
    const list = Array.isArray(rawList) ? rawList : [];
    accountNotificationsCache = list
        .filter((item) => item && typeof item === "object" && item.id)
        .map((item) => ({
            id: String(item.id),
            source: "account",
            kind: String(item.kind || "report_resolved"),
            reportKey: String(item.report_key || ""),
            portId: String(item.port_id || ""),
            slug: String(item.game_slug || ""),
            gameName: String(item.game_name || ""),
            title: String(item.title || "Report resolved"),
            message: String(item.message || ""),
            read: Boolean(item.read_at),
            detectedAt: Date.parse(item.created_at || "") || Date.now(),
        }));
    notifyAccountNotifications();
}

export async function markAccountNotificationRead(id) {
    const targetId = String(id || "").trim();
    if (!targetId || !getAuthState().isAuthenticated) return;
    let changed = false;
    accountNotificationsCache = accountNotificationsCache.map((item) => {
        if (item.id === targetId && !item.read) {
            changed = true;
            return { ...item, read: true };
        }
        return item;
    });
    if (changed) notifyAccountNotifications();
    try {
        await authorizedFetch("/notifications", {
            method: "PATCH",
            body: JSON.stringify({ id: targetId }),
        });
    } catch {
        // Keep optimistic read state locally until next refresh.
    }
}

export async function markAllAccountNotificationsRead() {
    if (!getAuthState().isAuthenticated) return;
    let changed = false;
    accountNotificationsCache = accountNotificationsCache.map((item) => {
        if (!item.read) {
            changed = true;
            return { ...item, read: true };
        }
        return item;
    });
    if (!changed) return;
    notifyAccountNotifications();
    try {
        await authorizedFetch("/notifications", {
            method: "PATCH",
            body: JSON.stringify({ all: true }),
        });
    } catch {
        // Ignore transient network errors.
    }
}

export async function dismissAccountNotification(id) {
    const targetId = String(id || "").trim();
    if (!targetId || !getAuthState().isAuthenticated) return;
    const next = accountNotificationsCache.filter((item) => item.id !== targetId);
    if (next.length !== accountNotificationsCache.length) {
        accountNotificationsCache = next;
        notifyAccountNotifications();
    }
    try {
        await authorizedFetch(`/notifications?id=${encodeURIComponent(targetId)}`, {
            method: "DELETE",
        });
    } catch {
        // Ignore transient network errors.
    }
}

export async function clearAllAccountNotifications() {
    if (!getAuthState().isAuthenticated || accountNotificationsCache.length === 0) return;
    accountNotificationsCache = [];
    notifyAccountNotifications();
    try {
        await authorizedFetch("/notifications?all=1", {
            method: "DELETE",
        });
    } catch {
        // Ignore transient network errors.
    }
}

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

export function getAccountActivity() {
    return {
        ratings: accountActivityCache.ratings.map((item) => ({ ...item })),
        reports: accountActivityCache.reports.map((item) => ({ ...item })),
    };
}

export function subscribeAccountActivity(listener) {
    if (typeof listener !== "function") return () => {};
    accountActivityListeners.add(listener);
    return () => accountActivityListeners.delete(listener);
}

function setAccountActivity(data) {
    accountActivityCache = {
        ratings: Array.isArray(data?.ratings) ? data.ratings : [],
        reports: Array.isArray(data?.reports) ? data.reports : [],
    };
    const snapshot = getAccountActivity();
    for (const listener of accountActivityListeners) {
        try { listener(snapshot); } catch (error) {
            console.error("NAPL: account activity listener error.", error);
        }
    }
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

function normalizeOrderedSlugs(slugs) {
    const seen = new Set();
    const result = [];
    for (const raw of Array.isArray(slugs) ? slugs : []) {
        const clean = String(raw || "").trim().toLowerCase();
        if (!clean || seen.has(clean)) continue;
        seen.add(clean);
        result.push(clean);
    }
    return result;
}

function mergeOrderedSlugs(localSlugs, remoteSlugs) {
    return normalizeOrderedSlugs([...(localSlugs || []), ...(remoteSlugs || [])]);
}

function normalizeOrderedIds(ids) {
    const seen = new Set();
    const result = [];
    for (const raw of Array.isArray(ids) ? ids : []) {
        const clean = String(raw || "").trim();
        if (!clean || seen.has(clean)) continue;
        seen.add(clean);
        result.push(clean);
    }
    return result;
}

function mergeOrderedIds(localIds, remoteIds) {
    return normalizeOrderedIds([...(localIds || []), ...(remoteIds || [])]);
}

function hasAccountSeedMarker(userId) {
    if (!userId) return false;
    try {
        return window.localStorage?.getItem(`${ACCOUNT_SEEDED_PREFIX}${userId}`) === "1";
    } catch {
        return false;
    }
}

function markAccountSeeded(userId) {
    if (!userId) return;
    try {
        window.localStorage?.setItem(`${ACCOUNT_SEEDED_PREFIX}${userId}`, "1");
    } catch {
        // Ignore storage write errors.
    }
}

function applyStorageScope(userId = "") {
    suppressLocalPush = true;
    try {
        setFavoritesScope(userId);
        setFavoriteNotificationsScope(userId);
        lastReadIdsSnapshot = getReadNotificationIds().join(",");
    } finally {
        suppressLocalPush = false;
    }
}

function schedulePushSyncState() {
    if (suppressLocalPush || !getAuthState().isAuthenticated) return;
    const currentFavs = normalizeOrderedSlugs(getFavoriteSlugs()).join(",");
    const currentReadIds = normalizeOrderedIds(getReadNotificationIds()).join(",");
    if (
        hasSyncedState &&
        currentFavs === lastSyncedFavsSnapshot &&
        currentReadIds === lastSyncedReadIdsSnapshot
    ) {
        return;
    }

    localChangeSeq += 1;
    if (syncPushTimer) window.clearTimeout(syncPushTimer);
    syncPushTimer = window.setTimeout(() => {
        syncPushTimer = 0;
        pushSyncState().catch(() => {});
    }, PUSH_DEBOUNCE_MS);
}

function flushPendingPush({ keepalive = false } = {}) {
    if (!syncPushTimer) return;
    window.clearTimeout(syncPushTimer);
    syncPushTimer = 0;
    if (!getAuthState().isAuthenticated) return;
    pushSyncState({ keepalive }).catch(() => {});
}

export async function flushAccountSync() {
    if (!syncPushTimer) return;
    window.clearTimeout(syncPushTimer);
    syncPushTimer = 0;
    if (!getAuthState().isAuthenticated) return;
    await pushSyncState().catch(() => {});
}

async function pushSyncState({ favorites, notifReadIds, keepalive = false } = {}) {
    if (!getAuthState().isAuthenticated) return;
    const favPayload = normalizeOrderedSlugs(
        Array.isArray(favorites) ? favorites : getFavoriteSlugs()
    );
    const readPayload = normalizeOrderedIds(
        Array.isArray(notifReadIds) ? notifReadIds : getReadNotificationIds()
    );
    const pushedSeq = localChangeSeq;
    const favSnapshot = favPayload.join(",");
    const readSnapshot = readPayload.join(",");

    syncing = true;
    lastError = "";
    notifySyncStatus();
    try {
        const response = await authorizedFetch("/sync", {
            method: "PUT",
            keepalive: Boolean(keepalive),
            body: JSON.stringify({
                favorites: favPayload,
                notif_read_ids: readPayload,
            }),
        });
        if (!response.ok) {
            throw new Error("Could not sync account preferences.");
        }
        const data = await response.json().catch(() => ({}));
        hasSyncedState = true;
        lastSyncedFavsSnapshot = favSnapshot;
        lastSyncedReadIdsSnapshot = readSnapshot;
        lastSyncedAt = data?.updated_at || new Date().toISOString();
    } catch (error) {
        lastError = error instanceof Error ? error.message : "Sync failed.";
    } finally {
        syncing = false;
        notifySyncStatus();
        if (localChangeSeq !== pushedSeq && getAuthState().isAuthenticated && !syncPushTimer) {
            schedulePushSyncState();
        }
    }
}

async function linkLegacyTokenIfPresent(userId) {
    const token = getStoredRatingToken();
    if (!token || !userId) return true;

    const markerKey = `${LINKED_TOKEN_PREFIX}${userId}:${token.slice(0, 12)}`;
    try {
        if (window.localStorage?.getItem(markerKey) === "1") return true;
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
            return true;
        }
    } catch {
        // Non-blocking; retry while the creation marker remains pending.
    }
    return false;
}

async function hydrateCloudAccount(user, { includeDevices = true } = {}) {
    const userId = String(user?.id || "");
    if (!userId) return;
    if (hydratePromise) return hydratePromise;

    hydratePromise = (async () => {
        // Flush any queued local changes for this account before pulling.
        if (syncPushTimer) {
            window.clearTimeout(syncPushTimer);
            syncPushTimer = 0;
            await pushSyncState();
        }

        const seqAtStart = localChangeSeq;
        syncing = true;
        lastError = "";
        notifySyncStatus();

        let isNewAccount = false;

        try {
            const syncResp = await authorizedFetch("/sync");
            // Device profiles rarely change; fetch them on sign-in, not on every
            // focus/visibility refresh. This avoids an extra Edge Function call.
            const devicesResp = includeDevices
                ? await authorizedFetch("/devices")
                : null;
            // Hydrate personal ratings/reports so port cards reflect account data
            // even on a browser that does not have the original guest token.
            try {
                const activityResp = await authorizedFetch("/activity");
                if (activityResp.ok) {
                    setAccountActivity(await activityResp.json().catch(() => ({})));
                }
            } catch {
                // Keep the last successful activity snapshot if the request fails.
            }

            // Hydrate admin reply notifications for reports sent by this account.
            try {
                const notifResp = await authorizedFetch("/notifications");
                if (notifResp.ok) {
                    const notifData = await notifResp.json().catch(() => ({}));
                    setAccountNotifications(notifData?.notifications);
                }
            } catch {
                // Silently keep previous state if endpoint is not yet deployed.
            }

            if (syncResp.ok) {
                const syncData = await syncResp.json().catch(() => ({}));
                const localFavs = normalizeOrderedSlugs(getFavoriteSlugs());
                const remoteFavs = normalizeOrderedSlugs(syncData?.favorites);
                const localReadIds = normalizeOrderedIds(getReadNotificationIds());
                const remoteReadIds = normalizeOrderedIds(syncData?.notif_read_ids);

                const hasCloudSyncRow = Boolean(syncData?.updated_at);
                const hasCreationSignal =
                    hasPendingNewAccountCreation(userId);
                isNewAccount = hasCreationSignal && !hasCloudSyncRow;

                const didLocalChangeDuringFetch = localChangeSeq !== seqAtStart;

                let creationSyncReady = false;

                if (isNewAccount) {
                    // One-time import from guest storage only in the OAuth flow
                    // that actually created this account.
                    const guestFavs = normalizeOrderedSlugs(getGuestFavoriteSlugs());
                    const guestReadIds = normalizeOrderedIds(getGuestReadNotificationIds());
                    const seededFavs = mergeOrderedSlugs(guestFavs, remoteFavs);
                    const seededReadIds = mergeOrderedIds(guestReadIds, remoteReadIds);

                    if (!didLocalChangeDuringFetch) {
                        suppressLocalPush = true;
                        try {
                            replaceFavoriteSlugs(seededFavs);
                            if (seededReadIds.length > 0) {
                                applyReadNotificationIds(seededReadIds);
                            }
                            lastReadIdsSnapshot = getReadNotificationIds().join(",");
                        } finally {
                            suppressLocalPush = false;
                        }

                        // Always persist the initial sync row so updated_at is set and
                        // future logins on any browser never import guest data again.
                        const seedResp = await authorizedFetch("/sync", {
                            method: "PUT",
                            body: JSON.stringify({
                                favorites: seededFavs,
                                notif_read_ids: seededReadIds,
                            }),
                        });
                        if (seedResp.ok) {
                            const seedData = await seedResp.json().catch(() => ({}));
                            lastSyncedAt = seedData?.updated_at || new Date().toISOString();
                            hasSyncedState = true;
                            lastSyncedFavsSnapshot = seededFavs.join(",");
                            lastSyncedReadIdsSnapshot = seededReadIds.join(",");
                            markAccountSeeded(userId);
                            creationSyncReady = true;
                        }
                    }
                } else {
                    // Existing account: stay completely independent from guest storage.
                    const localReadSet = new Set(localReadIds);
                    const hasNewRemoteReadIds = remoteReadIds.some(
                        (id) => !localReadSet.has(id)
                    );

                    if (!didLocalChangeDuringFetch) {
                        suppressLocalPush = true;
                        try {
                            if (remoteFavs.join(",") !== localFavs.join(",")) {
                                replaceFavoriteSlugs(remoteFavs);
                            }
                            if (hasNewRemoteReadIds) {
                                applyReadNotificationIds(remoteReadIds);
                            }
                            lastReadIdsSnapshot = getReadNotificationIds().join(",");
                        } finally {
                            suppressLocalPush = false;
                        }
                    }

                    hasSyncedState = true;
                    lastSyncedFavsSnapshot = remoteFavs.join(",");
                    lastSyncedReadIdsSnapshot = mergeOrderedIds(
                        localReadIds,
                        remoteReadIds
                    ).join(",");
                    markAccountSeeded(userId);
                    lastSyncedAt = syncData?.updated_at || new Date().toISOString();
                    creationSyncReady = hasCreationSignal;
                }

                // Link anonymous community activity only as part of account creation.
                // Existing-account logins never claim this device's guest token.
                if (hasCreationSignal && creationSyncReady) {
                    const legacyLinked = await linkLegacyTokenIfPresent(userId);
                    if (legacyLinked) clearPendingNewAccountCreation(userId);
                }
            }

            if (devicesResp?.ok) {
                const devicesData = await devicesResp.json().catch(() => ({}));
                deviceProfiles = Array.isArray(devicesData?.devices)
                    ? devicesData.devices
                    : [];

                // Promote the guest device selection ONLY when a brand-new account is created.
                if (isNewAccount && deviceProfiles.length === 0) {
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

            hydratedForUserId = userId;
            lastHydratedAt = Date.now();
        } catch (error) {
            lastError =
                error instanceof Error ? error.message : "Could not load account data.";
        } finally {
            syncing = false;
            hydratePromise = null;
            notifySyncStatus();
        }
    })();

    return hydratePromise;
}

export async function refreshAccountData({ force = false } = {}) {
    const auth = getAuthState();
    if (!auth.isAuthenticated || !auth.user?.id) return;
    if (!force && Date.now() - lastHydratedAt < MIN_REFRESH_INTERVAL_MS) return;
    if (syncPushTimer) return;
    await hydrateCloudAccount(auth.user, { includeDevices: false });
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
    setAccountActivity(data);
    return getAccountActivity();
}

export async function updateActivityRating(portId, stars) {
    const response = await authorizedFetch("/activity/rating", {
        method: "PATCH",
        body: JSON.stringify({ port_id: portId, stars }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data?.ok === false) {
        throw new Error(
            data?.error === "not_found"
                ? "That rating is no longer linked to your account."
                : "Could not update rating. Deploy the updated account Edge Function and SQL migration if needed."
        );
    }
    applyExternalRatingUpdate(portId, data?.rating || null, stars);
    setAccountActivity({
        ...accountActivityCache,
        ratings: [
            ...accountActivityCache.ratings.filter((item) => item.port_id !== portId),
            { ...(accountActivityCache.ratings.find((item) => item.port_id === portId) || {}), port_id: portId, stars, updated_at: new Date().toISOString() },
        ],
    });
    return data;
}

export async function deleteActivityRating(portId) {
    const response = await authorizedFetch(
        `/activity/rating?port_id=${encodeURIComponent(portId)}`,
        { method: "DELETE" }
    );
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
        throw new Error(
            "Could not delete rating. Deploy the updated account Edge Function and SQL migration if needed."
        );
    }
    applyExternalRatingUpdate(portId, data?.rating || null, 0);
    setAccountActivity({
        ...accountActivityCache,
        ratings: accountActivityCache.ratings.filter((item) => item.port_id !== portId),
    });
    return data;
}

export async function updateActivityReport({
    portId,
    deviceId,
    status,
    portVersion = "",
    ram = "",
    resolution = "",
    inputMethods = [],
}) {
    const response = await authorizedFetch("/activity/report", {
        method: "PATCH",
        body: JSON.stringify({
            port_id: portId,
            device_id: deviceId,
            status,
            port_version: portVersion,
            ram,
            resolution,
            input_methods: inputMethods,
        }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data?.ok === false) {
        throw new Error(
            data?.error && data.error !== "not_found" && data.error !== "invalid_report"
                ? data.error
                : data?.error === "not_found"
                ? "That report is no longer linked to your account."
                : "Could not update report. Deploy the updated account Edge Function and SQL migration if needed."
        );
    }
    applyExternalCompatibilityUpdate(portId, data?.summary || null, {
        deviceId,
        report: data?.report || null,
    });
    setAccountActivity({
        ...accountActivityCache,
        reports: [
            ...accountActivityCache.reports.filter((item) => !(item.port_id === portId && item.device_id === deviceId)),
            data?.report || { port_id: portId, device_id: deviceId, status, port_version: portVersion, ram, resolution, input_methods: inputMethods, updated_at: new Date().toISOString() },
        ],
    });
    return data;
}

export async function deleteActivityReport({ portId, deviceId }) {
    const response = await authorizedFetch(
        `/activity/report?port_id=${encodeURIComponent(portId)}&device_id=${encodeURIComponent(deviceId)}`,
        { method: "DELETE" }
    );
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
        throw new Error(
            "Could not delete report. Deploy the updated account Edge Function and SQL migration if needed."
        );
    }
    applyExternalCompatibilityUpdate(portId, data?.summary || null, {
        deviceId,
        removed: true,
    });
    setAccountActivity({
        ...accountActivityCache,
        reports: accountActivityCache.reports.filter((item) => !(item.port_id === portId && item.device_id === deviceId)),
    });
    return data;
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

    // Immediately scope local storage before the catalog renders to prevent
    // flashing guest favorites when returning as a signed-in user.
    const storedUser = getStoredSessionUser();
    if (storedUser?.id) {
        activeUserId = storedUser.id;
        applyStorageScope(storedUser.id);
    } else {
        lastReadIdsSnapshot = getReadNotificationIds().join(",");
    }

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
            const nextUserId = auth.user.id;
            if (activeUserId !== nextUserId) {
                activeUserId = nextUserId;
                hydratedForUserId = "";
                hasSyncedState = false;
                lastSyncedFavsSnapshot = "";
                lastSyncedReadIdsSnapshot = "";
                applyStorageScope(nextUserId);
            }
            if (hydratedForUserId !== nextUserId) {
                hydrateCloudAccount(auth.user);
            }
        } else {
            if (syncPushTimer) {
                window.clearTimeout(syncPushTimer);
                syncPushTimer = 0;
            }
            activeUserId = "";
            hydratedForUserId = "";
            hasSyncedState = false;
            deviceProfiles = [];
            setAccountActivity({ ratings: [], reports: [] });
            setAccountNotifications([]);
            lastSyncedAt = null;
            lastHydratedAt = 0;
            lastSyncedFavsSnapshot = "";
            lastSyncedReadIdsSnapshot = "";
            lastError = "";
            applyStorageScope("");
            notifyProfileListeners();
            notifySyncStatus();
        }
    });

    if (typeof window !== "undefined") {
        window.addEventListener("pagehide", () => {
            flushPendingPush({ keepalive: true });
        });
        window.addEventListener("focus", () => {
            if (getAuthState().isAuthenticated) {
                refreshAccountData();
            }
        });
    }

    if (typeof document !== "undefined") {
        document.addEventListener("visibilitychange", () => {
            if (document.visibilityState === "hidden") {
                flushPendingPush({ keepalive: true });
            } else if (
                document.visibilityState === "visible" &&
                getAuthState().isAuthenticated
            ) {
                refreshAccountData();
            }
        });
    }
}
