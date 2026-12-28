/*
 * NAPL — COMPATIBILITY SERVICE
 *
 * Manages Works? Yes/No reports paired with strict Android device selection
 * from the Supabase devices catalog and compatibility_reports tables.
 */

import {
    COMPATIBILITY_API_URL,
    REPORT_LINK_API_URL,
    USER_DEVICE_STORAGE_KEY,
} from "./config.js?v=2";
import { getRatingToken, getStoredRatingToken } from "./ratings.js?v=7";
import { loadCommunitySummary } from "./community-summary.js?v=3";
import { getAccessToken } from "./auth.js?v=6";

let devicesCache = null;
let devicesPromise = null;
const compatibilitySearchCache = new Map();
const compatibilitySearchPromises = new Map();
const COMPATIBILITY_SEARCH_CACHE_TTL = 30 * 60_000;

const COMPATIBILITY_CACHE_PREFIX = "napl_compatibility_v2:";
const COMPATIBILITY_CACHE_TTL = 60 * 60_000;
const COMPAT_OVERRIDES_STORAGE_KEY = "napl_compat_overrides_v1";
const COMPAT_OVERRIDES_TTL_MS = 24 * 60 * 60_000;
const SESSION_COMPAT_REPORTS_KEY = "napl_session_compat_reports_v1";
const MY_COMPAT_REPORTS_STORAGE_KEY = "napl_my_compat_reports_v1";

let sessionCompatReportsCache = null;
let sessionCompatReportsFp = "";
const reconciledCompatIds = new Set();

export const COMPAT_STATUSES = [
    {
        id: "playable_60",
        label: "Playable (60fps)",
        shortLabel: "60fps",
        score: 4,
        works: true,
    },
    {
        id: "playable_30",
        label: "Playable (30fps)",
        shortLabel: "30fps",
        score: 3,
        works: true,
    },
    {
        id: "low_fps",
        label: "Boots (low FPS)",
        shortLabel: "Low FPS",
        score: 2,
        works: false,
    },
    {
        id: "crash",
        label: "Doesn't boot / Crash",
        shortLabel: "Crash",
        score: 1,
        works: false,
    },
];

const COMPAT_STATUS_MAP = Object.fromEntries(
    COMPAT_STATUSES.map((item) => [item.id, item])
);

function normalizeCompatStatus(rawStatus, fallbackWorks = null) {
    const clean = String(rawStatus || "").trim();
    if (COMPAT_STATUS_MAP[clean]) return clean;
    if (fallbackWorks === true) return "playable_30";
    if (fallbackWorks === false) return "crash";
    return "crash";
}

export const COMPAT_INPUT_METHODS = [
    { id: "touch", label: "Touch" },
    { id: "controller", label: "Controller" },
];

const COMPAT_INPUT_METHOD_SET = new Set(COMPAT_INPUT_METHODS.map((item) => item.id));

