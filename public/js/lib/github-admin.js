/*
 * NAPL — GITHUB PAT ADMIN CLIENT
 *
 * Allows the static Admin SPA (napl-admin) to authenticate with a
 * Fine-grained Personal Access Token (stored locally in this browser),
 * read/write Fe2rr/NAPL-Data directly via the GitHub REST API using
 * atomic Git Data commits, dispatch GitHub Actions workflows for sync,
 * metadata lookup, or community summary refresh, and manage community
 * snapshots & link reports stored in GitHub without Cloudflare.
 */

import {
    parseGiteaRepo,
    parseGithubRepo,
    parseGitlabProject,
} from "./source-parsers.js";
import {
    COMMUNITY_SYNC_API_URL,
    LOOKUP_METADATA_API_URL,
} from "./config.js?v=2";

const LEGACY_PAT_SESSION_KEY = "napl_github_pat_v1";
const VAULT_STORAGE_KEY = "napl_github_vault_v1";
const REPO_CFG_SESSION_KEY = "napl_github_repo_cfg_v1";
const VAULT_KDF_ITERATIONS = 600_000;

let memoryGithubPat = "";
const blobTextCache = new Map();
const BLOB_TEXT_CACHE_MAX = 8;

function setCachedBlobText(cacheKey, text) {
    if (!cacheKey || typeof text !== "string") return;
    if (blobTextCache.size >= BLOB_TEXT_CACHE_MAX) {
        const oldestKey = blobTextCache.keys().next().value;
        if (oldestKey) blobTextCache.delete(oldestKey);
    }
    blobTextCache.set(cacheKey, text);
}

export const DEFAULT_GITHUB_ADMIN_CONFIG = {
    dataRepo: "Fe2rr/NAPL-Data",
    codeRepo: "Fe2rr/Fe2rr.github.io",
    branch: "main",
    syncWorkflow: "sync-catalog.yml",
    lookupWorkflow: "lookup-metadata.yml",
    deployWorkflow: "deploy-pages.yml",
    communitySyncWorkflow: "sync-community-summary.yml",
};

function getSessionConfig() {
    try {
        if (typeof sessionStorage === "undefined") return { ...DEFAULT_GITHUB_ADMIN_CONFIG };
        const raw = sessionStorage.getItem(REPO_CFG_SESSION_KEY);
        if (raw) {
            const parsed = JSON.parse(raw);
            if (parsed && typeof parsed === "object") {
                return { ...DEFAULT_GITHUB_ADMIN_CONFIG, ...parsed };
            }
        }
    } catch {
        // Ignore sessionStorage errors
    }
    return { ...DEFAULT_GITHUB_ADMIN_CONFIG };
}

function getLegacyPlaintextPat() {
    try {
        if (typeof localStorage !== "undefined") {
            const persistent = localStorage.getItem(LEGACY_PAT_SESSION_KEY);
            if (persistent) return persistent.trim();
        }
    } catch {
        // Ignore localStorage errors
    }
    try {
        if (typeof sessionStorage !== "undefined") {
            return (sessionStorage.getItem(LEGACY_PAT_SESSION_KEY) || "").trim();
        }
    } catch {
        // Ignore sessionStorage errors
    }
    return "";
}

function clearLegacyPlaintextPat() {
    try {
        if (typeof localStorage !== "undefined") localStorage.removeItem(LEGACY_PAT_SESSION_KEY);
    } catch {
        // Ignore
    }
    try {
        if (typeof sessionStorage !== "undefined") sessionStorage.removeItem(LEGACY_PAT_SESSION_KEY);
    } catch {
        // Ignore
    }
}

export function hasLegacyPlaintextPat() {
    return Boolean(getLegacyPlaintextPat());
}

function bytesToBase64(bytes) {
    let binary = "";
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
        binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
    }
    return btoa(binary);
}

function base64ToBytes(base64) {
    const binary = atob(String(base64 || "").trim());
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
        out[i] = binary.charCodeAt(i);
    }
    return out;
}

function readStoredVaultObject() {
    try {
        if (typeof localStorage === "undefined") return null;
        const raw = localStorage.getItem(VAULT_STORAGE_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (
            parsed &&
            parsed.v === 1 &&
            typeof parsed.salt === "string" &&
            typeof parsed.iv === "string" &&
            typeof parsed.ct === "string"
        ) {
            return parsed;
        }
    } catch {
        // Ignore malformed vault JSON
    }
    return null;
}

export function hasEncryptedGithubVault() {
    return Boolean(readStoredVaultObject());
}

export function exportEncryptedGithubVault() {
    const vault = readStoredVaultObject();
    if (!vault) {
        throw new Error("Todavía no hay una bóveda cifrada guardada en este navegador.");
    }
    return JSON.stringify(vault);
}

export function importEncryptedGithubVault(rawVaultJson) {
    let parsed;
    try {
        parsed = JSON.parse(String(rawVaultJson || "").trim());
    } catch {
        throw new Error("El formato de la bóveda cifrada no es válido.");
    }
    if (
        !parsed ||
        parsed.v !== 1 ||
        typeof parsed.salt !== "string" ||
        typeof parsed.iv !== "string" ||
        typeof parsed.ct !== "string" ||
        !parsed.salt ||
        !parsed.iv ||
        !parsed.ct
    ) {
        throw new Error("La bóveda cifrada está incompleta o corrupta.");
    }
    // Validate base64 fields before persisting
    base64ToBytes(parsed.salt);
    base64ToBytes(parsed.iv);
    base64ToBytes(parsed.ct);

    const normalized = {
        v: 1,
        kdf: "PBKDF2-SHA256",
        iter: Number(parsed.iter) >= 100_000 ? Number(parsed.iter) : VAULT_KDF_ITERATIONS,
        salt: parsed.salt,
        iv: parsed.iv,
        ct: parsed.ct,
    };
    if (typeof localStorage !== "undefined") {
        localStorage.setItem(VAULT_STORAGE_KEY, JSON.stringify(normalized));
    }
    clearLegacyPlaintextPat();
    return normalized;
}

async function deriveVaultKey(password, saltBytes, iterations = VAULT_KDF_ITERATIONS) {
    const subtle = globalThis.crypto?.subtle;
    if (!subtle) {
        throw new Error("Este navegador o contexto no soporta cifrado WebCrypto (requiere HTTPS o localhost).");
    }
    const baseKey = await subtle.importKey(
        "raw",
        new TextEncoder().encode(String(password || "")),
        "PBKDF2",
        false,
        ["deriveKey"]
    );
    return subtle.deriveKey(
        {
            name: "PBKDF2",
            salt: saltBytes,
            iterations,
            hash: "SHA-256",
        },
        baseKey,
        { name: "AES-GCM", length: 256 },
        false,
        ["encrypt", "decrypt"]
    );
}

async function encryptPatWithPassword(pat, password) {
    const cleanPassword = String(password || "");
    if (cleanPassword.length < 8) {
        throw new Error("La contraseña debe tener al menos 8 caracteres.");
    }
    const cleanPat = String(pat || "").trim();
    if (!cleanPat) {
        throw new Error("Ingresá un GitHub Fine-grained PAT válido.");
    }
    const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));
    const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
    const key = await deriveVaultKey(cleanPassword, salt, VAULT_KDF_ITERATIONS);
    const ciphertext = await globalThis.crypto.subtle.encrypt(
        { name: "AES-GCM", iv },
        key,
        new TextEncoder().encode(cleanPat)
    );
    return {
        v: 1,
        kdf: "PBKDF2-SHA256",
        iter: VAULT_KDF_ITERATIONS,
        salt: bytesToBase64(salt),
        iv: bytesToBase64(iv),
        ct: bytesToBase64(new Uint8Array(ciphertext)),
    };
}

async function decryptPatWithPassword(vault, password) {
    const cleanPassword = String(password || "");
    if (!cleanPassword) {
        throw new Error("Ingresá tu contraseña.");
    }
    const salt = base64ToBytes(vault.salt);
    const iv = base64ToBytes(vault.iv);
    const ct = base64ToBytes(vault.ct);
    const iterations = Number(vault.iter) >= 100_000 ? Number(vault.iter) : VAULT_KDF_ITERATIONS;
    const key = await deriveVaultKey(cleanPassword, salt, iterations);
    try {
        const plaintext = await globalThis.crypto.subtle.decrypt(
            { name: "AES-GCM", iv },
            key,
            ct
        );
        return new TextDecoder().decode(plaintext).trim();
    } catch {
        throw new Error("Contraseña incorrecta.");
    }
}

export function getStoredGithubPat() {
    return memoryGithubPat;
}

export function lockGithubSession() {
    memoryGithubPat = "";
    blobTextCache.clear();
    try {
        if (typeof sessionStorage !== "undefined") {
            sessionStorage.removeItem(REPO_CFG_SESSION_KEY);
        }
    } catch {
        // Ignore
    }
}

export function clearEncryptedGithubVault() {
    memoryGithubPat = "";
    clearLegacyPlaintextPat();
    try {
        if (typeof localStorage !== "undefined") localStorage.removeItem(VAULT_STORAGE_KEY);
        if (typeof sessionStorage !== "undefined") sessionStorage.removeItem(REPO_CFG_SESSION_KEY);
    } catch {
        // Ignore
    }
}

export function clearGithubSession({ forgetVault = false } = {}) {
    lockGithubSession();
    clearLegacyPlaintextPat();
    if (forgetVault) {
        clearEncryptedGithubVault();
    }
}

function saveGithubSession(pat, configPatch = {}) {
    memoryGithubPat = String(pat || "").trim();
    try {
        if (typeof sessionStorage !== "undefined" && Object.keys(configPatch).length > 0) {
            const nextCfg = { ...getSessionConfig(), ...configPatch };
            sessionStorage.setItem(REPO_CFG_SESSION_KEY, JSON.stringify(nextCfg));
        }
    } catch {
        // Config falls back to defaults
    }
}

