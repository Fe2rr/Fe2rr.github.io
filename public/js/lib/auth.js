/*
 * NAPL — OPTIONAL OAUTH AUTH CLIENT (GOOGLE & GITHUB VIA SUPABASE AUTH)
 *
 * Uses PKCE with zero client-side secrets. The account Edge Function handles
 * code exchange, refresh, and logout, and strips email/name/avatar so only a
 * minimal anonymous account handle reaches the browser.
 *
 * - Inside an iframe (preview), opens the provider URL in a popup and receives
 *   the PKCE code via strict same-origin postMessage.
 * - Outside an iframe (standalone GitHub Pages), supports direct redirect +
 *   return URL restoration cleanly.
 */

import { ACCOUNT_API_URL, SUPABASE_AUTH_AUTHORIZE_URL } from "./config.js?v=2";

const PKCE_VERIFIER_KEY = "napl_oauth_pkce_verifier_v1";
const OAUTH_STARTED_AT_KEY = "napl_oauth_started_at_v1";
const NEW_ACCOUNT_PENDING_PREFIX = "napl_new_account_pending_v1:";
const PENDING_CALLBACK_KEY = "napl_oauth_pending_callback_v1";
const RETURN_URL_KEY = "napl_oauth_return_url_v1";
const SESSION_STORAGE_KEY = "napl_auth_session_v1";
const OAUTH_PROVIDER_KEY = "napl_oauth_provider_v1";

let activeSession = null; // { access_token, refresh_token, expires_at, user: { id, provider, created_at } }
let refreshPromise = null;
let initialized = false;
let initPromise = null;
const authListeners = new Set();

function base64UrlEncode(bytes) {
    let binary = "";
    for (let i = 0; i < bytes.length; i += 1) {
        binary += String.fromCharCode(bytes[i]);
    }
    return btoa(binary)
        .replace(/\+/g, "-")
        .replace(/\//g, "_")
        .replace(/=+$/g, "");
}

function generateCodeVerifier() {
    const bytes = new Uint8Array(48);
    crypto.getRandomValues(bytes);
    return base64UrlEncode(bytes);
}

async function generateCodeChallenge(verifier) {
    const digest = await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(verifier)
    );
    return base64UrlEncode(new Uint8Array(digest));
}

function isEmbeddedInIframe() {
    try {
        return window.self !== window.top;
    } catch {
        return true;
    }
}

function getCallbackUrl() {
    return new URL("./auth-callback.html", window.location.href).href;
}

function parseSessionString(raw) {
    if (!raw) return null;
    try {
        const parsed = JSON.parse(raw);
        if (
            !parsed ||
            typeof parsed.access_token !== "string" ||
            typeof parsed.user?.id !== "string"
        ) {
            return null;
        }
        return parsed;
    } catch {
        return null;
    }
}

function serializeSession(session) {
    return JSON.stringify({
        access_token: session.access_token,
        refresh_token: session.refresh_token || "",
        expires_at: Number(session.expires_at || 0),
        user: {
            id: String(session.user?.id || ""),
            provider: String(session.user?.provider || "oauth"),
            created_at: String(session.user?.created_at || ""),
        },
    });
}

function readStoredSession() {
    try {
        const fromLocal = parseSessionString(
            window.localStorage?.getItem(SESSION_STORAGE_KEY)
        );
        if (fromLocal) return fromLocal;

        // One-time migration for sessions created when sessionStorage was used.
        const fromSession = parseSessionString(
            window.sessionStorage?.getItem(SESSION_STORAGE_KEY)
        );
        if (fromSession) {
            try {
                window.localStorage?.setItem(
                    SESSION_STORAGE_KEY,
                    serializeSession(fromSession)
                );
                window.sessionStorage?.removeItem(SESSION_STORAGE_KEY);
            } catch {
                // Keep migrated session in memory if localStorage is blocked.
            }
            return fromSession;
        }
        return null;
    } catch {
        return null;
    }
}