export function normalizeCompatPortVersion(rawValue) {
    const clean = String(rawValue ?? "")
        .replace(/[\u0000-\u001f\u007f]/g, "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 40);
    if (!clean || clean === "-" || clean === "—" || /^n\/?a$/i.test(clean)) {
        return "";
    }
    return clean;
}

export function parseCompatRamInput(rawValue) {
    const clean = String(rawValue ?? "")
        .replace(/[\u0000-\u001f\u007f]/g, "")
        .replace(/\s+/g, " ")
        .trim();
    if (!clean || clean === "-" || clean === "—" || /^n\/?a$/i.test(clean)) {
        return { valid: true, value: "" };
    }
    const match = clean.match(/^(\d{1,3})\s*(?:gb)?$/i);
    if (!match) {
        return { valid: false, value: "" };
    }
    const gb = Number.parseInt(match[1], 10);
    if (!Number.isInteger(gb) || gb < 1 || gb > 128) {
        return { valid: false, value: "" };
    }
    return { valid: true, value: `${gb} GB` };
}

export function formatCompatRamDigits(rawValue) {
    const clean = String(rawValue ?? "")
        .replace(/[\u0000-\u001f\u007f]/g, "")
        .replace(/\s+/g, " ")
        .trim();
    if (!clean || clean === "-" || clean === "—" || /^n\/?a$/i.test(clean)) {
        return "";
    }
    const match = clean.match(/^(\d{1,3})\s*(?:gb)?$/i);
    if (!match) return "";
    const gb = Number.parseInt(match[1], 10);
    if (!Number.isInteger(gb) || gb < 1 || gb > 128) return "";
    return String(gb);
}

export function sanitizeCompatResolutionTyping(rawValue) {
    let clean = String(rawValue ?? "")
        .replace(/[×✕]/g, "x")
        .replace(/,/g, ".")
        .replace(/[^0-9xXpP.%]/g, "");
    if (!clean) return "";

    // Scale mode starting with "x": x1, x1.5, x2
    if (/^[xX]/.test(clean)) {
        const rest = clean.slice(1).replace(/[xX%]/g, "");
        const dotIdx = rest.indexOf(".");
        const body =
            dotIdx === -1
                ? rest.slice(0, 1)
                : `${rest.slice(0, dotIdx).slice(0, 1)}.${rest
                      .slice(dotIdx + 1)
                      .replace(/\./g, "")
                      .slice(0, 2)}`;
        return `x${body}`;
    }

    // Vertical resolution shorthand: 540p, 720p, 1080p.
    if (/^\d{1,5}p$/i.test(clean)) {
        return clean.toLowerCase().slice(0, -1).slice(0, 5) + "p";
    }

    // Percentage mode containing "%": 80%, 75.5%
    if (clean.includes("%")) {
        const beforePct = clean.split("%")[0].replace(/[xX]/g, "");
        const dotIdx = beforePct.indexOf(".");
        const num =
            dotIdx === -1
                ? beforePct.slice(0, 3)
                : `${beforePct.slice(0, dotIdx).slice(0, 3)}.${beforePct
                      .slice(dotIdx + 1)
                      .replace(/\./g, "")
                      .slice(0, 2)}`;
        return num ? `${num}%` : "";
    }

    // Dimensions (1650x720) or suffix scale (1.5x)
    const xIdx = clean.search(/[xX]/);
    if (xIdx !== -1) {
        const left = clean.slice(0, xIdx);
        const right = clean.slice(xIdx + 1).replace(/[xX%.]/g, "");
        if (left.includes(".")) {
            // Only allow 1.5x suffix scale when left has decimal
            const dotIdx = left.indexOf(".");
            const num = `${left.slice(0, dotIdx).slice(0, 1)}.${left
                .slice(dotIdx + 1)
                .replace(/\./g, "")
                .slice(0, 2)}`;
            return `${num}x`;
        }
        return `${left.slice(0, 5)}x${right.slice(0, 5)}`;
    }

    // Still typing digits or decimal before x / %
    const dotIdx = clean.indexOf(".");
    if (dotIdx !== -1) {
        return `${clean.slice(0, dotIdx).slice(0, 3)}.${clean
            .slice(dotIdx + 1)
            .replace(/\./g, "")
            .slice(0, 2)}`;
    }
    return clean.slice(0, 5);
}

export function normalizeCompatRam(rawValue) {
    return parseCompatRamInput(rawValue).value;
}

export function parseCompatResolutionInput(rawValue) {
    const clean = String(rawValue ?? "")
        .replace(/[\u0000-\u001f\u007f]/g, "")
        .replace(/[×✕]/g, "x")
        .replace(/\s+/g, " ")
        .trim();
    if (!clean || clean === "-" || clean === "—" || /^n\/?a$/i.test(clean)) {
        return { valid: true, value: "" };
    }

    // Scale multiplier: x1, x1.5, x2 (also accepts 1.5x and normalizes to x1.5)
    const scaleMatch =
        clean.match(/^x\s*(\d+(?:[.,]\d{1,2})?)$/i) ||
        clean.match(/^(\d+(?:[.,]\d{1,2})?)\s*x$/i);
    if (scaleMatch) {
        const factor = Number.parseFloat(scaleMatch[1].replace(",", "."));
        if (Number.isFinite(factor) && factor > 0 && factor <= 8) {
            return { valid: true, value: `x${Number(factor.toFixed(2))}` };
        }
        return { valid: false, value: "" };
    }

    // Pixel dimensions: 1650x720
    const dimsMatch = clean.match(/^(\d{2,5})\s*x\s*(\d{2,5})$/i);
    if (dimsMatch) {
        const width = Number.parseInt(dimsMatch[1], 10);
        const height = Number.parseInt(dimsMatch[2], 10);
        if (
            Number.isInteger(width) &&
            Number.isInteger(height) &&
            width >= 100 &&
            width <= 16384 &&
            height >= 100 &&
            height <= 16384
        ) {
            return { valid: true, value: `${width}x${height}` };
        }
        return { valid: false, value: "" };
    }

    // Vertical resolution shorthand: 540p, 720p, 1080p.
    const verticalMatch = clean.match(/^(\d{3,5})\s*p$/i);
    if (verticalMatch) {
        const height = Number.parseInt(verticalMatch[1], 10);
        if (Number.isInteger(height) && height >= 144 && height <= 4320) {
            return { valid: true, value: `${height}p` };
        }
        return { valid: false, value: "" };
    }

    // Percentage: 80%
    const pctMatch = clean.match(/^(\d+(?:[.,]\d{1,2})?)\s*%$/);
    if (pctMatch) {
        const pct = Number.parseFloat(pctMatch[1].replace(",", "."));
        if (Number.isFinite(pct) && pct > 0 && pct <= 400) {
            return { valid: true, value: `${Number(pct.toFixed(2))}%` };
        }
        return { valid: false, value: "" };
    }

    return { valid: false, value: "" };
}

export function normalizeCompatResolution(rawValue) {
    return parseCompatResolutionInput(rawValue).value;
}

export function normalizeCompatInputMethods(rawValue) {
    const list = Array.isArray(rawValue)
        ? rawValue
        : typeof rawValue === "string"
        ? rawValue.split(",")
        : [];
    const selected = new Set();
    for (const item of list) {
        const clean = String(item || "").trim().toLowerCase();
        if (COMPAT_INPUT_METHOD_SET.has(clean)) {
            selected.add(clean);
        }
    }
    return COMPAT_INPUT_METHODS.map((item) => item.id).filter((id) =>
        selected.has(id)
    );
}

function computeInputCountsFromReports(reports) {
    let touch = 0;
    let controller = 0;
    for (const report of reports || []) {
        const methods = normalizeCompatInputMethods(
            report?.inputMethods ?? report?.input_methods
        );
        if (methods.includes("touch")) touch += 1;
        if (methods.includes("controller")) controller += 1;
    }
    return { touch, controller };
}

export function getCompatStatusMeta(rawStatus, fallbackWorks = null) {
    return COMPAT_STATUS_MAP[normalizeCompatStatus(rawStatus, fallbackWorks)];
}

export function normalizeCompatSummary(summary) {
    const reports = Array.isArray(summary?.reports)
        ? summary.reports.map((report) => {
              const meta = getCompatStatusMeta(report?.status, report?.works);
              return {
                  ...report,
                  status: meta.id,
                  works: meta.works,
                  portVersion: normalizeCompatPortVersion(
                      report?.portVersion ?? report?.port_version
                  ),
                  ram: normalizeCompatRam(report?.ram),
                  resolution: normalizeCompatResolution(report?.resolution),
                  inputMethods: normalizeCompatInputMethods(
                      report?.inputMethods ?? report?.input_methods
                  ),
              };
          })
        : [];

    const rawCounts = summary?.counts || {};
    const hasExplicitCounts =
        rawCounts &&
        (rawCounts.playable_60 !== undefined ||
            rawCounts.playable_30 !== undefined ||
            rawCounts.low_fps !== undefined ||
            rawCounts.crash !== undefined);

    const counts = hasExplicitCounts
        ? {
              playable_60: Number(rawCounts.playable_60) || 0,
              playable_30: Number(rawCounts.playable_30) || 0,
              low_fps: Number(rawCounts.low_fps) || 0,
              crash: Number(rawCounts.crash) || 0,
          }
        : {
              playable_60: 0,
              playable_30: Number(summary?.yes) || 0,
              low_fps: 0,
              crash: Number(summary?.no) || 0,
          };

    const rawInputCounts = summary?.inputCounts || summary?.input_counts;
    const hasExplicitInputCounts =
        rawInputCounts &&
        (rawInputCounts.touch !== undefined ||
            rawInputCounts.controller !== undefined);
    const inputCounts = hasExplicitInputCounts
        ? {
              touch: Math.max(0, Number(rawInputCounts.touch) || 0),
              controller: Math.max(0, Number(rawInputCounts.controller) || 0),
          }
        : computeInputCountsFromReports(reports);

    const playableCount = counts.playable_60 + counts.playable_30;
    const unplayableCount = counts.low_fps + counts.crash;

    return {
        yes: playableCount,
        no: unplayableCount,
        total: playableCount + unplayableCount,
        counts,
        inputCounts,
        reports,
    };
}

function readCachedCompatibility(portId) {
    try {
        const raw = localStorage.getItem(COMPATIBILITY_CACHE_PREFIX + portId);
        if (!raw) return null;
        const cached = JSON.parse(raw);
        if (
            !cached ||
            typeof cached.savedAt !== "number" ||
            Date.now() - cached.savedAt > COMPATIBILITY_CACHE_TTL ||
            !cached.value ||
            typeof cached.value !== "object"
        ) {
            localStorage.removeItem(COMPATIBILITY_CACHE_PREFIX + portId);
            return null;
        }
        return cached.value;
    } catch {
        return null;
    }
}

function writeCachedCompatibility(data) {
    try {
        for (const [portId, value] of Object.entries(data || {})) {
            localStorage.setItem(
                COMPATIBILITY_CACHE_PREFIX + portId,
                JSON.stringify({ savedAt: Date.now(), value })
            );
        }
    } catch {
        // Storage may be unavailable or full; the API response still works.
    }
}

const compatUpdateListeners = new Set();

export function subscribeCompatibilityUpdates(listener) {
    if (typeof listener !== "function") return () => {};
    compatUpdateListeners.add(listener);
    return () => {
        compatUpdateListeners.delete(listener);
    };
}

function notifyCompatibilityUpdated(portId, summary) {
    if (!portId || !summary || typeof summary !== "object") return;
    for (const listener of compatUpdateListeners) {
        try {
            listener(portId, summary);
        } catch {
            // Keep other listeners running
        }
    }
}

function parseSnapshotTimestamp(snapshot) {
    const raw = snapshot?.generatedAt;
    if (!raw) return 0;
    const ms = Date.parse(raw);
    return Number.isFinite(ms) ? ms : 0;
}

function readCompatOverrides(snapshotTimestampMs = 0) {
    try {
        const raw = localStorage.getItem(COMPAT_OVERRIDES_STORAGE_KEY);
        if (!raw) return {};
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
            return {};
        }

        const now = Date.now();
        const active = {};
        let pruned = false;
        for (const [portId, entry] of Object.entries(parsed)) {
            if (
                entry &&
                typeof entry.savedAt === "number" &&
                now - entry.savedAt <= COMPAT_OVERRIDES_TTL_MS &&
                entry.summary &&
                typeof entry.summary === "object"
            ) {
                if (snapshotTimestampMs > 0 && entry.savedAt < snapshotTimestampMs) {
                    pruned = true;
                    continue;
                }
                active[portId] = normalizeCompatSummary(entry.summary);
            } else {
                pruned = true;
            }
        }

        if (pruned) {
            const compact = {};
            for (const [portId, entry] of Object.entries(parsed)) {
                if (active[portId]) compact[portId] = entry;
            }
            if (Object.keys(compact).length > 0) {
                localStorage.setItem(COMPAT_OVERRIDES_STORAGE_KEY, JSON.stringify(compact));
            } else {
                localStorage.removeItem(COMPAT_OVERRIDES_STORAGE_KEY);
            }
        }

        return active;
    } catch {
        return {};
    }
}

