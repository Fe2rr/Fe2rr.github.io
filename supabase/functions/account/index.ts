const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, apikey, Authorization",
};

const MAX_FAVORITES = 500;
const MAX_READ_NOTIFICATIONS = 250;
const MAX_DEVICE_PROFILES = 12;

function json(data: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...corsHeaders,
      ...headers,
    },
  });
}

function getSupabaseUrl(): string {
  const baseUrl = Deno.env.get("SUPABASE_URL");
  if (!baseUrl) throw new Error("SUPABASE_URL is not configured.");
  return baseUrl.replace(/\/+$/, "");
}

function getBackendKey(): { key: string; legacy: boolean } {
  const legacyKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (legacyKey) return { key: legacyKey, legacy: true };

  const secretKeysRaw = Deno.env.get("SUPABASE_SECRET_KEYS");
  if (secretKeysRaw) {
    try {
      const keys = JSON.parse(secretKeysRaw);
      const key = keys?.default;
      if (typeof key === "string" && key) return { key, legacy: false };
    } catch {
      // Fall through to configuration error.
    }
  }
  throw new Error("Supabase server key is not configured for this Edge Function.");
}

function getAuthApiKey(): string {
  return Deno.env.get("SUPABASE_ANON_KEY") || getBackendKey().key;
}

function serviceHeaders(extra: Record<string, string> = {}): Record<string, string> {
  const { key, legacy } = getBackendKey();
  const headers: Record<string, string> = {
    apikey: key,
    "Content-Type": "application/json",
    ...extra,
  };
  if (legacy) headers.Authorization = `Bearer ${key}`;
  return headers;
}

async function restRequest(
  path: string,
  init: RequestInit = {},
): Promise<{ ok: boolean; status: number; data: unknown }> {
  const response = await fetch(`${getSupabaseUrl()}${path}`, {
    ...init,
    headers: serviceHeaders((init.headers || {}) as Record<string, string>),
  });
  const raw = await response.text();
  let data: unknown = null;
  try {
    data = raw ? JSON.parse(raw) : null;
  } catch {
    data = raw || null;
  }
  return { ok: response.ok, status: response.status, data };
}

async function rpc(name: string, args: Record<string, unknown>) {
  const result = await restRequest(`/rest/v1/rpc/${name}`, {
    method: "POST",
    body: JSON.stringify(args),
  });
  if (!result.ok) {
    console.error("Account RPC error:", name, result.status, result.data);
    throw new Error("Database operation failed.");
  }
  return result.data;
}

interface MinimalUser {
  id: string;
  provider: string;
  created_at: string;
}

function sanitizeUser(rawUser: Record<string, unknown>): MinimalUser {
  const appMeta = (rawUser?.app_metadata || {}) as Record<string, unknown>;
  const providerRaw = String(appMeta.provider || "").trim().toLowerCase();
  const provider = providerRaw === "google" || providerRaw === "github"
    ? providerRaw
    : "oauth";
  return {
    id: String(rawUser?.id || ""),
    provider,
    created_at: String(rawUser?.created_at || ""),
  };
}

function getBearerToken(request: Request): string {
  const auth = request.headers.get("Authorization") || "";
  const match = auth.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : "";
}

async function verifySessionUser(request: Request): Promise<{ user: MinimalUser; token: string } | null> {
  const token = getBearerToken(request);
  if (!token || token.length > 4096) return null;

  const response = await fetch(`${getSupabaseUrl()}/auth/v1/user`, {
    method: "GET",
    headers: {
      apikey: getAuthApiKey(),
      Authorization: `Bearer ${token}`,
    },
  });
  if (!response.ok) return null;

  const raw = await response.text();
  try {
    const parsed = raw ? JSON.parse(raw) : null;
    if (!parsed || typeof parsed !== "object" || typeof parsed.id !== "string" || !parsed.id) {
      return null;
    }
    return { user: sanitizeUser(parsed as Record<string, unknown>), token };
  } catch {
    return null;
  }
}

