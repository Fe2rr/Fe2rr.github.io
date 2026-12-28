const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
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

  const raw = Deno.env.get("SUPABASE_SECRET_KEYS");
  if (raw) {
    try {
      const key = JSON.parse(raw)?.default;
      if (typeof key === "string" && key) return { key, legacy: false };
    } catch {
      // Report a clear configuration error below.
    }
  }
  throw new Error("Supabase server key is not configured.");
}

function getBaseUrl() {
  const value = Deno.env.get("SUPABASE_URL");
  if (!value) throw new Error("SUPABASE_URL is not configured.");
  return value.replace(/\/+$/, "");
}

function backendHeaders(extra: Record<string, string> = {}) {
  const { key, legacy } = getBackendKey();
  const headers: Record<string, string> = {
    apikey: key,
    "Content-Type": "application/json",
    ...extra,
  };
  if (legacy) headers.Authorization = `Bearer ${key}`;
  return headers;
}

async function dbRequest(path: string, method = "GET", body?: unknown, extraHeaders: Record<string, string> = {}) {
  const response = await fetch(`${getBaseUrl()}/rest/v1/${path}`, {
    method,
    headers: backendHeaders(extraHeaders),
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const raw = await response.text();
  let data: unknown = null;
  try {
    data = raw ? JSON.parse(raw) : null;
  } catch {
    throw new Error("Database returned an invalid response.");
  }
  if (!response.ok) {
    console.error("Community sync database error:", response.status, data);
    throw new Error("Could not read or update community data.");
  }
  return data;
}

async function rpc(name: string, args: Record<string, unknown>) {
  return await dbRequest(`rpc/${name}`, "POST", args);
}

const githubPermissionCache = new Map<string, { expiresAt: number; allowed: boolean }>();

async function verifyGithubAdminPat(request: Request): Promise<boolean> {
  const authorization = request.headers.get("Authorization") || "";
  const match = authorization.match(/^Bearer\s+(.+)$/i);
  const token = match?.[1]?.trim() || "";
  if (!token || token.length > 512) return false;

  const cached = githubPermissionCache.get(token);
  if (cached && cached.expiresAt > Date.now()) return cached.allowed;

  try {
    const response = await fetch("https://api.github.com/repos/Fe2rr/NAPL-Data", {
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${token}`,
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "NAPL-community-sync",
      },
    });
    if (!response.ok) return false;
    const repository = await response.json();
    const allowed = repository?.permissions?.push === true || repository?.permissions?.admin === true;
    githubPermissionCache.set(token, { allowed, expiresAt: Date.now() + 60_000 });
    return allowed;
  } catch {
    return false;
  }
}

async function handleSnapshot() {
  const [ratings, week, month, alltime, compatibility] = await Promise.all([
    rpc("napl_get_ratings", {}),
    rpc("napl_get_popularity", { p_period: "week" }),
    rpc("napl_get_popularity", { p_period: "month" }),
    rpc("napl_get_popularity", { p_period: "alltime" }),
    rpc("napl_get_compatibility_summary", {}),
  ]);

  return json({
    version: 1,
    generatedAt: new Date().toISOString(),
    ratings: ratings || { ports: [], global_avg: 0 },
    popularity: {
      week: Array.isArray(week) ? week : [],
      month: Array.isArray(month) ? month : [],
      alltime: Array.isArray(alltime) ? alltime : [],
    },
    compatibility: compatibility && typeof compatibility === "object" ? compatibility : {},
  }, 200, { "Cache-Control": "no-store" });
}


function cleanShortText(value: unknown, maxLen: number): string {
  return String(value ?? "").replace(/\s+/g, " ").trim().slice(0, maxLen);
}

function isSafeReportId(value: unknown): boolean {
  const s = String(value ?? "").trim();
  return /^[0-9a-f-]{1,64}$/i.test(s);
}

Deno.serve(async (request: Request) => {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders });

  const url = new URL(request.url);
  if (request.method === "GET" && url.pathname.endsWith("/health")) {
    return json({ ok: true, service: "napl-community-sync" });
  }

  if (!(await verifyGithubAdminPat(request))) {
    return json({ success: false, error: "admin_github_pat_invalid" }, 401, { "Cache-Control": "no-store" });
  }

  try {
    if (request.method === "GET" && url.pathname.endsWith("/admin-dashboard")) {
      const [snapshotResponse, rawReports] = await Promise.all([
        handleSnapshot(),
        dbRequest("link_reports?select=id,port_id,reason,note,url,created_at,updated_at,user_id,status,resolved_at,resolution_note&order=updated_at.desc&limit=200"),
      ]);
      if (!snapshotResponse.ok) {
        throw new Error("Could not assemble community dashboard.");
      }
      const snapshot = await snapshotResponse.json();
      const reports = Array.isArray(rawReports)
        ? rawReports.map((row) => {
            const entry = (row && typeof row === "object" ? row : {}) as Record<string, unknown>;
            const { user_id: userId, ...safe } = entry;
            return {
              ...safe,
              has_account: Boolean(userId),
            };
          })
        : [];
      return json({
        success: true,
        snapshot,
        reports,
      }, 200, { "Cache-Control": "no-store" });
    }
    if (request.method === "POST" && url.pathname.endsWith("/resolve-report")) {
      const rawText = await request.text();
      if (new TextEncoder().encode(rawText).byteLength > 8192) return json({ success: false, error: "body_too_large" }, 413);
      let body: Record<string, unknown>;
      try {
        const parsed = JSON.parse(rawText || "{}");
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return json({ success: false, error: "invalid_json" }, 400);
        body = parsed as Record<string, unknown>;
      } catch { return json({ success: false, error: "invalid_json" }, 400); }
      const reportIds = Array.isArray(body.report_ids)
        ? [...new Set(body.report_ids.map((v) => String(v ?? "").trim()).filter(isSafeReportId))].slice(0, 50)
        : [];
      if (!reportIds.length) return json({ success: false, error: "missing_report_ids" }, 400);
      const status = body.status === "resolved" ? "resolved" : "pending";
      const resolutionNote = cleanShortText(body.resolution_note, 500);
      const now = new Date().toISOString();
      const inFilter = reportIds.map((id) => encodeURIComponent(id)).join(",");
      const updated = await dbRequest(`link_reports?id=in.(${inFilter})`, "PATCH", {
        status, resolved_at: status === "resolved" ? now : null,
        resolution_note: status === "resolved" ? resolutionNote : "",
        updated_at: now,
      }, { Prefer: "return=representation" });
      const rows = Array.isArray(updated) ? updated : [];
      return json({
        success: true, updatedCount: rows.length, updatedAt: now,
        reports: rows.map((row) => {
          const entry = row as Record<string, unknown>;
          const { user_id: userId, ...safe } = entry;
          return { ...safe, has_account: Boolean(userId), reportKey: `id:${String(entry.id)}` };
        }),
      }, 200, { "Cache-Control": "no-store" });
    }
    if (request.method === "POST" && url.pathname.endsWith("/resolve-report-notify")) {
      const rawText = await request.text();
      if (new TextEncoder().encode(rawText).byteLength > 8192) {
        return json({ success: false, error: "body_too_large" }, 413, { "Cache-Control": "no-store" });
      }
      let body: Record<string, unknown>;
      try {
        const parsed = JSON.parse(rawText || "{}");
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          return json({ success: false, error: "invalid_json" }, 400, { "Cache-Control": "no-store" });
        }
        body = parsed as Record<string, unknown>;
      } catch {
        return json({ success: false, error: "invalid_json" }, 400, { "Cache-Control": "no-store" });
      }

      const reportIds = Array.isArray(body.report_ids)
        ? [...new Set(body.report_ids.map((v) => String(v ?? "").trim()).filter(isSafeReportId))].slice(0, 50)
        : [];
      if (reportIds.length === 0) {
        return json({ success: false, error: "missing_report_ids" }, 400, { "Cache-Control": "no-store" });
      }

      const customMessage = cleanShortText(body.message, 500);
      const message = customMessage || "Your report has been reviewed and closed.";
      const portName = cleanShortText(body.port_name, 80);
      const gameSlug = cleanShortText(body.game_slug, 160);
      const gameName = cleanShortText(body.game_name, 160);
      const title = cleanShortText(body.title, 120) || "Report resolved";

      const inFilter = reportIds.map((id) => encodeURIComponent(id)).join(",");
      const rowsRaw = await dbRequest(
        `link_reports?id=in.(${inFilter})&select=id,user_id,port_id,reason`,
        "GET",
      );
      const rows = Array.isArray(rowsRaw) ? rowsRaw as Array<Record<string, unknown>> : [];
      const rowsWithUser = rows.filter((row) => typeof row.user_id === "string" && row.user_id.trim());

      const payload = rowsWithUser.map((row) => {
        const reportId = String(row.id ?? "").trim();
        const reason = cleanShortText(row.reason, 80);
        const detail = customMessage
          ? message
          : [reason ? `${reason} —` : "", message].filter(Boolean).join(" ").trim();
        const finalTitle = portName ? `${title} · ${portName}`.slice(0, 120) : title;
        return {
          user_id: String(row.user_id).trim(),
          kind: "report_resolved",
          report_key: `id:${reportId}`,
          port_id: cleanShortText(row.port_id, 120),
          game_slug: gameSlug,
          game_name: gameName,
          title: finalTitle,
          message: detail.slice(0, 500),
        };
      });

      let notified = 0;
      if (payload.length > 0) {
        const reportKeysFilter = [...new Set(payload.map((item) => encodeURIComponent(item.report_key)))].join(",");
        const existingRaw = await dbRequest(
          `user_notifications?report_key=in.(${reportKeysFilter})&select=user_id,report_key`,
          "GET",
        );
        const existingSet = new Set(
          (Array.isArray(existingRaw) ? existingRaw : []).map((row) => {
            const entry = (row && typeof row === "object" ? row : {}) as Record<string, unknown>;
            return `${String(entry.user_id || "")}::${String(entry.report_key || "")}`;
          }),
        );
        const toInsert = payload.filter(
          (item) => !existingSet.has(`${item.user_id}::${item.report_key}`),
        );
        if (toInsert.length > 0) {
          const inserted = await dbRequest(
            "user_notifications",
            "POST",
            toInsert,
            { Prefer: "return=representation" },
          );
          notified = Array.isArray(inserted) ? inserted.length : toInsert.length;
        }
      }

      return json({
        success: true,
        matched: rows.length,
        withAccount: rowsWithUser.length,
        notified,
      }, 200, { "Cache-Control": "no-store" });
    }
    if (request.method === "GET" && url.pathname.endsWith("/community-snapshot")) {
      return await handleSnapshot();
    }
    return json({ success: false, error: "not_found" }, 404);
  } catch (error) {
    console.error("NAPL community sync error:", error);
    return json({ success: false, error: "community_data_unavailable" }, 500);
  }
});