function saveCompatOverride(portId, summary) {
    if (!portId || !summary || typeof summary !== "object") return;
    try {
        const raw = localStorage.getItem(COMPAT_OVERRIDES_STORAGE_KEY);
        const parsed = raw ? JSON.parse(raw) : {};
        const map =
            parsed && typeof parsed === "object" && !Array.isArray(parsed)
                ? parsed
                : {};
        const now = Date.now();
        map[portId] = {
            savedAt: now,
            summary: normalizeCompatSummary(summary),
        };
        const entries = Object.entries(map).filter(
            ([, entry]) =>
                entry &&
                typeof entry.savedAt === "number" &&
                now - entry.savedAt <= COMPAT_OVERRIDES_TTL_MS
        );
        localStorage.setItem(
            COMPAT_OVERRIDES_STORAGE_KEY,
            JSON.stringify(Object.fromEntries(entries.slice(-40)))
        );
    } catch {
        // Ignore storage write errors.
    }
}

function clearHardwareSearchStorageCache() {
    try {
        const prefix = COMPATIBILITY_CACHE_PREFIX + "hardware-search:";
        const toRemove = [];
        for (let i = 0; i < localStorage.length; i++) {
            const key = localStorage.key(i);
            if (key?.startsWith(prefix)) toRemove.push(key);
        }
        for (const key of toRemove) localStorage.removeItem(key);
    } catch {
        // Ignore storage errors.
    }
}

function getCompatTokenFingerprint(token) {
    return typeof token === "string" ? token.slice(0, 16) : "";
}

function normalizeMyCompatReportEntry(entry, portId = "") {
    if (!entry || typeof entry !== "object") return null;
    const cleanPortId = String(portId || entry.portId || entry.port_id || "").trim();
    const deviceId = String(entry.deviceId || entry.device_id || "").trim();
    const rawName = String(entry.deviceName || entry.device_name || "").trim();
    const explicitSoc = String(entry.deviceSoc || entry.soc || "").trim();
    const parts = parseDeviceDisplayParts(rawName, explicitSoc);
    const model = String(entry.model || parts.model || rawName || "").trim();
    const soc = explicitSoc || parts.soc;
    const meta = getCompatStatusMeta(entry.status, entry.works);
    if (!meta?.id) return null;
    return {
        portId: cleanPortId,
        deviceId,
        deviceName: rawName || model,
        model: model || rawName,
        soc,
        status: meta.id,
        works: meta.works,
        portVersion: normalizeCompatPortVersion(
            entry.portVersion ?? entry.port_version
        ),
        ram: normalizeCompatRam(entry.ram),
        resolution: normalizeCompatResolution(entry.resolution),
        inputMethods: normalizeCompatInputMethods(
            entry.inputMethods ?? entry.input_methods
        ),
        updatedAt: String(entry.updatedAt || entry.updated_at || ""),
    };
}

function parseStoredMyCompatMap(raw, token) {
    if (!raw || !token) return null;
    const parsed = JSON.parse(raw);
    if (
        !parsed ||
        parsed.fp !== getCompatTokenFingerprint(token) ||
        !parsed.reports ||
        typeof parsed.reports !== "object" ||
        Array.isArray(parsed.reports)
    ) {
        return null;
    }
    const normalized = {};
    for (const [portId, entry] of Object.entries(parsed.reports)) {
        const clean = normalizeMyCompatReportEntry(entry, portId);
        if (portId && clean) normalized[portId] = clean;
    }
    return normalized;
}

function readSessionCompatReports(token) {
    if (!token) return {};
    try {
        const sessionRaw = sessionStorage.getItem(SESSION_COMPAT_REPORTS_KEY);
        if (sessionRaw) {
            const parsedSession = parseStoredMyCompatMap(sessionRaw, token);
            if (parsedSession) return parsedSession;
            sessionStorage.removeItem(SESSION_COMPAT_REPORTS_KEY);
        }
    } catch {
        // Fall through to persistent storage.
    }
    try {
        const localRaw = localStorage.getItem(MY_COMPAT_REPORTS_STORAGE_KEY);
        if (localRaw) {
            const parsedLocal = parseStoredMyCompatMap(localRaw, token);
            if (parsedLocal) return parsedLocal;
            localStorage.removeItem(MY_COMPAT_REPORTS_STORAGE_KEY);
        }
    } catch {
        // Ignore storage read errors.
    }
    return {};
}

function writeSessionCompatReports(token, reports) {
    if (!token) return;
    const payload = JSON.stringify({
        fp: getCompatTokenFingerprint(token),
        reports,
    });
    try {
        sessionStorage.setItem(SESSION_COMPAT_REPORTS_KEY, payload);
    } catch {
        // Ignore sessionStorage write errors.
    }
    try {
        localStorage.setItem(MY_COMPAT_REPORTS_STORAGE_KEY, payload);
    } catch {
        // Ignore localStorage write errors.
    }
}

function getSessionCompatReports() {
    const existingToken = getStoredRatingToken();
    if (!existingToken) {
        sessionCompatReportsCache = {};
        sessionCompatReportsFp = "";
        return sessionCompatReportsCache;
    }
    const fp = getCompatTokenFingerprint(existingToken);
    if (!sessionCompatReportsCache || sessionCompatReportsFp !== fp) {
        sessionCompatReportsCache = readSessionCompatReports(existingToken);
        sessionCompatReportsFp = fp;
    }
    return sessionCompatReportsCache;
}

export function getMyCompatReportsList() {
    const map = getSessionCompatReports();
    return Object.entries(map)
        .map(([portId, entry]) => normalizeMyCompatReportEntry(entry, portId))
        .filter((item) => item && item.portId)
        .sort(
            (a, b) =>
                (Date.parse(b.updatedAt || "") || 0) -
                (Date.parse(a.updatedAt || "") || 0)
        );
}

