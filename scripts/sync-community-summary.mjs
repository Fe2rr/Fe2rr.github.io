import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

function stableComparableSummary(summary) {
  return JSON.stringify({
    ratings: summary?.ratings || { ports: [], global_avg: 0 },
    popularity: summary?.popularity || { week: [], month: [], alltime: [] },
    compatibility: summary?.compatibility || {},
  });
}

function stableComparableReports(doc) {
  return JSON.stringify(Array.isArray(doc?.reports) ? doc.reports : []);
}

function reportKey(report) {
  if (report?.id !== undefined && report?.id !== null && String(report.id).trim() !== "") {
    return `id:${String(report.id).trim()}`;
  }
  return `key:${String(report?.port_id || "")}|${String(report?.created_at || report?.updated_at || "")}|${String(report?.url || "")}`;
}

export function mergeLinkReportsDocument(existingDoc, incomingReports) {
  const existingList = Array.isArray(existingDoc?.reports) ? existingDoc.reports : [];
  const byKey = new Map();

  for (const item of existingList) {
    if (!item || typeof item !== "object") continue;
    const normalized = {
      id: item.id ?? null,
      port_id: String(item.port_id || ""),
      reason: String(item.reason || ""),
      note: String(item.note || ""),
      url: String(item.url || ""),
      created_at: String(item.created_at || ""),
      updated_at: String(item.updated_at || item.created_at || ""),
      status: item.status === "resolved" ? "resolved" : "pending",
      resolved_at: item.resolved_at ? String(item.resolved_at) : null,
    };
    byKey.set(reportKey(normalized), normalized);
  }

  for (const raw of Array.isArray(incomingReports) ? incomingReports : []) {
    if (!raw || typeof raw !== "object") continue;
    const key = reportKey(raw);
    const prev = byKey.get(key);
    const nextUpdatedAt = String(raw.updated_at || raw.created_at || prev?.updated_at || "");
    const reopened = Boolean(
      prev?.status === "resolved" &&
        prev?.resolved_at &&
        nextUpdatedAt &&
        Date.parse(nextUpdatedAt) > Date.parse(prev.resolved_at)
    );
    const status = reopened ? "pending" : (prev?.status === "resolved" ? "resolved" : "pending");
    byKey.set(key, {
      id: raw.id ?? prev?.id ?? null,
      port_id: String(raw.port_id ?? prev?.port_id ?? ""),
      reason: String(raw.reason ?? prev?.reason ?? ""),
      note: String(raw.note ?? prev?.note ?? ""),
      url: String(raw.url ?? prev?.url ?? ""),
      created_at: String(raw.created_at ?? prev?.created_at ?? nextUpdatedAt),
      updated_at: nextUpdatedAt,
      status,
      resolved_at: status === "resolved" ? (prev?.resolved_at || null) : null,
      has_account: Boolean(raw.has_account ?? prev?.has_account),
      ...(status === "resolved" && prev?.resolution_note
        ? { resolution_note: String(prev.resolution_note) }
        : {}),
    });
  }

  const reports = [...byKey.values()]
    .sort((a, b) => {
      const aTime = Date.parse(a.updated_at || a.created_at || "") || 0;
      const bTime = Date.parse(b.updated_at || b.created_at || "") || 0;
      if (bTime !== aTime) return bTime - aTime;
      return (Number(b.id) || 0) - (Number(a.id) || 0);
    })
    .slice(0, 1000);

  return {
    version: 1,
    updatedAt: new Date().toISOString(),
    reports,
  };
}