function saveStoredSession(session) {
    activeSession = session || null;
    try {
        if (!session) {
            window.localStorage?.removeItem(SESSION_STORAGE_KEY);
            window.sessionStorage?.removeItem(SESSION_STORAGE_KEY);
        } else {
            window.localStorage?.setItem(
                SESSION_STORAGE_KEY,
                serializeSession(session)
            );
            window.sessionStorage?.removeItem(SESSION_STORAGE_KEY);
        }
    } catch {
        // Keep session active in memory if storage is unavailable.
    }
}

function notifyAuthListeners() {
    const snapshot = getAuthState();
    for (const listener of authListeners) {
        try {
            listener(snapshot);
        } catch (error) {
            console.error("NAPL: auth listener error.", error);
        }
    }
}

export function getStoredSessionUser() {
    const stored = activeSession || readStoredSession();
    if (!stored?.access_token || !stored?.user?.id) return null;
    return {
        id: String(stored.user.id),
        provider: String(stored.user.provider || "oauth"),
        created_at: String(stored.user.created_at || ""),
    };
}

export function getAuthState() {
    const user = activeSession?.user || null;
    return {
        isAuthenticated: Boolean(user?.id && activeSession?.access_token),
        user: user ? { ...user } : null,
        initialized,
    };
}

export function subscribeAuth(listener) {
    if (typeof listener !== "function") return () => {};
    authListeners.add(listener);
    return () => {
        authListeners.delete(listener);
    };
}

export function hasPendingNewAccountCreation(userId) {
    if (!userId) return false;
    try {
        return window.localStorage?.getItem(
            `${NEW_ACCOUNT_PENDING_PREFIX}${userId}`
        ) === "1";
    } catch {
        return false;
    }
}

export function clearPendingNewAccountCreation(userId) {
    if (!userId) return;
    try {
        window.localStorage?.removeItem(
            `${NEW_ACCOUNT_PENDING_PREFIX}${userId}`
        );
    } catch {
        // Ignore storage errors; the marker is only a retry hint.
    }
}

async function exchangePkceCode(code) {
    let verifier = "";
    let provider = "";
    try {
        verifier = window.sessionStorage?.getItem(PKCE_VERIFIER_KEY) || "";
        provider = window.sessionStorage?.getItem(OAUTH_PROVIDER_KEY) || "";
        window.sessionStorage?.removeItem(PKCE_VERIFIER_KEY);
        window.sessionStorage?.removeItem(OAUTH_PROVIDER_KEY);
    } catch {
        verifier = "";
    }
    if (!code || !verifier) {
        throw new Error("Sign-in session expired. Please try again.");
    }

    let response;
    try {
        response = await fetch(`${ACCOUNT_API_URL}/auth/exchange`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ code, code_verifier: verifier, provider }),
            cache: "no-store",
        });
    } catch {
        throw new Error(
            "Could not reach the account service. Deploy the Supabase 'account' Edge Function and try again."
        );
    }
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data?.access_token || !data?.user?.id) {
        throw new Error(
            data?.error === "oauth_exchange_failed"
                ? "Could not complete sign-in with the provider."
                : response.status === 404
                    ? "The Supabase 'account' Edge Function is not deployed yet."
                    : "Sign-in service is unavailable right now."
        );
    }
    let oauthStartedAt = 0;
    try {
        oauthStartedAt = Number(
            window.sessionStorage?.getItem(OAUTH_STARTED_AT_KEY) || 0
        );
        window.sessionStorage?.removeItem(OAUTH_STARTED_AT_KEY);
    } catch {
        oauthStartedAt = 0;
    }

    const createdAt = Date.parse(String(data.user.created_at || ""));
    const wasCreatedInThisFlow =
        oauthStartedAt > 0 &&
        Number.isFinite(createdAt) &&
        createdAt >= oauthStartedAt - 120_000 &&
        createdAt <= Date.now() + 120_000;

    if (wasCreatedInThisFlow) {
        try {
            window.localStorage?.setItem(
                `${NEW_ACCOUNT_PENDING_PREFIX}${data.user.id}`,
                "1"
            );
        } catch {
            // The account remains usable if local storage is unavailable.
        }
    }

    saveStoredSession(data);
    notifyAuthListeners();
    return getAuthState();
}