export async function getPopularHardwarePresets({
    socLimit = 30,
    deviceLimit = 30,
} = {}) {
    try {
        const snapshot = await loadCommunitySummary();
        const compatibility = snapshot?.compatibility;
        if (!compatibility || typeof compatibility !== "object") {
            return { socs: [], devices: [] };
        }

        const overrides = readCompatOverrides();
        const merged = { ...compatibility, ...overrides };

        const socMap = new Map();
        const deviceMap = new Map();

        for (const summary of Object.values(merged)) {
            const reports = Array.isArray(summary?.reports) ? summary.reports : [];
            for (const report of reports) {
                if (!report || typeof report !== "object") continue;

                const rawSoc = String(report.deviceSoc || "").trim();
                const parsed = parseDeviceDisplayParts(
                    report.deviceName || report.deviceId,
                    rawSoc
                );
                const cleanSoc = rawSoc || parsed.soc;
                if (cleanSoc) {
                    const socKey = cleanSoc.toLowerCase();
                    const prev = socMap.get(socKey);
                    if (prev) {
                        prev.count += 1;
                    } else {
                        socMap.set(socKey, {
                            type: "soc",
                            value: cleanSoc,
                            count: 1,
                        });
                    }
                }

                const cleanModel = String(parsed.model || report.deviceName || "").trim();
                const deviceId = String(report.deviceId || "").trim();
                if (cleanModel) {
                    const devKey = deviceId
                        ? `id:${deviceId.toLowerCase()}`
                        : `name:${cleanModel.toLowerCase()}`;
                    const prev = deviceMap.get(devKey);
                    if (prev) {
                        prev.count += 1;
                    } else {
                        deviceMap.set(devKey, {
                            type: "device",
                            deviceId,
                            value: cleanModel,
                            soc: cleanSoc,
                            count: 1,
                        });
                    }
                }
            }
        }

        const socs = Array.from(socMap.values())
            .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value, "en"))
            .slice(0, socLimit);
        const devices = Array.from(deviceMap.values())
            .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value, "en"))
            .slice(0, deviceLimit);

        return { socs, devices };
    } catch {
        return { socs: [], devices: [] };
    }
}

async function searchSnapshotCompatibility({ deviceId, soc, query, limit }) {
    const snapshot = await loadCommunitySummary();
    const compatibility = snapshot?.compatibility;
    if (!compatibility || typeof compatibility !== "object") {
        return null;
    }

    const snapshotValues = Object.values(compatibility);
    const hasReportDetails =
        snapshotValues.length > 0 &&
        snapshotValues.some((item) => Array.isArray(item?.reports));
    if (!hasReportDetails) {
        return null;
    }

    const overrides = readCompatOverrides();
    const merged = { ...compatibility, ...overrides };

    const deviceIdLower = deviceId.toLowerCase();
    const socLower = soc.toLowerCase();
    const queryTerms = query
        ? query.toLowerCase().split(/\s+/).filter(Boolean)
        : [];

    const matches = [];
    for (const [portId, rawSummary] of Object.entries(merged)) {
        const reports = rawSummary?.reports;
        if (!Array.isArray(reports) || reports.length === 0) continue;

        for (const report of reports) {
            if (!report || typeof report !== "object") continue;

            const repDeviceId = String(report.deviceId || "").trim();
            const repDeviceName = String(report.deviceName || repDeviceId).trim();
            const repDeviceSoc = String(report.deviceSoc || "").trim();
            const repDeviceType = String(report.deviceType || "phone").trim() || "phone";

            if (deviceIdLower && repDeviceId.toLowerCase() !== deviceIdLower) {
                continue;
            }
            if (socLower) {
                const socTarget = (repDeviceSoc || repDeviceName).toLowerCase();
                if (!socTarget.includes(socLower)) continue;
            }
            if (queryTerms.length > 0) {
                const haystack = `${repDeviceName} ${repDeviceSoc} ${repDeviceId}`.toLowerCase();
                if (!queryTerms.every((term) => haystack.includes(term))) continue;
            }

            const meta = getCompatStatusMeta(report.status, report.works);
            matches.push({
                portId,
                deviceId: repDeviceId,
                deviceName: repDeviceName,
                deviceSoc: repDeviceSoc,
                deviceType: repDeviceType,
                status: meta.id,
                works: meta.works,
                portVersion: normalizeCompatPortVersion(
                    report.portVersion ?? report.port_version
                ),
                ram: normalizeCompatRam(report.ram),
                resolution: normalizeCompatResolution(report.resolution),
                inputMethods: normalizeCompatInputMethods(
                    report.inputMethods ?? report.input_methods
                ),
                updatedAt: String(report.updatedAt || ""),
            });
        }
    }

    matches.sort(
        (a, b) => (Date.parse(b.updatedAt || "") || 0) - (Date.parse(a.updatedAt || "") || 0)
    );
    return matches.slice(0, limit);
}

export function parseDeviceDisplayParts(rawName, explicitSoc = "") {
    const cleanName = String(rawName || "").trim();
    let soc = String(explicitSoc || "").trim();
    let model = cleanName;

    if (cleanName) {
        const trailing = cleanName.match(/^(.+?)\s*\(([^()]+)\)$/);
        if (trailing) {
            const candidateModel = trailing[1].trim();
            const candidateSoc = trailing[2].trim();
            if (!soc) {
                model = candidateModel;
                soc = candidateSoc;
            } else if (candidateSoc.toLowerCase() === soc.toLowerCase()) {
                model = candidateModel;
            }
        }
    }

    return { model, soc };
}

export function groupIdenticalCompatReports(reports) {
    const grouped = new Map();

    for (const item of reports || []) {
        if (!item) continue;
        const tier = getCompatStatusMeta(item.status, item.works);
        const { model, soc } = parseDeviceDisplayParts(
            item.deviceName || item.deviceId,
            item.deviceSoc || item.soc || ""
        );
        const portVersion = normalizeCompatPortVersion(
            item.portVersion ?? item.port_version
        );
        const ram = normalizeCompatRam(item.ram);
        const resolution = normalizeCompatResolution(item.resolution);
        const inputMethods = normalizeCompatInputMethods(
            item.inputMethods ?? item.input_methods
        );
        const deviceKey = String(item.deviceId || model || "")
            .trim()
            .toLowerCase();
        const versionKey = portVersion.toLowerCase();
        const ramKey = ram.toLowerCase();
        const resKey = resolution.toLowerCase();
        const key = `${deviceKey}::${tier.id}::${versionKey}::${ramKey}::${resKey}`;

        const existing = grouped.get(key);
        if (existing) {
            existing.count += 1;
            const mergedInputs = new Set([
                ...(existing.inputMethods || []),
                ...inputMethods,
            ]);
            existing.inputMethods = COMPAT_INPUT_METHODS.map((m) => m.id).filter(
                (id) => mergedInputs.has(id)
            );
            const prevTs = Date.parse(existing.updatedAt || "") || 0;
            const nextTs = Date.parse(item.updatedAt || "") || 0;
            if (nextTs > prevTs) {
                existing.updatedAt = item.updatedAt;
                if (portVersion) existing.portVersion = portVersion;
                if (ram) existing.ram = ram;
                if (resolution) existing.resolution = resolution;
            }
        } else {
            grouped.set(key, {
                ...item,
                status: tier.id,
                works: tier.works,
                portVersion,
                ram,
                resolution,
                inputMethods,
                model,
                soc,
                count: 1,
            });
        }
    }

    return Array.from(grouped.values()).sort((a, b) => {
        const tsDiff =
            (Date.parse(b.updatedAt || "") || 0) -
            (Date.parse(a.updatedAt || "") || 0);
        if (tsDiff !== 0) return tsDiff;
        return b.count - a.count;
    });
}