export async function setupGithubPasswordVault({
    pat = "",
    password = "",
    useLegacyPat = false,
    configOverrides = {},
} = {}) {
    const targetPat = useLegacyPat ? getLegacyPlaintextPat() : String(pat || "").trim();
    if (!targetPat) {
        throw new Error("Ingresá un GitHub Fine-grained PAT válido.");
    }
    if (String(password || "").length < 8) {
        throw new Error("La contraseña debe tener al menos 8 caracteres.");
    }

    const loginResult = await loginWithGithubPat(targetPat, configOverrides);
    const vault = await encryptPatWithPassword(targetPat, password);
    if (typeof localStorage !== "undefined") {
        localStorage.setItem(VAULT_STORAGE_KEY, JSON.stringify(vault));
    }
    clearLegacyPlaintextPat();
    return {
        ...loginResult,
        vaultSaved: true,
    };
}

export async function unlockGithubVaultWithPassword(password, configOverrides = {}) {
    const vault = readStoredVaultObject();
    if (!vault) {
        throw new Error("No hay una bóveda cifrada guardada en este navegador.");
    }
    const decryptedPat = await decryptPatWithPassword(vault, password);
    try {
        return await loginWithGithubPat(decryptedPat, configOverrides);
    } catch (error) {
        memoryGithubPat = "";
        throw error;
    }
}