async function readJsonBody(request: Request, maxBytes = 16384): Promise<Record<string, unknown> | null> {
  const raw = await request.text();
  if (new TextEncoder().encode(raw).byteLength > maxBytes) {
    const err = new Error("body_too_large");
    (err as Error & { status?: number }).status = 413;
    throw err;
  }
  try {
    const parsed = JSON.parse(raw || "{}");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

function cleanText(value: unknown, maxLen: number): string {
  if (typeof value !== "string") return "";
  return value
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

function cleanSlugList(value: unknown, maxCount: number, maxLen = 120): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of value) {
    const clean = String(item ?? "")
      .replace(/[\u0000-\u001f\u007f]/g, "")
      .trim()
      .toLowerCase()
      .slice(0, maxLen);
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
    if (out.length >= maxCount) break;
  }
  return out;
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

async function hashLegacyToken(token: unknown): Promise<string> {
  if (typeof token !== "string" || token.length > 200) {
    throw new Error("invalid_token");
  }
  const match = token.match(
    /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:\.([A-Za-z0-9_-]{40,50}))?$/i,
  );
  if (!match) throw new Error("invalid_token");

  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(match[1].toLowerCase()),
  );
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

async function hashFullLegacyToken(token: unknown): Promise<string> {
  if (typeof token !== "string" || token.length > 200) {
    throw new Error("invalid_token");
  }
  const match = token.match(
    /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:\.([A-Za-z0-9_-]{40,50}))?$/i,
  );
  if (!match) throw new Error("invalid_token");
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(token),
  );
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

function sanitizeRam(value: unknown): string {
  const cleaned = cleanText(value, 24);
  if (!cleaned || cleaned === "-" || cleaned === "—" || /^n\/?a$/i.test(cleaned)) {
    return "";
  }
  const match = cleaned.match(/^(\d{1,3})\s*(?:gb)?$/i);
  if (!match) return "";
  const gb = Number.parseInt(match[1], 10);
  if (!Number.isInteger(gb) || gb < 1 || gb > 128) return "";
  return `${gb} GB`;
}

const VALID_COMPAT_STATUSES = new Set(["crash", "low_fps", "playable_30", "playable_60"]);
const VALID_INPUT_METHODS = new Set(["touch", "controller"]);

function isValidPortId(value: string): boolean {
  return /^[a-z0-9][a-z0-9|._-]{0,119}$/i.test(value);
}

function sanitizePortVersion(value: unknown): string {
  const cleaned = cleanText(value, 40);
  if (!cleaned || cleaned === "-" || cleaned === "—" || /^n\/?a$/i.test(cleaned)) {
    return "";
  }
  return cleaned;
}

function parseCompatRam(value: unknown): { valid: boolean; value: string } {
  if (typeof value !== "string") return { valid: true, value: "" };
  const cleaned = cleanText(value, 24);
  if (!cleaned || cleaned === "-" || cleaned === "—" || /^n\/?a$/i.test(cleaned)) {
    return { valid: true, value: "" };
  }
  const match = cleaned.match(/^(\d{1,3})\s*(?:gb)?$/i);
  if (!match) return { valid: false, value: "" };
  const gb = Number.parseInt(match[1], 10);
  if (!Number.isInteger(gb) || gb < 1 || gb > 128) {
    return { valid: false, value: "" };
  }
  return { valid: true, value: `${gb} GB` };
}

function parseCompatResolution(value: unknown): { valid: boolean; value: string } {
  if (typeof value !== "string") return { valid: true, value: "" };
  const cleaned = value
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/[×✕]/g, "x")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned || cleaned === "-" || cleaned === "—" || /^n\/?a$/i.test(cleaned)) {
    return { valid: true, value: "" };
  }
  const scaleMatch =
    cleaned.match(/^x\s*(\d+(?:[.,]\d{1,2})?)$/i) ||
    cleaned.match(/^(\d+(?:[.,]\d{1,2})?)\s*x$/i);
  if (scaleMatch) {
    const factor = Number.parseFloat(scaleMatch[1].replace(",", "."));
    if (Number.isFinite(factor) && factor > 0 && factor <= 8) {
      return { valid: true, value: `x${Number(factor.toFixed(2))}` };
    }
    return { valid: false, value: "" };
  }
  const verticalMatch = cleaned.match(/^(\d{3,5})\s*p$/i);
  if (verticalMatch) {
    const height = Number.parseInt(verticalMatch[1], 10);
    if (Number.isInteger(height) && height >= 144 && height <= 4320) {
      return { valid: true, value: `${height}p` };
    }
    return { valid: false, value: "" };
  }
    const dimsMatch = cleaned.match(/^(\d{2,5})\s*x\s*(\d{2,5})$/i);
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
  const pctMatch = cleaned.match(/^(\d+(?:[.,]\d{1,2})?)\s*%$/);
  if (pctMatch) {
    const pct = Number.parseFloat(pctMatch[1].replace(",", "."));
    if (Number.isFinite(pct) && pct > 0 && pct <= 400) {
      return { valid: true, value: `${Number(pct.toFixed(2))}%` };
    }
    return { valid: false, value: "" };
  }
  return { valid: false, value: "" };
}