function normalizeDeviceRecord(device) {
    const id = String(device?.id || "");
    const rawName = String(device?.name || "").trim();
    const manufacturer = String(device?.manufacturer || "").trim();
    const deviceType = String(device?.deviceType || device?.device_type || "phone").trim() || "phone";
    const explicitModel = String(device?.model || "").trim();
    const explicitSoc = String(device?.soc || "").trim();

    const parsed = parseDeviceDisplayParts(rawName, explicitSoc);
    const model = explicitModel || parsed.model || rawName;
    const soc = explicitSoc || parsed.soc;
    const displayName = soc && model && !model.toLowerCase().includes(soc.toLowerCase())
        ? `${model} (${soc})`
        : (rawName || model);

    const searchText = [displayName, manufacturer, model, soc]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();

    const ram = normalizeCompatRam(
        device?.ram ?? device?.ram_gb ?? device?.ramGb
    );
    return {
        id,
        name: displayName,
        manufacturer,
        model,
        soc,
        deviceType,
        ...(ram ? { ram } : {}),
        lower: searchText,
        modelLower: model.toLowerCase(),
    };
}

export async function loadDevices() {
    if (devicesCache) return devicesCache;

    if (!devicesPromise) {
        devicesPromise = (async () => {
            // The device catalog is static data. Keep it off Supabase to avoid
            // invoking the retired action=devices endpoint (HTTP 410).
            const manifestUrl = new URL("../../assets/data/devices.json", import.meta.url);
            const manifestResponse = await fetch(manifestUrl, { cache: "default" });

            if (!manifestResponse.ok) {
                throw new Error(
                    `Could not load device catalog manifest (HTTP ${manifestResponse.status}).`
                );
            }

            const manifest = await manifestResponse.json();
            if (
                manifest?.format !== "napl-device-catalog-shards-v1" ||
                !Number.isInteger(manifest.total) ||
                !Array.isArray(manifest.chunks) ||
                manifest.chunks.length === 0
            ) {
                throw new Error("Device catalog manifest has an invalid format.");
            }

            const chunkNames = new Set();
            const chunks = await Promise.all(
                manifest.chunks.map(async (chunk) => {
                    if (
                        typeof chunk?.file !== "string" ||
                        !/^devices-part-\d{3}\.json$/.test(chunk.file) ||
                        chunkNames.has(chunk.file) ||
                        !Number.isInteger(chunk.records) ||
                        chunk.records < 0
                    ) {
                        throw new Error("Device catalog manifest contains an invalid shard.");
                    }
                    chunkNames.add(chunk.file);

                    const shardUrl = new URL(
                        `device-catalog/${chunk.file}`,
                        manifestUrl
                    );
                    const response = await fetch(shardUrl, { cache: "default" });
                    if (!response.ok) {
                        throw new Error(
                            `Could not load device catalog shard ${chunk.file} (HTTP ${response.status}).`
                        );
                    }

                    const records = await response.json();
                    if (!Array.isArray(records) || records.length !== chunk.records) {
                        throw new Error(
                            `Device catalog shard ${chunk.file} has an invalid record count.`
                        );
                    }
                    return records;
                })
            );

            const records = chunks.flat();
            if (records.length !== manifest.total) {
                throw new Error(
                    `Device catalog record count mismatch (expected ${manifest.total}, received ${records.length}).`
                );
            }

            const devices = records.map(normalizeDeviceRecord);
            if (devices.some((device) => !device.id || !device.name)) {
                throw new Error("Device catalog contains records without an ID or name.");
            }

            devicesCache = devices;
            return devicesCache;
        })();
    }

    try {
        return await devicesPromise;
    } catch (error) {
        devicesPromise = null;
        throw error;
    }
}

export function searchDevices(devices, query, limit = 25) {
    const clean = String(query || "").trim().toLowerCase();
    if (!clean) return [];

    const terms = clean.split(/\s+/).filter(Boolean);
    if (terms.length === 0) return [];

    const startsWithMatches = [];
    const otherMatches = [];

    for (const device of devices) {
        let allMatch = true;
        for (const term of terms) {
            if (!device.lower.includes(term)) {
                allMatch = false;
                break;
            }
        }
        if (!allMatch) continue;

        if (device.modelLower.startsWith(clean) || device.lower.startsWith(clean)) {
            startsWithMatches.push(device);
        } else {
            otherMatches.push(device);
        }

        if (
            startsWithMatches.length >= limit &&
            otherMatches.length >= limit
        ) {
            break;
        }
    }

    return [...startsWithMatches, ...otherMatches].slice(0, limit);
}

export function buildHardwareIndex(devices) {
    const socMap = new Map();
    for (const device of devices || []) {
        const soc = String(device?.soc || "").trim();
        if (!soc) continue;
        const key = soc.toLowerCase();
        const existing = socMap.get(key);
        if (existing) {
            existing.count += 1;
        } else {
            socMap.set(key, {
                soc,
                count: 1,
                lower: soc.toLowerCase(),
            });
        }
    }

    const socs = Array.from(socMap.values()).sort((a, b) =>
        b.count - a.count || a.soc.localeCompare(b.soc, "en")
    );

    return { devices: devices || [], socs };
}

export function searchHardwareCatalog(
    hardwareIndex,
    query,
    { socLimit = 6, deviceLimit = 18 } = {}
) {
    const clean = String(query || "").trim().toLowerCase();
    if (!clean) return { socs: [], devices: [] };

    const terms = clean.split(/\s+/).filter(Boolean);
    if (terms.length === 0) return { socs: [], devices: [] };

    const socStarts = [];
    const socContains = [];

    for (const entry of hardwareIndex?.socs || []) {
        if (!terms.every((t) => entry.lower.includes(t))) continue;
        if (entry.lower.startsWith(clean)) socStarts.push(entry);
        else socContains.push(entry);
    }

    const socs = [...socStarts, ...socContains].slice(0, socLimit);
    const devices = searchDevices(
        hardwareIndex?.devices || [],
        query,
        deviceLimit
    );

    return { socs, devices };
}