function waitMs(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseRetryAfterMs(response) {
    const raw = response?.headers?.get?.("retry-after");
    if (!raw) return 0;
    const seconds = Number(raw);
    if (Number.isFinite(seconds) && seconds > 0) {
        return Math.min(seconds * 1000, 15_000);
    }
    const parsedDate = Date.parse(raw);
    if (Number.isFinite(parsedDate)) {
        const delta = parsedDate - Date.now();
        if (delta > 0) return Math.min(delta, 15_000);
    }
    return 0;
}

function isRateLimitForbidden(response, message) {
    const remaining = response?.headers?.get?.("x-ratelimit-remaining");
    if (remaining === "0") return true;
    if (response?.headers?.get?.("retry-after")) return true;
    const lower = String(message || "").toLowerCase();
    return (
        lower.includes("rate limit") ||
        lower.includes("secondary rate") ||
        lower.includes("too many requests") ||
        lower.includes("abuse")
    );
}

function isIdempotentMethodOrGitObject(method, path) {
    const upper = String(method || "GET").toUpperCase();
    if (upper === "GET" || upper === "HEAD") return true;
    if (upper === "POST") {
        const cleanPath = String(path || "").split("?")[0];
        return /\/git\/(blobs|trees|commits)$/.test(cleanPath);
    }
    return false;
}

async function githubApi(
    path,
    {
        pat,
        method = "GET",
        headers = {},
        body,
        raw = false,
        retry = true,
        allowAuthRetry = true,
        maxAttempts = 4,
    } = {}
) {
    const token = String(pat || getStoredGithubPat() || "").trim();
    if (!token) {
        throw new Error("Sesión GitHub no iniciada. Ingresá tu Fine-grained PAT.");
    }
    if (!/^[\x21-\x7E]+$/.test(token)) {
        throw new Error("El GitHub PAT contiene espacios, saltos de línea o caracteres no válidos.");
    }

    const reqHeaders = {
        Accept: raw ? "application/vnd.github.raw+json" : "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        Authorization: `Bearer ${token}`,
        ...headers,
    };
    const serializedBody =
        body !== undefined ? (typeof body === "string" ? body : JSON.stringify(body)) : undefined;
    if (serializedBody !== undefined && !reqHeaders["Content-Type"]) {
        reqHeaders["Content-Type"] = "application/json";
    }

    const totalAttempts = retry === false ? 1 : Math.max(1, Number(maxAttempts) || 4);
    const cleanPath = String(path || "").split("?")[0];
    const idempotentOrGitObject = isIdempotentMethodOrGitObject(method, path);

    for (let attempt = 0; attempt < totalAttempts; attempt++) {
        let response;
        try {
            response = await fetch(`https://api.github.com${path}`, {
                method,
                headers: reqHeaders,
                body: serializedBody,
                cache: "no-store",
            });
        } catch (error) {
            if (attempt + 1 < totalAttempts && idempotentOrGitObject) {
                const expDelay = Math.min(800 * (2 ** attempt) + Math.floor(Math.random() * 250), 10_000);
                await waitMs(expDelay);
                continue;
            }
            throw new Error(
                `Error de red al conectar con GitHub (${cleanPath}): ${error?.message || "Failed to fetch"}. Verificá tu conexión o bloqueadores del navegador.`
            );
        }

        const text = await response.text();
        if (raw) {
            if (!response.ok) {
                let msg = `GitHub HTTP ${response.status}`;
                try {
                    const errJson = JSON.parse(text);
                    if (errJson?.message) msg = errJson.message;
                } catch {
                    // Keep HTTP message
                }
                const canRetryRaw =
                    attempt + 1 < totalAttempts &&
                    ((response.status === 401 && allowAuthRetry) ||
                        (response.status === 403 && isRateLimitForbidden(response, msg)) ||
                        response.status === 429 ||
                        ((response.status >= 500 && response.status <= 504) && idempotentOrGitObject));
                if (canRetryRaw) {
                    const headerDelay = parseRetryAfterMs(response);
                    const expDelay = Math.min(800 * (2 ** attempt) + Math.floor(Math.random() * 250), 10_000);
                    await waitMs(Math.max(headerDelay, expDelay));
                    continue;
                }
                const err = new Error(msg);
                err.status = response.status;
                throw err;
            }
            return { response, text };
        }

        let data = {};
        try {
            data = text ? JSON.parse(text) : {};
        } catch {
            data = {};
        }

        if (!response.ok) {
            const detail = data?.message || `GitHub HTTP ${response.status}`;
            const canRetry =
                attempt + 1 < totalAttempts &&
                ((response.status === 401 && allowAuthRetry) ||
                    (response.status === 403 && isRateLimitForbidden(response, detail)) ||
                    response.status === 429 ||
                    ((response.status >= 500 && response.status <= 504) && idempotentOrGitObject));
            if (canRetry) {
                const headerDelay = parseRetryAfterMs(response);
                const expDelay = Math.min(800 * (2 ** attempt) + Math.floor(Math.random() * 250), 10_000);
                await waitMs(Math.max(headerDelay, expDelay));
                continue;
            }
            const authHint = response.status === 401
                ? " GitHub rechazó el token guardado; no se modificó ni eliminó la bóveda local."
                : response.status === 403
                    ? " Revisá los permisos Contents: Read and write del Fine-grained PAT sobre el repositorio de datos."
                    : "";
            const err = new Error(`GitHub HTTP ${response.status} en ${method} ${cleanPath}: ${detail}.${authHint}`);
            err.status = response.status;
            err.path = cleanPath;
            err.method = method;
            throw err;
        }

        return { response, data };
    }
}

function collectUniquePlatforms(primary, ...lists) {
    const seen = new Set();
    const out = [];
    const push = (val) => {
        const clean = String(val || "").trim();
        if (!clean) return;
        const key = clean.toLowerCase();
        if (seen.has(key)) return;
        seen.add(key);
        out.push(clean);
    };
    push(primary);
    for (const list of lists) {
        if (!Array.isArray(list)) continue;
        for (const item of list) push(item);
    }
    return out;
}

function projectCompatibleGames(rawList) {
    if (!Array.isArray(rawList) || rawList.length === 0) return [];
    const out = [];
    const seen = new Set();
    for (const entry of rawList) {
        const isObj = entry && typeof entry === "object";
        const name = String(isObj ? entry.name : entry ?? "").trim();
        if (!name) continue;
        const key = name.toLowerCase().replace(/\s+/g, " ");
        if (seen.has(key)) continue;
        seen.add(key);
        const item = { name };
        if (isObj) {
            const subtitle = String(entry.subtitle ?? "").trim();
            const version = String(entry.version ?? "").trim();
            const platform = String(entry.platform ?? "").trim();
            const gameSlug = String(entry.gameSlug ?? "").trim();
            if (subtitle) item.subtitle = subtitle;
            if (version) item.version = version;
            if (platform) item.platform = platform;
            if (gameSlug) item.gameSlug = gameSlug;
        }
        out.push(item);
    }
    return out;
}

export function buildPublicCatalogProjection(catalog) {
    return {
        version: Number(catalog?.version) || 1,
        updatedAt: catalog?.updatedAt || new Date().toISOString(),
        platformOrder: Array.isArray(catalog?.platformOrder) ? catalog.platformOrder : [],
        games: (catalog?.games || []).map((game) => {
            const gamePlatforms = collectUniquePlatforms(
                game.platform,
                game.platforms,
                ...(game.ports || []).map((port) => port?.platforms)
            );
            const compatibleGames = projectCompatibleGames(game.compatibleGames);
            return {
                name: game.name,
                slug: game.slug,
                year: game.year || "",
                coverUrl: game.coverUrl || "",
                genre: game.genre || "",
                description: game.description || "",
                platform: game.platform || "",
                ...(gamePlatforms.length > 1 ? { platforms: gamePlatforms } : {}),
                ...(game.launchboxUrl ? { launchboxUrl: game.launchboxUrl } : {}),
                ...(game.steamUrl ? { steamUrl: game.steamUrl } : {}),
                ...(compatibleGames.length > 0 ? { compatibleGames } : {}),
                ports: (game.ports || []).map((port) => {
                    const publicPort = {
                        portId: port.portId,
                        project: port.project || "",
                        developer: port.developer || "",
                        year: port.year || "",
                        version: port.version || "",
                        controller: port.controller || "",
                        files: port.files || "",
                        works: port.works || "",
                        link: port.link || "",
                        url: port.url || "",
                        dataUrl: port.dataUrl || "",
                        lastUpdate: port.lastUpdate || "",
                        dateAdded: port.dateAdded || "",
                        notes: port.notes || "",
                    };
                    const portPlatforms = collectUniquePlatforms(
                        game.platform || port.platform,
                        port.platforms
                    );
                    const hasExtraPlatform = portPlatforms.some(
                        (p) => p.toLowerCase() !== String(game.platform || "").trim().toLowerCase()
                    );
                    if (portPlatforms.length > 1 || hasExtraPlatform) {
                        publicPort.platforms = portPlatforms;
                    }
                    if (port.githubRepo) publicPort.githubRepo = port.githubRepo;
                    if (port.down) publicPort.down = true;
                    if (port.dualScreen) publicPort.dualScreen = true;
                    if (port.mirrorUrl) publicPort.mirrorUrl = String(port.mirrorUrl);
                    return publicPort;
                }),
            };
        }),
    };
}

export async function loginWithGithubPat(rawPat, configOverrides = {}) {
    const pat = String(rawPat || "").trim();
    if (!pat) {
        throw new Error("Ingresá un GitHub Fine-grained PAT válido.");
    }

    const cfg = { ...getSessionConfig(), ...configOverrides };
    const [repoRes, workflowsRes, userRes] = await Promise.all([
        githubApi(`/repos/${cfg.dataRepo}`, { pat, allowAuthRetry: false }),
        githubApi(`/repos/${cfg.codeRepo}/actions/workflows?per_page=100`, { pat, allowAuthRetry: false }),
        githubApi("/user", { pat, allowAuthRetry: false }).catch(() => null),
    ]);

    const repo = repoRes.data;
    if (!repo?.permissions?.push && !repo?.permissions?.admin) {
        throw new Error(
            `El token no tiene permisos de escritura (Contents: Read and write) sobre ${cfg.dataRepo}.`
        );
    }

    const workflows = workflowsRes.data;
    const available = new Set((workflows?.workflows || []).flatMap((item) => [
        item.name || "",
        item.path?.split("/").pop() || "",
        item.path || "",
    ]));
    const required = [cfg.syncWorkflow, cfg.lookupWorkflow, cfg.deployWorkflow];
    const missing = required.filter((name) => !available.has(name) && !available.has(`.github/workflows/${name}`));
    if (missing.length) {
        throw new Error(`No se pudieron verificar estos workflows en ${cfg.codeRepo}: ${missing.join(", ")}.`);
    }

    const user = userRes?.data
        ? {
            login: userRes.data.login || "",
            avatarUrl: userRes.data.avatar_url || "",
        }
        : { login: repo?.owner?.login || "admin", avatarUrl: "" };

    saveGithubSession(pat, cfg);
    return {
        authenticated: true,
        dataRepo: cfg.dataRepo,
        codeRepo: cfg.codeRepo,
        branch: cfg.branch,
        permissions: repo.permissions,
        user,
    };
}

function decodeBase64Utf8(base64) {
    const clean = String(base64 || "").replace(/\s+/g, "");
    return new TextDecoder().decode(base64ToBytes(clean));
}

async function resolveBlobShaFromBranch(cfg, repoPath, pat) {
    const normalizedPath = String(repoPath || "").replace(/^\/+/, "");
    const slashIdx = normalizedPath.lastIndexOf("/");
    const parentDir = slashIdx >= 0 ? normalizedPath.slice(0, slashIdx) : "";
    const fileName = slashIdx >= 0 ? normalizedPath.slice(slashIdx + 1) : normalizedPath;

    try {
        const dirPath = parentDir ? `/contents/${parentDir}` : "/contents";
        const { data: entries } = await githubApi(
            `/repos/${cfg.dataRepo}${dirPath}?ref=${encodeURIComponent(cfg.branch)}`,
            { pat }
        );
        if (Array.isArray(entries)) {
            const match = entries.find((item) => item?.name === fileName && item?.type === "file" && item?.sha);
            if (match?.sha) return match.sha;
        }
    } catch (error) {
        if (error?.status === 404) {
            const notFound = new Error(`No se encontró ${normalizedPath} en ${cfg.dataRepo}.`);
            notFound.status = 404;
            throw notFound;
        }
        // Fall through to recursive tree lookup if directory listing failed (e.g. >1000 items)
    }

    const { data: refData } = await githubApi(
        `/repos/${cfg.dataRepo}/git/ref/heads/${encodeURIComponent(cfg.branch)}`,
        { pat }
    );
    const commitSha = refData?.object?.sha;
    if (!commitSha) {
        throw new Error(`No se pudo resolver la rama ${cfg.branch} en ${cfg.dataRepo}.`);
    }
    const { data: treeData } = await githubApi(
        `/repos/${cfg.dataRepo}/git/trees/${commitSha}?recursive=1`,
        { pat }
    );
    const treeEntry = Array.isArray(treeData?.tree)
        ? treeData.tree.find((item) => item?.path === normalizedPath && item?.type === "blob" && item?.sha)
        : null;
    if (!treeEntry?.sha) {
        const notFound = new Error(`No se encontró ${normalizedPath} en ${cfg.dataRepo}.`);
        notFound.status = 404;
        throw notFound;
    }
    return treeEntry.sha;
}

const KNOWN_LARGE_REPO_PATHS = new Set([
    "private/catalog-state.json",
    "public/assets/data/catalog.json",
]);

async function readBlobText(cfg, blobSha, pat) {
    const cacheKey = `${cfg.dataRepo}:${blobSha}`;
    const cachedText = blobTextCache.get(cacheKey);
    if (typeof cachedText === "string") {
        return cachedText;
    }

    try {
        const { text } = await githubApi(
            `/repos/${cfg.dataRepo}/git/blobs/${blobSha}`,
            { pat, raw: true }
        );
        setCachedBlobText(cacheKey, text);
        return text;
    } catch (rawErr) {
        if (rawErr?.status === 404) throw rawErr;
        const { data: blob } = await githubApi(
            `/repos/${cfg.dataRepo}/git/blobs/${blobSha}`,
            { pat }
        );
        if (!blob || typeof blob.content !== "string") {
            throw rawErr;
        }
        const text = decodeBase64Utf8(blob.content);
        setCachedBlobText(cacheKey, text);
        return text;
    }
}

async function readRepoJsonFile(
    repoPath,
    { pat, configOverrides = {}, optional = false, maxAttempts = 4 } = {}
) {
    const cfg = { ...getSessionConfig(), ...configOverrides };
    const cleanPath = String(repoPath || "").replace(/^\/+/, "");
    try {
        if (!KNOWN_LARGE_REPO_PATHS.has(cleanPath)) {
            try {
                const { data } = await githubApi(
                    `/repos/${cfg.dataRepo}/contents/${cleanPath}?ref=${encodeURIComponent(cfg.branch)}`,
                    { pat, maxAttempts }
                );
                if (data && typeof data === "object" && typeof data.content === "string" && data.encoding === "base64") {
                    const text = decodeBase64Utf8(data.content);
                    return {
                        data: JSON.parse(text),
                        sha: String(data.sha || ""),
                        config: cfg,
                    };
                }
                if (data && typeof data === "object" && data.sha) {
                    const text = await readBlobText(cfg, String(data.sha), pat);
                    return {
                        data: JSON.parse(text),
                        sha: String(data.sha || ""),
                        config: cfg,
                    };
                }
            } catch (contentsError) {
                if (contentsError?.status !== 403) {
                    throw contentsError;
                }
                // GitHub /contents/ returns 403 for files > 1 MB; read directly via Git Blob API (up to 100 MB, no CORS redirect).
            }
        }

        const blobSha = await resolveBlobShaFromBranch(cfg, cleanPath, pat);
        const text = await readBlobText(cfg, blobSha, pat);
        return {
            data: JSON.parse(text),
            sha: blobSha,
            config: cfg,
        };
    } catch (error) {
        if (optional && error?.status === 404) {
            return { data: null, sha: "", config: cfg, missing: true };
        }
        throw error;
    }
}

async function commitRepoFiles(files, { message, baseStateSha = "", pat, configOverrides = {} } = {}) {
    const cfg = { ...getSessionConfig(), ...configOverrides };
    const token = pat || getStoredGithubPat();

    const dedupedByPath = new Map();
    for (const file of files || []) {
        const cleanPath = String(file?.path || "").replace(/^\/+/, "");
        if (!cleanPath) continue;
        dedupedByPath.set(cleanPath, { ...file, path: cleanPath });
    }
    const uniqueFiles = [...dedupedByPath.values()];

    const loadHeadRef = async () => {
        const { data: refData } = await githubApi(
            `/repos/${cfg.dataRepo}/git/ref/heads/${encodeURIComponent(cfg.branch)}`,
            { pat: token }
        );
        const parentCommitSha = refData?.object?.sha;
        if (!parentCommitSha) {
            throw new Error("No se pudo resolver la rama de destino en GitHub.");
        }
        const { data: parentCommit } = await githubApi(
            `/repos/${cfg.dataRepo}/git/commits/${parentCommitSha}`,
            { pat: token }
        );
        return {
            parentCommitSha,
            baseTreeSha: parentCommit?.tree?.sha,
        };
    };

    const { parentCommitSha, baseTreeSha } = await loadHeadRef();

    // Upload blobs sequentially to avoid concurrent mutation bursts (401/403)
    // and send UTF-8 text directly to cut multi-MB JSON payload overhead.
    const treeItems = [];
    let stateBlobSha = "";
    for (const file of uniqueFiles) {
        const body = file.isBase64
            ? {
                content: String(file.content || "").replace(/\s+/g, ""),
                encoding: "base64",
            }
            : {
                content: String(file.content ?? ""),
                encoding: "utf-8",
            };
        const { data: blob } = await githubApi(
            `/repos/${cfg.dataRepo}/git/blobs`,
            {
                pat: token,
                method: "POST",
                body,
            }
        );
        if (!file.isBase64 && typeof file.content === "string") {
            setCachedBlobText(`${cfg.dataRepo}:${blob.sha}`, file.content);
        }
        if (file.path === "private/catalog-state.json") {
            stateBlobSha = String(blob.sha || "");
        }
        treeItems.push({
            path: file.path,
            mode: "100644",
            type: "blob",
            sha: blob.sha,
        });
    }

    const createAndMoveRef = async (targetParentCommitSha, targetBaseTreeSha) => {
        const { data: newTree } = await githubApi(
            `/repos/${cfg.dataRepo}/git/trees`,
            {
                pat: token,
                method: "POST",
                body: {
                    base_tree: targetBaseTreeSha,
                    tree: treeItems,
                },
            }
        );

        const { data: newCommit } = await githubApi(
            `/repos/${cfg.dataRepo}/git/commits`,
            {
                pat: token,
                method: "POST",
                body: {
                    message,
                    tree: newTree.sha,
                    parents: [targetParentCommitSha],
                },
            }
        );

        await githubApi(
            `/repos/${cfg.dataRepo}/git/refs/heads/${encodeURIComponent(cfg.branch)}`,
            {
                pat: token,
                method: "PATCH",
                body: { sha: newCommit.sha, force: false },
            }
        );

        return newCommit.sha;
    };

    let commitSha = "";
    try {
        commitSha = await createAndMoveRef(parentCommitSha, baseTreeSha);
    } catch (error) {
        if (error?.status !== 409 && error?.status !== 422) {
            throw error;
        }
        if (baseStateSha) {
            const remoteBlobSha = await resolveBlobShaFromBranch(
                cfg,
                "private/catalog-state.json",
                token
            ).catch(() => "");
            if (remoteBlobSha && remoteBlobSha === baseStateSha) {
                const latestHead = await loadHeadRef();
                commitSha = await createAndMoveRef(
                    latestHead.parentCommitSha,
                    latestHead.baseTreeSha
                );
            } else {
                throw new Error(
                    "El catálogo en GitHub cambió mientras publicabas. Recargá el panel antes de reintentar para no sobrescribir cambios remotos."
                );
            }
        } else {
            throw new Error(
                "La rama en GitHub avanzó mientras publicabas. Recargá el estado remoto antes de volver a intentar."
            );
        }
    }

    return {
        commitSha,
        stateBlobSha,
        config: cfg,
    };
}

export async function readAdminCatalogState(configOverrides = {}) {
    const result = await readRepoJsonFile("private/catalog-state.json", {
        configOverrides,
    });
    const state = result.data;
    if (state?.catalog && Array.isArray(state.catalog.games)) {
        const shards = await Promise.all(
            [1, 2, 3, 4].map((index) =>
                readRepoJsonFile(`private/peanuts-native-restore-${index}.json`, {
                    configOverrides,
                })
            )
        );
        for (const shard of shards) {
            const entries = Array.isArray(shard.data) ? shard.data : [];
            for (const entry of entries) {
                if (!entry?.slug) continue;
                const current = state.catalog.games.find((game) => game.slug === entry.slug);
                if (!current) {
                    state.catalog.games.push(entry);
                    continue;
                }
                const ids = new Set((current.ports || []).map((port) => port.portId));
                const restored = (entry.ports || []).filter(
                    (port) => port.project === "peanuts-native" && !ids.has(port.portId)
                );
                if (restored.length) current.ports = [...(current.ports || []), ...restored];
            }
        }
        const peanutsApp = state.catalog.games.find((game) => game.slug === "peanuts-native");
        if (peanutsApp) peanutsApp.adminType = "multi-game-app";
    }
    return {
        state,
        sha: result.sha,
        config: result.config,
    };
}

export async function saveAndPublishCatalogState(
    nextState,
    {
        message = "NAPL Admin: update catalog state and publish public JSON",
        publishPublic = true,
        extraFiles = [],
        baseStateSha = "",
        pat,
        configOverrides = {},
    } = {}
) {
    const stateToSave = {
        ...nextState,
        catalog: {
            ...(nextState?.catalog || {}),
            updatedAt: new Date().toISOString(),
        },
    };

    const files = [
        {
            path: "private/catalog-state.json",
            content: JSON.stringify(stateToSave) + "\n",
        },
    ];

    if (publishPublic) {
        const publicDoc = buildPublicCatalogProjection(stateToSave.catalog);
        files.push({
            path: "public/assets/data/catalog.json",
            content: JSON.stringify(publicDoc) + "\n",
        });
    }

    if (Array.isArray(extraFiles) && extraFiles.length > 0) {
        for (const extra of extraFiles) {
            if (extra?.path && typeof extra.content === "string") {
                files.push(extra);
            }
        }
    }

    const { commitSha, stateBlobSha } = await commitRepoFiles(files, {
        message,
        baseStateSha,
        pat,
        configOverrides,
    });

    let deploymentDispatch = null;
    let deploymentDispatchError = "";
    if (publishPublic) {
        try {
            deploymentDispatch = await dispatchWorkflow("deploy-pages.yml", {}, {
                pat,
                configOverrides,
            });
        } catch (error) {
            // The catalog commit is already saved. Keep that success intact if
            // Pages dispatch is temporarily unavailable; a later deploy can retry.
            deploymentDispatchError = error?.message || "No se pudo iniciar la publicación de GitHub Pages.";
            console.warn("NAPL catalog saved, but Pages deployment could not be dispatched:", error);
        }
    }

    return {
        success: true,
        commitSha,
        stateBlobSha,
        deploymentDispatch,
        deploymentDispatchError,
        state: stateToSave,
    };
}

export async function dispatchWorkflow(
    workflowFile,
    inputs = {},
    { pat, configOverrides = {} } = {}
) {
    const cfg = { ...getSessionConfig(), ...configOverrides };
    const token = pat || getStoredGithubPat();
    const dispatchedAt = Date.now() - 2000;

    await githubApi(
        `/repos/${cfg.codeRepo}/actions/workflows/${encodeURIComponent(workflowFile)}/dispatches`,
        {
            pat: token,
            method: "POST",
            body: {
                ref: cfg.branch,
                inputs,
            },
        }
    );

    return { workflowFile, dispatchedAt, config: cfg };
}

export async function waitForDispatchedWorkflow(
    workflowFile,
    dispatchedAt,
    {
        pollIntervalMs = 3000,
        timeoutMs = 300_000,
        includeJobs = true,
        onProgress,
        shouldStop,
        pat,
        configOverrides = {},
    } = {}
) {
    const cfg = { ...getSessionConfig(), ...configOverrides };
    const token = pat || getStoredGithubPat();
    let matchedRun = null;
    let cachedJobs = [];
    let lastJobsFetchAt = 0;
    let isFirstPoll = true;
    while (Date.now() - dispatchedAt < timeoutMs) {
        if (typeof shouldStop === "function" && shouldStop()) return null;
        const waitMs = isFirstPoll ? Math.min(pollIntervalMs, 1200) : pollIntervalMs;
        isFirstPoll = false;
        await new Promise((r) => setTimeout(r, waitMs));
        if (typeof shouldStop === "function" && shouldStop()) return null;

        const { data } = await githubApi(
            `/repos/${cfg.codeRepo}/actions/workflows/${encodeURIComponent(workflowFile)}/runs?event=workflow_dispatch&per_page=8`,
            { pat: token }
        );

        const runs = Array.isArray(data?.workflow_runs) ? data.workflow_runs : [];
        if (!matchedRun) {
            matchedRun = runs.find(
                (r) => Date.parse(r.created_at || "") >= dispatchedAt
            );
        } else {
            matchedRun =
                runs.find((r) => r.id === matchedRun.id) || matchedRun;
        }

        if (matchedRun) {
            if (typeof onProgress === "function") {
                if (
                    includeJobs &&
                    (Date.now() - lastJobsFetchAt >= 5000 || matchedRun.status === "completed")
                ) {
                    try {
                        const { data: jobData } = await githubApi(
                            `/repos/${cfg.codeRepo}/actions/runs/${matchedRun.id}/jobs?per_page=100`,
                            { pat: token }
                        );
                        cachedJobs = (jobData?.jobs || []).map((job) => ({
                            name: job.name || "Job",
                            status: job.status || "queued",
                            conclusion: job.conclusion || "",
                            steps: (job.steps || []).map((step) => ({
                                name: step.name || "Paso",
                                status: step.status || "queued",
                                conclusion: step.conclusion || "",
                            })),
                        }));
                        lastJobsFetchAt = Date.now();
                    } catch {
                        // Run status remains useful if job details are temporarily unavailable.
                    }
                }
                onProgress({
                    id: matchedRun.id,
                    status: matchedRun.status,
                    conclusion: matchedRun.conclusion,
                    htmlUrl: matchedRun.html_url,
                    jobs: cachedJobs,
                });
            }
            if (matchedRun.status === "completed") {
                if (matchedRun.conclusion !== "success") {
                    if (!cachedJobs.length) {
                        try {
                            const { data: jobData } = await githubApi(
                                `/repos/${cfg.codeRepo}/actions/runs/${matchedRun.id}/jobs?per_page=100`,
                                { pat: token }
                            );
                            cachedJobs = (jobData?.jobs || []).map((job) => ({
                                name: job.name || "Job",
                                status: job.status || "queued",
                                conclusion: job.conclusion || "",
                                steps: (job.steps || []).map((step) => ({
                                    name: step.name || "Paso",
                                    status: step.status || "queued",
                                    conclusion: step.conclusion || "",
                                })),
                            }));
                        } catch {
                            // Fall back to run-level status message.
                        }
                    }
                    const failedStep = cachedJobs
                        .flatMap((job) => job.steps || [])
                        .find((step) => step.conclusion && step.conclusion !== "success" && step.conclusion !== "skipped");
                    const stepHint = failedStep ? ` (paso fallido: "${failedStep.name}")` : "";
                    throw new Error(
                        `El workflow ${workflowFile} terminó con estado: ${matchedRun.conclusion || "failed"}${stepHint}.`
                    );
                }
                return matchedRun;
            }
        }
    }

    throw new Error(`Tiempo de espera agotado esperando ${workflowFile}.`);
}

export async function dispatchWorkflowAndWait(
    workflowFile,
    inputs = {},
    options = {}
) {
    const { dispatchedAt } = await dispatchWorkflow(workflowFile, inputs, options);
    return waitForDispatchedWorkflow(workflowFile, dispatchedAt, options);
}

const NAPL_MONTHS = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
];