function sanitizeInputMethods(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const selected = new Set<string>();
  for (const item of value) {
    const clean = String(item || "").trim().toLowerCase();
    if (VALID_INPUT_METHODS.has(clean)) selected.add(clean);
  }
  return ["touch", "controller"].filter((id) => selected.has(id));
}

function sanitizeDeviceProfileInput(body: Record<string, unknown>) {
  const label = cleanText(body.label, 60);
  if (!label) return null;
  return {
    label,
    device_id: cleanText(body.device_id, 200),
    device_name: cleanText(body.device_name, 160),
    model: cleanText(body.model, 120),
    soc: cleanText(body.soc, 120),
    ram: sanitizeRam(body.ram),
    is_default: Boolean(body.is_default),
  };
}

function normalizeTokenResponse(data: Record<string, unknown>, providerOverride = "") {
  const rawUser = (data.user || {}) as Record<string, unknown>;
  const expiresIn = Number(data.expires_in || 3600);
  return {
    access_token: String(data.access_token || ""),
    refresh_token: String(data.refresh_token || ""),
    expires_at: Date.now() + Math.max(60, expiresIn - 30) * 1000,
    user: {
      ...sanitizeUser(rawUser),
      provider: providerOverride === "google" || providerOverride === "github"
        ? providerOverride
        : sanitizeUser(rawUser).provider,
    },
  };
}

