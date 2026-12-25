const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, apikey, Authorization",
};

function json(data: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...corsHeaders,
      ...headers,
    },
  });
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
      // Fall through to a clear configuration error.
    }
  }
  throw new Error("Supabase server key is not configured for this Edge Function.");
}

async function rpc(name: string, args: Record<string, unknown>) {
  const baseUrl = Deno.env.get("SUPABASE_URL");
  if (!baseUrl) throw new Error("SUPABASE_URL is not configured.");

  const { key, legacy } = getBackendKey();
  const headers: Record<string, string> = {
    "apikey": key,
    "Content-Type": "application/json",
  };
  if (legacy) headers.Authorization = `Bearer ${key}`;

  const response = await fetch(`${baseUrl}/rest/v1/rpc/${name}`, {
    method: "POST",
    headers,
    body: JSON.stringify(args),
  });
  const raw = await response.text();
  let data: unknown = null;
  try {
    data = raw ? JSON.parse(raw) : null;
  } catch {
    throw new Error("Database returned an invalid response.");
  }
  if (!response.ok) {
    console.error("Compatibility database error:", response.status, data);
    throw new Error("Could not process compatibility data.");
  }
  return data;
}

async function getAuthenticatedUserId(request: Request): Promise<string | null> {
  const match = (request.headers.get("Authorization") || "").match(/^Bearer\s+(.+)$/i);
  const token = match?.[1]?.trim() || "";
  if (!token || token.length > 4096) return null;
  const baseUrl = Deno.env.get("SUPABASE_URL");
  const apiKey = Deno.env.get("SUPABASE_ANON_KEY") || getBackendKey().key;
  if (!baseUrl || !apiKey) return null;
  try {
    const response = await fetch(`${baseUrl.replace(/\/+$/, "")}/auth/v1/user`, {
      headers: { apikey: apiKey, Authorization: `Bearer ${token}` },
    });
    if (!response.ok) return null;
    const user = await response.json();
    return typeof user?.id === "string" ? user.id : null;
  } catch {
    return null;
  }
}
async function hashToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(token),
  );
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

const VALID_INPUT_METHODS = new Set(["touch", "controller"]);

function sanitizePortVersion(value: unknown): string {
  if (typeof value !== "string") return "";
  const cleaned = value
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 40);
  if (!cleaned || cleaned === "-" || cleaned === "—" || /^n\/?a$/i.test(cleaned)) {
    return "";
  }
  return cleaned;
}

function parseRam(value: unknown): { valid: boolean; value: string } {
  if (typeof value !== "string") return { valid: true, value: "" };
  const cleaned = value
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/\s+/g, " ")
    .trim();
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

function parseResolution(value: unknown): { valid: boolean; value: string } {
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
    if (VALID_INPUT_METHODS.has(clean)) {
      selected.add(clean);
    }
  }
  return ["touch", "controller"].filter((id) => selected.has(id));
}