export async function searchCompatibilityByHardware({
    deviceId = "",
    soc = "",
    query = "",
    limit = 200,
} = {}) {
    const clampedLimit = Math.min(Math.max(Number(limit) || 200, 1), 200);
    const normalized = {
        deviceId: String(deviceId || "").trim(),
        soc: String(soc || "").trim(),
        query: String(query || "").trim(),
        limit: clampedLimit,
    };
    const cacheKey = JSON.stringify(normalized);
    const now = Date.now();
    const memoryCached = compatibilitySearchCache.get(cacheKey);
    if (memoryCached && now - memoryCached.savedAt < COMPATIBILITY_SEARCH_CACHE_TTL) {
        return memoryCached.value;
    }

    if (compatibilitySearchPromises.has(cacheKey)) {
        return compatibilitySearchPromises.get(cacheKey);
    }

    const request = (async () => {
        // Search the static GitHub community snapshot (+ local overrides) first
        // so Compatibility page queries trigger zero Supabase invocations or egress.
        try {
            const snapshotResults = await searchSnapshotCompatibility(normalized);
            if (Array.isArray(snapshotResults)) {
                const entry = { savedAt: Date.now(), value: snapshotResults };
                compatibilitySearchCache.set(cacheKey, entry);
                return snapshotResults;
            }
        } catch (error) {
            console.warn("NAPL: static compatibility search unavailable; falling back to API.", error);
        }

        const storageKey = COMPATIBILITY_CACHE_PREFIX + "hardware-search:" + encodeURIComponent(cacheKey);
        try {
            const stored = JSON.parse(localStorage.getItem(storageKey) || "null");
            const ttl = Array.isArray(stored?.value) && stored.value.length === 0
                ? 60_000
                : COMPATIBILITY_SEARCH_CACHE_TTL;
            if (stored && typeof stored.savedAt === "number" && Date.now() - stored.savedAt < ttl && Array.isArray(stored.value)) {
                compatibilitySearchCache.set(cacheKey, stored);
                return stored.value;
            }
        } catch {
            // Continue with a network request when local storage is unavailable.
        }

        const params = new URLSearchParams({ action: "search" });
        if (normalized.deviceId) params.set("device_id", normalized.deviceId);
        if (normalized.soc) params.set("soc", normalized.soc);
        if (normalized.query) params.set("q", normalized.query);
        params.set("limit", String(clampedLimit));

        const response = await fetch(
            `${COMPATIBILITY_API_URL}?${params.toString()}`,
            { method: "GET", cache: "default" }
        );

        if (!response.ok) {
            throw new Error(`Compatibility search failed (HTTP ${response.status}).`);
        }

        const payload = await response.json();
        if (!payload?.success || !Array.isArray(payload.reports)) {
            throw new Error("Compatibility search returned an invalid response.");
        }

        const value = payload.reports.map((report) => {
            const meta = getCompatStatusMeta(report?.status, report?.works);
            return {
                portId: String(report?.portId || "").trim(),
                deviceId: String(report?.deviceId || "").trim(),
                deviceName: String(report?.deviceName || report?.deviceId || "").trim(),
                deviceSoc: String(report?.deviceSoc || "").trim(),
                deviceType: String(report?.deviceType || "phone").trim() || "phone",
                status: meta.id,
                works: meta.works,
                portVersion: normalizeCompatPortVersion(
                    report?.portVersion ?? report?.port_version
                ),
                ram: normalizeCompatRam(report?.ram),
                resolution: normalizeCompatResolution(report?.resolution),
                inputMethods: normalizeCompatInputMethods(
                    report?.inputMethods ?? report?.input_methods
                ),
                updatedAt: String(report?.updatedAt || ""),
            };
        });

        const entry = { savedAt: Date.now(), value };
        compatibilitySearchCache.set(cacheKey, entry);
        try {
            localStorage.setItem(storageKey, JSON.stringify(entry));
            const keys = [];
            for (let i = 0; i < localStorage.length; i++) {
                const key = localStorage.key(i);
                if (key?.startsWith(COMPATIBILITY_CACHE_PREFIX + "hardware-search:")) keys.push(key);
            }
            if (keys.length > 30) {
                for (const key of keys.slice(0, keys.length - 30)) localStorage.removeItem(key);
            }
        } catch {
            // Memory cache still prevents repeated requests during this page session.
        }
        return value;
    })();

    compatibilitySearchPromises.set(cacheKey, request);
    try {
        return await request;
    } finally {
        compatibilitySearchPromises.delete(cacheKey);
    }
}