function formatNaplDate(isoDate) {
    if (!isoDate) return "";
    const d = new Date(isoDate);
    if (Number.isNaN(d.getTime())) return "";
    return `${d.getUTCFullYear()}, ${NAPL_MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
}

function isLocalPreviewOrigin() {
    try {
        const host = String(globalThis.location?.hostname || "").toLowerCase();
        return host === "localhost" || host === "127.0.0.1" || host.endsWith(".run.app");
    } catch {
        return false;
    }
}

const lookupResultCache = new Map();
const LOOKUP_CACHE_MAX = 48;

function setCachedLookupResult(key, data) {
    if (!key || !data) return;
    if (lookupResultCache.size >= LOOKUP_CACHE_MAX) {
        const oldestKey = lookupResultCache.keys().next().value;
        if (oldestKey) lookupResultCache.delete(oldestKey);
    }
    lookupResultCache.set(key, data);
}

async function tryLocalLookup(mode, url) {
    if (!isLocalPreviewOrigin()) return null;
    try {
        const res = await fetch("/api/lookup-metadata", {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                Accept: "application/json",
            },
            body: JSON.stringify({ mode, url }),
            cache: "no-store",
        });
        if (res.status === 404 || res.status === 405 || res.status === 501) {
            return null;
        }
        const payload = await res.json().catch(() => null);
        if (!res.ok || !payload?.ok) {
            if (payload?.error) {
                const err = new Error(payload.error);
                err.fromLookupApi = true;
                throw err;
            }
            return null;
        }
        return payload.data;
    } catch (error) {
        if (error?.fromLookupApi) throw error;
        return null;
    }
}

let edgeLookupMissingUntil = 0;

async function tryEdgeLookup(mode, url, pat) {
    if (!LOOKUP_METADATA_API_URL || !pat) return null;
    if (Date.now() < edgeLookupMissingUntil) return null;
    try {
        const res = await fetch(LOOKUP_METADATA_API_URL, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                Accept: "application/json",
                Authorization: `Bearer ${pat}`,
            },
            body: JSON.stringify({ mode, url }),
            cache: "no-store",
            signal: AbortSignal.timeout(14_000),
        });
        if (res.status === 404 || res.status === 405 || res.status === 501) {
            // Avoid wasting a round trip on every lookup when the Edge Function isn't deployed yet
            edgeLookupMissingUntil = Date.now() + 5 * 60_000;
            return null;
        }
        if (
            res.status === 401 ||
            res.status === 502 ||
            res.status === 503 ||
            res.status === 504
        ) {
            return null;
        }
        const payload = await res.json().catch(() => null);
        if (!res.ok || !payload?.ok) {
            if (
                (res.status === 400 || res.status === 422) &&
                payload?.error &&
                !/solo se admite play store/i.test(String(payload.error))
            ) {
                const err = new Error(payload.error);
                err.fromLookupApi = true;
                throw err;
            }
            return null;
        }
        edgeLookupMissingUntil = 0;
        return payload.data || null;
    } catch (error) {
        if (error?.fromLookupApi) throw error;
        return null;
    }
}

async function inspectGithubRepoDirect(rawTarget, pat) {
    const parsed = parseGithubRepo(rawTarget);
    if (!parsed) throw new Error("URL de GitHub inválida.");

    let repoData;
    try {
        const res = await githubApi(`/repos/${parsed.owner}/${parsed.repo}`, { pat });
        repoData = res.data;
    } catch (error) {
        if (error?.status === 404 || error?.status === 410) {
            return {
                provider: "github",
                syncProvider: "github",
                syncTarget: `${parsed.owner}/${parsed.repo}`,
                status: "down",
                githubRepo: `${parsed.owner}/${parsed.repo}`,
                repoUrl: `https://github.com/${parsed.owner}/${parsed.repo}`,
                error: `Repositorio no disponible (HTTP ${error.status}).`,
                checkedAt: new Date().toISOString(),
            };
        }
        throw error;
    }

    const canonicalRepo = String(repoData.full_name || `${parsed.owner}/${parsed.repo}`);
    const repoUrl = String(repoData.html_url || `https://github.com/${canonicalRepo}`);
    const moved = canonicalRepo.toLowerCase() !== `${parsed.owner}/${parsed.repo}`.toLowerCase();

    let release = null;
    try {
        const latest = await githubApi(`/repos/${canonicalRepo}/releases/latest`, { pat });
        if (latest.data?.tag_name) release = latest.data;
    } catch {
        try {
            const list = await githubApi(`/repos/${canonicalRepo}/releases?per_page=1`, { pat });
            if (Array.isArray(list.data) && list.data.length > 0) release = list.data[0];
        } catch {
            // No releases
        }
    }

    let tagFallback = null;
    if (!release) {
        try {
            const tags = await githubApi(`/repos/${canonicalRepo}/tags?per_page=1`, { pat });
            if (Array.isArray(tags.data) && tags.data.length > 0) tagFallback = tags.data[0];
        } catch {
            // No tags
        }
    }

    const assets = Array.isArray(release?.assets) ? release.assets : [];
    const apkAsset =
        assets.find((a) => /\.apk$/i.test(String(a.name || "")) && !/debug/i.test(String(a.name || ""))) ||
        assets.find((a) => /\.apk$/i.test(String(a.name || "")));

    const version = String(release?.tag_name || tagFallback?.name || "").trim();
    const updatedIso = release?.published_at || repoData.pushed_at || repoData.updated_at || "";

    return {
        provider: "github",
        syncProvider: "github",
        syncTarget: canonicalRepo,
        status: moved ? "moved" : "ok",
        moved,
        archived: Boolean(repoData.archived),
        githubRepo: canonicalRepo,
        repoUrl,
        releaseUrl: release?.html_url || repoUrl,
        apkUrl: apkAsset?.browser_download_url || "",
        recommendedUrl: repoUrl,
        project: String(repoData.name || parsed.repo),
        developer: String(repoData.owner?.login || parsed.owner),
        version,
        lastUpdate: formatNaplDate(updatedIso),
        link: repoData.archived ? "Free (Github - Archived)" : "Free (Github)",
        description: String(repoData.description || ""),
        checkedAt: new Date().toISOString(),
    };
}