async function refreshSessionIfNeeded({ force = false } = {}) {
    if (!activeSession) return null;
    const now = Date.now();
    if (
        !force &&
        activeSession.access_token &&
        Number(activeSession.expires_at || 0) > now + 60_000
    ) {
        return activeSession.access_token;
    }
    if (!activeSession.refresh_token) {
        saveStoredSession(null);
        notifyAuthListeners();
        return null;
    }
    if (refreshPromise) return refreshPromise;

    refreshPromise = (async () => {
        try {
            const response = await fetch(`${ACCOUNT_API_URL}/auth/refresh`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    refresh_token: activeSession.refresh_token,
                    provider: activeSession.user?.provider || "",
                }),
                cache: "no-store",
            });
            const data = await response.json().catch(() => ({}));
            if (!response.ok || !data?.access_token || !data?.user?.id) {
                saveStoredSession(null);
                notifyAuthListeners();
                return null;
            }
            saveStoredSession(data);
            return data.access_token;
        } catch {
            return activeSession?.access_token || null;
        } finally {
            refreshPromise = null;
        }
    })();

    return refreshPromise;
}

export async function getAccessToken() {
    if (!activeSession) return null;
    return refreshSessionIfNeeded();
}

export async function authorizedFetch(path, init = {}) {
    const token = await getAccessToken();
    if (!token) {
        const error = new Error("unauthorized");
        error.status = 401;
        throw error;
    }

    const execute = async (bearer) => {
        const headers = new Headers(init.headers || {});
        headers.set("Authorization", `Bearer ${bearer}`);
        if (init.body && !headers.has("Content-Type")) {
            headers.set("Content-Type", "application/json");
        }
        return fetch(`${ACCOUNT_API_URL}${path}`, {
            ...init,
            headers,
            cache: "no-store",
        });
    };

    let response = await execute(token);
    if (response.status === 401 && activeSession?.refresh_token) {
        const refreshed = await refreshSessionIfNeeded({ force: true });
        if (refreshed) {
            response = await execute(refreshed);
        }
    }
    return response;
}

async function buildAuthorizeUrl(provider) {
    const cleanProvider = provider === "github" ? "github" : "google";
    const verifier = generateCodeVerifier();
    const challenge = await generateCodeChallenge(verifier);
    try {
        window.sessionStorage?.setItem(PKCE_VERIFIER_KEY, verifier);
        window.sessionStorage?.setItem(OAUTH_PROVIDER_KEY, provider);
        window.sessionStorage?.setItem(OAUTH_STARTED_AT_KEY, String(Date.now()));
        window.sessionStorage?.setItem(RETURN_URL_KEY, window.location.href);
    } catch {
        throw new Error("Browser storage is required to finish signing in.");
    }

    const url = new URL(SUPABASE_AUTH_AUTHORIZE_URL);
    url.searchParams.set("provider", cleanProvider);
    url.searchParams.set("redirect_to", getCallbackUrl());
    url.searchParams.set("code_challenge", challenge);
    url.searchParams.set("code_challenge_method", "S256");
    if (cleanProvider === "github") {
        url.searchParams.set("scopes", "read:user");
    } else {
        url.searchParams.set("scopes", "openid profile");
    }
    return url.href;
}