export function getStoredUserDevice() {
    try {
        const raw = localStorage.getItem(USER_DEVICE_STORAGE_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (
            parsed &&
            typeof parsed.id === "string" &&
            parsed.id.trim() &&
            typeof parsed.name === "string" &&
            parsed.name.trim()
        ) {
            const parts = parseDeviceDisplayParts(parsed.name, parsed.soc || "");
            const ram = normalizeCompatRam(parsed.ram);
            return {
                id: parsed.id,
                name: parsed.name,
                model: typeof parsed.model === "string" && parsed.model.trim()
                    ? parsed.model.trim()
                    : parts.model,
                soc: typeof parsed.soc === "string" && parsed.soc.trim()
                    ? parsed.soc.trim()
                    : parts.soc,
                ...(ram ? { ram } : {}),
            };
        }
    } catch {
        // Ignore storage read errors
    }
    return null;
}

export function setStoredUserDevice(device) {
    try {
        if (!device) {
            localStorage.removeItem(USER_DEVICE_STORAGE_KEY);
            return;
        }
        const ram = normalizeCompatRam(device.ram);
        localStorage.setItem(
            USER_DEVICE_STORAGE_KEY,
            JSON.stringify({
                id: device.id,
                name: device.name,
                model: device.model || "",
                soc: device.soc || "",
                ...(ram ? { ram } : {}),
            })
        );
    } catch {
        // Ignore storage write errors
    }
}

export async function loadGameCompatibility(portIds, fresh = false) {
    const cleanIds = Array.from(
        new Set(
            (portIds || []).map((id) => String(id || "").trim()).filter(Boolean)
        )
    );

    if (cleanIds.length === 0) return {};

    const cached = {};
    const missingIds = [];

    if (!fresh) {
        // Prefer the static GitHub snapshot (zero Supabase calls) over stale
        // localStorage entries so newly regenerated snapshots appear immediately,
        // while keeping local overrides that are newer than the snapshot.
        let snapshot = null;
        let snapshotTime = 0;
        let hasReportDetails = false;
        try {
            snapshot = await loadCommunitySummary();
            snapshotTime = parseSnapshotTimestamp(snapshot);
            const compatibility = snapshot?.compatibility;
            const snapshotValues =
                compatibility && typeof compatibility === "object"
                    ? Object.values(compatibility)
                    : [];
            hasReportDetails =
                compatibility &&
                typeof compatibility === "object" &&
                snapshotValues.length > 0 &&
                snapshotValues.some((item) => Array.isArray(item?.reports));
        } catch (error) {
            console.warn("NAPL: could not load static compatibility snapshot.", error);
        }

        const overrides = readCompatOverrides(snapshotTime);
        const fromSnapshot = {};
        for (const id of cleanIds) {
            if (overrides[id]) {
                cached[id] = overrides[id];
                continue;
            }
            if (hasReportDetails) {
                const value = snapshot.compatibility[id];
                fromSnapshot[id] = value
                    ? normalizeCompatSummary(value)
                    : {
                          yes: 0,
                          no: 0,
                          total: 0,
                          counts: {
                              playable_60: 0,
                              playable_30: 0,
                              low_fps: 0,
                              crash: 0,
                          },
                          inputCounts: {
                              touch: 0,
                              controller: 0,
                          },
                          reports: [],
                      };
                continue;
            }
            const value = readCachedCompatibility(id);
            if (value) cached[id] = value;
            else missingIds.push(id);
        }
        if (hasReportDetails) {
            return { ...cached, ...fromSnapshot };
        }
        if (missingIds.length === 0) return cached;
    }

    const requestedIds = fresh ? cleanIds : missingIds;
    if (requestedIds.length === 0) return cached;

    const CHUNK_SIZE = 50;
    const chunks = [];
    for (let i = 0; i < requestedIds.length; i += CHUNK_SIZE) {
        chunks.push(requestedIds.slice(i, i + CHUNK_SIZE));
    }

    try {
        const normalizedMap = {};
        await Promise.all(
            chunks.map(async (chunk) => {
                const params = new URLSearchParams({
                    port_ids: chunk.join(","),
                });
                if (fresh) params.set("fresh", "1");
                const response = await fetch(
                    `${COMPATIBILITY_API_URL}?${params.toString()}`,
                    {
                        method: "GET",
                        cache: fresh ? "no-store" : "default",
                    }
                );

                if (!response.ok) {
                    throw new Error(
                        `Compatibility API returned HTTP ${response.status}.`
                    );
                }

                const data = await response.json();
                if (!data || typeof data.compatibility !== "object") return;

                for (const [id, summaryValue] of Object.entries(
                    data.compatibility
                )) {
                    normalizedMap[id] = normalizeCompatSummary(summaryValue);
                }
            })
        );
        if (Object.keys(normalizedMap).length > 0) {
            writeCachedCompatibility(normalizedMap);
        }
        return { ...cached, ...normalizedMap };
    } catch (error) {
        console.warn("NAPL: could not load compatibility reports.", error);
        return cached;
    }
}

let allCompatCache = null;
let allCompatSnapshotTime = 0;
let allCompatPromise = null;

export async function loadAllCompatibilitySummaries(forceRefresh = false) {
    if (!forceRefresh && allCompatCache) {
        return { ...allCompatCache, ...readCompatOverrides(allCompatSnapshotTime) };
    }

    if (!forceRefresh && allCompatPromise) {
        const base = await allCompatPromise;
        return { ...(base || {}), ...readCompatOverrides(allCompatSnapshotTime) };
    }

    const request = (async () => {
        try {
            const snapshot = await loadCommunitySummary(forceRefresh);
            const rawCompat = snapshot?.compatibility;
            const normalized = {};

            if (rawCompat && typeof rawCompat === "object") {
                for (const [portId, entry] of Object.entries(rawCompat)) {
                    const cleanId = String(portId || "").trim();
                    if (!cleanId || !entry || typeof entry !== "object") continue;
                    normalized[cleanId] = normalizeCompatSummary(entry);
                }
            }

            if (Object.keys(normalized).length > 0) {
                allCompatSnapshotTime = parseSnapshotTimestamp(snapshot);
                allCompatCache = normalized;
                return normalized;
            }
            return allCompatCache || {};
        } catch (error) {
            console.warn(
                "NAPL: could not load static compatibility summaries.",
                error
            );
            return allCompatCache || {};
        } finally {
            if (allCompatPromise === request) {
                allCompatPromise = null;
            }
        }
    })();

    allCompatPromise = request;
    const base = await request;
    return { ...(base || {}), ...readCompatOverrides(allCompatSnapshotTime) };
}

export async function reconcileMissingCompatForAccount(portIds = []) {
    const cleanIds = Array.from(
        new Set(
            (portIds || [])
                .map((id) => String(id || "").trim())
                .filter((id) => id && !reconciledCompatIds.has(id))
        )
    );
    if (cleanIds.length === 0) return {};
    for (const id of cleanIds) reconciledCompatIds.add(id);

    const refreshed = await loadGameCompatibility(cleanIds, true);
    const updated = {};
    for (const id of cleanIds) {
        const entry = refreshed?.[id];
        if (!entry || typeof entry !== "object") continue;
        const normalized = normalizeCompatSummary(entry);
        if (normalized.total > 0 || normalized.reports.length > 0) {
            if (allCompatCache) allCompatCache[id] = normalized;
            saveCompatOverride(id, normalized);
            notifyCompatibilityUpdated(id, normalized);
            updated[id] = normalized;
        }
    }
    return updated;
}

export function applyExternalCompatibilityUpdate(
    portId,
    summary = null,
    { deviceId = "", removed = false, report = null } = {}
) {
    if (!portId) return;
    const token = getStoredRatingToken();
    if (token) {
        const reports = getSessionCompatReports();
        if (removed) {
            if (!deviceId || !reports[portId] || reports[portId].deviceId === deviceId) {
                delete reports[portId];
                writeSessionCompatReports(token, reports);
            }
        } else if (report && typeof report === "object") {
            const normalized = normalizeMyCompatReportEntry({
                ...reports[portId],
                ...report,
                portId,
                deviceId: report.device_id || report.deviceId || deviceId || reports[portId]?.deviceId || "",
            });
            if (normalized) {
                reports[portId] = normalized;
                writeSessionCompatReports(token, reports);
            }
        }
    }

    compatibilitySearchCache.clear();
    compatibilitySearchPromises.clear();
    clearHardwareSearchStorageCache();

    if (summary && typeof summary === "object") {
        const normalizedSummary = normalizeCompatSummary(summary);
        writeCachedCompatibility({ [portId]: normalizedSummary });
        saveCompatOverride(portId, normalizedSummary);
        notifyCompatibilityUpdated(portId, normalizedSummary);
    }
}

export function createCompatibilityActions() {
    return {
        async loadSummary(portId) {
            const summaries = await loadGameCompatibility([portId]);
            return summaries[portId] || null;
        },

        async getMyReport(portId) {
            if (!portId) return null;
            const reports = getSessionCompatReports();
            return reports[portId] || null;
        },

        async submitReport({
            portId,
            deviceId,
            deviceName = "",
            deviceModel = "",
            deviceSoc = "",
            status,
            works,
            portVersion = "",
            ram = "",
            resolution = "",
            inputMethods = [],
        }) {
            const token = await getRatingToken();
            const accessToken = await getAccessToken().catch(() => null);
            const headers = { "Content-Type": "application/json" };
            if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
            const meta = getCompatStatusMeta(status, works);
            const parsedRam = parseCompatRamInput(ram);
            if (!parsedRam.valid) {
                throw new Error("RAM must be a whole number in GB (e.g. 2, 4, 12 GB).");
            }
            const parsedResolution = parseCompatResolutionInput(resolution);
            if (!parsedResolution.valid) {
                throw new Error("Resolution must be x1, x1.5, 1650x720, 540p, or 80%.");
            }
            const cleanPortVersion = normalizeCompatPortVersion(portVersion);
            const cleanRam = parsedRam.value;
            const cleanResolution = parsedResolution.value;
            const cleanInputMethods = normalizeCompatInputMethods(inputMethods);

            const response = await fetch(COMPATIBILITY_API_URL, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    token,
                    port_id: portId,
                    device_id: deviceId,
                    status: meta.id,
                    works: meta.works,
                    port_version: cleanPortVersion,
                    ram: cleanRam,
                    resolution: cleanResolution,
                    input_methods: cleanInputMethods,
                }),
                cache: "no-store",
            });

            const raw = await response.text();
            let data = {};
            try {
                data = raw ? JSON.parse(raw) : {};
            } catch {
                throw new Error(
                    "The compatibility server returned an invalid response."
                );
            }

            if (!response.ok || !data.success) {
                throw new Error(
                    data.error ||
                        `Compatibility server error (HTTP ${response.status}).`
                );
            }

            const nowIso = new Date().toISOString();
            const reports = getSessionCompatReports();
            reports[portId] = normalizeMyCompatReportEntry({
                deviceId,
                deviceName: deviceName || deviceModel,
                model: deviceModel || deviceName,
                soc: deviceSoc,
                status: meta.id,
                works: meta.works,
                portVersion: cleanPortVersion,
                ram: cleanRam,
                resolution: cleanResolution,
                inputMethods: cleanInputMethods,
                updatedAt: nowIso,
            });
            writeSessionCompatReports(token, reports);

            if (cleanRam) {
                const storedDevice = getStoredUserDevice();
                if (storedDevice && storedDevice.id === deviceId) {
                    setStoredUserDevice({ ...storedDevice, ram: cleanRam });
                }
            }

            compatibilitySearchCache.clear();
            compatibilitySearchPromises.clear();
            clearHardwareSearchStorageCache();

            const reconcileSummary = (rawSummary) => {
                if (!rawSummary || typeof rawSummary !== "object") return null;
                const serverAwareVersionInputs =
                    rawSummary.inputCounts !== undefined ||
                    rawSummary.input_counts !== undefined ||
                    data.report?.portVersion !== undefined ||
                    data.report?.port_version !== undefined;
                const serverAwareSpecs =
                    data.report?.ram !== undefined ||
                    data.report?.resolution !== undefined;

                if (serverAwareVersionInputs && serverAwareSpecs) {
                    return normalizeCompatSummary(rawSummary);
                }

                // Remote Edge Function may not be redeployed with the latest optional fields yet:
                // attach submitted fields onto the matching fresh report locally so the UI
                // and session reloads reflect them immediately.
                const previousCached =
                    readCompatOverrides()[portId] ||
                    readCachedCompatibility(portId);
                const nextReports = Array.isArray(rawSummary.reports)
                    ? rawSummary.reports.map((entry) => ({ ...entry }))
                    : [];

                let patched = false;
                for (let i = 0; i < nextReports.length; i += 1) {
                    const entry = nextReports[i];
                    if (
                        !patched &&
                        String(entry?.deviceId || "").trim() === String(deviceId).trim() &&
                        getCompatStatusMeta(entry?.status, entry?.works).id === meta.id
                    ) {
                        nextReports[i] = {
                            ...entry,
                            portVersion: serverAwareVersionInputs
                                ? normalizeCompatPortVersion(entry?.portVersion ?? entry?.port_version) || cleanPortVersion
                                : cleanPortVersion,
                            ram: serverAwareSpecs
                                ? normalizeCompatRam(entry?.ram) || cleanRam
                                : cleanRam,
                            resolution: serverAwareSpecs
                                ? normalizeCompatResolution(entry?.resolution) || cleanResolution
                                : cleanResolution,
                            inputMethods: serverAwareVersionInputs
                                ? normalizeCompatInputMethods(entry?.inputMethods ?? entry?.input_methods)
                                : cleanInputMethods,
                            updatedAt: entry.updatedAt || nowIso,
                        };
                        patched = true;
                        continue;
                    }
                    const prevMatch = previousCached?.reports?.find(
                        (prev) =>
                            String(prev?.deviceId || "").trim() ===
                                String(entry?.deviceId || "").trim() &&
                            String(prev?.updatedAt || "") ===
                                String(entry?.updatedAt || "")
                    );
                    if (prevMatch) {
                        nextReports[i] = {
                            ...entry,
                            portVersion:
                                normalizeCompatPortVersion(entry?.portVersion ?? entry?.port_version) ||
                                prevMatch.portVersion ||
                                "",
                            ram:
                                normalizeCompatRam(entry?.ram) ||
                                prevMatch.ram ||
                                "",
                            resolution:
                                normalizeCompatResolution(entry?.resolution) ||
                                prevMatch.resolution ||
                                "",
                            inputMethods:
                                normalizeCompatInputMethods(entry?.inputMethods ?? entry?.input_methods).length > 0
                                    ? entry.inputMethods
                                    : prevMatch.inputMethods || [],
                        };
                    }
                }

                return normalizeCompatSummary({
                    ...rawSummary,
                    reports: nextReports,
                });
            };

            if (data.summary && typeof data.summary === "object") {
                const normalizedSummary = reconcileSummary(data.summary);
                writeCachedCompatibility({ [portId]: normalizedSummary });
                saveCompatOverride(portId, normalizedSummary);
                notifyCompatibilityUpdated(portId, normalizedSummary);
                return {
                    report: data.report,
                    summary: normalizedSummary,
                    myReport: reports[portId],
                };
            }

            const refreshed = await loadGameCompatibility([portId], true);
            const fallbackSummary = reconcileSummary(refreshed[portId]);
            if (fallbackSummary) {
                writeCachedCompatibility({ [portId]: fallbackSummary });
                saveCompatOverride(portId, fallbackSummary);
                notifyCompatibilityUpdated(portId, fallbackSummary);
            }
            return {
                report: data.report,
                summary: fallbackSummary,
                myReport: reports[portId],
            };
        },

        async deleteReport({ portId, deviceId = "" }) {
            const token = await getRatingToken();
            const accessToken = await getAccessToken().catch(() => null);
            const headers = { "Content-Type": "application/json" };
            if (accessToken) headers.Authorization = `Bearer ${accessToken}`;

            const response = await fetch(COMPATIBILITY_API_URL, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    action: "delete",
                    token,
                    port_id: portId,
                    device_id: deviceId,
                }),
                cache: "no-store",
            });

            const raw = await response.text();
            let data = {};
            try {
                data = raw ? JSON.parse(raw) : {};
            } catch {
                throw new Error(
                    "The compatibility server returned an invalid response."
                );
            }

            if (!response.ok || !data.success) {
                if (
                    response.status === 400 &&
                    data?.error ===
                        "port_id, device_id, token, and a valid status are required."
                ) {
                    throw new Error(
                        "Report deletion is not active on the server yet. Deploy the updated compatibility Edge Function and SQL migration on Supabase."
                    );
                }
                throw new Error(
                    data.error ||
                        `Compatibility server error (HTTP ${response.status}).`
                );
            }

            const reports = getSessionCompatReports();
            delete reports[portId];
            writeSessionCompatReports(token, reports);

            compatibilitySearchCache.clear();
            compatibilitySearchPromises.clear();
            clearHardwareSearchStorageCache();

            if (data.summary && typeof data.summary === "object") {
                const normalizedSummary = normalizeCompatSummary(data.summary);
                writeCachedCompatibility({ [portId]: normalizedSummary });
                saveCompatOverride(portId, normalizedSummary);
                notifyCompatibilityUpdated(portId, normalizedSummary);
                return {
                    removed: Boolean(data.removed),
                    summary: normalizedSummary,
                };
            }

            const refreshed = await loadGameCompatibility([portId], true);
            const fallbackSummary = refreshed[portId] || null;
            if (fallbackSummary) {
                saveCompatOverride(portId, fallbackSummary);
                notifyCompatibilityUpdated(portId, fallbackSummary);
            }
            return {
                removed: Boolean(data.removed),
                summary: fallbackSummary,
            };
        },

        async reportBrokenLink({ portId, reason = "", note = "", url }) {
            const storageKey = "napl_link_report_client_v1";
            let clientId = "";

            try {
                clientId = localStorage.getItem(storageKey) || "";
                if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(clientId)) {
                    clientId = crypto.randomUUID();
                    localStorage.setItem(storageKey, clientId);
                }
            } catch {
                clientId = crypto.randomUUID();
            }

            const baseReason = String(reason || "").trim().slice(0, 120);
            const cleanNote = String(note || "")
                .replace(/\s+/g, " ")
                .trim()
                .slice(0, 80);

            const payload = {
                client_id: clientId,
                port_id: portId,
                reason: baseReason,
                url,
            };
            if (cleanNote) {
                payload.note = cleanNote;
            }

            const submitPayload = async (bodyPayload) => {
                const headers = {
                    "Content-Type": "application/json",
                };
                const accessToken = await getAccessToken().catch(() => "");
                if (accessToken) {
                    headers.Authorization = `Bearer ${accessToken}`;
                }
                const response = await fetch(REPORT_LINK_API_URL, {
                    method: "POST",
                    headers,
                    body: JSON.stringify(bodyPayload),
                    cache: "no-store",
                });

                const raw = await response.text();
                let data = {};
                try {
                    data = raw ? JSON.parse(raw) : {};
                } catch {
                    throw new Error(
                        "The report server returned an invalid response."
                    );
                }

                return { response, data };
            };

            let { response, data } = await submitPayload(payload);

            if (
                response.status === 400 &&
                baseReason &&
                data?.error === "Invalid report details."
            ) {
                const fallbackNote = cleanNote
                    ? `[${baseReason}] ${cleanNote}`
                    : baseReason;
                if (fallbackNote.length >= 3) {
                    ({ response, data } = await submitPayload({
                        client_id: clientId,
                        port_id: portId,
                        reason: "",
                        note: fallbackNote.slice(0, 500),
                        url,
                    }));
                }
            }

            if (!response.ok || !data.success) {
                const error = new Error(
                    data.error ||
                        `Report server error (HTTP ${response.status}).`
                );
                error.retryAfterSeconds = Number(data.retry_after_seconds) || 0;
                throw error;
            }

            return data;
        },
    };
}