export async function syncCommunitySummary({
  apiBase = process.env.NAPL_COMMUNITY_API_BASE || "https://gsksanvcdbdoevairzpj.supabase.co/functions/v1/community-sync",
  token = process.env.NAPL_DATA_GITHUB_TOKEN || process.env.GITHUB_TOKEN || "",
  dataDir = process.env.NAPL_DATA_DIR || "data",
  fetchImpl = globalThis.fetch,
} = {}) {
  const cleanBase = String(apiBase || "").trim().replace(/\/+$/, "");
  if (!cleanBase) {
    console.log("NAPL_COMMUNITY_API_BASE is not configured; skipping community summary sync.");
    return { skipped: true, snapshotChanged: false, linkReportsChanged: false };
  }

  if (!token) {
    throw new Error("Missing NAPL_DATA_GITHUB_TOKEN for authenticated community snapshot sync.");
  }

  const headers = {
    Accept: "application/json",
    Authorization: `Bearer ${token}`,
  };

  // 1. Fetch the snapshot and recent link reports in one Edge Function invocation.
  const dashboardRes = await fetchImpl(`${cleanBase}/admin-dashboard`, {
    method: "GET",
    headers,
  });
  if (dashboardRes.status === 429) {
    let retryAfterSeconds = Number(dashboardRes.headers?.get?.("Retry-After") || 0) || null;
    try {
      const cooldownBody = await dashboardRes.clone().json();
      retryAfterSeconds =
        Number(cooldownBody?.retry_after_seconds || retryAfterSeconds || 0) || null;
    } catch {
      // A cooldown response may have no JSON body.
    }
    console.log(
      retryAfterSeconds
        ? `Community dashboard is cooling down; skipping this run. Retry after approximately ${retryAfterSeconds}s.`
        : "Community dashboard is cooling down (HTTP 429); skipping this run without treating it as a failure."
    );
    return {
      skipped: true,
      cooldown: true,
      retryAfterSeconds,
      snapshotChanged: false,
      linkReportsChanged: false,
    };
  }
  if (!dashboardRes.ok) {
    throw new Error(`Community dashboard fetch failed (HTTP ${dashboardRes.status}).`);
  }
  const dashboard = await dashboardRes.json();
  const snapshot = dashboard?.snapshot;
  if (
    !dashboard?.success ||
    !snapshot ||
    typeof snapshot !== "object" ||
    !snapshot.ratings ||
    !snapshot.popularity ||
    !snapshot.compatibility
  ) {
    throw new Error("Community dashboard payload is invalid.");
  }

  const outputPath = path.join(dataDir, "public", "assets", "data", "community-summary.json");
  let prevRaw = "";
  let prevComparable = "";
  if (fs.existsSync(outputPath)) {
    try {
      prevRaw = fs.readFileSync(outputPath, "utf8");
      prevComparable = stableComparableSummary(JSON.parse(prevRaw));
    } catch {
      prevComparable = "";
    }
  }

  const nextComparable = stableComparableSummary(snapshot);
  let snapshotChanged = false;
  if (nextComparable !== prevComparable || !prevRaw) {
    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    fs.writeFileSync(outputPath, `${JSON.stringify(snapshot, null, 2)}\n`, "utf8");
    snapshotChanged = true;
    console.log(`Updated ${outputPath}`);
  } else {
    console.log("Community snapshot unchanged; skipping file write.");
  }

  // 2. Archive link reports in private/link-reports.json
  let linkReportsChanged = false;
  const linkReportsPath = path.join(dataDir, "private", "link-reports.json");
  let existingReportsDoc = null;
  let prevReportsRaw = "";
  let prevReportsComparable = "";
  if (fs.existsSync(linkReportsPath)) {
    try {
      prevReportsRaw = fs.readFileSync(linkReportsPath, "utf8");
      existingReportsDoc = JSON.parse(prevReportsRaw);
      prevReportsComparable = stableComparableReports(existingReportsDoc);
    } catch {
      existingReportsDoc = null;
      prevReportsComparable = "";
    }
  }

  const reports = Array.isArray(dashboard.reports) ? dashboard.reports : [];
  const nextReportsDoc = mergeLinkReportsDocument(existingReportsDoc, reports);
  const nextReportsComparable = stableComparableReports(nextReportsDoc);
  if (nextReportsComparable !== prevReportsComparable || !prevReportsRaw) {
    fs.mkdirSync(path.dirname(linkReportsPath), { recursive: true });
    fs.writeFileSync(linkReportsPath, `${JSON.stringify(nextReportsDoc, null, 2)}\n`, "utf8");
    linkReportsChanged = true;
    console.log(`Updated ${linkReportsPath}`);
  } else {
    console.log("Private link reports archive unchanged; skipping file write.");
  }

  return {
    skipped: false,
    snapshotChanged,
    linkReportsChanged,
    outputPath,
    linkReportsPath,
  };
}

const isEntrypoint =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isEntrypoint) {
  syncCommunitySummary().catch((err) => {
    console.error("sync-community-summary failed:", err);
    process.exit(1);
  });
}