async function inspectGitlabProjectDirect(rawTarget) {
    let parsed = parseGitlabProject(rawTarget, { allowAnyHost: true });
    if (
        !parsed &&
        typeof rawTarget === "string" &&
        /^[^/\s:]+\/[^/\s:]+/.test(rawTarget.trim()) &&
        !/^https?:\/\//i.test(rawTarget.trim())
    ) {
        parsed = parseGitlabProject(`https://gitlab.com/${rawTarget.trim()}`);
    }
    if (!parsed) throw new Error("URL de GitLab inválida.");

    const glJson = async (apiPath) => {
        const res = await fetch(`${parsed.origin}/api/v4${apiPath}`, {
            headers: { Accept: "application/json" },
            cache: "no-store",
        });
        const data = await res.json().catch(() => ({}));
        return { res, data };
    };

    const encoded = encodeURIComponent(parsed.projectPath);
    const { res: projRes, data: projData } = await glJson(`/projects/${encoded}`);
    if (projRes.status === 404 || projRes.status === 410) {
        return {
            provider: "gitlab",
            syncProvider: "gitlab",
            syncTarget: parsed.host === "gitlab.com" ? parsed.projectPath : parsed.webUrl,
            status: "down",
            githubRepo: "",
            repoUrl: parsed.webUrl,
            error: `Repositorio de GitLab no disponible (HTTP ${projRes.status}).`,
            checkedAt: new Date().toISOString(),
        };
    }
    if (!projRes.ok) {
        throw new Error(projData?.message || `GitLab HTTP ${projRes.status}`);
    }

    const canonicalPath = String(projData.path_with_namespace || parsed.projectPath);
    const canonicalEncoded = encodeURIComponent(canonicalPath);
    const repoUrl = String(projData.web_url || `${parsed.origin}/${canonicalPath}`);
    const moved = canonicalPath.toLowerCase() !== parsed.projectPath.toLowerCase();

    let release = null;
    const rels = await glJson(`/projects/${canonicalEncoded}/releases?per_page=1`);
    if (rels.res.ok && Array.isArray(rels.data) && rels.data.length > 0) {
        release = rels.data[0];
    }

    let tagFallback = null;
    if (!release) {
        const tags = await glJson(`/projects/${canonicalEncoded}/repository/tags?per_page=1`);
        if (tags.res.ok && Array.isArray(tags.data) && tags.data.length > 0) {
            tagFallback = tags.data[0];
        }
    }

    let commitFallback = null;
    if (!release && !tagFallback) {
        const commits = await glJson(`/projects/${canonicalEncoded}/repository/commits?per_page=1`);
        if (commits.res.ok && Array.isArray(commits.data) && commits.data.length > 0) {
            commitFallback = commits.data[0];
        }
    }

    const assetLinks = Array.isArray(release?.assets?.links) ? release.assets.links : [];
    const apkAsset =
        assetLinks.find(
            (l) => /\.apk(?:$|[?#])/i.test(String(l?.name || l?.direct_asset_url || l?.url || "")) &&
                !/debug/i.test(String(l?.name || ""))
        ) ||
        assetLinks.find((l) => /\.apk(?:$|[?#])/i.test(String(l?.name || l?.direct_asset_url || l?.url || "")));
    let apkUrl = String(apkAsset?.direct_asset_url || apkAsset?.url || "").trim();
    if (!apkUrl && release?.description) {
        const mdApk = String(release.description).match(/https?:\/\/[^\s)"']+\.apk/i);
        if (mdApk) apkUrl = mdApk[0];
    }

    const version = String(release?.tag_name || tagFallback?.name || "").trim();
    const updatedIso =
        release?.released_at ||
        release?.created_at ||
        tagFallback?.commit?.committed_date ||
        commitFallback?.committed_date ||
        projData.last_activity_at ||
        "";
    const releaseUrl = release?.tag_name
        ? `${repoUrl}/-/releases/${encodeURIComponent(release.tag_name)}`
        : repoUrl;

    return {
        provider: "gitlab",
        syncProvider: "gitlab",
        syncTarget: parsed.host === "gitlab.com" ? canonicalPath : repoUrl,
        status: moved ? "moved" : "ok",
        moved,
        archived: Boolean(projData.archived),
        githubRepo: "",
        repoUrl,
        releaseUrl,
        apkUrl,
        recommendedUrl: apkUrl || releaseUrl || repoUrl,
        project: String(projData.name || parsed.project),
        developer: String(projData.namespace?.name || projData.namespace?.full_path || parsed.namespace),
        version,
        lastUpdate: formatNaplDate(updatedIso),
        link: projData.archived ? "Free (Gitlab - Archived)" : "Free (Gitlab)",
        description: String(projData.description || ""),
        checkedAt: new Date().toISOString(),
    };
}

async function waitForLookupResultFile(
    cfg,
    requestId,
    dispatchedAt,
    { pat, timeoutMs = 180_000, pollIntervalMs = 2500, onStatus } = {}
) {
    const resultPath = `private/lookup-results/${requestId}.json`;
    const startedAt = Date.now();
    const baseIntervalMs = Math.max(2000, Math.min(Number(pollIntervalMs) || 2500, 4000));
    let matchedRunId = null;
    let lastRunStatus = "";
    let lastRunCheckAt = 0;

    // Wait briefly so GitHub creates the workflow run before polling
    await new Promise((r) => setTimeout(r, 2200));

    while (Date.now() - startedAt < timeoutMs) {
        const elapsedMs = Date.now() - startedAt;
        const shouldCheckRun = Date.now() - lastRunCheckAt >= 3500 || !matchedRunId;

        if (shouldCheckRun) {
            lastRunCheckAt = Date.now();
            try {
                const { data } = await githubApi(
                    `/repos/${cfg.codeRepo}/actions/workflows/${encodeURIComponent(cfg.lookupWorkflow)}/runs?event=workflow_dispatch&per_page=8`,
                    { pat, maxAttempts: 2 }
                );
                const runs = Array.isArray(data?.workflow_runs) ? data.workflow_runs : [];
                const matchedRun = matchedRunId
                    ? runs.find((r) => r.id === matchedRunId)
                    : runs.find((r) => Date.parse(r.created_at || "") >= dispatchedAt);
                if (matchedRun) {
                    matchedRunId = matchedRun.id;
                    const nextStatus = String(matchedRun.status || "");
                    if (nextStatus !== lastRunStatus && typeof onStatus === "function") {
                        lastRunStatus = nextStatus;
                        if (nextStatus === "queued" || nextStatus === "waiting") {
                            onStatus("En cola en GitHub Actions…");
                        } else if (nextStatus === "in_progress") {
                            onStatus("Ejecutando consulta en GitHub Actions…");
                        }
                    } else {
                        lastRunStatus = nextStatus;
                    }
                    if (matchedRun.status === "completed") {
                        if (matchedRun.conclusion !== "success") {
                            throw new Error(
                                `El workflow ${cfg.lookupWorkflow} terminó con estado: ${matchedRun.conclusion || "failed"}.`
                            );
                        }
                        const finalRes = await readRepoJsonFile(resultPath, {
                            pat,
                            configOverrides: cfg,
                            optional: true,
                            maxAttempts: 2,
                        });
                        if (!finalRes.missing && finalRes.data) {
                            if (!finalRes.data.ok) {
                                throw new Error(finalRes.data.error || "La consulta en GitHub Actions falló.");
                            }
                            return finalRes.data.data;
                        }
                        throw new Error("El workflow finalizó pero no devolvió el archivo de resultado.");
                    }
                }
            } catch (statusErr) {
                if (
                    statusErr?.message?.includes(cfg.lookupWorkflow) ||
                    statusErr?.message?.includes("archivo de resultado")
                ) {
                    throw statusErr;
                }
                // Keep polling result file if run-status check hit transient error
            }
        }

        // Skip redundant /contents/ checks while the Actions runner hasn't started yet
        if (lastRunStatus !== "queued" && lastRunStatus !== "waiting") {
            const fileRes = await readRepoJsonFile(resultPath, {
                pat,
                configOverrides: cfg,
                optional: true,
                maxAttempts: 2,
            });
            if (!fileRes.missing && fileRes.data) {
                if (!fileRes.data.ok) {
                    throw new Error(fileRes.data.error || "La consulta en GitHub Actions falló.");
                }
                return fileRes.data.data;
            }
        }

        const nextDelayMs = elapsedMs > 35_000 ? Math.max(baseIntervalMs, 4000) : baseIntervalMs;
        await new Promise((r) => setTimeout(r, nextDelayMs));
    }

    throw new Error(`Tiempo de espera agotado esperando ${cfg.lookupWorkflow}.`);
}

export async function runGithubLookup(mode, url, options = {}) {
    const cleanMode = String(mode || "").trim().toLowerCase();
    const cleanUrl = String(url || "").trim();
    const cfg = { ...getSessionConfig(), ...options.configOverrides };
    const pat = options.pat || getStoredGithubPat();
    const onStatus = typeof options.onStatus === "function" ? options.onStatus : null;
    const cacheKey = cleanMode !== "optimize_cover" ? `${cleanMode}|${cleanUrl}` : "";

    if (!options.bypassCache && cacheKey && lookupResultCache.has(cacheKey)) {
        return lookupResultCache.get(cacheKey);
    }

    if (cleanMode === "port_source" || cleanMode === "source") {
        if (parseGithubRepo(cleanUrl)) {
            try {
                const res = await inspectGithubRepoDirect(cleanUrl, pat);
                setCachedLookupResult(cacheKey, res);
                return res;
            } catch {
                // Fall back to local endpoint or GitHub Actions
            }
        } else {
            const glParsed = parseGitlabProject(cleanUrl);
            if (glParsed && glParsed.host === "gitlab.com") {
                try {
                    const res = await inspectGitlabProjectDirect(cleanUrl);
                    setCachedLookupResult(cacheKey, res);
                    return res;
                } catch {
                    // Fall back to local endpoint or GitHub Actions
                }
            }
        }
    }

    if (cleanMode !== "optimize_cover") {
        const localData = await tryLocalLookup(cleanMode, cleanUrl);
        if (localData) {
            setCachedLookupResult(cacheKey, localData);
            return localData;
        }

        const edgeData = await tryEdgeLookup(cleanMode, cleanUrl, pat);
        if (edgeData) {
            setCachedLookupResult(cacheKey, edgeData);
            return edgeData;
        }
    }

    if (onStatus) {
        onStatus(
            cleanMode === "optimize_cover"
                ? "Iniciando optimización en GitHub Actions…"
                : "Iniciando consulta en GitHub Actions…"
        );
    }

    const requestId = `req_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const { dispatchedAt } = await dispatchWorkflow(
        cfg.lookupWorkflow,
        {
            mode: cleanMode,
            url: cleanUrl,
            request_id: requestId,
        },
        { pat, configOverrides: cfg }
    );

    const result = await waitForLookupResultFile(cfg, requestId, dispatchedAt, {
        pat,
        timeoutMs: options.timeoutMs || 180_000,
        pollIntervalMs: options.pollIntervalMs || 2500,
        onStatus,
    });
    setCachedLookupResult(cacheKey, result);
    return result;
}

export async function triggerCatalogSync({
    importSheets = false,
    optimizeCovers = true,
    ...options
} = {}) {
    const cfg = { ...getSessionConfig(), ...options.configOverrides };
    return dispatchWorkflowAndWait(
        cfg.syncWorkflow,
        {
            import_sheets: importSheets ? "true" : "false",
            optimize_covers: optimizeCovers ? "true" : "false",
        },
        options
    );
}

function normalizeLinkReportEntry(item) {
    return {
        id: item?.id ?? null,
        port_id: String(item?.port_id || ""),
        reason: String(item?.reason || ""),
        note: String(item?.note || ""),
        url: String(item?.url || ""),
        created_at: String(item?.created_at || ""),
        updated_at: String(item?.updated_at || item?.created_at || ""),
        status: item?.status === "resolved" ? "resolved" : "pending",
        resolved_at: item?.resolved_at ? String(item.resolved_at) : null,
        has_account: Boolean(item?.has_account),
        resolution_note: String(item?.resolution_note || "").trim().slice(0, 500),
    };
}

function getLinkReportKey(report) {
    if (report?.id !== undefined && report?.id !== null && String(report.id).trim() !== "") {
        return `id:${String(report.id).trim()}`;
    }
    return `key:${String(report?.port_id || "")}|${String(report?.created_at || report?.updated_at || "")}|${String(report?.url || "")}`;
}

export async function triggerCommunitySummarySync(options = {}) {
    const cfg = { ...getSessionConfig(), ...options.configOverrides };
    return dispatchWorkflowAndWait(cfg.communitySyncWorkflow, {}, options);
}

export async function updateCommunityLinkReportStatus(
    reportKeyOrKeys,
    nextStatus,
    { pat, configOverrides = {}, resolutionNote = "" } = {}
) {
    const token = pat || getStoredGithubPat();
    if (!token) {
        throw new Error("Sesión GitHub requerida para actualizar reportes.");
    }

    const targetKeys = new Set(
        (Array.isArray(reportKeyOrKeys) ? reportKeyOrKeys : [reportKeyOrKeys])
            .map((key) => String(key || "").trim())
            .filter(Boolean)
    );
    if (targetKeys.size === 0) {
        throw new Error("Falta el identificador del reporte.");
    }

    const reportsRes = await readRepoJsonFile("private/link-reports.json", {
        pat: token,
        configOverrides,
        optional: true,
    });
    const doc = reportsRes.data && typeof reportsRes.data === "object"
        ? reportsRes.data
        : { version: 1, updatedAt: "", reports: [] };
    const normalizedStatus = nextStatus === "resolved" ? "resolved" : "pending";
    const cleanResolutionNote = String(resolutionNote || "").replace(/\s+/g, " ").trim().slice(0, 500);
    const nowIso = new Date().toISOString();

    let updatedCount = 0;
    const updatedReports = (Array.isArray(doc.reports) ? doc.reports : []).map((raw) => {
        const entry = normalizeLinkReportEntry(raw);
        if (!targetKeys.has(getLinkReportKey(entry))) {
            return entry;
        }
        updatedCount += 1;
        return {
            ...entry,
            status: normalizedStatus,
            resolved_at: normalizedStatus === "resolved" ? nowIso : null,
            resolution_note: normalizedStatus === "resolved" ? cleanResolutionNote : "",
        };
    });

    if (updatedCount === 0) {
        throw new Error("No se encontró el reporte en private/link-reports.json.");
    }

    const nextDoc = {
        version: Number(doc.version) || 1,
        updatedAt: nowIso,
        reports: updatedReports,
    };

    const actionVerb = normalizedStatus === "resolved" ? "resolve" : "reopen";
    const { commitSha } = await commitRepoFiles(
        [
            {
                path: "private/link-reports.json",
                content: JSON.stringify(nextDoc, null, 2) + "\n",
            },
        ],
        {
            message: updatedCount > 1
                ? `NAPL Admin: ${actionVerb} ${updatedCount} link reports`
                : `NAPL Admin: ${actionVerb} link report`,
            pat: token,
            configOverrides,
        }
    );

    return {
        success: true,
        commitSha,
        updatedCount,
        updatedAt: nextDoc.updatedAt,
        reports: updatedReports.map((entry) => ({
            ...entry,
            reportKey: getLinkReportKey(entry),
        })),
    };
}

export async function sendLinkReportResolutionNotifications(
    reportIds,
    { message = "", gameSlug = "", gameName = "", portName = "", title = "", pat } = {}
) {
    const token = pat || getStoredGithubPat();
    if (!token) {
        throw new Error("Sesión GitHub requerida para notificar usuarios.");
    }
    const cleanIds = [...new Set(
        (Array.isArray(reportIds) ? reportIds : [reportIds])
            .map((id) => String(id ?? "").trim())
            .filter((id) => /^[0-9a-f-]{1,64}$/i.test(id))
    )];
    if (cleanIds.length === 0) {
        return { success: true, matched: 0, withAccount: 0, notified: 0, skipped: true };
    }
    const response = await fetch(`${COMMUNITY_SYNC_API_URL}/resolve-report-notify`, {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
            report_ids: cleanIds,
            message: String(message || "").replace(/\s+/g, " ").trim().slice(0, 500),
            game_slug: String(gameSlug || "").trim().slice(0, 160),
            game_name: String(gameName || "").trim().slice(0, 160),
            port_name: String(portName || "").trim().slice(0, 80),
            title: String(title || "").trim().slice(0, 120),
        }),
        cache: "no-store",
    });
    const raw = await response.text();
    let data = {};
    try {
        data = raw ? JSON.parse(raw) : {};
    } catch {
        throw new Error("Respuesta inválida del servidor de notificaciones.");
    }
    if (!response.ok || !data?.success) {
        throw new Error(data?.error || `No se pudo notificar (HTTP ${response.status}).`);
    }
    return data;
}

export async function readPendingLinkReports({ pat, configOverrides = {} } = {}) {
    const token = pat || getStoredGithubPat();
    if (!token) return [];
    const reportsRes = await readRepoJsonFile("private/link-reports.json", {
        pat: token,
        configOverrides,
        optional: true,
    });
    const list = Array.isArray(reportsRes?.data?.reports) ? reportsRes.data.reports : [];
    return list
        .map((item) => {
            const normalized = normalizeLinkReportEntry(item);
            return { ...normalized, reportKey: getLinkReportKey(normalized) };
        })
        .filter((item) => item.status !== "resolved");
}

export async function readProjectWatchers({ pat, configOverrides = {} } = {}) {
    const token = pat || getStoredGithubPat();
    if (!token) return { missing: true, data: null };
    const res = await readRepoJsonFile("private/project-watchers.json", {
        pat: token,
        configOverrides,
        optional: true,
    });
    return {
        missing: Boolean(res?.missing),
        data: res?.data && typeof res.data === "object" ? res.data : null,
    };
}

export async function saveProjectWatchers(
    doc,
    { message = "NAPL Admin: update project watchers", pat, configOverrides = {} } = {}
) {
    const token = pat || getStoredGithubPat();
    if (!token) {
        throw new Error("Sesión GitHub requerida para guardar los proyectos monitoreados.");
    }
    const nextDoc = {
        version: 1,
        updatedAt: new Date().toISOString(),
        watchers: Array.isArray(doc?.watchers) ? doc.watchers : [],
        dismissedDefaults: Array.isArray(doc?.dismissedDefaults)
            ? [...new Set(doc.dismissedDefaults.map((id) => String(id || "").trim()).filter(Boolean))]
            : [],
    };
    const { commitSha } = await commitRepoFiles(
        [
            {
                path: "private/project-watchers.json",
                content: JSON.stringify(nextDoc, null, 2) + "\n",
            },
        ],
        {
            message,
            pat: token,
            configOverrides,
        }
    );
    return {
        success: true,
        commitSha,
        data: nextDoc,
    };
}

export async function readGithubRepoFile(repoSlug, filePath, { pat } = {}) {
    const clean = String(repoSlug || "").trim().replace(/^\/+|\/+$/g, "");
    if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(clean)) {
        throw new Error("Repositorio de GitHub inválido.");
    }
    const cleanPath = String(filePath || "").trim().replace(/^\/+/, "");
    if (!cleanPath) {
        throw new Error("Ruta de archivo inválida.");
    }
    const encodedPath = cleanPath.split("/").map(encodeURIComponent).join("/");
    const token = pat || getStoredGithubPat();
    if (token) {
        const { text } = await githubApi(`/repos/${clean}/contents/${encodedPath}`, {
            pat: token,
            raw: true,
        });
        return text;
    }
    const res = await fetch(`https://raw.githubusercontent.com/${clean}/HEAD/${encodedPath}`, {
        cache: "no-store",
    });
    if (!res.ok) {
        throw new Error(`GitHub HTTP ${res.status} al leer ${cleanPath} de ${clean}`);
    }
    return res.text();
}

export async function readGithubRepoReadme(repoSlug, { pat } = {}) {
    const clean = String(repoSlug || "").trim().replace(/^\/+|\/+$/g, "");
    if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(clean)) {
        throw new Error("Repositorio de GitHub inválido.");
    }
    const token = pat || getStoredGithubPat();
    if (token) {
        const { text } = await githubApi(`/repos/${clean}/readme`, {
            pat: token,
            raw: true,
        });
        return text;
    }
    const res = await fetch(`https://api.github.com/repos/${clean}/readme`, {
        headers: { Accept: "application/vnd.github.raw+json" },
        cache: "no-store",
    });
    if (!res.ok) {
        throw new Error(`GitHub HTTP ${res.status} al leer README de ${clean}`);
    }
    return res.text();
}

export async function readRemoteWatcherText(rawUrl, { pat } = {}) {
    const cleanUrl = String(rawUrl || "").trim();
    if (!cleanUrl) {
        throw new Error("Falta la URL del proyecto.");
    }

    const gitea = parseGiteaRepo(cleanUrl, { allowAnyHost: false });
    if (gitea) {
        // Try direct browser fetch first (works when Gitea/Forgejo exposes CORS like codeberg.org)
        try {
            const repoRes = await fetch(
                `${gitea.origin}/api/v1/repos/${encodeURIComponent(gitea.owner)}/${encodeURIComponent(gitea.repo)}`,
                { headers: { Accept: "application/json" }, cache: "no-store" }
            );
            if (repoRes.ok) {
                const repoData = await repoRes.json().catch(() => null);
                const canonFull = String(repoData?.full_name || gitea.fullName);
                const branch = encodeURIComponent(String(repoData?.default_branch || "main"));
                for (const filePath of [".github/README.md", "README.md", "readme.md"]) {
                    try {
                        const rawRes = await fetch(
                            `${gitea.origin}/${canonFull}/raw/branch/${branch}/${filePath}`,
                            { cache: "no-store" }
                        );
                        if (rawRes.ok) {
                            const text = await rawRes.text();
                            if (text.trim()) return { text, urlHint: filePath };
                        }
                    } catch {
                        // Try next candidate
                    }
                }
            }
        } catch {
            // Direct CORS blocked (e.g. git.eden-emu.dev) — fall back to NAPL backend / Actions
        }

        const proxyRes = await runGithubLookup("watcher_source", gitea.repoUrl, {
            pat,
            bypassCache: true,
            timeoutMs: 180_000,
            pollIntervalMs: 1000,
        });
        const text = String(proxyRes?.text || "");
        if (!text.trim()) {
            throw new Error(`No se pudo leer el README de ${gitea.fullName}.`);
        }
        return { text, urlHint: String(proxyRes?.urlHint || "README.md") };
    }

    const gitlab = parseGitlabProject(cleanUrl);
    if (gitlab && new URL(cleanUrl).pathname.replace(/^\/+|\/+$/g, "").split("/").length <= 2) {
        try {
            const encoded = encodeURIComponent(gitlab.projectPath);
            const projRes = await fetch(`${gitlab.origin}/api/v4/projects/${encoded}`, {
                headers: { Accept: "application/json" },
                cache: "no-store",
            });
            if (projRes.ok) {
                const projData = await projRes.json().catch(() => null);
                const canonPath = String(projData?.path_with_namespace || gitlab.projectPath);
                const branch = encodeURIComponent(String(projData?.default_branch || "main"));
                for (const filePath of ["README.md", ".github/README.md", "readme.md"]) {
                    try {
                        const rawRes = await fetch(
                            `${gitlab.origin}/${canonPath}/-/raw/${branch}/${filePath}`,
                            { cache: "no-store" }
                        );
                        if (rawRes.ok) {
                            const text = await rawRes.text();
                            if (text.trim()) return { text, urlHint: filePath };
                        }
                    } catch {
                        // Try next candidate
                    }
                }
            }
        } catch {
            // Fall back to NAPL backend / Actions
        }
        const proxyRes = await runGithubLookup("watcher_source", gitlab.webUrl, {
            pat,
            bypassCache: true,
            timeoutMs: 180_000,
            pollIntervalMs: 1000,
        });
        const text = String(proxyRes?.text || "");
        if (!text.trim()) {
            throw new Error(`No se pudo leer el README de ${gitlab.projectPath}.`);
        }
        return { text, urlHint: String(proxyRes?.urlHint || "README.md") };
    }

    try {
        const res = await fetch(cleanUrl, { cache: "no-store" });
        if (!res.ok) throw new Error(`HTTP ${res.status} al leer ${cleanUrl}`);
        return { text: await res.text(), urlHint: cleanUrl };
    } catch (directError) {
        const token = pat || getStoredGithubPat();
        if (!token && !isLocalPreviewOrigin()) {
            throw directError;
        }
        const proxyRes = await runGithubLookup("watcher_source", cleanUrl, {
            pat: token,
            bypassCache: true,
            timeoutMs: 180_000,
            pollIntervalMs: 1000,
        });
        const text = String(proxyRes?.text || "");
        if (!text.trim()) throw directError;
        return { text, urlHint: String(proxyRes?.urlHint || cleanUrl) };
    }
}

export async function fetchCommunityAdminDashboard({ pat, configOverrides = {} } = {}) {
    const token = pat || getStoredGithubPat();
    if (!token) {
        throw new Error("Sesión GitHub requerida para consultar el dashboard.");
    }

    const [summaryRes, reportsRes] = await Promise.all([
        readRepoJsonFile("public/assets/data/community-summary.json", {
            pat: token,
            configOverrides,
            optional: true,
        }),
        readRepoJsonFile("private/link-reports.json", {
            pat: token,
            configOverrides,
            optional: true,
        }),
    ]);

    const snapshot = summaryRes.data && typeof summaryRes.data === "object"
        ? summaryRes.data
        : {
            version: 1,
            generatedAt: "",
            ratings: { ports: [], global_avg: 0 },
            popularity: { week: [], month: [], alltime: [] },
            compatibility: {},
        };

    const reportsDoc = reportsRes.data && typeof reportsRes.data === "object"
        ? reportsRes.data
        : { version: 1, updatedAt: "", reports: [] };

    const reports = (Array.isArray(reportsDoc.reports) ? reportsDoc.reports : [])
        .map((item) => {
            const normalized = normalizeLinkReportEntry(item);
            return { ...normalized, reportKey: getLinkReportKey(normalized) };
        })
        .sort((a, b) => {
            const aTime = Date.parse(a.updated_at || a.created_at || "") || 0;
            const bTime = Date.parse(b.updated_at || b.created_at || "") || 0;
            return bTime - aTime || (Number(b.id) || 0) - (Number(a.id) || 0);
        });

    const ratings = (Array.isArray(snapshot.ratings?.ports) ? snapshot.ratings.ports : [])
        .slice()
        .sort((a, b) => (Number(b.votes) || 0) - (Number(a.votes) || 0));
    const week = new Map((snapshot.popularity?.week || []).map((item) => [item.slug, Number(item.visits) || 0]));
    const month = new Map((snapshot.popularity?.month || []).map((item) => [item.slug, Number(item.visits) || 0]));
    const popularity = (snapshot.popularity?.alltime || []).map((item) => ({
        game_key: item.slug,
        all_time_visits: Number(item.visits) || 0,
        week_visits: week.get(item.slug) || 0,
        month_visits: month.get(item.slug) || 0,
        updated_at: snapshot.generatedAt || "",
    })).sort((a, b) => b.all_time_visits - a.all_time_visits);

    const compatibilityMap = snapshot.compatibility && typeof snapshot.compatibility === "object"
        ? snapshot.compatibility
        : {};
    const compatibility = Object.entries(compatibilityMap).flatMap(([portId, item]) =>
        (Array.isArray(item?.reports) ? item.reports : []).map((report) => ({
            updated_at: report.updatedAt || "",
            port_id: portId,
            device_name: report.deviceName || report.deviceId || "",
            status: report.status || "",
            works: Boolean(report.works),
        }))
    ).sort((a, b) => (Date.parse(b.updated_at) || 0) - (Date.parse(a.updated_at) || 0));
    const compatibilityReports = Object.values(compatibilityMap).reduce(
        (total, item) => total + (Number(item?.yes) || 0) + (Number(item?.no) || 0),
        0
    );
    const pendingReports = reports.filter((item) => item.status !== "resolved").length;
    const resolvedReports = reports.length - pendingReports;

    return {
        source: "github",
        generatedAt: snapshot.generatedAt || "",
        reportsUpdatedAt: reportsDoc.updatedAt || "",
        hasSummaryFile: !summaryRes.missing,
        hasReportsFile: !reportsRes.missing,
        totals: {
            linkReports: pendingReports,
            resolvedLinkReports: resolvedReports,
            totalLinkReports: reports.length,
            compatibilityReports,
            ratingVotes: ratings.reduce((total, item) => total + (Number(item.votes) || 0), 0),
            gamesTracked: popularity.length,
            allTimeVisits: popularity.reduce((total, item) => total + item.all_time_visits, 0),
        },
        reports,
        compatibility,
        ratings,
        popularity,
    };
}

export async function readRepoBinaryBlobDataUrl(
    repoPath,
    mimeType = "image/webp",
    { pat, configOverrides = {} } = {}
) {
    const cfg = { ...getSessionConfig(), ...configOverrides };
    const token = pat || getStoredGithubPat();
    if (!token) return "";
    const cleanPath = String(repoPath || "").replace(/^\/+/, "");
    if (!cleanPath) return "";
    const blobSha = await resolveBlobShaFromBranch(cfg, cleanPath, token);
    const { data: blob } = await githubApi(
        `/repos/${cfg.dataRepo}/git/blobs/${blobSha}`,
        { pat: token }
    );
    const cleanBase64 = String(blob?.content || "").replace(/\s+/g, "");
    if (!cleanBase64) return "";
    return `data:${mimeType};base64,${cleanBase64}`;
}

export async function readCoverManifestSafe({ pat, configOverrides = {} } = {}) {
    const result = await readRepoJsonFile("public/assets/covers/manifest.json", {
        pat,
        configOverrides,
        optional: true,
    });
    const raw = result?.data;
    const covers =
        raw && typeof raw.covers === "object" && !Array.isArray(raw.covers)
            ? { ...raw.covers }
            : {};
    return {
        version: Number(raw?.version) || 1,
        generatedAt: String(raw?.generatedAt || ""),
        covers,
    };
}

export async function fetchRemoteCoverForImport(rawUrl, { pat } = {}) {
    let target;
    try {
        target = new URL(String(rawUrl || "").trim());
    } catch {
        throw new Error("Ingresá una URL de imagen válida.");
    }
    if (target.protocol !== "https:" && target.protocol !== "http:") {
        throw new Error("Solo se permiten URLs HTTP o HTTPS.");
    }
    const cleanUrl = target.toString();
    const token = pat || getStoredGithubPat();

    const localData = await tryLocalLookup("cover_import", cleanUrl);
    if (localData?.dataUrl) {
        return localData;
    }

    const edgeData = await tryEdgeLookup("cover_import", cleanUrl, token);
    if (edgeData?.dataUrl) {
        return edgeData;
    }

    const wsrvUrl = `https://wsrv.nl/?url=${encodeURIComponent(cleanUrl)}&output=webp&w=800&q=86`;
    for (const candidateUrl of [wsrvUrl, cleanUrl]) {
        try {
            const res = await fetch(candidateUrl, {
                method: "GET",
                mode: "cors",
                referrerPolicy: "no-referrer",
                signal: AbortSignal.timeout(12_000),
            });
            const rawType = String(res.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
            if (!res.ok || !/^image\/(?:jpeg|jpg|png|webp|gif|avif|bmp)$/i.test(rawType)) {
                continue;
            }
            const blob = await res.blob();
            if (!blob || blob.size === 0 || blob.size > 8 * 1024 * 1024) {
                continue;
            }
            return {
                blob,
                mimeType: rawType === "image/jpg" ? "image/jpeg" : rawType,
                sourceUrl: cleanUrl,
            };
        } catch {
            // Try next fallback
        }
    }

    throw new Error(
        "No se pudo descargar la imagen desde esa URL. Podés guardarla en tu dispositivo y subirla como archivo."
    );
}