export async function signInWithProvider(provider) {
    if (provider !== "google" && provider !== "github") {
        throw new Error("Unsupported sign-in provider.");
    }

    // Set before opening the popup so its same-origin sessionStorage copy includes the provider.
    try {
        window.sessionStorage?.setItem(OAUTH_PROVIDER_KEY, provider);
    } catch {
        throw new Error("Browser storage is required to finish signing in.");
    }

    const usePopup = isEmbeddedInIframe();
    let popup = null;
    if (usePopup) {
        popup = window.open(
            "about:blank",
            "napl_oauth_popup",
            "width=540,height=680,menubar=no,toolbar=no,location=yes,status=no"
        );
        if (!popup) {
            throw new Error(
                "Pop-up blocked. Allow pop-ups for this site and try again."
            );
        }
    }

    let authorizeUrl = "";
    try {
        authorizeUrl = await buildAuthorizeUrl(provider);
    } catch (error) {
        if (popup && !popup.closed) popup.close();
        throw error;
    }

    if (!usePopup) {
        window.location.assign(authorizeUrl);
        return { redirected: true };
    }

    popup.location.href = authorizeUrl;

    return new Promise((resolve, reject) => {
        let settled = false;
        let pollTimer = 0;

        const cleanup = () => {
            window.removeEventListener("message", handleMessage);
            if (pollTimer) window.clearInterval(pollTimer);
        };

        const handleMessage = async (event) => {
            if (event.origin !== window.location.origin) return;
            const data = event.data;
            if (!data || data.type !== "NAPL_OAUTH_CALLBACK") return;
            if (popup && event.source && event.source !== popup) return;
            if (settled) return;
            settled = true;
            cleanup();

            try {
                if (popup && !popup.closed) popup.close();
            } catch {
                // Ignore close errors.
            }

            if (data.error) {
                reject(
                    new Error(
                        data.errorDescription || "Sign-in was cancelled."
                    )
                );
                return;
            }
            if (!data.code) {
                reject(new Error("Missing authorization code from provider."));
                return;
            }
            try {
                const state = await exchangePkceCode(data.code);
                resolve(state);
            } catch (error) {
                reject(error);
            }
        };

        window.addEventListener("message", handleMessage);
        pollTimer = window.setInterval(() => {
            if (settled) return;
            if (popup && popup.closed) {
                settled = true;
                cleanup();
                reject(new Error("Sign-in window closed before finishing."));
            }
        }, 400);
    });
}

export async function signOut() {
    const token = activeSession?.access_token || "";
    saveStoredSession(null);
    notifyAuthListeners();

    if (token) {
        fetch(`${ACCOUNT_API_URL}/auth/logout`, {
            method: "POST",
            headers: { Authorization: `Bearer ${token}` },
            cache: "no-store",
        }).catch(() => {});
    }
}

export async function deleteAccount() {
    const response = await authorizedFetch("/delete-account", {
        method: "POST",
    });
    if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw new Error(
            data?.error === "account_delete_failed"
                ? "Could not delete your account right now."
                : "Could not complete account deletion."
        );
    }
    saveStoredSession(null);
    notifyAuthListeners();
    return { ok: true };
}

async function consumePendingRedirectCallback() {
    let pending = null;
    try {
        const raw = window.sessionStorage?.getItem(PENDING_CALLBACK_KEY);
        if (raw) {
            window.sessionStorage.removeItem(PENDING_CALLBACK_KEY);
            pending = JSON.parse(raw);
        }
    } catch {
        pending = null;
    }

    if (!pending && window.location.search.includes("code=")) {
        const params = new URLSearchParams(window.location.search);
        const code = params.get("code");
        const error = params.get("error");
        if (code || error) {
            pending = {
                type: "NAPL_OAUTH_CALLBACK",
                code: code || "",
                error: error || "",
            };
            params.delete("code");
            params.delete("error");
            params.delete("error_description");
            const nextSearch = params.toString();
            const cleanUrl = `${window.location.pathname}${
                nextSearch ? `?${nextSearch}` : ""
            }${window.location.hash}`;
            window.history.replaceState({}, "", cleanUrl);
        }
    }

    if (!pending || pending.error || !pending.code) return null;
    try {
        return await exchangePkceCode(pending.code);
    } catch (error) {
        console.warn("NAPL: could not finish OAuth sign-in.", error);
        return null;
    }
}

if (typeof window !== "undefined") {
    window.addEventListener("storage", (event) => {
        if (event.key !== SESSION_STORAGE_KEY) return;
        const prevUserId = activeSession?.user?.id || "";
        const prevAuthed = Boolean(activeSession?.access_token && prevUserId);
        const nextSession = parseSessionString(event.newValue);
        activeSession = nextSession;
        const nextUserId = nextSession?.user?.id || "";
        const nextAuthed = Boolean(nextSession?.access_token && nextUserId);
        if (prevAuthed !== nextAuthed || prevUserId !== nextUserId) {
            notifyAuthListeners();
        }
    });
}

export async function initAuth() {
    if (initPromise) return initPromise;
    initPromise = (async () => {
        const stored = readStoredSession();
        if (stored) {
            activeSession = stored;
            await refreshSessionIfNeeded();
        }
        await consumePendingRedirectCallback();
        initialized = true;
        notifyAuthListeners();
        return getAuthState();
    })();
    return initPromise;
}