Deno.serve(async (request: Request) => {
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders });
  }

  try {
    const url = new URL(request.url);

    if (request.method === "GET") {
      const action = url.searchParams.get("action") || "";

      // The device catalog is now served from versioned static JSON files.
      // Retire the legacy endpoint so old clients cannot trigger a full database export.
      if (action === "devices") {
        return json(
          { success: false, error: "The device catalog is served from static JSON." },
          410,
          { "Cache-Control": "no-store" },
        );
      }

      if (action === "search") {
        const deviceId = String(url.searchParams.get("device_id") || "").trim().slice(0, 200);
        const soc = String(url.searchParams.get("soc") || "").replace(/\s+/g, " ").trim().toLowerCase().slice(0, 120);
        const query = String(url.searchParams.get("q") || "").replace(/\s+/g, " ").trim().toLowerCase().slice(0, 120);
        const rawLimit = Number(url.searchParams.get("limit") || 200);
        const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(Math.trunc(rawLimit), 1), 200) : 200;

        if (!deviceId && !soc && !query) {
          return json({ success: true, reports: [] }, 200);
        }

        const reports = await rpc("get_compatibility_by_hardware", {
          p_device_id: deviceId || null,
          p_soc: soc || null,
          p_query: query || null,
          p_limit: limit,
        });

        return json(
          { success: true, reports: Array.isArray(reports) ? reports : [] },
          200,
          { "Cache-Control": "public, max-age=300" },
        );
      }

      const ids = Array.from(new Set(
        (url.searchParams.get("port_ids") || "")
          .split(",")
          .map((id) => id.trim())
          .filter(Boolean),
      )).sort().slice(0, 50);

      if (ids.some((id) => id.length > 120)) {
        return json({ success: false, error: "Invalid port ID." }, 400);
      }
      if (!ids.length) return json({ success: true, compatibility: {} });

      const result = await rpc("get_compatibility_for_ports", {
        p_port_ids: ids,
      });
      const cacheControl = url.searchParams.get("fresh") === "1"
        ? "no-store"
        : "public, max-age=300";
      return json(
        { success: true, compatibility: result || {} },
        200,
        { "Cache-Control": cacheControl },
      );
    }

    if (request.method === "POST") {
      const raw = await request.text();
      if (new TextEncoder().encode(raw).byteLength > 4096) {
        return json({ success: false, error: "Payload too large." }, 413, { "Cache-Control": "no-store" });
      }
      let body: Record<string, unknown> | null = null;
      try {
        const parsed = JSON.parse(raw || "{}");
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) body = parsed as Record<string, unknown>;
      } catch {
        body = null;
      }
      if (!body) {
        return json({ success: false, error: "Invalid JSON body." }, 400);
      }

      const action = String(body.action || "").trim().toLowerCase();
      const token = String(body.token || "").trim();
      const userId = await getAuthenticatedUserId(request);

      if (action === "delete") {
        const portId = String(body.port_id || "").trim();
        const deviceId = String(body.device_id || "").trim();
        if (!portId || portId.length > 120 || deviceId.length > 200 || !token || token.length > 512) {
          return json({
            success: false,
            error: "port_id and token are required to remove a report.",
          }, 400);
        }
        const tokenHash = await hashToken(token);
        const deleted = await rpc("delete_compatibility_report_v2", {
          p_port_id: portId,
          p_token_hash: tokenHash,
          p_device_id: deviceId || null,
          p_user_id: userId,
        }) as { removed?: boolean; summary?: unknown } | null;

        return json({
          success: true,
          removed: Boolean(deleted?.removed),
          summary: deleted?.summary || null,
        }, 200, { "Cache-Control": "no-store" });
      }

      const VALID_STATUSES = new Set(["crash", "low_fps", "playable_30", "playable_60"]);
      const portId = String(body.port_id || "").trim();
      const deviceId = String(body.device_id || "").trim();
      const rawStatus = String(body.status || "").trim();
      const worksInput = typeof body.works === "boolean"
        ? body.works
        : body.works === 1 ? true : body.works === 0 ? false : null;

      const resolvedStatus = VALID_STATUSES.has(rawStatus)
        ? rawStatus
        : worksInput === true
        ? "playable_30"
        : worksInput === false
        ? "crash"
        : "";

      if (!portId || portId.length > 120 || !deviceId || deviceId.length > 200 ||
          !token || token.length > 512 || !resolvedStatus) {
        return json({
          success: false,
          error: "port_id, device_id, token, and a valid status are required.",
        }, 400);
      }

      const works = resolvedStatus === "playable_30" || resolvedStatus === "playable_60";
      const portVersion = sanitizePortVersion(body.port_version);
      const parsedRam = parseRam(body.ram);
      if (!parsedRam.valid) {
        return json({
          success: false,
          error: "RAM must be a whole number in GB (e.g. 2, 4, 12 GB).",
        }, 400);
      }
      const parsedResolution = parseResolution(body.resolution);
      if (!parsedResolution.valid) {
        return json({
          success: false,
          error: "Resolution must be x1, x1.5, 1650x720, 540p, or 80%.",
        }, 400);
      }
      const ram = parsedRam.value;
      const resolution = parsedResolution.value;
      const inputMethods = sanitizeInputMethods(body.input_methods);
      const tokenHash = await hashToken(token);
      const saved = await rpc("upsert_compatibility_report_v2", {
        p_port_id: portId,
        p_token_hash: tokenHash,
        p_device_id: deviceId,
        p_works: works,
        p_status: resolvedStatus,
        p_port_version: portVersion,
        p_input_methods: inputMethods,
        p_ram: ram,
        p_resolution: resolution,
        p_user_id: userId,
      }) as { report?: unknown; summary?: unknown } | null;

      return json({
        success: true,
        report: saved?.report || null,
        summary: saved?.summary || null,
      }, 200, { "Cache-Control": "no-store" });
    }

    return json({ success: false, error: "Method not allowed." }, 405);
  } catch (error) {
    console.error("Compatibility function error:", error);
    return json({
      success: false,
      error: error instanceof Error ? error.message : "Internal server error.",
    }, 500);
  }
});