Deno.serve(async (request: Request) => {
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders });
  }

  try {
    const url = new URL(request.url);
    const path = url.pathname
      .replace(/^\/+/, "")
      .replace(/^(?:functions\/v1\/)?account\/?/, "")
      .replace(/\/+$/, "");

    // ---- Public PKCE Auth Proxy (keeps keys & PII off the browser) ----
    if (request.method === "POST" && path === "auth/exchange") {
      const body = await readJsonBody(request, 4096);
      const code = cleanText(body?.code, 512);
      const codeVerifier = cleanText(body?.code_verifier, 256);
      const requestedProvider = cleanText(body?.provider, 16).toLowerCase();
      const provider = requestedProvider === "google" || requestedProvider === "github" ? requestedProvider : "";
      if (!code || !codeVerifier) {
        return json({ error: "missing_pkce_params" }, 400);
      }

      const tokenResp = await fetch(`${getSupabaseUrl()}/auth/v1/token?grant_type=pkce`, {
        method: "POST",
        headers: {
          apikey: getAuthApiKey(),
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          auth_code: code,
          code_verifier: codeVerifier,
        }),
      });
      const raw = await tokenResp.text();
      let parsed: Record<string, unknown> | null = null;
      try {
        parsed = raw ? JSON.parse(raw) : null;
      } catch {
        parsed = null;
      }
      if (!tokenResp.ok || !parsed?.access_token) {
        console.error("OAuth PKCE exchange failed:", tokenResp.status);
        return json({ error: "oauth_exchange_failed" }, 401);
      }
      return json(normalizeTokenResponse(parsed, provider));
    }

    if (request.method === "POST" && path === "auth/refresh") {
      const body = await readJsonBody(request, 4096);
      const refreshToken = typeof body?.refresh_token === "string"
        ? body.refresh_token.trim()
        : "";
      const requestedProvider = cleanText(body?.provider, 16).toLowerCase();
      const provider = requestedProvider === "google" || requestedProvider === "github" ? requestedProvider : "";
      if (!refreshToken || refreshToken.length > 2048) {
        return json({ error: "missing_refresh_token" }, 400);
      }

      const tokenResp = await fetch(`${getSupabaseUrl()}/auth/v1/token?grant_type=refresh_token`, {
        method: "POST",
        headers: {
          apikey: getAuthApiKey(),
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ refresh_token: refreshToken }),
      });
      const raw = await tokenResp.text();
      let parsed: Record<string, unknown> | null = null;
      try {
        parsed = raw ? JSON.parse(raw) : null;
      } catch {
        parsed = null;
      }
      if (!tokenResp.ok || !parsed?.access_token) {
        return json({ error: "session_expired" }, 401);
      }
      return json(normalizeTokenResponse(parsed, provider));
    }

    if (request.method === "POST" && path === "auth/logout") {
      const token = getBearerToken(request);
      if (token) {
        await fetch(`${getSupabaseUrl()}/auth/v1/logout`, {
          method: "POST",
          headers: {
            apikey: getAuthApiKey(),
            Authorization: `Bearer ${token}`,
          },
        }).catch(() => {});
      }
      return json({ ok: true });
    }

    // ---- All routes below require a verified Supabase Auth JWT ----
    const session = await verifySessionUser(request);
    if (!session) {
      return json({ error: "unauthorized" }, 401);
    }
    const userId = session.user.id;

    if (request.method === "GET" && path === "me") {
      return json({ user: session.user });
    }

    if (request.method === "GET" && path === "sync") {
      const res = await restRequest(
        `/rest/v1/user_sync_state?user_id=eq.${encodeURIComponent(userId)}&select=favorites,notif_read_ids,updated_at`,
      );
      if (!res.ok) {
        console.error("Failed reading user_sync_state:", res.status, res.data);
        return json({ error: "sync_read_failed" }, 500);
      }
      const rows = Array.isArray(res.data) ? res.data : [];
      const row = (rows[0] || {}) as Record<string, unknown>;
      return json({
        favorites: Array.isArray(row.favorites) ? row.favorites : [],
        notif_read_ids: Array.isArray(row.notif_read_ids) ? row.notif_read_ids : [],
        updated_at: row.updated_at || null,
      });
    }

    if (request.method === "PUT" && path === "sync") {
      const body = await readJsonBody(request, 65536);
      if (!body) return json({ error: "invalid_json" }, 400);

      const favorites = cleanSlugList(body.favorites, MAX_FAVORITES, 120);
      const notifReadIds = cleanSlugList(body.notif_read_ids, MAX_READ_NOTIFICATIONS, 160);
      const updatedAt = new Date().toISOString();

      const res = await restRequest(
        "/rest/v1/user_sync_state?on_conflict=user_id",
        {
          method: "POST",
          headers: {
            Prefer: "resolution=merge-duplicates,return=representation",
          },
          body: JSON.stringify({
            user_id: userId,
            favorites,
            notif_read_ids: notifReadIds,
            updated_at: updatedAt,
          }),
        },
      );
      if (!res.ok) {
        console.error("Failed writing user_sync_state:", res.status, res.data);
        return json({ error: "sync_write_failed" }, 500);
      }
      return json({
        ok: true,
        favorites,
        notif_read_ids: notifReadIds,
        updated_at: updatedAt,
      });
    }

    if (request.method === "GET" && path === "devices") {
      const res = await restRequest(
        `/rest/v1/user_device_profiles?user_id=eq.${encodeURIComponent(userId)}&select=id,label,device_id,device_name,model,soc,ram,is_default,created_at,updated_at&order=is_default.desc,updated_at.desc`,
      );
      if (!res.ok) {
        console.error("Failed reading device profiles:", res.status, res.data);
        return json({ error: "devices_read_failed" }, 500);
      }
      return json({
        devices: Array.isArray(res.data) ? res.data : [],
      });
    }

    if (request.method === "POST" && path === "devices") {
      const body = await readJsonBody(request, 8192);
      if (!body) return json({ error: "invalid_json" }, 400);

      const clean = sanitizeDeviceProfileInput(body);
      if (!clean) return json({ error: "label_required" }, 400);

      const countRes = await restRequest(
        `/rest/v1/user_device_profiles?user_id=eq.${encodeURIComponent(userId)}&select=id`,
      );
      const existing = Array.isArray(countRes.data) ? countRes.data : [];
      if (existing.length >= MAX_DEVICE_PROFILES) {
        return json({ error: "max_devices_reached" }, 400);
      }

      const shouldBeDefault = clean.is_default || existing.length === 0;
      if (shouldBeDefault && existing.length > 0) {
        await restRequest(
          `/rest/v1/user_device_profiles?user_id=eq.${encodeURIComponent(userId)}`,
          {
            method: "PATCH",
            body: JSON.stringify({ is_default: false }),
          },
        );
      }

      const res = await restRequest("/rest/v1/user_device_profiles?select=id,label,device_id,device_name,model,soc,ram,is_default,created_at,updated_at", {
        method: "POST",
        headers: { Prefer: "return=representation" },
        body: JSON.stringify({
          user_id: userId,
          ...clean,
          is_default: shouldBeDefault,
          updated_at: new Date().toISOString(),
        }),
      });
      if (!res.ok) {
        console.error("Failed creating device profile:", res.status, res.data);
        return json({ error: "device_create_failed" }, 500);
      }
      const created = Array.isArray(res.data) ? res.data[0] : res.data;
      return json({ ok: true, device: created }, 201);
    }

    if (request.method === "PATCH" && path === "devices") {
      const body = await readJsonBody(request, 8192);
      if (!body) return json({ error: "invalid_json" }, 400);

      const id = cleanText(body.id, 64);
      if (!isUuid(id)) return json({ error: "invalid_device_id" }, 400);

      const patchPayload: Record<string, unknown> = {
        updated_at: new Date().toISOString(),
      };

      if (body.label !== undefined) {
        const label = cleanText(body.label, 60);
        if (!label) return json({ error: "label_required" }, 400);
        patchPayload.label = label;
      }
      if (body.device_id !== undefined) patchPayload.device_id = cleanText(body.device_id, 200);
      if (body.device_name !== undefined) patchPayload.device_name = cleanText(body.device_name, 160);
      if (body.model !== undefined) patchPayload.model = cleanText(body.model, 120);
      if (body.soc !== undefined) patchPayload.soc = cleanText(body.soc, 120);
      if (body.ram !== undefined) patchPayload.ram = sanitizeRam(body.ram);

      if (body.is_default === true) {
        await restRequest(
          `/rest/v1/user_device_profiles?user_id=eq.${encodeURIComponent(userId)}`,
          {
            method: "PATCH",
            body: JSON.stringify({ is_default: false }),
          },
        );
        patchPayload.is_default = true;
      } else if (body.is_default === false) {
        patchPayload.is_default = false;
      }

      const res = await restRequest(
        `/rest/v1/user_device_profiles?id=eq.${encodeURIComponent(id)}&user_id=eq.${encodeURIComponent(userId)}&select=id,label,device_id,device_name,model,soc,ram,is_default,created_at,updated_at`,
        {
          method: "PATCH",
          headers: { Prefer: "return=representation" },
          body: JSON.stringify(patchPayload),
        },
      );
      if (!res.ok) {
        console.error("Failed updating device profile:", res.status, res.data);
        return json({ error: "device_update_failed" }, 500);
      }
      const rows = Array.isArray(res.data) ? res.data : [];
      if (!rows.length) return json({ error: "not_found" }, 404);
      return json({ ok: true, device: rows[0] });
    }

    if (request.method === "DELETE" && path === "devices") {
      const id = cleanText(url.searchParams.get("id") || "", 64);
      if (!isUuid(id)) return json({ error: "invalid_device_id" }, 400);

      const res = await restRequest(
        `/rest/v1/user_device_profiles?id=eq.${encodeURIComponent(id)}&user_id=eq.${encodeURIComponent(userId)}`,
        {
          method: "DELETE",
          headers: { Prefer: "return=representation" },
        },
      );
      if (!res.ok) {
        console.error("Failed deleting device profile:", res.status, res.data);
        return json({ error: "device_delete_failed" }, 500);
      }
      return json({ ok: true });
    }

    if (request.method === "POST" && path === "link-legacy") {
      const body = await readJsonBody(request, 2048);
      if (!body?.token) return json({ error: "missing_token" }, 400);
      const tokenHash = await hashLegacyToken(body.token);
      const compatibilityTokenHash = await hashFullLegacyToken(body.token);
      const result = await rpc("napl_link_legacy_token_v2", {
        p_user_id: userId,
        p_rating_token_hash: tokenHash,
        p_compatibility_token_hash: compatibilityTokenHash,
      });
      return json(result || { ok: true, linked_votes: 0, linked_reports: 0 });
    }

    if (request.method === "GET" && path === "activity") {
      const result = await rpc("napl_get_user_activity", {
        p_user_id: userId,
      });
      return json(result || { ratings: [], reports: [] });
    }

    if (request.method === "PATCH" && path === "activity/rating") {
      const body = await readJsonBody(request, 2048);
      if (!body) return json({ error: "invalid_json" }, 400);
      const portId = cleanText(body.port_id, 120);
      const stars = body.stars;
      if (!isValidPortId(portId)) return json({ error: "invalid_port_id" }, 400);
      if (!Number.isInteger(stars) || Number(stars) < 1 || Number(stars) > 5) {
        return json({ error: "invalid_stars" }, 400);
      }
      const result = await rpc("napl_update_user_vote", {
        p_user_id: userId,
        p_port_id: portId,
        p_stars: Number(stars),
      }) as { ok?: boolean; error?: string } | null;
      if (result && result.ok === false && result.error === "not_found") {
        return json({ error: "not_found" }, 404);
      }
      return json(result || { ok: true, port_id: portId, stars: Number(stars) });
    }

    if (request.method === "DELETE" && path === "activity/rating") {
      const portId = cleanText(url.searchParams.get("port_id") || "", 120);
      if (!isValidPortId(portId)) return json({ error: "invalid_port_id" }, 400);
      const result = await rpc("napl_delete_user_vote", {
        p_user_id: userId,
        p_port_id: portId,
      });
      return json(result || { ok: true, port_id: portId });
    }

    if (request.method === "PATCH" && path === "activity/report") {
      const body = await readJsonBody(request, 4096);
      if (!body) return json({ error: "invalid_json" }, 400);
      const portId = cleanText(body.port_id, 120);
      const deviceId = cleanText(body.device_id, 200);
      const status = cleanText(body.status, 32);
      if (!isValidPortId(portId) || !deviceId || !VALID_COMPAT_STATUSES.has(status)) {
        return json({ error: "invalid_report" }, 400);
      }
      const parsedRam = parseCompatRam(body.ram);
      if (!parsedRam.valid) {
        return json({ error: "RAM must be a whole number in GB (e.g. 2, 4, 12 GB)." }, 400);
      }
      const parsedResolution = parseCompatResolution(body.resolution);
      if (!parsedResolution.valid) {
        return json({ error: "Resolution must be x1, x1.5, 1650x720, 540p, or 80%." }, 400);
      }
      const result = await rpc("napl_update_user_compatibility_report", {
        p_user_id: userId,
        p_port_id: portId,
        p_device_id: deviceId,
        p_status: status,
        p_port_version: sanitizePortVersion(body.port_version),
        p_ram: parsedRam.value,
        p_resolution: parsedResolution.value,
        p_input_methods: sanitizeInputMethods(body.input_methods),
      }) as { ok?: boolean; error?: string } | null;
      if (result && result.ok === false && result.error === "not_found") {
        return json({ error: "not_found" }, 404);
      }
      return json(result || { ok: true });
    }

    if (request.method === "DELETE" && path === "activity/report") {
      const portId = cleanText(url.searchParams.get("port_id") || "", 120);
      const deviceId = cleanText(url.searchParams.get("device_id") || "", 200);
      if (!isValidPortId(portId) || !deviceId) {
        return json({ error: "invalid_report" }, 400);
      }
      const result = await rpc("napl_delete_user_compatibility_report", {
        p_user_id: userId,
        p_port_id: portId,
        p_device_id: deviceId,
      });
      return json(result || { ok: true });
    }

    if (request.method === "GET" && path === "notifications") {
      const res = await restRequest(
        `/rest/v1/user_notifications?user_id=eq.${encodeURIComponent(userId)}&dismissed_at=is.null&select=id,kind,report_key,port_id,game_slug,game_name,title,message,read_at,created_at&order=created_at.desc&limit=50`,
      );
      if (!res.ok) {
        console.error("Failed reading user_notifications:", res.status, res.data);
        return json({ error: "notifications_read_failed" }, 500);
      }
      return json({
        notifications: Array.isArray(res.data) ? res.data : [],
      });
    }

    if (request.method === "PATCH" && path === "notifications") {
      const body = await readJsonBody(request, 2048);
      if (!body) return json({ error: "invalid_json" }, 400);
      const nowIso = new Date().toISOString();
      if (body.all === true) {
        const res = await restRequest(
          `/rest/v1/user_notifications?user_id=eq.${encodeURIComponent(userId)}&read_at=is.null&dismissed_at=is.null`,
          {
            method: "PATCH",
            body: JSON.stringify({ read_at: nowIso }),
            headers: { Prefer: "return=minimal" },
          },
        );
        if (!res.ok) {
          console.error("Failed marking all notifications read:", res.status, res.data);
          return json({ error: "notifications_update_failed" }, 500);
        }
        return json({ ok: true, read_at: nowIso });
      }
      const id = cleanText(body.id, 64);
      if (!/^[0-9a-f-]{32,36}$/i.test(id)) {
        return json({ error: "invalid_notification_id" }, 400);
      }
      const res = await restRequest(
        `/rest/v1/user_notifications?id=eq.${encodeURIComponent(id)}&user_id=eq.${encodeURIComponent(userId)}`,
        {
          method: "PATCH",
          body: JSON.stringify({ read_at: nowIso }),
          headers: { Prefer: "return=minimal" },
        },
      );
      if (!res.ok) {
        console.error("Failed marking notification read:", res.status, res.data);
        return json({ error: "notifications_update_failed" }, 500);
      }
      return json({ ok: true, id, read_at: nowIso });
    }

    if (request.method === "DELETE" && path === "notifications") {
      const nowIso = new Date().toISOString();
      if (url.searchParams.get("all") === "1") {
        const res = await restRequest(
          `/rest/v1/user_notifications?user_id=eq.${encodeURIComponent(userId)}&dismissed_at=is.null`,
          {
            method: "PATCH",
            body: JSON.stringify({ dismissed_at: nowIso, read_at: nowIso }),
            headers: { Prefer: "return=minimal" },
          },
        );
        if (!res.ok) {
          console.error("Failed clearing notifications:", res.status, res.data);
          return json({ error: "notifications_delete_failed" }, 500);
        }
        return json({ ok: true });
      }
      const id = cleanText(url.searchParams.get("id") || "", 64);
      if (!/^[0-9a-f-]{32,36}$/i.test(id)) {
        return json({ error: "invalid_notification_id" }, 400);
      }
      const res = await restRequest(
        `/rest/v1/user_notifications?id=eq.${encodeURIComponent(id)}&user_id=eq.${encodeURIComponent(userId)}`,
        {
          method: "PATCH",
          body: JSON.stringify({ dismissed_at: nowIso, read_at: nowIso }),
          headers: { Prefer: "return=minimal" },
        },
      );
      if (!res.ok) {
        console.error("Failed dismissing notification:", res.status, res.data);
        return json({ error: "notifications_delete_failed" }, 500);
      }
      return json({ ok: true, id });
    }

    if (request.method === "POST" && path === "delete-account") {
      // Delete synced rows and unlink owned history via FK cascades/set null.
      const deleteResp = await fetch(
        `${getSupabaseUrl()}/auth/v1/admin/users/${encodeURIComponent(userId)}`,
        {
          method: "DELETE",
          headers: serviceHeaders(),
        },
      );
      if (!deleteResp.ok) {
        console.error("Failed deleting auth user:", deleteResp.status);
        return json({ error: "account_delete_failed" }, 500);
      }
      return json({ ok: true });
    }

    return json({ error: "not_found" }, 404);
  } catch (error) {
    const status = (error as Error & { status?: number })?.status;
    const message = error instanceof Error ? error.message : "server_error";
    if (status === 413) return json({ error: "body_too_large" }, 413);
    if (message === "invalid_token") return json({ error: "invalid_token" }, 400);
    console.error("Account function error:", error);
    return json({ error: "server_error" }, 500);
  }
});
