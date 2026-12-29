import {
  clearEncryptedGithubVault,
  clearGithubSession,
  dispatchWorkflow,
  exportEncryptedGithubVault,
  fetchCommunityAdminDashboard,
  fetchRemoteCoverForImport,
  getStoredGithubPat,
  hasEncryptedGithubVault,
  hasLegacyPlaintextPat,
  importEncryptedGithubVault,
  lockGithubSession,
  loginWithGithubPat,
  readAdminCatalogState,
  readCoverManifestSafe,
  readGithubRepoFile,
  readGithubRepoReadme,
  readPendingLinkReports,
  readProjectWatchers,
  readRemoteWatcherText,
  readRepoBinaryBlobDataUrl,
  runGithubLookup,
  saveAndPublishCatalogState,
  saveProjectWatchers,
  sendLinkReportResolutionNotifications,
  setupGithubPasswordVault,
  triggerCatalogSync,
  triggerCommunitySummarySync,
  unlockGithubVaultWithPassword,
  updateCommunityLinkReportStatus,
  waitForDispatchedWorkflow,
} from "../js/lib/github-admin.js?v=7";
import {
  normalizeGithubSlug,
  parseGithubRepo,
  parseGitlabProject,
  parseGiteaRepo,
  resolvePortSyncTarget,
} from "../js/lib/source-parsers.js";

const $ = (id) => document.getElementById(id);
const loginView = $("login-view");
const adminView = $("admin-view");
let pat = getStoredGithubPat();
let state = null;
let selectedSlug = "";
let busy = false;
let loginMode = hasEncryptedGithubVault() ? "unlock" : "setup";
let useLegacyMigrationPat = !hasEncryptedGithubVault() && hasLegacyPlaintextPat();

const LOCAL_DRAFT_DB = "napl_admin_drafts_v1";
const LOCAL_DRAFT_STORE = "drafts";
const LOCAL_COVERS_STORE = "pending_covers";
const LOCAL_DRAFT_KEY = "Fe2rr/NAPL-Data";
let remoteStateSha = "";
let publishedGameSnapshots = new Map();
let publishedPlatformOrderJson = "[]";
let publishedLastSyncPortsJson = "[]";
let hasLocalDraftSaved = false;
let lastSavedDraftSnapshot = "";
let pendingReportsByPortId = new Map();
let openReportPopoverPortId = "";
let pendingCoversMap = new Map();
let recentlyPublishedCoversMap = new Map();
let repoCoverPreviewCache = new Map();

const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
}[c]));

function generateUniquePortId(game, reserved = null) {
  const used = reserved || new Set(
    (state?.catalog?.games || []).flatMap((entry) =>
      (entry.ports || []).map((port) => String(port.portId || "").trim()).filter(Boolean)
    )
  );
  const base = makeSlug(game?.slug || game?.name || "game") || "game";
  let candidate = "";
  do {
    const random = globalThis.crypto?.randomUUID
      ? globalThis.crypto.randomUUID()
      : Math.random().toString(36).slice(2) + Date.now().toString(36);
    candidate = `${base}-port-${random}`;
  } while (used.has(candidate));
  used.add(candidate);
  return candidate;
}

function ensureUniqueCatalogPortIds() {
  const games = [...(state?.catalog?.games || [])].sort((a, b) =>
    a.slug === "gran-turismo-4" ? -1 : b.slug === "gran-turismo-4" ? 1 : 0
  );
  const used = new Set();
  let changed = false;
  for (const game of games) {
    for (const port of game.ports || []) {
      const id = String(port.portId || "").trim();
      if (!id || used.has(id)) {
        port.portId = generateUniquePortId(game, used);
        changed = true;
      } else {
        used.add(id);
      }
    }
  }
  return changed;
}

function notice(message, type = "", options = null) {
  const el = $("notice");
  if (!el) return;
  el.replaceChildren();
  el.className = "notice " + type;
  if (!message) {
    el.hidden = true;
    return;
  }
  const textSpan = document.createElement("span");
  textSpan.className = "notice-text";
  textSpan.textContent = message;
  el.appendChild(textSpan);

  if (options?.actionLabel && typeof options.onAction === "function") {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "notice-action-btn";
    btn.textContent = options.actionLabel;
    btn.addEventListener("click", () => {
      options.onAction();
    });
    el.appendChild(btn);
  }

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "notice-close-btn";
  closeBtn.setAttribute("data-notice-close", "");
  closeBtn.setAttribute("aria-label", "Cerrar aviso");
  closeBtn.title = "Cerrar";
  closeBtn.textContent = "×";
  closeBtn.addEventListener("click", () => {
    notice("");
  });
  el.appendChild(closeBtn);

  el.hidden = false;
}
function setBusy(value, message = "") {
  busy = value;
  const keepEnabledIds = new Set([
    "logout-button",
    "close-sync",
    "more-alerts-btn",
  ]);
  document.querySelectorAll("button").forEach((button) => {
    if (
      keepEnabledIds.has(button.id) ||
      button.hasAttribute("data-bottom-nav") ||
      button.hasAttribute("data-community-tab") ||
      button.hasAttribute("data-notice-close")
    ) {
      return;
    }
    button.disabled = value;
  });
  if (!value) updatePublishUi();
  $("connection-state").textContent = message || (value ? "Procesando…" : formatConnectionState());
}
let selectedGameRef = null;
function currentGame() {
  const games = state?.catalog?.games || [];
  if (selectedGameRef && (games.includes(selectedGameRef) || selectedGameRef._isAutoMultiApp)) {
    return selectedGameRef;
  }
  return games.find((game) => game.slug === selectedSlug) || null;
}
function makeSlug(value) {
  return String(value || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}
function syncLoginModeUi() {
  const vaultExists = hasEncryptedGithubVault();
  if (loginMode === "unlock" && !vaultExists) {
    loginMode = "setup";
  }
  const isUnlock = loginMode === "unlock";
  $("unlock-fields").hidden = !isUnlock;
  $("setup-fields").hidden = isUnlock;
  $("admin-password").disabled = !isUnlock;
  $("admin-password").required = isUnlock;
  $("setup-password").disabled = isUnlock;
  $("setup-password").required = !isUnlock;
  $("setup-password-confirm").disabled = isUnlock;
  $("setup-password-confirm").required = !isUnlock;
  $("github-pat").disabled = isUnlock || useLegacyMigrationPat;
  $("github-pat").required = !isUnlock && !useLegacyMigrationPat;
  $("pat-field-wrap").hidden = isUnlock || useLegacyMigrationPat;
  $("legacy-pat-banner").hidden = isUnlock || !useLegacyMigrationPat;
  $("switch-to-setup").hidden = !isUnlock;
  $("switch-to-unlock").hidden = isUnlock || !vaultExists;
  $("forget-vault").hidden = !vaultExists;
  $("export-vault-btn").hidden = !vaultExists;

  if (isUnlock) {
    $("login-title").textContent = "Desbloquear panel";
    $("login-subtitle").textContent = "Ingresá tu contraseña para descifrar tu acceso a GitHub en este navegador.";
    $("login-submit").textContent = "Entrar";
  } else if (useLegacyMigrationPat) {
    $("login-title").textContent = "Proteger acceso con contraseña";
    $("login-subtitle").textContent = "Definí una contraseña para cifrar el token guardado y entrar solo con contraseña a partir de ahora.";
    $("login-submit").textContent = "Guardar contraseña y entrar";
  } else {
    $("login-title").textContent = "Configurar acceso con contraseña";
    $("login-subtitle").textContent = "Tu GitHub PAT se cifra localmente con AES-256 usando tu contraseña y nunca se guarda sin cifrar.";
    $("login-submit").textContent = "Guardar contraseña y entrar";
  }
}

function showAdmin() {
  loginView.hidden = true;
  adminView.hidden = false;
  syncNavUi();
  renderAll();
}
function showLogin(message = "") {
  closeMoreMenu();
  adminView.hidden = true;
  loginView.hidden = false;
  syncLoginModeUi();
  $("login-message").textContent = message;
}
function normalizePortPlatformList(rawList, primaryPlatform = "") {
  const seen = new Set();
  const out = [];
  const push = (value) => {
    const clean = String(value || "").trim();
    if (!clean) return;
    const key = clean.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(clean);
  };
  push(primaryPlatform);
  if (Array.isArray(rawList)) {
    for (const item of rawList) push(item);
  }
  return out;
}

function getGameExtraPlatforms(game) {
  const primaryKey = String(game?.platform || "").trim().toLowerCase();
  const seen = new Set();
  const out = [];
  const push = (value) => {
    const clean = String(value || "").trim();
    if (!clean) return;
    const key = clean.toLowerCase();
    if (key === primaryKey || seen.has(key)) return;
    seen.add(key);
    out.push(clean);
  };
  if (Array.isArray(game?.platforms)) {
    for (const p of game.platforms) push(p);
  }
  if (Array.isArray(game?.ports)) {
    for (const port of game.ports) {
      if (Array.isArray(port?.platforms)) {
        for (const p of port.platforms) push(p);
      }
    }
  }
  return out;
}

function computeGamePlatformsList(game) {
  return normalizePortPlatformList(getGameExtraPlatforms(game), game?.platform);
}

function normalizeState(value) {
  const next = value && typeof value === "object" ? value : {};
  next.version = Number(next.version) || 1;
  next.catalog = next.catalog && typeof next.catalog === "object" ? next.catalog : {};
  next.catalog.version = Number(next.catalog.version) || 1;
  next.catalog.updatedAt = next.catalog.updatedAt || "";
  next.catalog.platformOrder = Array.isArray(next.catalog.platformOrder) ? next.catalog.platformOrder : [];
  next.catalog.games = Array.isArray(next.catalog.games) ? next.catalog.games : [];
  for (const game of next.catalog.games) {
    if (!Array.isArray(game.ports)) game.ports = [];
    if (!game.year) game.year = game.ports.find(port => port.year)?.year || "";
    const mergedPlatforms = computeGamePlatformsList(game);
    for (const port of game.ports) {
      delete port.year;
      delete port.works;
      delete port.platforms;
    }
    game.platforms = mergedPlatforms;
    delete game.manufacturer;
  }
  next.syncCursor = Number(next.syncCursor) || 0;
  next.syncLog = Array.isArray(next.syncLog) ? next.syncLog : [];
  return next;
}
function openDraftDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB unavailable"));
      return;
    }
    const req = indexedDB.open(LOCAL_DRAFT_DB, 2);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(LOCAL_DRAFT_STORE)) {
        db.createObjectStore(LOCAL_DRAFT_STORE, { keyPath: "key" });
      }
      if (!db.objectStoreNames.contains(LOCAL_COVERS_STORE)) {
        db.createObjectStore(LOCAL_COVERS_STORE, { keyPath: "publicPath" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error("IndexedDB error"));
  });
}

async function readLocalDraftRecord() {
  try {
    const db = await openDraftDb();
    return await new Promise((resolve) => {
      const tx = db.transaction(LOCAL_DRAFT_STORE, "readonly");
      const req = tx.objectStore(LOCAL_DRAFT_STORE).get(LOCAL_DRAFT_KEY);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(null);
      tx.oncomplete = () => db.close();
    });
  } catch {
    return null;
  }
}

async function writeLocalDraftRecord(record) {
  try {
    const db = await openDraftDb();
    return await new Promise((resolve) => {
      const tx = db.transaction(LOCAL_DRAFT_STORE, "readwrite");
      tx.objectStore(LOCAL_DRAFT_STORE).put({ ...record, key: LOCAL_DRAFT_KEY });
      tx.oncomplete = () => { db.close(); resolve(true); };
      tx.onerror = () => { db.close(); resolve(false); };
    });
  } catch {
    return false;
  }
}

async function clearLocalDraftRecord() {
  try {
    const db = await openDraftDb();
    return await new Promise((resolve) => {
      const tx = db.transaction(LOCAL_DRAFT_STORE, "readwrite");
      tx.objectStore(LOCAL_DRAFT_STORE).delete(LOCAL_DRAFT_KEY);
      tx.oncomplete = () => { db.close(); resolve(true); };
      tx.onerror = () => { db.close(); resolve(false); };
    });
  } catch {
    return false;
  }
}

async function readPendingCoversFromDb() {
  try {
    const db = await openDraftDb();
    if (!db.objectStoreNames.contains(LOCAL_COVERS_STORE)) {
      db.close();
      return [];
    }
    return await new Promise((resolve) => {
      const tx = db.transaction(LOCAL_COVERS_STORE, "readonly");
      const req = tx.objectStore(LOCAL_COVERS_STORE).getAll();
      req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
      req.onerror = () => resolve([]);
      tx.oncomplete = () => db.close();
    });
  } catch {
    return [];
  }
}

async function syncPendingCoversToDb(entries) {
  try {
    const db = await openDraftDb();
    if (!db.objectStoreNames.contains(LOCAL_COVERS_STORE)) {
      db.close();
      return false;
    }
    return await new Promise((resolve) => {
      const tx = db.transaction(LOCAL_COVERS_STORE, "readwrite");
      const store = tx.objectStore(LOCAL_COVERS_STORE);
      store.clear();
      for (const entry of entries || []) {
        if (entry?.publicPath && entry?.repoPath && entry?.base64) {
          store.put(entry);
        }
      }
      tx.oncomplete = () => { db.close(); resolve(true); };
      tx.onerror = () => { db.close(); resolve(false); };
    });
  } catch {
    return false;
  }
}

async function clearPendingCoversStorage() {
  try {
    const db = await openDraftDb();
    if (!db.objectStoreNames.contains(LOCAL_COVERS_STORE)) {
      db.close();
      return true;
    }
    return await new Promise((resolve) => {
      const tx = db.transaction(LOCAL_COVERS_STORE, "readwrite");
      tx.objectStore(LOCAL_COVERS_STORE).clear();
      tx.oncomplete = () => { db.close(); resolve(true); };
      tx.onerror = () => { db.close(); resolve(false); };
    });
  } catch {
    return false;
  }
}

async function loadPendingCoversIntoMemory() {
  pendingCoversMap.clear();
  const records = await readPendingCoversFromDb();
  for (const record of records) {
    if (record?.publicPath && record?.repoPath && record?.base64) {
      pendingCoversMap.set(record.publicPath, record);
    }
  }
}

function getReferencedPendingCoverEntries() {
  const referenced = [];
  const seen = new Set();
  for (const game of state?.catalog?.games || []) {
    const key = String(game?.coverUrl || "").trim();
    if (!key || seen.has(key)) continue;
    const entry = pendingCoversMap.get(key);
    if (entry?.repoPath && entry?.base64) {
      seen.add(key);
      referenced.push(entry);
    }
  }
  return referenced;
}

function pruneUnusedPendingCovers() {
  const activeKeys = new Set(
    (state?.catalog?.games || [])
      .map((game) => String(game?.coverUrl || "").trim())
      .filter(Boolean)
  );
  for (const key of [...pendingCoversMap.keys()]) {
    if (!activeKeys.has(key)) {
      pendingCoversMap.delete(key);
    }
  }
}

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

async function computeSha256Hex(buffer) {
  if (globalThis.crypto?.subtle) {
    const digest = await globalThis.crypto.subtle.digest("SHA-256", buffer);
    return [...new Uint8Array(digest)]
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join("");
  }
  const view = new Uint8Array(buffer);
  let hash = 2166136261;
  for (let i = 0; i < view.length; i += 1) {
    hash ^= view[i];
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function loadImageElementFromBlob(blob) {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(objectUrl);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error("No se pudo decodificar la imagen."));
    };
    img.src = objectUrl;
  });
}

async function renderCoverToOptimizedBlob(inputBlob, { maxWidth = 800, maxHeight = 1200 } = {}) {
  let bitmap = null;
  let imgEl = null;
  try {
    if (typeof createImageBitmap === "function") {
      try {
        bitmap = await createImageBitmap(inputBlob);
      } catch {
        bitmap = null;
      }
    }
    if (!bitmap) {
      imgEl = await loadImageElementFromBlob(inputBlob);
    }
    const srcWidth = Number(bitmap ? bitmap.width : imgEl?.naturalWidth) || 0;
    const srcHeight = Number(bitmap ? bitmap.height : imgEl?.naturalHeight) || 0;
    if (srcWidth <= 0 || srcHeight <= 0) {
      throw new Error("La imagen no tiene dimensiones válidas.");
    }

    const scale = Math.min(1, maxWidth / srcWidth, maxHeight / srcHeight);
    const width = Math.max(1, Math.round(srcWidth * scale));
    const height = Math.max(1, Math.round(srcHeight * scale));

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error("No se pudo inicializar el editor de imagen del navegador.");
    }
    ctx.drawImage(bitmap || imgEl, 0, 0, width, height);

    let outBlob = await new Promise((resolve) =>
      canvas.toBlob((blob) => resolve(blob), "image/webp", 0.86)
    );
    let ext = "webp";
    let mimeType = "image/webp";
    if (!outBlob || (outBlob.type && outBlob.type !== "image/webp")) {
      outBlob = await new Promise((resolve) =>
        canvas.toBlob((blob) => resolve(blob), "image/png")
      );
      ext = "png";
      mimeType = "image/png";
    }
    if (!outBlob || outBlob.size === 0) {
      throw new Error("No se pudo convertir la portada en el navegador.");
    }
    return { blob: outBlob, width, height, ext, mimeType };
  } finally {
    bitmap?.close?.();
  }
}

function getSiteRootUrl() {
  try {
    return new URL("../", window.location.href);
  } catch {
    return null;
  }
}

function resolveCoverPreviewUrl(coverUrl) {
  const cleanUrl = String(coverUrl || "").trim();
  if (!cleanUrl) return "";
  if (
    /^https?:\/\//i.test(cleanUrl) ||
    /^data:image\//i.test(cleanUrl) ||
    /^blob:/i.test(cleanUrl)
  ) {
    return cleanUrl;
  }
  const cleanRelative = cleanUrl.replace(/^\/+/, "");
  const rootUrl = getSiteRootUrl();
  if (rootUrl) {
    try {
      return new URL(cleanRelative, rootUrl).toString();
    } catch {
      return cleanUrl;
    }
  }
  return cleanUrl;
}

function renderCoverPreview(coverUrl) {
  const preview = $("game-cover-preview");
  const placeholder = $("game-cover-placeholder");
  const pendingBadge = $("cover-pending-badge");
  const clearBtn = $("clear-pending-cover-btn");
  if (!preview || !placeholder) return;

  const cleanUrl = String(coverUrl || "").trim();
  preview.dataset.coverPath = cleanUrl;
  preview.onload = null;
  preview.onerror = null;

  if (!cleanUrl) {
    preview.hidden = true;
    preview.removeAttribute("src");
    placeholder.hidden = false;
    if (pendingBadge) pendingBadge.hidden = true;
    if (clearBtn) clearBtn.hidden = true;
    return;
  }

  const pending = pendingCoversMap.get(cleanUrl);
  if (pending?.dataUrl) {
    preview.src = pending.dataUrl;
    preview.hidden = false;
    placeholder.hidden = true;
    if (pendingBadge) pendingBadge.hidden = false;
    if (clearBtn) clearBtn.hidden = false;
    return;
  }

  if (pendingBadge) pendingBadge.hidden = true;
  if (clearBtn) clearBtn.hidden = true;

  const cachedDataUrl =
    recentlyPublishedCoversMap.get(cleanUrl) || repoCoverPreviewCache.get(cleanUrl);
  if (cachedDataUrl) {
    preview.src = cachedDataUrl;
    preview.hidden = false;
    placeholder.hidden = true;
    return;
  }

  const cleanRelative = cleanUrl.replace(/^\/+/, "");
  const isLocalAsset = /^assets\//i.test(cleanRelative);
  const resolvedSrc = resolveCoverPreviewUrl(cleanUrl);

  preview.onload = () => {
    if (preview.dataset.coverPath !== cleanUrl) return;
    preview.hidden = false;
    placeholder.hidden = true;
  };
  preview.onerror = async () => {
    preview.onerror = null;
    if (preview.dataset.coverPath !== cleanUrl) return;
    preview.hidden = true;
    placeholder.hidden = false;
    if (isLocalAsset && pat) {
      try {
        const mimeType = cleanRelative.endsWith(".png")
          ? "image/png"
          : cleanRelative.endsWith(".jpg") || cleanRelative.endsWith(".jpeg")
          ? "image/jpeg"
          : "image/webp";
        const dataUrl = await readRepoBinaryBlobDataUrl(
          `public/${cleanRelative}`,
          mimeType,
          { pat }
        );
        if (dataUrl && preview.dataset.coverPath === cleanUrl) {
          repoCoverPreviewCache.set(cleanUrl, dataUrl);
          preview.src = dataUrl;
          preview.hidden = false;
          placeholder.hidden = true;
        }
      } catch {
        // Keep placeholder if GitHub blob is unavailable
      }
    }
  };

  preview.hidden = false;
  placeholder.hidden = true;
  preview.src = resolvedSrc;
}

async function processAndStageCoverFileOrBlob(inputBlob, sourceLabel = "portada") {
  const game = readDraft();
  if (!game) {
    throw new Error("Seleccioná o creá un juego antes de subir una portada.");
  }
  if (!inputBlob || inputBlob.size === 0) {
    throw new Error("El archivo de imagen está vacío.");
  }
  if (inputBlob.size > 12 * 1024 * 1024) {
    throw new Error("La imagen supera el máximo permitido de 12 MB.");
  }

  const previousUrl = String(game.coverUrl || "").trim();
  const existingPending = pendingCoversMap.get(previousUrl);
  const inheritedPreviousUrl = existingPending ? String(existingPending.previousCoverUrl || "") : previousUrl;

  const optimized = await renderCoverToOptimizedBlob(inputBlob);
  const buffer = await optimized.blob.arrayBuffer();
  const base64 = arrayBufferToBase64(buffer);
  const hash8 = (await computeSha256Hex(buffer)).slice(0, 8);
  const slugBase = makeSlug(game.slug || game.name || "cover") || "cover";
  const fileName = `${slugBase}-${hash8}.${optimized.ext}`;
  const publicPath = `assets/covers/custom/${fileName}`;
  const repoPath = `public/${publicPath}`;
  const dataUrl = `data:${optimized.mimeType};base64,${base64}`;

  const entry = {
    publicPath,
    repoPath,
    mimeType: optimized.mimeType,
    base64,
    dataUrl,
    width: optimized.width,
    height: optimized.height,
    sourceName: String(sourceLabel || fileName).slice(0, 120),
    previousCoverUrl: inheritedPreviousUrl,
    createdAt: new Date().toISOString(),
  };

  pendingCoversMap.set(publicPath, entry);
  game.coverUrl = publicPath;
  const coverInput = $("game-form")?.elements?.namedItem("coverUrl");
  if (coverInput) coverInput.value = publicPath;

  pruneUnusedPendingCovers();
  await syncPendingCoversToDb([...pendingCoversMap.values()]);

  renderEditor();
  updatePublishUi();
  return entry;
}

async function clearPendingCoverForCurrentGame() {
  const game = readDraft();
  if (!game) return;
  const currentUrl = String(game.coverUrl || "").trim();
  const pending = pendingCoversMap.get(currentUrl);
  if (!pending) return;

  const restoredUrl = String(pending.previousCoverUrl || "");
  pendingCoversMap.delete(currentUrl);
  game.coverUrl = restoredUrl;
  const coverInput = $("game-form")?.elements?.namedItem("coverUrl");
  if (coverInput) coverInput.value = restoredUrl;

  pruneUnusedPendingCovers();
  await syncPendingCoversToDb([...pendingCoversMap.values()]);
  renderEditor();
  updatePublishUi();
  notice("Se canceló la portada pendiente de subir.", "success");
}

function canonicalizeGame(game) {
  return JSON.stringify({
    name: String(game?.name || ""),
    slug: String(game?.slug || ""),
    platform: String(game?.platform || ""),
    platforms: getGameExtraPlatforms(game)
      .map((label) => label.toLowerCase())
      .sort(),
    year: String(game?.year || ""),
    genre: String(game?.genre || ""),
    coverUrl: String(game?.coverUrl || ""),
    description: String(game?.description || ""),
    steamUrl: String(game?.steamUrl || ""),
    launchboxUrl: String(game?.launchboxUrl || ""),
    itchUrl: String(game?.itchUrl || ""),
    compatibleGamesUrl: String(game?.compatibleGamesUrl || "").trim(),
    compatibleGames: normalizeCompatibleGamesList(game?.compatibleGames),
    ports: Array.isArray(game?.ports)
      ? game.ports.map((p) => ({
          portId: String(p?.portId || ""),
          project: String(p?.project || ""),
          developer: String(p?.developer || ""),
          version: String(p?.version || ""),
          controller: String(p?.controller || ""),
          files: String(p?.files || ""),
          link: String(p?.link || ""),
          url: String(p?.url || ""),
          down: Boolean(p?.down),
          manualCheck: Boolean(p?.manualCheck),
          dualScreen: Boolean(p?.dualScreen),
          mirrorUrl: String(p?.mirrorUrl || ""),
          dataUrl: String(p?.dataUrl || ""),
          githubRepo: String(p?.githubRepo || ""),
          syncProvider: String(p?.syncProvider || ""),
          syncTarget: String(p?.syncTarget || ""),
          githubStatus: String(p?.githubStatus || ""),
          lastUpdate: String(p?.lastUpdate || ""),
          dateAdded: String(p?.dateAdded || ""),
          notes: String(p?.notes || ""),
        }))
      : [],
  });
}

function canonicalizeCatalog(catalog) {
  return JSON.stringify({
    platformOrder: Array.isArray(catalog?.platformOrder) ? catalog.platformOrder : [],
    games: (catalog?.games || []).map((g) => canonicalizeGame(g)),
  });
}

function serializeLastSyncPorts(lastSync) {
  return JSON.stringify(Array.isArray(lastSync?.ports) ? lastSync.ports : []);
}

function capturePublishedBaseline(catalog, lastSync = state?.lastSync) {
  publishedGameSnapshots = new Map();
  for (const game of catalog?.games || []) {
    if (game?.slug) publishedGameSnapshots.set(game.slug, canonicalizeGame(game));
  }
  publishedPlatformOrderJson = JSON.stringify(Array.isArray(catalog?.platformOrder) ? catalog.platformOrder : []);
  publishedLastSyncPortsJson = serializeLastSyncPorts(lastSync);
}

function computePendingChanges() {
  const dirtySlugs = new Set();
  const currentSlugs = new Set();
  let addedCount = 0;
  let modifiedCount = 0;
  let deletedCount = 0;

  for (const game of state?.catalog?.games || []) {
    const slug = String(game?.slug || "");
    currentSlugs.add(slug);
    const baseline = publishedGameSnapshots.get(slug);
    if (baseline === undefined) {
      addedCount++;
      dirtySlugs.add(slug);
    } else if (baseline !== canonicalizeGame(game)) {
      modifiedCount++;
      dirtySlugs.add(slug);
    }
  }
  for (const oldSlug of publishedGameSnapshots.keys()) {
    if (!currentSlugs.has(oldSlug)) deletedCount++;
  }
  const currentOrderJson = JSON.stringify(Array.isArray(state?.catalog?.platformOrder) ? state.catalog.platformOrder : []);
  const platformOrderChanged = currentOrderJson !== publishedPlatformOrderJson;
  const lastSyncChanged = Boolean(state) && serializeLastSyncPorts(state?.lastSync) !== publishedLastSyncPortsJson;
  const totalChanges = addedCount + modifiedCount + deletedCount + (platformOrderChanged ? 1 : 0) + (lastSyncChanged ? 1 : 0);

  return {
    dirtySlugs,
    addedCount,
    modifiedCount,
    deletedCount,
    platformOrderChanged,
    lastSyncChanged,
    totalChanges,
  };
}

function formatConnectionState() {
  if (!state) return "Conectado a GitHub";
  const { totalChanges } = computePendingChanges();
  if (totalChanges > 0) {
    return `GitHub conectado · ${totalChanges} ${totalChanges === 1 ? "cambio sin publicar" : "cambios sin publicar"}`;
  }
  return "GitHub conectado · Fe2rr/NAPL-Data";
}

function updatePublishUi() {
  const publishBtn = $("publish-button");
  const discardBtn = $("discard-draft-button");
  const hint = $("save-hint");
  if (!publishBtn || !state) return;

  const { dirtySlugs, totalChanges } = computePendingChanges();
  const hasPending = totalChanges > 0;
  publishBtn.disabled = busy || !hasPending;
  publishBtn.classList.toggle("has-pending", hasPending);
  publishBtn.textContent = hasPending ? `Publicar (${totalChanges})` : "Publicar";

  if (discardBtn) {
    discardBtn.hidden = !(hasPending || hasLocalDraftSaved);
    discardBtn.disabled = busy;
  }

  if (!busy && $("connection-state")) {
    $("connection-state").textContent = formatConnectionState();
  }

  if (hint && !busy) {
    const active = currentGame();
    const currentSnapshot = canonicalizeCatalog(state.catalog);
    const formUnsaved = Boolean(lastSavedDraftSnapshot && currentSnapshot !== lastSavedDraftSnapshot);
    if (formUnsaved) {
      hint.textContent = "Tenés ediciones sin guardar localmente (el botón de abajo guarda tu borrador).";
    } else if (active && dirtySlugs.has(active.slug)) {
      hint.textContent = "Guardado localmente · Pendiente de publicar arriba.";
    } else if (hasPending) {
      hint.textContent = `Hay ${totalChanges} ${totalChanges === 1 ? "cambio guardado" : "cambios guardados"} localmente · Usá Publicar arriba para subirlos.`;
    } else {
      hint.textContent = "Guardá tus cambios localmente y usá Publicar arriba para subirlos.";
    }
  }
}

function syncPendingReportsIndex(reports) {
  const next = new Map();
  for (const item of Array.isArray(reports) ? reports : []) {
    if (item?.status === "resolved") continue;
    const portId = String(item?.port_id || "").trim();
    if (!portId) continue;
    if (!next.has(portId)) next.set(portId, []);
    next.get(portId).push(item);
  }
  pendingReportsByPortId = next;
  syncNavCounts();
}

async function refreshPendingLinkReports() {
  try {
    const reports = await readPendingLinkReports({ pat: getStoredGithubPat() || pat });
    syncPendingReportsIndex(reports);
    if (state) {
      renderGameList();
      renderEditorAlerts();
      syncPortsPendingReportsUi();
    }
  } catch {
    // Non-critical if reports file cannot be read
  }
}

function formatSafeHttpUrl(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl || "").trim());
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.href;
    }
  } catch {
    // Ignore invalid URL
  }
  return "";
}

function renderPortReportsHtml(port) {
  const portId = String(port?.portId || "").trim();
  const reports = portId ? (pendingReportsByPortId.get(portId) || []) : [];
  if (!reports.length) return "";
  const isOpen = openReportPopoverPortId === portId;
  const allKeysJson = JSON.stringify(reports.map((r) => r.reportKey).filter(Boolean));
  return `
    <div class="port-report-popover-wrap">
      <button
        type="button"
        class="gh-badge port-report-trigger"
        data-toggle-port-report-popover="${esc(portId)}"
        aria-expanded="${isOpen ? "true" : "false"}"
        aria-haspopup="dialog"
        title="Ver información del reporte y cerrar como corregido"
      >⚠ ${reports.length === 1 ? "1 reporte" : `${reports.length} reportes`}</button>
      <div class="port-report-popover" role="dialog" aria-label="Reportes pendientes del port" ${isOpen ? "" : "hidden"}>
        <div class="port-report-popover-head">
          <strong>⚠ ${reports.length === 1 ? "Reporte pendiente" : `${reports.length} reportes pendientes`}</strong>
          <div class="port-report-popover-head-actions">
            ${reports.length > 1
              ? `<button type="button" class="button small port-report-resolve-btn" data-resolve-port-reports="${esc(portId)}" data-report-keys="${esc(allKeysJson)}">Cerrar todos</button>`
              : ""}
            <button type="button" class="port-report-close-btn" data-close-port-report-popover aria-label="Cerrar tarjeta de reporte" title="Cerrar">✕</button>
          </div>
        </div>
        <ul class="port-report-popover-list">
          ${reports.map((r) => {
            const when = formatCommunityTimestamp(r.updated_at || r.created_at) || "Sin fecha";
            const reason = r.reason || "Reporte de enlace";
            const safeUrl = formatSafeHttpUrl(r.url);
            const singleKeyJson = JSON.stringify(r.reportKey ? [r.reportKey] : []);
            const accountBadge = r.has_account
              ? `<span class="port-report-account-badge" title="Enviado desde una cuenta: recibirá una notificación si escribís un motivo">Cuenta</span>`
              : "";
            return `
              <li class="port-report-item">
                <div class="port-report-item-top">
                  <span class="port-report-reason">${esc(reason)} ${accountBadge}</span>
                  <span class="port-report-date">${esc(when)}</span>
                </div>
                ${r.note ? `<p class="port-report-note">${esc(r.note)}</p>` : ""}
                ${r.url
                  ? (safeUrl
                    ? `<a class="port-report-url" href="${esc(safeUrl)}" target="_blank" rel="noopener noreferrer">${esc(r.url)}</a>`
                    : `<span class="port-report-url-text">${esc(r.url)}</span>`)
                  : ""}
                <div class="port-report-item-footer">
                  <button
                    type="button"
                    class="button small port-report-resolve-btn"
                    data-resolve-port-reports="${esc(portId)}"
                    data-report-keys="${esc(singleKeyJson)}"
                  >Cerrar como corregido</button>
                </div>
              </li>`;
          }).join("")}
        </ul>
        <div class="port-report-reply-box">
          <input type="text" class="port-report-reply-input" data-port-report-reply-input maxlength="500" placeholder="Motivo / respuesta para el usuario (opcional)" autocomplete="off">
        </div>
      </div>
    </div>`;
}

function updateOpenReportPopoverUi() {
  const listEl = $("ports-list");
  if (!listEl) return;
  listEl.querySelectorAll(".port-report-popover-wrap").forEach((wrap) => {
    const trigger = wrap.querySelector("[data-toggle-port-report-popover]");
    const popover = wrap.querySelector(".port-report-popover");
    const portId = String(trigger?.dataset?.togglePortReportPopover || "").trim();
    const isOpen = Boolean(openReportPopoverPortId && portId === openReportPopoverPortId);
    if (trigger) {
      trigger.setAttribute("aria-expanded", isOpen ? "true" : "false");
    }
    if (popover) {
      popover.hidden = !isOpen;
    }
  });
}

function syncPortsPendingReportsUi() {
  if (openReportPopoverPortId && !(pendingReportsByPortId.get(openReportPopoverPortId) || []).length) {
    openReportPopoverPortId = "";
  }
  const listEl = $("ports-list");
  const game = currentGame();
  if (!listEl || !game) return;
  listEl.querySelectorAll("[data-port-card]").forEach((card) => {
    const slot = card.querySelector("[data-port-reports]");
    if (!slot) return;
    const index = Number(card.dataset.portCard);
    const port = game.ports?.[index];
    const portIdField = card.querySelector('[data-port-field="portId"]');
    const effectivePortId = String(portIdField?.value ?? port?.portId ?? "").trim();
    slot.innerHTML = renderPortReportsHtml(
      port ? { ...port, portId: effectivePortId } : null
    );
  });
}

function portHasAlternateLink(port) {
  const hasMirror = Boolean(String(port?.mirrorUrl || "").trim());
  const primaryUrl = String(port?.url || "").trim();
  const hasExternalPrimaryLink =
    /^https?:\/\//i.test(primaryUrl) && !/\/\/(?:www\.)?github\.com\//i.test(primaryUrl);
  return hasMirror || hasExternalPrimaryLink;
}

function isPortDownAlertState(port) {
  const ghStatus = String(port?.githubStatus || "").trim().toLowerCase();
  const hasMirror = Boolean(String(port?.mirrorUrl || "").trim());
  const hasAlternateLink = portHasAlternateLink(port);
  const isMarkedDown = Boolean(port?.down);
  return (
    (isMarkedDown && !hasMirror) ||
    (!isMarkedDown && !hasAlternateLink && (ghStatus === "down" || /^(repo|app)\s*down$/i.test(String(port?.link || "").trim())))
  );
}

function getDuplicateGameKey(game) {
  const platformKey = String(game?.platform || "").trim().toLowerCase();
  const nameKey = String(game?.name || "").trim().toLowerCase();
  if (!platformKey || !nameKey) return "";
  return `${platformKey}\u0000${nameKey}`;
}

function formatSyncAlertDate(iso) {
  const ms = Date.parse(iso || "");
  if (!Number.isFinite(ms)) return "";
  try {
    return new Date(ms).toLocaleDateString("es-UY", {
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
    });
  } catch {
    return "";
  }
}

function clearPortSyncErrors({ portId = "", gameSlug = "" } = {}) {
  const ports = state?.lastSync?.ports;
  if (!Array.isArray(ports) || !ports.length) return 0;
  const targetPortId = String(portId || "").trim();
  const targetSlug = String(gameSlug || "").trim();
  if (!targetPortId && !targetSlug) return 0;
  const nextPorts = ports.filter((entry) => {
    if (!entry || (entry.status !== "error" && entry.status !== "down")) return true;
    const entryPortId = String(entry.portId || "").trim();
    const entrySlug = String(entry.gameSlug || "").trim();
    if (targetPortId && entryPortId === targetPortId) return false;
    if (!targetPortId && targetSlug && entrySlug === targetSlug) return false;
    if (targetPortId && !entryPortId && targetSlug && entrySlug === targetSlug) return false;
    return true;
  });
  const removed = ports.length - nextPorts.length;
  if (removed > 0) {
    state.lastSync.ports = nextPorts;
    state.lastSync.errors = nextPorts.filter((e) => e?.status === "error" || e?.status === "down").length;
  }
  return removed;
}

function clearAllSyncErrors() {
  const ports = state?.lastSync?.ports;
  if (!Array.isArray(ports) || !ports.length) return 0;
  const nextPorts = ports.filter((entry) => entry?.status !== "error" && entry?.status !== "down");
  const removed = ports.length - nextPorts.length;
  if (removed > 0) {
    state.lastSync.ports = nextPorts;
    state.lastSync.errors = 0;
  }
  return removed;
}

function buildAlertContext() {
  const syncErrorsByPortId = new Map();
  const syncErrorsBySlug = new Map();
  const gamesBySlug = new Map();
  const portsById = new Map();
  const duplicateGamesByKey = new Map();

  for (const game of state?.catalog?.games || []) {
    if (!game) continue;
    if (game.slug) gamesBySlug.set(game.slug, game);
    const dupKey = getDuplicateGameKey(game);
    if (dupKey) {
      if (!duplicateGamesByKey.has(dupKey)) duplicateGamesByKey.set(dupKey, []);
      duplicateGamesByKey.get(dupKey).push(game);
    }
    for (const port of game.ports || []) {
      if (port?.portId) portsById.set(port.portId, { port, game });
    }
  }

  const lastSyncAtIso = String(state?.lastSync?.at || "");
  const lastSyncAtMs = Date.parse(lastSyncAtIso);
  const lastSyncDate = formatSyncAlertDate(lastSyncAtIso);

  for (const entry of state?.lastSync?.ports || []) {
    if (!entry || (entry.status !== "error" && entry.status !== "down")) continue;
    const message = entry.message || "Error en la última sincronización";
    const entryPortId = String(entry.portId || "").trim();
    const entrySlug = String(entry.gameSlug || "").trim();

    if (entryPortId) {
      const found = portsById.get(entryPortId);
      // Ignore ghost errors for ports that were deleted or renamed.
      if (!found) continue;
      // Ignore errors resolved by a more recent per-port/per-game check.
      const portCheckedMs = Date.parse(found.port?.lastCheckedAt || "");
      const portGhStatus = String(found.port?.githubStatus || "").trim().toLowerCase();
      if (
        Number.isFinite(portCheckedMs) &&
        Number.isFinite(lastSyncAtMs) &&
        portCheckedMs > lastSyncAtMs &&
        portGhStatus !== "down"
      ) {
        continue;
      }
      // Ports with mirrors or non-GitHub primary links shouldn't trigger sync errors.
      if (portHasAlternateLink(found.port)) continue;
      // Avoid duplicating an error for ports already explicitly marked down or already showing "Caído".
      if (entry.status === "down" && (found.port.down || isPortDownAlertState(found.port))) continue;
      syncErrorsByPortId.set(entryPortId, {
        message,
        at: lastSyncDate,
        portId: entryPortId,
        gameSlug: found.game?.slug || entrySlug,
      });
      continue;
    }

    if (entrySlug && gamesBySlug.has(entrySlug)) {
      syncErrorsBySlug.set(entrySlug, {
        message,
        at: lastSyncDate,
        portId: "",
        gameSlug: entrySlug,
      });
    }
  }

  return {
    syncErrorsByPortId,
    syncErrorsBySlug,
    duplicateGamesByKey,
    totalActiveSyncErrors: syncErrorsByPortId.size + syncErrorsBySlug.size,
  };
}

function getGameAlerts(game, ctx = buildAlertContext()) {
  if (!game) return [];
  const alerts = [];
  const ports = Array.isArray(game.ports) ? game.ports : [];

  const dupKey = getDuplicateGameKey(game);
  const dupGroup = dupKey ? ctx.duplicateGamesByKey?.get(dupKey) : null;
  if (dupGroup && dupGroup.length > 1) {
    const others = dupGroup.filter((g) => g !== game);
    const otherSlugs = others.map((g) => String(g?.slug || "").trim()).filter(Boolean);
    alerts.push({
      level: "warn",
      short: "Repetido",
      kind: "duplicate",
      otherSlugs,
      detail: `Juego repetido en ${game.platform}: "${String(game.name || "").trim()}" aparece ${dupGroup.length} veces.`,
    });
  }

  if (!ports.length) {
    alerts.push({ level: "danger", short: "Sin ports", detail: "El juego no tiene ports cargados." });
  }
  if (!String(game.platform || "").trim()) {
    alerts.push({ level: "warn", short: "Sin consola", detail: "Falta asignar una plataforma." });
  }
  if (!String(game.coverUrl || "").trim()) {
    alerts.push({ level: "warn", short: "Sin portada", detail: "Falta la URL de portada." });
  }

  ports.forEach((port, idx) => {
    const label = port.project || port.portId || `Port ${idx + 1}`;
    const ghStatus = String(port.githubStatus || "").trim().toLowerCase();
    const hasMirror = Boolean(String(port.mirrorUrl || "").trim());
    const hasAlternateLink = portHasAlternateLink(port);
    const isMarkedDown = Boolean(port.down);
    const isDown = isPortDownAlertState(port);
    if (isDown) {
      alerts.push({
        level: "danger",
        short: "Caído",
        detail: isMarkedDown
          ? `${label}: marcado como caído sin enlace mirror.`
          : `${label}: repositorio o app caída.`,
      });
    } else if (ghStatus === "moved") {
      alerts.push({ level: "warn", short: "Movido", detail: `${label}: repositorio movido (revisar enlace).` });
    }

    const portSyncError = !hasAlternateLink && port.portId ? ctx.syncErrorsByPortId.get(port.portId) : null;
    if (portSyncError) {
      alerts.push({
        level: "danger",
        short: "Error sync",
        kind: "sync-error",
        syncPortId: portSyncError.portId,
        syncGameSlug: portSyncError.gameSlug || game.slug || "",
        syncDate: portSyncError.at,
        detail: `${label}: ${portSyncError.message}`,
      });
    }

    if (port.portId && pendingReportsByPortId.has(port.portId)) {
      const count = pendingReportsByPortId.get(port.portId).length;
      alerts.push({
        level: "warn",
        short: "Reporte",
        detail: `${label}: ${count} ${count === 1 ? "reporte pendiente" : "reportes pendientes"} de comunidad.`,
      });
    }

    if (!String(port.url || "").trim() && !hasMirror && !String(port.dataUrl || "").trim()) {
      alerts.push({ level: "warn", short: "Sin enlace", detail: `${label}: falta URL del port.` });
    }
  });

  const gameSyncError = game.slug ? ctx.syncErrorsBySlug.get(game.slug) : null;
  if (gameSyncError) {
    alerts.push({
      level: "danger",
      short: "Error sync",
      kind: "sync-error",
      syncPortId: "",
      syncGameSlug: gameSyncError.gameSlug || game.slug,
      syncDate: gameSyncError.at,
      detail: gameSyncError.message,
    });
  }

  return alerts;
}

function renderEditorAlerts() {
  const box = $("editor-alerts");
  if (!box) return;
  const game = currentGame();
  const ctx = buildAlertContext();
  const alerts = game ? getGameAlerts(game, ctx) : [];
  if (!alerts.length) {
    box.hidden = true;
    box.innerHTML = "";
    return;
  }
  const hasSyncAlert = alerts.some((a) => a.kind === "sync-error");
  const headerAction = hasSyncAlert && ctx.totalActiveSyncErrors > 1
    ? `<button type="button" class="editor-alert-dismiss-all" data-dismiss-all-sync>Limpiar todos los errores sync (${ctx.totalActiveSyncErrors})</button>`
    : "";
  box.hidden = false;
  box.innerHTML =
    `<div class="editor-alerts-head"><strong>Alertas detectadas (${alerts.length})</strong>${headerAction}</div><ul>` +
    alerts.map((a) => {
      if (a.kind === "sync-error") {
        const dateTag = a.syncDate ? ` <span class="editor-alert-meta">(${esc(a.syncDate)})</span>` : "";
        return `<li class="editor-alert-row"><span>${esc(a.detail)}${dateTag}</span><button type="button" class="editor-alert-dismiss" data-dismiss-sync-port="${esc(a.syncPortId || "")}" data-dismiss-sync-slug="${esc(a.syncGameSlug || "")}">Descartar</button></li>`;
      }
      if (a.kind === "duplicate" && Array.isArray(a.otherSlugs) && a.otherSlugs.length) {
        const links = a.otherSlugs
          .map((slug) => `<button type="button" class="editor-alert-link" data-jump-game="${esc(slug)}">${esc(slug)}</button>`)
          .join(", ");
        return `<li>${esc(a.detail)} Ver: ${links}</li>`;
      }
      return `<li>${esc(a.detail)}</li>`;
    }).join("") +
    `</ul>`;
}

const MULTI_APP_NON_UNIQUE_NAMES = new Set([
  "unofficial port",
  "unofficial ports",
  "android port",
  "android ports",
  "arm64 mod (opera-fan)",
]);

const MULTI_APP_SHARED_FIELDS = [
  "developer",
  "version",
  "lastUpdate",
  "link",
  "url",
  "down",
  "manualCheck",
  "dualScreen",
  "mirrorUrl",
  "controller",
  "githubRepo",
  "syncProvider",
  "syncTarget",
  "githubStatus",
];

let activeMultiAppBaseline = null;

function normalizeMultiAppKey(value) {
  return String(value ?? "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ");
}

function isMultiGameAppsPlatform(platform) {
  const key = normalizeMultiAppKey(platform);
  return key === "multi-game apps" || key === "multi game apps";
}

function isMultiGameAppEntry(game) {
  if (!game) return false;
  if (game.adminType === "multi-game-app") return true;
  if (isMultiGameAppsPlatform(game.platform)) return true;
  if (Array.isArray(game.platforms) && game.platforms.some(isMultiGameAppsPlatform)) {
    return true;
  }
  return normalizeCompatibleGamesList(game.compatibleGames).length > 0;
}

function buildAutoGeneratedMultiGameApps(games = state?.catalog?.games || []) {
  const list = Array.isArray(games) ? games : [];
  const coveredKeys = new Set();
  const existingSlugs = new Set();

  for (const game of list) {
    if (!game) continue;
    if (game.slug) existingSlugs.add(String(game.slug).trim());
    if (isMultiGameAppEntry(game)) {
      for (const k of getMultiAppMatchKeys(game)) {
        coveredKeys.add(k);
      }
    }
  }

  const groups = new Map();
  for (const game of list) {
    if (!game || isMultiGameAppEntry(game)) continue;
    for (const port of game.ports || []) {
      const projectName = String(port?.project || "").trim();
      const key = normalizeMultiAppKey(projectName);
      if (!key || MULTI_APP_NON_UNIQUE_NAMES.has(key) || coveredKeys.has(key)) {
        continue;
      }
      if (!groups.has(key)) {
        groups.set(key, {
          key,
          name: projectName,
          games: new Set(),
          ports: [],
          platforms: new Set(),
        });
      }
      const group = groups.get(key);
      group.games.add(game);
      group.ports.push(port);
      const plat = String(game.platform || "").trim();
      if (plat && !isMultiGameAppsPlatform(plat)) group.platforms.add(plat);
    }
  }

  const autoApps = [];
  for (const group of groups.values()) {
    if (group.games.size <= 1) continue;
    const baseSlug = makeSlug(group.name) || "multi-app";
    let slug = baseSlug;
    if (existingSlugs.has(slug)) {
      slug = `${baseSlug}-app`;
    }
    let n = 2;
    while (existingSlugs.has(slug)) {
      slug = `${baseSlug}-app-${n++}`;
    }
    existingSlugs.add(slug);

    let repPort = group.ports[0] || {};
    let bestDate = String(repPort.lastUpdate || "");
    for (const p of group.ports) {
      const d = String(p?.lastUpdate || "");
      if (d && d > bestDate) {
        repPort = p;
        bestDate = d;
      }
    }

    const clonedPort = {
      portId: `auto-app-${slug}`,
      project: group.name,
      files: "",
      dataUrl: "",
      dateAdded: String(repPort.dateAdded || ""),
      notes: "",
    };
    for (const field of MULTI_APP_SHARED_FIELDS) {
      clonedPort[field] =
        field === "down" || field === "manualCheck" || field === "dualScreen"
          ? Boolean(repPort[field])
          : String(repPort[field] ?? "");
    }

    autoApps.push({
      _isAutoMultiApp: true,
      _linkedGamesCount: group.games.size,
      _linkedPortsCount: group.ports.length,
      name: group.name,
      slug,
      platform: "Multi-Game Apps",
      platforms: ["Multi-Game Apps", ...Array.from(group.platforms)],
      year: "",
      genre: "Multi-Game App",
      coverUrl: "",
      description: "",
      compatibleGamesUrl: "",
      compatibleGames: [],
      ports: [clonedPort],
    });
  }

  autoApps.sort((a, b) => a.name.localeCompare(b.name, "es", { sensitivity: "base" }));
  return autoApps;
}

function promoteVirtualMultiApp(game) {
  if (!game || !game._isAutoMultiApp || !state?.catalog) return game;
  if (!Array.isArray(state.catalog.games)) state.catalog.games = [];
  if (state.catalog.games.includes(game)) {
    delete game._isAutoMultiApp;
    delete game._linkedGamesCount;
    delete game._linkedPortsCount;
    return game;
  }
  const baseSlug = makeSlug(game.slug || game.name || "multi-app") || "multi-app";
  let slug = baseSlug;
  let n = 2;
  while (state.catalog.games.some((g) => g.slug === slug)) {
    slug = `${baseSlug}-${n++}`;
  }
  game.slug = slug;
  delete game._isAutoMultiApp;
  delete game._linkedGamesCount;
  delete game._linkedPortsCount;
  if (!Array.isArray(game.ports)) game.ports = [];
  for (const port of game.ports) {
    if (!port.portId || String(port.portId).startsWith("auto-app-")) {
      port.portId = generateUniquePortId(game);
    }
  }
  if (!state.catalog.platformOrder.includes("Multi-Game Apps")) {
    state.catalog.platformOrder.push("Multi-Game Apps");
  }
  state.catalog.games.unshift(game);
  selectedGameRef = game;
  selectedSlug = game.slug;
  return game;
}

function normalizeCompatibleGamesList(rawList) {
  const out = [];
  const seen = new Set();
  if (!Array.isArray(rawList)) return out;
  for (const entry of rawList) {
    const rawName = typeof entry === "string" ? entry : (entry && typeof entry === "object" ? entry.name : "");
    const name = String(rawName || "").trim();
    const key = normalizeWatcherNameKey(name, false);
    if (!name || !key || seen.has(key)) continue;
    seen.add(key);
    out.push({
      name,
      subtitle: typeof entry === "object" && entry ? String(entry.subtitle || "").trim() : "",
      version: typeof entry === "object" && entry ? String(entry.version || "").trim() : "",
      platform: typeof entry === "object" && entry ? String(entry.platform || "").trim() : "",
      gameSlug: typeof entry === "object" && entry ? String(entry.gameSlug || "").trim() : "",
    });
  }
  out.sort((a, b) => a.name.localeCompare(b.name, "en", { sensitivity: "base" }));
  return out;
}

let multiAppCompatFilterQuery = "";
let multiAppCompatFetching = false;
let multiAppCompatFeedback = { gameRef: null, type: "", message: "" };
let multiAppCompatActivePicker = null;

function findSuggestedCompatUrlForMultiApp(appGame) {
  if (!appGame || !isMultiGameAppEntry(appGame)) return null;
  for (const port of appGame.ports || []) {
    const rawUrl = String(port?.url || "").trim();
    if (!rawUrl || !/^https?:\/\//i.test(rawUrl)) continue;
    const ghSlug = normalizeGithubSlug(rawUrl);
    if (ghSlug && ghSlug.toLowerCase() === "igawa6/peanuts-native") {
      return {
        url: "https://github.com/davdxpx/peanuts-kits#supported-games",
        label: "peanuts-kits (288+ juegos)",
      };
    }
    if (
      ghSlug ||
      parseGiteaRepo(rawUrl, { allowAnyHost: false }) ||
      parseGitlabProject(rawUrl) ||
      /\.(json|md|markdown|csv|tsv)(?:$|\?)/i.test(rawUrl)
    ) {
      return {
        url: rawUrl,
        label: "URL del port",
      };
    }
  }
  return null;
}

function getMultiAppCompatFeedback(game) {
  if (!game || !multiAppCompatFeedback.message || multiAppCompatFeedback.gameRef !== game) {
    return null;
  }
  return multiAppCompatFeedback;
}

function setMultiAppCompatFeedback(game, type, message) {
  multiAppCompatFeedback = { gameRef: game || null, type: type || "", message: message || "" };
}

function getAllMultiGameApps() {
  const games = state?.catalog?.games || [];
  const explicitApps = games.filter((g) => isMultiGameAppEntry(g));
  const autoApps = buildAutoGeneratedMultiGameApps(games);
  return [...explicitApps, ...autoApps];
}

function doesWatcherMatchMultiApp(watcher, appGame) {
  if (!watcher || !appGame) return false;
  const watcherNameKey = normalizeMultiAppKey(watcher.name);
  const watcherRepo = String(watcher.repoSlug || "").trim().toLowerCase();
  const watcherSource = String(watcher.sourceUrl || "").trim().replace(/\/+$/, "").toLowerCase();
  const watcherGitea = parseGiteaRepo(watcher.sourceUrl);
  const appMatchKeys = getMultiAppMatchKeys(appGame);

  if (watcherNameKey && appMatchKeys.has(watcherNameKey)) return true;

  const appCompatUrl = String(appGame.compatibleGamesUrl || "").trim().replace(/\/+$/, "").toLowerCase();
  if (appCompatUrl) {
    if (watcherSource && appCompatUrl === watcherSource) return true;
    const compatRepo = String(normalizeGithubSlug(appCompatUrl) || "").toLowerCase();
    if (watcherRepo && compatRepo && compatRepo === watcherRepo) return true;
    if (watcherGitea && appCompatUrl.includes(watcherGitea.repoUrl.toLowerCase())) return true;
  }

  if ((appGame.ports || []).some((p) => doesPortBelongToWatcher(p, watcher))) {
    return true;
  }

  const appNameKey = normalizeMultiAppKey(appGame.name);
  if (watcherNameKey && appNameKey) {
    if (
      (watcherNameKey.length >= 5 && appNameKey.includes(watcherNameKey)) ||
      (appNameKey.length >= 5 && watcherNameKey.includes(appNameKey))
    ) {
      return true;
    }
  }
  return false;
}

function findMultiAppForWatcher(watcher, allMultiApps = null) {
  const list = allMultiApps || getAllMultiGameApps();
  // Prefer explicit entries first
  const sorted = [...list].sort((a, b) => Number(Boolean(a._isAutoMultiApp)) - Number(Boolean(b._isAutoMultiApp)));
  return sorted.find((app) => doesWatcherMatchMultiApp(watcher, app)) || null;
}

function findWatchersForMultiApp(appGame) {
  if (!appGame || !isMultiGameAppEntry(appGame)) return [];
  return (watchersState.watchers || []).filter((w) => doesWatcherMatchMultiApp(w, appGame));
}

function buildCatalogGamesNameLookup() {
  const games = state?.catalog?.games || [];
  const exactGamesByName = new Map();
  const strippedGamesByName = new Map();
  for (const game of games) {
    if (!game || isMultiGameAppEntry(game)) continue;
    const exactKey = normalizeWatcherNameKey(game.name, false);
    const strippedKey = normalizeWatcherNameKey(game.name, true);
    if (exactKey && !exactGamesByName.has(exactKey)) exactGamesByName.set(exactKey, game);
    if (strippedKey && !strippedGamesByName.has(strippedKey)) strippedGamesByName.set(strippedKey, game);
  }
  return { exactGamesByName, strippedGamesByName };
}

function getCatalogGamePlatformKeys(candidate) {
  const norm = (val) => normalizeMultiAppKey(val).replace(/\s+/g, " ").trim();
  const keys = new Set();
  if (candidate?.platform) {
    const k = norm(candidate.platform);
    if (k) keys.add(k);
  }
  for (const extra of Array.isArray(candidate?.platforms) ? candidate.platforms : []) {
    const k = norm(extra);
    if (k) keys.add(k);
  }
  return keys;
}

function findCatalogGameByNameAndPlatform(name, { platformHint = "", subtitle = "", appGame = null, watcher = null } = {}) {
  const games = state?.catalog?.games || [];
  const exactKey = normalizeWatcherNameKey(name, false);
  const strippedKey = normalizeWatcherNameKey(name, true);
  if (!exactKey && !strippedKey) return null;

  const targetPlatform = resolveDefaultPlatformForMultiApp(appGame, watcher, platformHint, subtitle);
  const normTargetPlatform = normalizeMultiAppKey(targetPlatform).replace(/\s+/g, " ").trim();
  if (!normTargetPlatform) return null;

  const exactMatches = [];
  const strippedMatches = [];
  for (const candidate of games) {
    if (!candidate || isMultiGameAppEntry(candidate)) continue;
    const cExact = normalizeWatcherNameKey(candidate.name, false);
    const cStripped = normalizeWatcherNameKey(candidate.name, true);
    if (exactKey && cExact === exactKey) {
      exactMatches.push(candidate);
    } else if (strippedKey && cStripped === strippedKey) {
      strippedMatches.push(candidate);
    }
  }

  const byPlatform = (list) =>
    list.find((candidate) => getCatalogGamePlatformKeys(candidate).has(normTargetPlatform)) || null;

  return byPlatform(exactMatches) || byPlatform(strippedMatches) || null;
}

function getPendingDetectedForMultiApp(appGame, { visibleRows = null } = {}) {
  const matchedWatchers = findWatchersForMultiApp(appGame);
  if (!matchedWatchers.length) return [];
  const matchedIds = new Set(matchedWatchers.map((w) => w.id));
  const allRows = visibleRows || getVisibleDetectedForWatchers();
  return allRows.filter((row) => matchedIds.has(row.watcher.id));
}

function buildPortTemplateFromMultiApp(appGame, watcher = null) {
  const sourcePort = appGame?.ports?.[0] || null;
  if (sourcePort) {
    const out = {
      project: String(sourcePort.project || appGame?.name || watcher?.name || "").trim(),
    };
    for (const field of MULTI_APP_SHARED_FIELDS) {
      out[field] =
        field === "down" || field === "manualCheck" || field === "dualScreen"
          ? Boolean(sourcePort[field])
          : String(sourcePort[field] ?? "");
    }
    return out;
  }
  if (watcher) return findWatcherPortTemplate(watcher);
  return {
    project: String(appGame?.name || "").trim(),
    developer: "",
    version: "",
    lastUpdate: "",
    link: "",
    url: "",
    controller: "",
    githubRepo: "",
    syncProvider: "",
    syncTarget: "",
    githubStatus: "",
  };
}

function resolveDefaultPlatformForMultiApp(appGame, watcher = null, platformHint = "", subtitle = "") {
  const platforms = [
    ...(state?.catalog?.platformOrder || []),
    ...(state?.catalog?.games || []).map((g) => g.platform).filter(Boolean),
  ].filter((p) => !isMultiGameAppsPlatform(p));
  const norm = (val) => normalizeMultiAppKey(val).replace(/\s+/g, " ").trim();
  const hintNorm = norm(platformHint);
  const subNorm = norm(subtitle);

  if (hintNorm) {
    const exact = platforms.find((p) => norm(p) === hintNorm) ||
      platforms.find((p) => norm(p).includes(hintNorm));
    if (exact) return exact;
  }
  if (subNorm.includes("switch 2")) {
    const sw2 = platforms.find((p) => norm(p) === "nintendo switch 2") ||
      platforms.find((p) => norm(p).includes("switch 2"));
    if (sw2) return sw2;
  }
  if (watcher) {
    const fromWatcher = resolveDefaultPlatformForWatcher(watcher, { platformHint, subtitle });
    if (fromWatcher) return fromWatcher;
  }
  const appExtra = (appGame?.platforms || []).find((p) => p && !isMultiGameAppsPlatform(p));
  if (appExtra) return appExtra;
  const associated = findAssociatedPortsForMultiApp(appGame, getBaselineKeysForApp(appGame));
  const assocPlat = associated.entries.find(({ game }) => game?.platform && !isMultiGameAppsPlatform(game.platform))?.game?.platform;
  return assocPlat || "";
}

function getExistingCatalogGameChoices(filterText = "") {
  const query = String(filterText || "").trim().toLowerCase();
  return (state?.catalog?.games || [])
    .filter((candidate) => {
      if (!candidate || isMultiGameAppEntry(candidate)) return false;
      if (!query) return true;
      const platform = [
        candidate.platform || "",
        ...(Array.isArray(candidate.platforms) ? candidate.platforms : []),
      ].join(" ");
      return [candidate.name || "", candidate.slug || "", platform]
        .join(" ")
        .toLowerCase()
        .includes(query);
    })
    .slice()
    .sort((a, b) => String(a.name || "").localeCompare(String(b.name || ""), "es", { sensitivity: "base" }));
}

function buildExistingCatalogGameOptionsHtml(selectedSlug = "", filterText = "") {
  const choices = getExistingCatalogGameChoices(filterText);
  const query = String(filterText || "").trim();
  const placeholderLabel = choices.length
    ? (query ? `Seleccionar juego (${choices.length})…` : "Seleccionar juego…")
    : "Sin coincidencias…";
  const hasSelected = selectedSlug && choices.some((c) => c.slug === selectedSlug);
  const autoSelectFirst = Boolean(query && !hasSelected && choices.length === 1);
  const effectiveSlug = hasSelected ? selectedSlug : (autoSelectFirst ? choices[0].slug : "");
  const options = choices.map((candidate) => {
    const platform = String(candidate.platform || candidate.platforms?.[0] || "").trim();
    const label = platform ? `${candidate.name} · ${platform}` : candidate.name;
    return `<option value="${esc(candidate.slug)}"${candidate.slug === effectiveSlug ? " selected" : ""}>${esc(label)}</option>`;
  }).join("");
  return `<option value="">${esc(placeholderLabel)}</option>${options}`;
}

function renderMultiAppCompatInlinePickerHtml(picker) {
  if (!picker) return "";
  const isPortMode = picker.mode === "add-port";
  const heading = isPortMode
    ? "Agregar port a un juego existente"
    : "Vincular a un juego existente (sin crear port)";
  const confirmLabel = isPortMode ? "Agregar port" : "Vincular";
  const confirmClass = isPortMode ? "watcher-add-btn" : "secondary";
  return `<div class="multi-app-compat-inline-picker" data-compat-picker-mode="${esc(picker.mode)}">
    <span class="multi-app-compat-picker-label">${esc(heading)}</span>
    <div class="multi-app-compat-picker-controls">
      <input type="search" class="multi-app-compat-picker-search" data-compat-picker-search value="${esc(picker.query || "")}" placeholder="Filtrar juego…" autocomplete="off" spellcheck="false">
      <select data-compat-existing-game aria-label="${esc(heading)}">${buildExistingCatalogGameOptionsHtml(picker.selectedSlug || "", picker.query || "")}</select>
      <button type="button" class="button small ${confirmClass}" data-compat-picker-confirm="${esc(picker.mode)}">${esc(confirmLabel)}</button>
      <button type="button" class="button small quiet" data-compat-picker-cancel>Cancelar</button>
    </div>
  </div>`;
}

function renderMultiAppCompatRowActionsHtml({
  rowId,
  name,
  subtitle = "",
  platform = "",
  linkedSlug = "",
  watcherId = "",
  itemKey = "",
  existingGame = null,
  activePicker = null,
  isBusy = false,
}) {
  const isLinkPickerOpen = Boolean(activePicker && activePicker.rowId === rowId && activePicker.mode === "link-existing");
  const commonData = `data-row-id="${esc(rowId)}" data-entry-name="${esc(name)}" data-entry-subtitle="${esc(subtitle)}" data-entry-platform="${esc(platform)}" data-linked-slug="${esc(linkedSlug)}" data-watcher-id="${esc(watcherId)}" data-item-key="${esc(itemKey)}"`;
  if (existingGame) {
    const addPortBtn = `<button type="button" class="button small watcher-add-btn" data-compat-add-port ${commonData} title="Agregar port a «${esc(existingGame.name)}» (${esc(existingGame.platform || "")}) y abrir su ficha" ${isBusy ? "disabled" : ""}>Agregar port</button>`;
    const createGameBtn = `<button type="button" class="button small secondary" data-compat-add-game ${commonData} title="Crear un juego nuevo en el catálogo con este port y abrir su ficha" ${isBusy ? "disabled" : ""}>Crear juego</button>`;
    return `${addPortBtn}${createGameBtn}`;
  }
  const createGameBtn = `<button type="button" class="button small watcher-add-btn" data-compat-add-game ${commonData} title="Crear un juego nuevo en el catálogo con este port y abrir su ficha" ${isBusy ? "disabled" : ""}>Crear juego</button>`;
  const linkExistingBtn = `<button type="button" class="button small secondary multi-app-compat-link-btn${isLinkPickerOpen ? " is-active" : ""}" data-compat-open-picker="link-existing" ${commonData} title="Vincular a un juego existente en el catálogo y abrir su ficha" aria-expanded="${isLinkPickerOpen ? "true" : "false"}" ${isBusy ? "disabled" : ""}>Vincular existente</button>`;
  return `${createGameBtn}${linkExistingBtn}`;
}

function addGameOrPortFromMultiApp(
  appGame,
  { name, subtitle = "", platformHint = "", watcherId = "", itemKey = "", mode = "auto", targetSlug = "" } = {}
) {
  const cleanName = String(name || "").trim();
  if (!appGame || !cleanName || !state?.catalog?.games) return;

  const exactKey = normalizeWatcherNameKey(cleanName, false);
  const strippedKey = normalizeWatcherNameKey(cleanName, true);
  const cleanTargetSlug = String(targetSlug || "").trim();
  const watcher = watcherId ? watchersState.watchers.find((w) => w.id === watcherId) || null : null;

  let existingGame = null;
  if (cleanTargetSlug) {
    existingGame = state.catalog.games.find(
      (candidate) => candidate && !isMultiGameAppEntry(candidate) && String(candidate.slug || "") === cleanTargetSlug
    ) || null;
    if (!existingGame) {
      notice("No se encontró el juego seleccionado en el catálogo.", "error");
      return;
    }
  } else if (mode !== "add-game") {
    existingGame = findCatalogGameByNameAndPlatform(cleanName, {
      platformHint,
      subtitle,
      appGame,
      watcher,
    });
  }

  if (mode === "add-port" && !existingGame) {
    notice("Seleccioná un juego existente para agregar el port.", "error");
    return;
  }

  // Consume matching pending watcher item(s)
  const matchedWatchers = watcher ? [watcher] : findWatchersForMultiApp(appGame);
  let watcherChanged = false;
  for (const w of matchedWatchers) {
    const before = (w.detectedItems || []).length;
    w.detectedItems = (w.detectedItems || []).filter((d) => {
      if (itemKey && w.id === watcherId && d.key === itemKey) return false;
      if (!itemKey && exactKey && (d.nameKey === exactKey || normalizeWatcherNameKey(d.name, false) === exactKey)) {
        return false;
      }
      return true;
    });
    if (w.detectedItems.length !== before) watcherChanged = true;
  }
  if (watcherChanged) void enqueueWatchersSave();

  const template = buildPortTemplateFromMultiApp(appGame, watcher);
  const appLabel = appGame.name || watcher?.name || "Multi-Game App";

  // Keep dateAdded empty so bulk additions from Multi-Game Apps never flood New Games on the index.
  if (existingGame && mode !== "add-game") {
    const newPort = {
      portId: generateUniquePortId(existingGame),
      ...template,
      files: "",
      dataUrl: "",
      dateAdded: "",
      notes: "",
    };
    if (!Array.isArray(existingGame.ports)) existingGame.ports = [];
    existingGame.ports.unshift(newPort);

    // If this entry exists in compatibleGames and points to a differently named game, save gameSlug so it shows linked.
    const existingNameKey = normalizeWatcherNameKey(existingGame.name, false);
    const existingStrippedKey = normalizeWatcherNameKey(existingGame.name, true);
    const nameDiffers = !(
      (exactKey && existingNameKey === exactKey) ||
      (strippedKey && existingStrippedKey === strippedKey)
    );
    if ((cleanTargetSlug || nameDiffers) && Array.isArray(appGame.compatibleGames)) {
      const normalized = normalizeCompatibleGamesList(appGame.compatibleGames);
      if (normalized.some((entry) => normalizeWatcherNameKey(entry.name, false) === exactKey)) {
        if (appGame._isAutoMultiApp) promoteVirtualMultiApp(appGame);
        appGame.compatibleGames = normalized.map((entry) =>
          normalizeWatcherNameKey(entry.name, false) === exactKey
            ? { ...entry, gameSlug: existingGame.slug }
            : entry
        );
      }
    }

    multiAppCompatActivePicker = null;
    catalogListCache = null;
    openGameSheetFromMultiApp(existingGame);
    updatePublishUi();
    notice(
      `Port de ${appLabel} agregado a «${existingGame.name}» (sin marcar como juego nuevo).`,
      "success"
    );
    return;
  }

  const platform = resolveDefaultPlatformForMultiApp(appGame, watcher, platformHint, subtitle);
  const baseSlug = makeSlug(cleanName) || "nuevo-juego";
  let slug = baseSlug;
  let n = 2;
  while (state.catalog.games.some((g) => g.slug === slug)) {
    slug = `${baseSlug}-${n++}`;
  }
  const newGame = {
    name: cleanName,
    slug,
    platform,
    platforms: platform ? [platform] : [],
    year: "",
    coverUrl: "",
    genre: "",
    description: "",
    ports: [],
  };
  newGame.ports.push({
    portId: generateUniquePortId(newGame),
    ...template,
    files: "",
    dataUrl: "",
    dateAdded: "",
    notes: "",
  });
  state.catalog.games.unshift(newGame);

  // If slug had a collision suffix (-2, etc.) and entry is in compatibleGames, link explicitly to the new game.
  if (slug !== baseSlug && Array.isArray(appGame.compatibleGames)) {
    const normalized = normalizeCompatibleGamesList(appGame.compatibleGames);
    if (normalized.some((entry) => normalizeWatcherNameKey(entry.name, false) === exactKey)) {
      if (appGame._isAutoMultiApp) promoteVirtualMultiApp(appGame);
      appGame.compatibleGames = normalized.map((entry) =>
        normalizeWatcherNameKey(entry.name, false) === exactKey
          ? { ...entry, gameSlug: slug }
          : entry
      );
    }
  }

  multiAppCompatActivePicker = null;
  catalogListCache = null;
  openGameSheetFromMultiApp(newGame);
  updatePublishUi();
  notice(
    `Juego «${newGame.name}» creado con port de ${appLabel} (sin marcar como juego nuevo).`,
    "success"
  );
}

function openGameSheetFromMultiApp(targetGame) {
  if (!targetGame) return;
  syncEditedMultiAppBeforeSwitch();
  selectedGameRef = targetGame;
  selectedSlug = targetGame.slug;
  activeAdminView = "catalog";
  activeMobilePane = "editor";
  if (targetGame.platform) openPlatforms.add(targetGame.platform);
  captureActiveMultiAppBaseline(targetGame);
  renderAll();
  window.scrollTo({ top: 0, behavior: "instant" });
}

function linkMultiAppCompatEntryToExistingGame(appGame, { name, gameSlug, watcherId = "", itemKey = "", subtitle = "", platform = "" } = {}) {
  const cleanName = String(name || "").trim();
  const targetSlug = String(gameSlug || "").trim();
  if (!appGame || !cleanName || !targetSlug || !state?.catalog?.games) return;
  const targetGame = state.catalog.games.find((candidate) =>
    candidate && !isMultiGameAppEntry(candidate) && String(candidate.slug || "") === targetSlug
  );
  if (!targetGame) {
    notice("No se encontró el juego seleccionado en el catálogo.", "error");
    return;
  }
  if (appGame._isAutoMultiApp) promoteVirtualMultiApp(appGame);
  const targetKey = normalizeWatcherNameKey(cleanName, false);
  const next = normalizeCompatibleGamesList([
    ...(Array.isArray(appGame.compatibleGames) ? appGame.compatibleGames : []),
    { name: cleanName, subtitle, version: "", platform, gameSlug: targetSlug },
  ]).map((entry) => normalizeWatcherNameKey(entry.name, false) === targetKey
    ? { ...entry, gameSlug: targetSlug }
    : entry);
  appGame.compatibleGames = next;
  let watcherChanged = false;
  const watcher = watcherId ? watchersState.watchers.find((item) => item.id === watcherId) : null;
  const watchers = watcher ? [watcher] : findWatchersForMultiApp(appGame);
  for (const item of watchers) {
    const before = (item.detectedItems || []).length;
    item.detectedItems = (item.detectedItems || []).filter((detected) => {
      if (itemKey && item.id === watcherId && detected.key === itemKey) return false;
      return !(targetKey && normalizeWatcherNameKey(detected.name, false) === targetKey);
    });
    if (item.detectedItems.length !== before) watcherChanged = true;
  }
  if (watcherChanged) void enqueueWatchersSave();
  multiAppCompatActivePicker = null;
  catalogListCache = null;
  openGameSheetFromMultiApp(targetGame);
  updatePublishUi();
  notice("«" + cleanName + "» vinculado a «" + targetGame.name + "». No se creó un port nuevo.", "success");
}

function appendEntriesToMultiAppCompatList(appGame, entries, { allowPromote = false, preserveAutoLinked = false } = {}) {
  if (!appGame || !Array.isArray(entries) || entries.length === 0) return 0;
  if (appGame._isAutoMultiApp && !allowPromote) return 0;

  const existingList = normalizeCompatibleGamesList(appGame.compatibleGames);
  const existingKeys = new Set(existingList.map((entry) => normalizeWatcherNameKey(entry.name, false)).filter(Boolean));
  const seedList = [];

  if (preserveAutoLinked && existingList.length === 0 && !String(appGame.compatibleGamesUrl || "").trim()) {
    const associated = findAssociatedPortsForMultiApp(appGame, getBaselineKeysForApp(appGame));
    for (const { game: g } of associated.entries) {
      const gName = String(g?.name || "").trim();
      const gKey = normalizeWatcherNameKey(gName, false);
      if (!gName || !gKey || existingKeys.has(gKey)) continue;
      existingKeys.add(gKey);
      seedList.push({
        name: gName,
        subtitle: "",
        version: "",
        platform: String(g.platform || "").trim(),
        gameSlug: String(g.slug || "").trim(),
      });
    }
  }

  const additions = [];
  for (const item of entries) {
    const name = String(item?.name || "").trim();
    const key = normalizeWatcherNameKey(name, false);
    if (!name || !key || existingKeys.has(key)) continue;
    existingKeys.add(key);
    additions.push({
      name,
      subtitle: String(item?.subtitle || "").trim(),
      version: String(item?.since || item?.version || "").trim(),
      platform: String(item?.platformHint || item?.platform || "").trim(),
      gameSlug: "",
    });
  }

  if (!additions.length) return 0;

  if (appGame._isAutoMultiApp) promoteVirtualMultiApp(appGame);
  appGame.compatibleGames = normalizeCompatibleGamesList([
    ...existingList,
    ...seedList,
    ...additions,
  ]);
  return additions.length;
}

function renderMultiAppCompatEditor() {
  const host = $("multi-app-compat-editor");
  if (!host) return;
  const game = currentGame();
  if (!game || !isMultiGameAppEntry(game)) {
    host.hidden = true;
    host.innerHTML = "";
    return;
  }

  const normalizedCompat = normalizeCompatibleGamesList(game.compatibleGames);
  const compatUrl = String(game.compatibleGamesUrl || "").trim();
  const associated = findAssociatedPortsForMultiApp(game, getBaselineKeysForApp(game));
  const linkedNameSet = new Set();
  const linkedStrippedSet = new Set();
  const linkedGameByName = new Map();
  const linkedGameByStripped = new Map();
  for (const { game: g } of associated.entries) {
    const nk = normalizeWatcherNameKey(g?.name, false);
    const sk = normalizeWatcherNameKey(g?.name, true);
    if (nk) {
      linkedNameSet.add(nk);
      if (!linkedGameByName.has(nk)) linkedGameByName.set(nk, g);
    }
    if (sk) {
      linkedStrippedSet.add(sk);
      if (!linkedGameByStripped.has(sk)) linkedGameByStripped.set(sk, g);
    }
  }
  const pendingDetected = getPendingDetectedForMultiApp(game);
  const detectedByNameKey = new Map();
  for (const row of pendingDetected) {
    const k = row.item.nameKey || normalizeWatcherNameKey(row.item.name, false);
    if (k && !detectedByNameKey.has(k)) detectedByNameKey.set(k, row);
  }

  const compatKeysSet = new Set(
    normalizedCompat.map((item) => normalizeWatcherNameKey(item.name, false)).filter(Boolean)
  );
  const detectedOnlyRows = pendingDetected.filter((row) => {
    const k = row.item.nameKey || normalizeWatcherNameKey(row.item.name, false);
    return !k || !compatKeysSet.has(k);
  });

  const rawSuggested = findSuggestedCompatUrlForMultiApp(game);
  const suggested =
    rawSuggested && compatUrl.toLowerCase() !== rawSuggested.url.toLowerCase()
      ? rawSuggested
      : null;
  const feedback = getMultiAppCompatFeedback(game);
  const hasCustomList = Boolean(compatUrl) || normalizedCompat.length > 0;
  const isBusy = multiAppCompatFetching || busy;
  const query = String(multiAppCompatFilterQuery || "").trim().toLowerCase();
  const visibleItems = normalizedCompat.filter((item) => {
    if (!query) return true;
    return [item.name, item.version, item.subtitle, item.platform].join(" ").toLowerCase().includes(query);
  });
  const visibleDetectedOnly = detectedOnlyRows.filter(({ item, existingGame }) => {
    if (!query) return true;
    return [item.name, item.subtitle, item.since, existingGame?.platform].join(" ").toLowerCase().includes(query);
  });

  const subtitleParts = [];
  if (hasCustomList) {
    subtitleParts.push(`${normalizedCompat.length} en lista compatible`);
  } else {
    subtitleParts.push("Modo automático (juegos vinculados por proyecto)");
  }
  subtitleParts.push(`${associated.gameCount} vinculado(s) en catálogo`);
  if (pendingDetected.length > 0) {
    subtitleParts.push(`${pendingDetected.length} nuevo(s) detectado(s)`);
  }
  const subtitleText = subtitleParts.join(" · ");

  const activePicker =
    multiAppCompatActivePicker && multiAppCompatActivePicker.gameRef === game
      ? multiAppCompatActivePicker
      : null;

  const detectedSectionHtml = visibleDetectedOnly.length > 0 || (pendingDetected.length > 0 && detectedOnlyRows.length > 0)
    ? `<div class="multi-app-compat-detected">
        <div class="multi-app-compat-detected-head">
          <strong>Nuevos detectados · ${detectedOnlyRows.length}</strong>
          <div class="multi-app-compat-detected-actions">
            ${detectedOnlyRows.length > 1 ? `<button type="button" class="link-button" data-compat-add-all-detected-to-list>Agregar todos a la lista</button>` : ""}
            ${detectedOnlyRows.length > 1 ? `<button type="button" class="link-button danger-link" data-compat-clear-detected>Descartar todos</button>` : ""}
          </div>
        </div>
        <div class="multi-app-compat-list">
          ${visibleDetectedOnly.map(({ watcher, item }) => {
            const existingGame = findCatalogGameByNameAndPlatform(item.name, {
              platformHint: item.platformHint || "",
              subtitle: item.subtitle || "",
              appGame: game,
              watcher,
            });
            const rowId = `detected:${watcher.id}:${item.key}`;
            const isPickerOpen = Boolean(activePicker && activePicker.rowId === rowId);
            const statusBadge = existingGame
              ? `<span class="watcher-badge is-existing" title="Ya existe en ${esc(existingGame.platform || "sin consola")}">Falta port</span>`
              : `<span class="watcher-badge">Nuevo</span>`;
            const sinceBadge = item.since ? `<span class="watcher-since-badge">v${esc(item.since)}</span>` : "";
            const meta = [existingGame?.platform || item.platformHint || watcher.defaultPlatform || "", item.subtitle || ""].filter(Boolean).join(" · ");
            return `
              <div class="multi-app-compat-row is-new-detected${isPickerOpen ? " has-picker" : ""}">
                <div class="multi-app-compat-row-main">
                  <strong>${esc(item.name)}</strong>
                  ${sinceBadge}${statusBadge}
                  ${meta ? `<small>${esc(meta)}</small>` : ""}
                </div>
                <div class="multi-app-compat-row-actions">
                  <button type="button" class="button small secondary" data-compat-add-to-list data-entry-name="${esc(item.name)}" data-entry-subtitle="${esc(item.subtitle || "")}" data-entry-version="${esc(item.since || "")}" data-entry-platform="${esc(item.platformHint || "")}" title="Agregar «${esc(item.name)}» a la lista general sin vincular todavía" ${isBusy ? "disabled" : ""}>Agregar a la lista</button>
                  ${renderMultiAppCompatRowActionsHtml({
                    rowId,
                    name: item.name,
                    subtitle: item.subtitle || "",
                    platform: item.platformHint || "",
                    watcherId: watcher.id,
                    itemKey: item.key,
                    existingGame,
                    activePicker,
                    isBusy,
                  })}
                  <button type="button" class="watcher-delete-btn" data-compat-dismiss-detected="${esc(watcher.id)}" data-item-key="${esc(item.key)}" title="Descartar aviso" aria-label="Descartar ${esc(item.name)}">×</button>
                </div>
                ${isPickerOpen ? renderMultiAppCompatInlinePickerHtml(activePicker) : ""}
              </div>`;
          }).join("") || `<p class="muted">Sin coincidencias en los detectados.</p>`}
        </div>
      </div>`
    : "";

  const listBodyHtml = `
    <div class="multi-app-compat-add-row">
      <input type="text" data-compat-add-name placeholder="Agregar juego manualmente (ej: Mario Kart…)" autocomplete="off">
      <input type="text" data-compat-add-meta placeholder="Estado / versión opcional (ej: Playable)" autocomplete="off">
      <button type="button" class="button small secondary" data-compat-add-btn ${isBusy ? "disabled" : ""}>+ Agregar</button>
    </div>
    ${normalizedCompat.length >= 8 ? `<input type="search" class="multi-app-compat-filter" data-compat-filter-input value="${esc(multiAppCompatFilterQuery)}" placeholder="Filtrar ${normalizedCompat.length} juegos…" autocomplete="off">` : ""}
    <div class="multi-app-compat-list">
      ${visibleItems.length
        ? visibleItems.map((item) => {
            const key = normalizeWatcherNameKey(item.name, false);
            const strippedKey = normalizeWatcherNameKey(item.name, true);
            const rowId = `compat:${key}`;
            const explicitLinkedGame = item.gameSlug
              ? (state.catalog.games || []).find((candidate) => candidate?.slug === item.gameSlug && !isMultiGameAppEntry(candidate)) || null
              : null;
            const isLinked = Boolean(explicitLinkedGame || (key && linkedNameSet.has(key)) || (strippedKey && linkedStrippedSet.has(strippedKey)));
            const linkedGame = explicitLinkedGame || (isLinked
              ? ((key && linkedGameByName.get(key)) || (strippedKey && linkedGameByStripped.get(strippedKey)) || null)
              : null);
            const coverSrc = linkedGame ? resolveCoverPreviewUrl(linkedGame.coverUrl) : "";
            const coverThumbHtml = coverSrc
              ? `<img class="multi-app-compat-cover" src="${esc(coverSrc)}" alt="" loading="lazy" decoding="async">`
              : "";
            const detectedMatch = key ? detectedByNameKey.get(key) || null : null;
            const existingGame = isLinked
              ? null
              : findCatalogGameByNameAndPlatform(item.name, {
                  platformHint: item.platform || detectedMatch?.item?.platformHint || "",
                  subtitle: item.subtitle || detectedMatch?.item?.subtitle || "",
                  appGame: game,
                  watcher: detectedMatch?.watcher || findWatchersForMultiApp(game)[0] || null,
                });
            const isPickerOpen = Boolean(!isLinked && activePicker && activePicker.rowId === rowId);
            const meta = [item.version, item.subtitle, item.platform].filter(Boolean).join(" · ");
            const statusBadges = `${detectedMatch?.item?.since ? `<span class="watcher-since-badge">v${esc(detectedMatch.item.since)}</span>` : ""}${!isLinked && detectedMatch ? `<span class="watcher-badge ${existingGame ? "is-existing" : ""}">${existingGame ? "Falta port" : "Nuevo"}</span>` : ""}`;
            return `
              <div class="multi-app-compat-row ${isLinked ? "is-catalog" : (detectedMatch ? "is-new-detected" : "")}${isPickerOpen ? " has-picker" : ""}">
                ${coverThumbHtml}
                <div class="multi-app-compat-row-main">
                  <strong>${esc(item.name)}</strong>
                  ${statusBadges}
                  ${meta ? `<small>${esc(meta)}</small>` : ""}
                  ${isLinked ? `<span class="multi-app-compat-linked-tag">· Vinculado${linkedGame?.name ? " a " + esc(linkedGame.name) : ""}</span>` : ""}
                </div>
                <div class="multi-app-compat-row-actions">
                  ${!isLinked ? renderMultiAppCompatRowActionsHtml({
                    rowId,
                    name: item.name,
                    subtitle: item.subtitle || "",
                    platform: item.platform || "",
                    linkedSlug: item.gameSlug || "",
                    watcherId: detectedMatch?.watcher?.id || "",
                    itemKey: detectedMatch?.item?.key || "",
                    existingGame,
                    activePicker,
                    isBusy,
                  }) : ""}
                  <button type="button" class="watcher-delete-btn" data-remove-app-compat="${esc(key)}" title="Quitar ${esc(item.name)} de la lista" aria-label="Quitar ${esc(item.name)}">×</button>
                </div>
                ${isPickerOpen ? renderMultiAppCompatInlinePickerHtml(activePicker) : ""}
              </div>`;
          }).join("")
        : `<p class="muted">${query ? "Sin coincidencias en la lista." : "Sin juegos cargados en la lista manual."}</p>`}
    </div>`;

  host.hidden = false;
  host.innerHTML = `
    <div class="multi-app-compat-head">
      <div>
        <h2>Juegos compatibles</h2>
        <small>${esc(subtitleText)}</small>
      </div>
      <div class="multi-app-compat-head-actions">
        ${normalizedCompat.length > 0 ? `<button type="button" class="button small secondary" data-republish-app-compat ${isBusy ? "disabled" : ""}>Republicar lista</button>` : ""}
        ${hasCustomList ? `<button type="button" class="button small danger" data-clear-app-compat ${isBusy ? "disabled" : ""}>Borrar lista completa</button>` : ""}
      </div>
    </div>
    <div class="multi-app-compat-source">
      <label for="multi-app-compat-url">Lista externa de juegos compatibles (opcional)</label>
      <div class="multi-app-compat-source-row">
        <input id="multi-app-compat-url" type="text" data-compat-url-input value="${esc(compatUrl)}" placeholder="Repo de GitHub, Gitea, GitLab o URL .json/.md/.csv (vacío = usar vinculados)" autocomplete="off" spellcheck="false">
        <button type="button" class="button small primary" data-fetch-compat-url-btn ${isBusy ? "disabled" : ""}>${multiAppCompatFetching ? "Buscando…" : "Buscar lista"}</button>
      </div>
      <div class="multi-app-compat-source-meta">
        <span>Los juegos agregados desde aquí no se marcan como juegos nuevos en la portada. Dejá este campo vacío para usar el método anterior.</span>
        ${suggested ? `<button type="button" class="link-button" data-use-suggested-compat-url="${esc(suggested.url)}">Usar ${esc(suggested.label)}</button>` : ""}
      </div>
      ${feedback ? `<p class="multi-app-compat-feedback ${feedback.type === "error" ? "is-error" : "is-success"}">${esc(feedback.message)}</p>` : ""}
    </div>
    ${detectedSectionHtml}
    ${normalizedCompat.length > 0
      ? listBodyHtml
      : `<details class="multi-app-compat-manual"><summary>Agregar juegos manualmente a la lista (opcional)</summary><div class="multi-app-compat-manual-body">${listBodyHtml}</div></details>`}`;
}

async function fetchCompatibleGamesFromUrl(game, rawUrl) {
  if (!game || !isMultiGameAppEntry(game) || multiAppCompatFetching) return;
  const cleanUrl = String(rawUrl ?? game.compatibleGamesUrl ?? "").trim();
  if (!cleanUrl) {
    setMultiAppCompatFeedback(game, "error", "Pegá una URL o repositorio (GitHub, Gitea, .json, .md o .csv), o dejalo vacío para usar los juegos vinculados.");
    renderMultiAppCompatEditor();
    return;
  }

  const repoSlug = normalizeGithubSlug(cleanUrl) || "";
  const normalizedUrl = repoSlug && /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(cleanUrl)
    ? `https://github.com/${repoSlug}`
    : cleanUrl;

  multiAppCompatFetching = true;
  setMultiAppCompatFeedback(game, "", "");
  renderMultiAppCompatEditor();

  try {
    const tempWatcher = {
      name: game.name || repoSlug || "Multi-Game App",
      sourceUrl: normalizedUrl,
      repoSlug,
    };
    const remoteEntries = await fetchWatcherRemoteEntries(tempWatcher);
    const previousLinks = new Map(
      normalizeCompatibleGamesList(game.compatibleGames)
        .filter((entry) => entry.gameSlug)
        .map((entry) => [normalizeWatcherNameKey(entry.name, false), entry.gameSlug])
    );
    const nextList = normalizeCompatibleGamesList(
      remoteEntries.map((entry) => ({
        name: entry.name,
        subtitle: entry.subtitle || "",
        version: entry.since || "",
        platform: entry.platformHint || "",
        gameSlug: previousLinks.get(normalizeWatcherNameKey(entry.name, false)) || "",
      }))
    );

    const prevList = normalizeCompatibleGamesList(game.compatibleGames);
    const prevKeys = new Set(prevList.map((item) => normalizeWatcherNameKey(item.name, false)));
    const nextKeys = new Set(nextList.map((item) => normalizeWatcherNameKey(item.name, false)));
    let added = 0;
    let removed = 0;
    for (const k of nextKeys) {
      if (!prevKeys.has(k)) added++;
    }
    for (const k of prevKeys) {
      if (!nextKeys.has(k)) removed++;
    }

    if (game._isAutoMultiApp) {
      promoteVirtualMultiApp(game);
    }
    game.compatibleGamesUrl = normalizedUrl;
    game.compatibleGames = nextList;

    const msg = prevList.length
      ? `Lista actualizada: +${added} nuevos · ${removed} quitados · ${nextList.length} en total.`
      : `Se encontraron ${nextList.length} juegos compatibles. Guardá localmente y publicá para aplicar.`;
    setMultiAppCompatFeedback(game, "success", msg);
    notice(msg, "success");
    renderGameList();
    updatePublishUi();
  } catch (error) {
    const msg = error?.message || "No se pudo obtener la lista de juegos compatibles desde esa URL.";
    setMultiAppCompatFeedback(game, "error", msg);
    notice(msg, "error");
  } finally {
    multiAppCompatFetching = false;
    renderMultiAppCompatEditor();
  }
}

function getMultiAppSharedSignature(game) {
  if (!game || !isMultiGameAppEntry(game)) return "";
  return JSON.stringify(
    (game.ports || []).map((port) => ({
      project: String(port?.project || game.name || ""),
      ...Object.fromEntries(
        MULTI_APP_SHARED_FIELDS.map((field) => [
          field,
          field === "down" || field === "manualCheck" || field === "dualScreen" ? Boolean(port?.[field]) : String(port?.[field] || ""),
        ])
      ),
    }))
  );
}

function getMultiAppMatchKeys(game, extraKeys = []) {
  const keys = new Set();
  const candidates = [
    game?.name,
    ...((game?.ports || []).map((port) => port?.project)),
    ...extraKeys,
  ];
  for (const candidate of candidates) {
    const key = normalizeMultiAppKey(candidate);
    if (key && !MULTI_APP_NON_UNIQUE_NAMES.has(key)) {
      keys.add(key);
    }
  }
  return keys;
}

function captureActiveMultiAppBaseline(game) {
  if (!game || !isMultiGameAppEntry(game)) {
    activeMultiAppBaseline = null;
    return;
  }
  activeMultiAppBaseline = {
    gameRef: game,
    keys: [...getMultiAppMatchKeys(game)],
    portSignature: getMultiAppSharedSignature(game),
  };
}

function hasMultiAppSharedPortChanged(game) {
  if (!game || !isMultiGameAppEntry(game)) return false;
  if (!activeMultiAppBaseline || activeMultiAppBaseline.gameRef !== game) return false;
  return getMultiAppSharedSignature(game) !== activeMultiAppBaseline.portSignature;
}

function getBaselineKeysForApp(appGame) {
  if (activeMultiAppBaseline && activeMultiAppBaseline.gameRef === appGame) {
    return activeMultiAppBaseline.keys;
  }
  return [];
}

function findAssociatedPortsForMultiApp(appGame, extraKeys = []) {
  if (!appGame || !isMultiGameAppEntry(appGame)) {
    return { entries: [], portCount: 0, gameCount: 0 };
  }
  const matchKeys = getMultiAppMatchKeys(appGame, extraKeys);
  if (!matchKeys.size) {
    return { entries: [], portCount: 0, gameCount: 0 };
  }
  const entries = [];
  const matchedGames = new Set();
  for (const otherGame of state?.catalog?.games || []) {
    if (!otherGame || otherGame === appGame || isMultiGameAppEntry(otherGame)) {
      continue;
    }
    for (const otherPort of otherGame.ports || []) {
      const portKey = normalizeMultiAppKey(otherPort?.project);
      if (!portKey || !matchKeys.has(portKey)) continue;
      entries.push({ game: otherGame, port: otherPort });
      matchedGames.add(otherGame);
    }
  }
  return {
    entries,
    portCount: entries.length,
    gameCount: matchedGames.size,
  };
}

function propagateMultiGameAppUpdates(appGame, extraKeys = getBaselineKeysForApp(appGame)) {
  if (!appGame || !isMultiGameAppEntry(appGame)) {
    return { updatedPorts: 0, updatedGames: 0, totalLinkedPorts: 0, totalLinkedGames: 0 };
  }
  const sourcePorts = Array.isArray(appGame.ports) ? appGame.ports.filter(Boolean) : [];
  if (!sourcePorts.length) {
    return { updatedPorts: 0, updatedGames: 0, totalLinkedPorts: 0, totalLinkedGames: 0 };
  }

  const associated = findAssociatedPortsForMultiApp(appGame, extraKeys);
  if (!associated.entries.length) {
    return { updatedPorts: 0, updatedGames: 0, totalLinkedPorts: 0, totalLinkedGames: 0 };
  }

  const byProjectKey = new Map();
  for (const sourcePort of sourcePorts) {
    const key = normalizeMultiAppKey(sourcePort.project || appGame.name);
    if (key && !byProjectKey.has(key)) {
      byProjectKey.set(key, sourcePort);
    }
  }
  const fallbackSource = sourcePorts[0];

  let updatedPorts = 0;
  const updatedGameSet = new Set();

  for (const { game: targetGame, port: targetPort } of associated.entries) {
    const targetKey = normalizeMultiAppKey(targetPort.project);
    const sourcePort =
      sourcePorts.length === 1
        ? fallbackSource
        : byProjectKey.get(targetKey) || fallbackSource;

    const effectiveProject = String(sourcePort.project || appGame.name || "").trim();
    let changed = false;

    if (effectiveProject && String(targetPort.project ?? "") !== effectiveProject) {
      targetPort.project = effectiveProject;
      changed = true;
    }
    for (const field of MULTI_APP_SHARED_FIELDS) {
      if (field === "down" || field === "manualCheck" || field === "dualScreen") {
        const nextBool = Boolean(sourcePort[field]);
        if (Boolean(targetPort[field]) !== nextBool) {
          targetPort[field] = nextBool;
          changed = true;
        }
      } else {
        const nextVal = String(sourcePort[field] ?? "");
        if (String(targetPort[field] ?? "") !== nextVal) {
          targetPort[field] = nextVal;
          changed = true;
        }
      }
    }
    if (changed && sourcePort.lastCheckedAt) {
      targetPort.lastCheckedAt = sourcePort.lastCheckedAt;
    }
    if (changed) {
      updatedPorts++;
      updatedGameSet.add(targetGame);
    }
  }

  return {
    updatedPorts,
    updatedGames: updatedGameSet.size,
    totalLinkedPorts: associated.portCount,
    totalLinkedGames: associated.gameCount,
  };
}

function renderMultiAppBanner() {
  const box = $("multi-app-banner");
  if (!box) return;
  const game = currentGame();
  if (!game || !isMultiGameAppEntry(game)) {
    box.hidden = true;
    box.innerHTML = "";
    return;
  }
  const associated = findAssociatedPortsForMultiApp(game, getBaselineKeysForApp(game));
  const autoTagNote = game._isAutoMultiApp
    ? ` · Entrada generada automáticamente (al editar o guardar se crea como ficha Multi-Game App)`
    : "";
  box.hidden = false;
  if (associated.portCount > 0) {
    box.innerHTML =
      `<strong>Multi-Game App · ${associated.portCount} ${associated.portCount === 1 ? "port asociado" : "ports asociados"} en ${associated.gameCount} ${associated.gameCount === 1 ? "juego" : "juegos"}${autoTagNote}</strong>` +
      `Al guardar, sincronizar o editar esta app se actualizarán automáticamente proyecto, desarrollador, versión, actualización, etiqueta, enlace, mando y estado en todos esos juegos (se conservan archivos, URL de archivos, notas e IDs).`;
  } else {
    box.innerHTML =
      `<strong>Multi-Game App</strong>` +
      `Todavía no hay otros juegos con un port asociado a «${esc(game.name || "esta app")}».`;
  }
}

function renderAll() {
  catalogListCache = null;
  renderGameList();
  renderEditor();
  updatePublishUi();
  syncNavUi();
}
let openPlatforms = new Set();
let activeSyncFilter = "all";
function gameSyncStatus(game) {
  return (game.ports || []).some((port) => Boolean(port.syncProvider && port.syncTarget && port.githubStatus !== "down"));
}
function gameHasUnsyncedPorts(game) {
  return (game.ports || []).some((port) => !(
    port.syncProvider && port.syncTarget && port.githubStatus !== "down"
  ));
}
const ADMIN_PLATFORM_GROUP_ORDER = ["Nintendo", "Sega", "Sony", "Xbox", "Others"];

function getAdminPlatformGroup(platform) {
  const normalized = String(platform || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

  if (normalized === "others" || normalized === "other") return "Others";
  if (
    normalized.includes("playstation") ||
    normalized.includes("sony") ||
    /\bps[1-5p]\b/.test(normalized) ||
    normalized.includes("vita")
  ) {
    return "Sony";
  }
  if (normalized.includes("sega")) return "Sega";
  if (normalized.startsWith("xbox")) return "Xbox";
  if (
    normalized.includes("nintendo") ||
    normalized.includes("game boy") ||
    normalized.includes("gameboy") ||
    normalized.includes("gamecube") ||
    normalized === "nes"
  ) {
    return "Nintendo";
  }
  return "Others";
}

const WATCHERS_LOCAL_KEY = "napl_admin_project_watchers_v1";
const DEFAULT_PEANUTS_WATCHER = {
  id: "peanuts-native",
  name: "Peanuts Native",
  sourceUrl: "https://github.com/igawa6/peanuts-native",
  repoSlug: "igawa6/peanuts-native",
  defaultPlatform: "Nintendo Switch",
};
const DEFAULT_POLAR_WATCHER = {
  id: "polar",
  name: "Polar",
  sourceUrl: "https://github.com/hidayat077/Polar",
  repoSlug: "hidayat077/Polar",
  defaultPlatform: "Nintendo Switch",
  seedMissingOnAdd: true,
};
const DEFAULT_ASTERWAKE_WATCHER = {
  id: "asterwake",
  name: "Asterwake",
  sourceUrl: "https://github.com/Link-248/asterwake",
  repoSlug: "Link-248/asterwake",
  defaultPlatform: "Nintendo Switch",
  seedMissingOnAdd: true,
};
const DEFAULT_MACHLATOR_WATCHER = {
  id: "machlator",
  name: "Machlator",
  sourceUrl: "https://github.com/K1rAQu/Machlator",
  repoSlug: "K1rAQu/Machlator",
  defaultPlatform: "PC",
  seedMissingOnAdd: true,
};
const DEFAULT_BANANA_NATIVE_WATCHER = {
  id: "banana-native",
  name: "Banana Native",
  sourceUrl: "https://git.eden-emu.dev/aidankinzett/BananaNative",
  repoSlug: "",
  defaultPlatform: "Nintendo Switch 2",
  seedMissingOnAdd: true,
};
const DEFAULT_XDROID360_WATCHER = {
  id: "xdroid360",
  name: "XDroid360",
  sourceUrl: "https://github.com/udarmolota/XDroid360",
  repoSlug: "udarmolota/XDroid360",
  defaultPlatform: "XBOX 360",
  seedMissingOnAdd: true,
};
const DEFAULT_CPS2RECOMP_WATCHER = {
  id: "cps2recomp",
  name: "CPS-2 Recomp",
  sourceUrl: "https://github.com/tmcleroy/cps2recomp",
  repoSlug: "tmcleroy/cps2recomp",
  defaultPlatform: "Arcade",
  seedMissingOnAdd: true,
};
const DEFAULT_PROJECT_WATCHERS = [
  DEFAULT_PEANUTS_WATCHER,
  DEFAULT_POLAR_WATCHER,
  DEFAULT_ASTERWAKE_WATCHER,
  DEFAULT_MACHLATOR_WATCHER,
  DEFAULT_BANANA_NATIVE_WATCHER,
  DEFAULT_XDROID360_WATCHER,
  DEFAULT_CPS2RECOMP_WATCHER,
];

let watchersState = {
  loaded: false,
  loading: false,
  checking: false,
  saving: false,
  addFormOpen: false,
  error: "",
  watchers: [],
  dismissedDefaults: [],
};
let watchersSaveTimer = null;
let watchersSaveChain = Promise.resolve();

function normalizeWatcherNameKey(value, stripRegion = false) {
  let text = String(value ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[–—]/g, "-")
    .replace(/&/g, " and ");
  if (stripRegion) {
    text = text.replace(/\((?:asian|us|usa|eu|europe|jp|japan|global)\s+release\)/gi, "");
  }
  return text.replace(/[^a-z0-9]+/g, " ").trim();
}

function normalizeDismissedDefaults(list) {
  return [...new Set((Array.isArray(list) ? list : []).map((id) => String(id || "").trim()).filter(Boolean))];
}

function normalizeWatcherEntry(raw) {
  const id = String(raw?.id || makeSlug(raw?.name || raw?.repoSlug || "proyecto") || "proyecto").trim();
  const sourceUrl = String(raw?.sourceUrl || "").trim();
  const repoSlug = String(raw?.repoSlug || normalizeGithubSlug(sourceUrl) || "").trim();
  return {
    id,
    name: String(raw?.name || repoSlug || "Proyecto").trim(),
    sourceUrl: sourceUrl || (repoSlug ? `https://github.com/${repoSlug}` : ""),
    repoSlug,
    defaultPlatform: String(raw?.defaultPlatform || "").trim(),
    lastCheckedAt: String(raw?.lastCheckedAt || ""),
    lastError: String(raw?.lastError || ""),
    initialPendingScanned: Boolean(raw?.initialPendingScanned),
    seenKeys: [...new Set((Array.isArray(raw?.seenKeys) ? raw.seenKeys : []).map((k) => String(k || "").trim()).filter(Boolean))],
    detectedItems: (Array.isArray(raw?.detectedItems) ? raw.detectedItems : [])
      .map((item) => ({
        key: String(item?.key || "").trim(),
        nameKey: String(item?.nameKey || normalizeWatcherNameKey(item?.name || "", false)).trim(),
        name: String(item?.name || "").trim(),
        subtitle: String(item?.subtitle || "").trim(),
        since: String(item?.since || "").trim(),
        platformHint: String(item?.platformHint || "").trim(),
        detectedAt: String(item?.detectedAt || ""),
      }))
      .filter((item) => item.key && item.name),
  };
}

function readWatchersLocalCache() {
  try {
    if (typeof localStorage === "undefined") return { watchers: [], dismissedDefaults: [] };
    const raw = localStorage.getItem(WATCHERS_LOCAL_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    return {
      watchers: Array.isArray(parsed?.watchers) ? parsed.watchers.map(normalizeWatcherEntry) : [],
      dismissedDefaults: normalizeDismissedDefaults(parsed?.dismissedDefaults),
    };
  } catch {
    return { watchers: [], dismissedDefaults: [] };
  }
}

function writeWatchersLocalCache(watchers, dismissedDefaults = watchersState.dismissedDefaults) {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(
      WATCHERS_LOCAL_KEY,
      JSON.stringify({
        watchers,
        dismissedDefaults: normalizeDismissedDefaults(dismissedDefaults),
      })
    );
  } catch {
    // Ignore storage errors
  }
}

function enqueueWatchersSave(immediate = false) {
  writeWatchersLocalCache(watchersState.watchers, watchersState.dismissedDefaults);
  if (watchersSaveTimer) {
    clearTimeout(watchersSaveTimer);
    watchersSaveTimer = null;
  }
  const runSave = () => {
    watchersSaveChain = watchersSaveChain
      .then(async () => {
        const token = getStoredGithubPat() || pat;
        if (!token || busy) return;
        watchersState.saving = true;
        try {
          await saveProjectWatchers(
            {
              watchers: watchersState.watchers,
              dismissedDefaults: watchersState.dismissedDefaults,
            },
            { pat: token }
          );
        } catch (error) {
          watchersState.error = error?.message || "No se pudo guardar en GitHub.";
        } finally {
          watchersState.saving = false;
        }
      })
      .catch(() => {});
    return watchersSaveChain;
  };
  if (immediate) {
    return runSave();
  }
  watchersSaveTimer = setTimeout(() => {
    watchersSaveTimer = null;
    void runSave();
  }, 450);
  return watchersSaveChain;
}

function stripMarkdownText(raw) {
  let text = String(raw || "");
  text = text.replace(/<[^>]*>/g, " ");
  text = text.replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1");
  text = text.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
  text = text.replace(/[`*_~]/g, "");
  return text.replace(/\s+/g, " ").trim();
}

function parseJsonWatcherEntries(doc) {
  const list = Array.isArray(doc)
    ? doc
    : Array.isArray(doc?.games)
      ? doc.games
      : Array.isArray(doc?.titles)
        ? doc.titles
        : Array.isArray(doc?.items)
          ? doc.items
          : Array.isArray(doc?.supported)
            ? doc.supported
            : null;
  if (!list) return null;

  const entries = [];
  const seen = new Set();
  for (const item of list) {
    const rawName = typeof item === "string"
      ? item
      : (item?.name || item?.title || item?.game || item?.profile_name || "");
    const name = String(rawName || "").trim();
    const nameKey = normalizeWatcherNameKey(name, false);
    if (!name || !nameKey) continue;
    const titleId = typeof item === "object" && item ? String(item.title_id || item.titleId || item.id || "").trim() : "";
    const key = titleId || nameKey;
    if (seen.has(key)) continue;
    seen.add(key);
    const updateVal = typeof item === "object" && item ? String(item.readme_update || item.version || "").trim() : "";
    const sinceVal = typeof item === "object" && item ? String(item.since || "").trim() : "";
    const subtitle = [
      updateVal ? `Upd ${updateVal}` : "",
      typeof item === "object" && item?.companion ? "Companion" : "",
      titleId || "",
    ].filter(Boolean).join(" · ");
    entries.push({ key, nameKey, name, subtitle, since: sinceVal });
  }
  return entries;
}

function parseDelimitedWatcherEntries(text, delimiter) {
  const lines = String(text || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"));
  if (lines.length < 2) return [];
  const headers = lines[0].split(delimiter).map((cell) => cell.trim().toLowerCase());
  let nameCol = headers.findIndex((h) => /^(?:game|title|name|juego|titulo|app)$/.test(h));
  if (nameCol < 0) nameCol = headers.findIndex((h) => /game|title|name|juego/.test(h));
  if (nameCol < 0) return [];
  const entries = [];
  const seen = new Set();
  for (const line of lines.slice(1)) {
    const cols = line.split(delimiter);
    const name = String(cols[nameCol] || "").trim().replace(/^["']|["']$/g, "");
    const nameKey = normalizeWatcherNameKey(name, false);
    if (!name || !nameKey || seen.has(nameKey)) continue;
    seen.add(nameKey);
    entries.push({ key: nameKey, nameKey, name, subtitle: "", since: "" });
  }
  return entries;
}

function extractMarkdownGameCell(rawCell) {
  let cell = String(rawCell || "").trim();
  let extraMeta = "";

  // Case 1: `[**Game Title (Region)**](path) (1995, CPS-1)` -> separate trailing outside-link parens
  const linkedMatch = cell.match(/^\s*\[([^\]]+)\]\([^)]*\)\s*\((.+)\)\s*$/);
  if (linkedMatch) {
    cell = linkedMatch[1];
    extraMeta = stripMarkdownText(linkedMatch[2]);
  }

  let clean = stripMarkdownText(cell);
  let titleId = "";

  // Case 2: Embedded 16-hex Switch/Switch 2 Title ID (`040074A01BF12000`) or 8-hex console Title ID (`454108C0`)
  const tidMatch = clean.match(/\(\s*(0[14]00[0-9A-Fa-f]{12}|(?=[0-9A-Fa-f]*\d)[0-9A-Fa-f]{8})\s*\)\s*$/);
  if (tidMatch) {
    titleId = tidMatch[1].toUpperCase();
    clean = clean.slice(0, tidMatch.index).trim();
  }

  // Case 3: Trailing non-title port descriptor like `(fan-made native Mac port)`
  const descParenMatch = clean.match(/\(\s*((?:fan-made|unofficial|native\s+mac\s+port|in\s+progress|wip)[^)]*)\)\s*$/i);
  if (descParenMatch) {
    extraMeta = [extraMeta, descParenMatch[1].trim()].filter(Boolean).join(" · ");
    clean = clean.slice(0, descParenMatch.index).trim();
  }

  return { name: clean, titleId, extraMeta };
}

function parseMarkdownWatcherEntries(text) {
  const entries = [];
  const seen = new Set();
  const addEntry = (rawName, subtitle = "", extra = {}) => {
    const { name, titleId: embeddedTid, extraMeta } = extra.preCleaned
      ? { name: stripMarkdownText(rawName), titleId: "", extraMeta: "" }
      : extractMarkdownGameCell(rawName);
    const nameKey = normalizeWatcherNameKey(name, false);
    if (!name || !nameKey || name.length > 140) return;
    if (/^(?:game|title|name|n\/a|none|tbd|status|version|notes?|-+)$/i.test(name)) return;
    if (/^(?:most\s+other|other\s+.*\bgames?\b|various|many\s+other|etc\.?)\b/i.test(name)) return;
    const effectiveTid = extra?.titleId || embeddedTid || "";
    const key = String(extra?.key || effectiveTid || nameKey).trim() || nameKey;
    if (seen.has(key) || seen.has(nameKey)) return;
    seen.add(key);
    seen.add(nameKey);
    const fullSubtitle = [extraMeta, subtitle, embeddedTid && !String(subtitle || "").includes(embeddedTid) ? embeddedTid : ""]
      .filter(Boolean)
      .join(" · ");
    const inferredSwitch2 = /^0400[0-9a-f]{12}$/i.test(effectiveTid) ||
      /\bswitch\s*2\b/i.test(name);
    entries.push({
      key,
      nameKey,
      name,
      subtitle: fullSubtitle.trim(),
      since: String(extra?.since || "").trim(),
      platformHint: String(extra?.platformHint || (inferredSwitch2 ? "Nintendo Switch 2" : "")).trim(),
    });
  };

  const lines = String(text || "").split(/\r?\n/);

  // 1. Markdown tables with a Game / Title / Name column
  let currentHeading = "";
  for (let i = 0; i < lines.length - 1; i++) {
    const hMatch = lines[i].match(/^\s{0,3}#{1,6}\s+(.+)$/);
    if (hMatch) {
      currentHeading = stripMarkdownText(hMatch[1]);
    }
    const summaryMatch = lines[i].match(/<summary[^>]*>([\s\S]*?)<\/summary>/i);
    if (summaryMatch) {
      currentHeading = stripMarkdownText(summaryMatch[1].replace(/<[^>]+>/g, " "));
    }
    const headerLine = lines[i].trim();
    const sepLine = lines[i + 1].trim();
    if (!headerLine.startsWith("|") || !/^\|[\s:|-]+\|?$/.test(sepLine)) continue;
    const headers = headerLine.replace(/^\||\|$/g, "").split("|").map((c) => stripMarkdownText(c).toLowerCase());
    let nameCol = headers.findIndex((h) => /^(?:game|title|name|juego|titulo|app|port)$/.test(h));
    if (nameCol < 0) nameCol = headers.findIndex((h) => /\b(?:game|title|juego|titulo)\b/.test(h));
    if (nameCol < 0) continue;

    const versionCol = headers.findIndex((h) => /^(?:version|ver|update|upd|build)$/.test(h));
    const profileCol = headers.findIndex((h) => /^(?:profile|perfil)$/.test(h));
    const titleIdCol = headers.findIndex((h) => /^(?:title\s*id|titleid|tid|id)$/.test(h));
    const statusCol = headers.findIndex((h) => /^(?:status|state|compat|compatibility|estado)/.test(h));
    const headingSwitch2 = /\bswitch\s*2\b/i.test(currentHeading) && !/\bswitch\s*1\b/i.test(currentHeading);
    const headingSwitch1 = /\bswitch(?:\s*1)?\b/i.test(currentHeading) && !/\bswitch\s*2\b/i.test(currentHeading);

    let j = i + 2;
    while (j < lines.length && lines[j].trim().startsWith("|")) {
      const cells = lines[j].trim().replace(/^\||\|$/g, "").split("|");
      if (cells[nameCol]) {
        const rawNameCell = cells[nameCol];
        const linkTidMatch = rawNameCell.match(/\b(0[14]00[0-9a-f]{12})\b/i);
        const linkTid = linkTidMatch ? linkTidMatch[1].toUpperCase() : "";
        const versionVal = versionCol >= 0 && cells[versionCol] ? stripMarkdownText(cells[versionCol]) : "";
        const profileVal = profileCol >= 0 && cells[profileCol] ? stripMarkdownText(cells[profileCol]) : "";
        const titleIdVal = titleIdCol >= 0 && cells[titleIdCol] ? stripMarkdownText(cells[titleIdCol]) : "";
        const statusVal = statusCol >= 0 && cells[statusCol] ? stripMarkdownText(cells[statusCol]) : "";
        const subtitle = [versionVal, profileVal, statusVal, titleIdVal].filter(Boolean).join(" · ");
        const effectiveCellTid = /^[0-9a-f]{16}$/i.test(titleIdVal) ? titleIdVal.toUpperCase() : linkTid;
        const isSwitch2 = /^0400[0-9a-f]{12}$/i.test(effectiveCellTid) ||
          (!/^0100[0-9a-f]{12}$/i.test(effectiveCellTid) && (
            headingSwitch2 ||
            /\bswitch\s*2\b/i.test(versionVal) ||
            /\bswitch\s*2\b/i.test(profileVal)
          ));
        const isSwitch1 = !isSwitch2 && (
          /^0100[0-9a-f]{12}$/i.test(effectiveCellTid) ||
          headingSwitch1
        );
        addEntry(rawNameCell, subtitle, {
          titleId: /^[0-9a-f]{16}$/i.test(titleIdVal) ? titleIdVal.toUpperCase() : "",
          key: /^[0-9a-f]{16}$/i.test(titleIdVal) ? titleIdVal.toUpperCase() : "",
          platformHint: isSwitch2 ? "Nintendo Switch 2" : (isSwitch1 ? "Nintendo Switch" : ""),
        });
      }
      j++;
    }
    i = j - 1;
  }

  // 1b. Supplement inline "Today it plays **Game A**, **Game B** and **Game C**" lists
  // (e.g. XDroid360 lists Dragon Age II in prose while its system-requirements table only lists 3)
  const joinedLines = String(text || "").replace(/\r?\n/g, " ");
  const proseListMatches = joinedLines.matchAll(
    /\b(?:today it plays|currently plays|currently supports|supported games include)\s+([^.!?]+)/gi
  );
  for (const m of proseListMatches) {
    const clause = m[1].split(/\s+with\s+(?:a\s+)?(?:gamepad|controller|on-screen)/i)[0] || m[1];
    const boldItems = [...clause.matchAll(/(?:\*\*([^*]+)\*\*|\*([^*]+)\*)/g)]
      .map((item) => String(item[1] || item[2] || "").trim())
      .filter(Boolean);
    if (boldItems.length >= 2) {
      for (const item of boldItems) {
        addEntry(item, "");
      }
    }
  }

  // 2. HTML tables if markdown uses <table>
  if (entries.length === 0 && /<table[\s>]/i.test(text) && typeof DOMParser !== "undefined") {
    const doc = new DOMParser().parseFromString(text, "text/html");
    for (const tableEl of doc.querySelectorAll("table")) {
      const headerCells = [...tableEl.querySelectorAll("thead th, tr:first-child th")];
      if (!headerCells.length) continue;
      const headers = headerCells.map((el) => el.textContent.trim().toLowerCase());
      let nameCol = headers.findIndex((h) => /^(?:game|title|name|juego|titulo|app|port)$/.test(h));
      if (nameCol < 0) nameCol = headers.findIndex((h) => /\b(?:game|title|juego|titulo)\b/.test(h));
      if (nameCol < 0) continue;
      for (const row of tableEl.querySelectorAll("tbody tr, tr")) {
        if (row.querySelector("th")) continue;
        const cells = row.querySelectorAll("td");
        if (cells[nameCol]) addEntry(cells[nameCol].textContent || "");
      }
    }
  }

  // 3. Bullet lists inside Supported / Compatible Games sections
  if (entries.length === 0) {
    let inGamesSection = false;
    for (const line of lines) {
      const heading = line.match(/^\s{0,3}#{1,6}\s+(.+)$/);
      if (heading) {
        const headingText = stripMarkdownText(heading[1]).toLowerCase();
        inGamesSection = /\b(?:games?|titles?|supported|compatible|compatibility|working|playable|juegos?|soportados?|compatibles?)\b/i.test(headingText) &&
          !/\b(?:issues?|bugs?|controls?|license|credits?|contributors?|building|requirements?)\b/i.test(headingText);
        continue;
      }
      if (!inGamesSection) continue;
      const bullet = line.match(/^\s{0,2}(?:[-*]|\d+\.)\s+(.+)$/);
      if (!bullet) continue;
      const cleanBullet = bullet[1].split(/\s+[—–-]\s+/)[0];
      addEntry(cleanBullet);
    }
  }

  return entries;
}

function resolveRawGithubBlobUrl(rawUrl) {
  try {
    const url = new URL(String(rawUrl || "").trim());
    if (url.hostname === "github.com") {
      const parts = url.pathname.replace(/^\/+|\/+$/g, "").split("/");
      if (parts.length >= 5 && parts[2] === "blob") {
        const [owner, repo, , branch, ...rest] = parts;
        return `https://raw.githubusercontent.com/${owner}/${repo}/${branch}/${rest.join("/")}`;
      }
    }
  } catch {
    // Keep original URL
  }
  return String(rawUrl || "").trim();
}

function sliceMarkdownForKnownSource(text, sourceUrl, urlHint = "") {
  const target = `${String(sourceUrl || "")}\n${String(urlHint || "")}`;
  // Asterwake's dm/games/README.md places a "## Keys" section below "## Games"
  // whose "### Recommended settings" table has a "Game settings row" column
  // that would otherwise be misparsed as game entries.
  const isAsterwakeGamesReadme =
    /(?:github\.com|raw\.githubusercontent\.com)\/link-248\/asterwake\/(?:blob\/)?[^?\s#]+\/dm\/games\/readme\.md(?:$|[?#\s])/i.test(target);
  if (!isAsterwakeGamesReadme) return text;

  const lines = String(text || "").split(/\r?\n/);
  const start = lines.findIndex((line) => /^\s{0,3}#{1,6}\s+games\b/i.test(line));
  if (start < 0) return text;
  const headingMatch = lines[start].match(/^\s{0,3}(#{1,6})\s+/);
  const startLevel = headingMatch ? headingMatch[1].length : 2;
  const end = lines.findIndex((line, idx) => {
    if (idx <= start) return false;
    const nextHeading = line.match(/^\s{0,3}(#{1,6})\s+/);
    return Boolean(nextHeading && nextHeading[1].length <= startLevel);
  });
  return lines.slice(start, end < 0 ? undefined : end).join("\n");
}

async function fetchWatcherRemoteEntries(watcher) {
  const sourceUrl = String(watcher?.sourceUrl || "").trim();
  const repoSlug = String(watcher?.repoSlug || normalizeGithubSlug(sourceUrl) || "").trim();
  const rawBlobUrl = resolveRawGithubBlobUrl(sourceUrl);
  const giteaRepo = !repoSlug ? parseGiteaRepo(sourceUrl, { allowAnyHost: false }) : null;
  const gitlabProject = !repoSlug && !giteaRepo ? parseGitlabProject(sourceUrl) : null;
  const isRepoRootUrl = Boolean(repoSlug) && (!sourceUrl || /^https?:\/\/(?:www\.)?github\.com\/[^/]+\/[^/]+\/?$/i.test(sourceUrl) || /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(sourceUrl));
  const token = getStoredGithubPat() || pat;

  let text = "";
  let urlHint = rawBlobUrl;

  if (isRepoRootUrl && repoSlug.toLowerCase() === "igawa6/peanuts-native") {
    try {
      text = await readGithubRepoReadme("davdxpx/peanuts-kits", { pat: token });
      urlHint = "README.md";
    } catch {
      urlHint = "peanuts-docs/players/supported-games.md";
      text = await readGithubRepoFile(repoSlug, urlHint, { pat: token });
    }
  } else if (isRepoRootUrl && repoSlug.toLowerCase() === "hidayat077/polar") {
    text = await readGithubRepoFile(repoSlug, ".github/README.md", { pat: token });
    urlHint = ".github/README.md";
  } else if (isRepoRootUrl) {
    text = await readGithubRepoReadme(repoSlug, { pat: token });
    urlHint = "README.md";
    if (!parseMarkdownWatcherEntries(text).length) {
      try {
        const communityReadme = await readGithubRepoFile(repoSlug, ".github/README.md", { pat: token });
        if (parseMarkdownWatcherEntries(communityReadme).length > 0) {
          text = communityReadme;
          urlHint = ".github/README.md";
        }
      } catch {
        // Keep root README fallback
      }
    }
  } else if (giteaRepo || gitlabProject) {
    const res = await readRemoteWatcherText(sourceUrl, { pat: token });
    text = res.text;
    urlHint = res.urlHint || sourceUrl;
  } else if (rawBlobUrl) {
    const res = await readRemoteWatcherText(rawBlobUrl, { pat: token });
    text = res.text;
    urlHint = res.urlHint || rawBlobUrl;
  } else {
    throw new Error("El proyecto no tiene una URL o repositorio válido.");
  }

  const trimmed = text.trim();
  if (/\.json(?:$|\?)/i.test(urlHint) || trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed);
      const jsonEntries = parseJsonWatcherEntries(parsed);
      if (jsonEntries) return jsonEntries;
    } catch {
      // Fall through to text/markdown parsers
    }
  }
  if (/\.tsv(?:$|\?)/i.test(urlHint)) {
    const tsvEntries = parseDelimitedWatcherEntries(text, "\t");
    if (tsvEntries.length) return tsvEntries;
  }
  if (/\.csv(?:$|\?)/i.test(urlHint)) {
    const csvEntries = parseDelimitedWatcherEntries(text, ",");
    if (csvEntries.length) return csvEntries;
  }

  const mdText = sliceMarkdownForKnownSource(text, sourceUrl, urlHint);
  const mdEntries = parseMarkdownWatcherEntries(mdText);
  if (!mdEntries.length) {
    throw new Error("No se encontró una tabla o lista de juegos reconocible en esa fuente.");
  }
  return mdEntries;
}

function doesPortBelongToWatcher(port, watcher) {
  const watcherNameKey = normalizeMultiAppKey(watcher?.name);
  const watcherRepo = String(watcher?.repoSlug || "").trim().toLowerCase();
  const watcherGitea = parseGiteaRepo(watcher?.sourceUrl);
  const portProjectKey = normalizeMultiAppKey(port?.project);
  const portGithub = String(port?.githubRepo || "").trim().toLowerCase();
  const portSync = String(port?.syncTarget || "").trim().toLowerCase();
  const portUrl = String(port?.url || "").trim().toLowerCase();

  if (watcherRepo) {
    if (portGithub === watcherRepo || portSync === watcherRepo || portUrl.includes(`github.com/${watcherRepo}`)) {
      return true;
    }
  }
  if (watcherGitea) {
    const giteaUrl = watcherGitea.repoUrl.toLowerCase();
    if (portSync === giteaUrl || portUrl.includes(giteaUrl)) {
      return true;
    }
  }
  if (watcherNameKey && portProjectKey) {
    if (
      portProjectKey === watcherNameKey ||
      (watcherNameKey.length >= 6 && portProjectKey.includes(watcherNameKey)) ||
      new RegExp(`(^|\\s)${watcherNameKey.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(\\s|$)`).test(portProjectKey)
    ) {
      return true;
    }
  }
  return false;
}

function buildCatalogCoverageForWatcher(watcher) {
  const games = state?.catalog?.games || [];
  const exactGamesByName = new Map();
  const strippedGamesByName = new Map();
  const coveredExact = new Set();
  const coveredStripped = new Set();

  for (const game of games) {
    if (!game || isMultiGameAppEntry(game)) continue;
    const exactKey = normalizeWatcherNameKey(game.name, false);
    const strippedKey = normalizeWatcherNameKey(game.name, true);
    if (exactKey && !exactGamesByName.has(exactKey)) exactGamesByName.set(exactKey, game);
    if (strippedKey && !strippedGamesByName.has(strippedKey)) strippedGamesByName.set(strippedKey, game);

    if ((game.ports || []).some((port) => doesPortBelongToWatcher(port, watcher))) {
      if (exactKey) coveredExact.add(exactKey);
      if (strippedKey) coveredStripped.add(strippedKey);
    }
  }

  return { exactGamesByName, strippedGamesByName, coveredExact, coveredStripped };
}

function getVisibleDetectedForWatchers() {
  const rows = [];
  for (const watcher of watchersState.watchers) {
    const cov = buildCatalogCoverageForWatcher(watcher);
    for (const item of watcher.detectedItems || []) {
      const exactKey = item.nameKey || normalizeWatcherNameKey(item.name, false);
      const strippedKey = normalizeWatcherNameKey(item.name, true);
      const alreadyInCatalog =
        (exactKey && cov.coveredExact.has(exactKey)) ||
        (strippedKey && cov.coveredStripped.has(strippedKey));
      if (alreadyInCatalog) continue;
      const existingGame =
        (exactKey && cov.exactGamesByName.get(exactKey)) ||
        (strippedKey && cov.strippedGamesByName.get(strippedKey)) ||
        null;
      rows.push({ watcher, item, existingGame });
    }
  }
  return rows;
}

function refreshWatchersFilterCount() {
  const countEl = $("updates-filter-count");
  const rows = getVisibleDetectedForWatchers();
  if (countEl) {
    countEl.textContent = String(rows.length);
    countEl.hidden = rows.length === 0;
  }
  return rows;
}

async function checkWatcherForNewEntries(watcher, { seedOnly = false, includeCatalogMissing = false } = {}) {
  const remoteEntries = await fetchWatcherRemoteEntries(watcher);
  const cov = buildCatalogCoverageForWatcher(watcher);
  const seenSet = new Set(watcher.seenKeys || []);
  const nowIso = new Date().toISOString();
  let addedNewCount = 0;

  if (seedOnly) {
    for (const entry of remoteEntries) {
      seenSet.add(entry.key);
      if (entry.nameKey) seenSet.add(entry.nameKey);
    }
    watcher.seenKeys = [...seenSet];
    watcher.detectedItems = [];
    watcher.initialPendingScanned = true;
    watcher.lastCheckedAt = nowIso;
    watcher.lastError = "";
    return { totalRemote: remoteEntries.length, addedNewCount: 0, newlyDetected: [], changed: true };
  }

  const scanAllMissing = Boolean(includeCatalogMissing) || seenSet.size === 0;
  const existingDetectedKeys = new Set((watcher.detectedItems || []).map((d) => d.key));
  const existingDetectedNameKeys = new Set((watcher.detectedItems || []).map((d) => d.nameKey).filter(Boolean));
  const newlyDetected = [];
  let seenChanged = !watcher.initialPendingScanned;

  for (const entry of remoteEntries) {
    const strippedKey = normalizeWatcherNameKey(entry.name, true);
    const wasSeen =
      seenSet.has(entry.key) ||
      seenSet.has(entry.nameKey) ||
      (strippedKey && seenSet.has(strippedKey));

    if (!wasSeen) {
      seenSet.add(entry.key);
      if (entry.nameKey) seenSet.add(entry.nameKey);
      seenChanged = true;
    }

    if (!scanAllMissing && wasSeen) continue;

    const alreadyInCatalog =
      cov.coveredExact.has(entry.nameKey) ||
      (strippedKey && cov.coveredStripped.has(strippedKey));
    if (
      alreadyInCatalog ||
      existingDetectedKeys.has(entry.key) ||
      (entry.nameKey && existingDetectedNameKeys.has(entry.nameKey))
    ) {
      continue;
    }

    existingDetectedKeys.add(entry.key);
    if (entry.nameKey) existingDetectedNameKeys.add(entry.nameKey);
    newlyDetected.push({
      key: entry.key,
      nameKey: entry.nameKey,
      name: entry.name,
      subtitle: entry.subtitle || "",
      since: entry.since || "",
      platformHint: entry.platformHint || "",
      detectedAt: nowIso,
    });
    addedNewCount += 1;
  }

  // Prune any previously detected item that is now already covered in the catalog
  const prevLen = (watcher.detectedItems || []).length;
  const keptDetected = (watcher.detectedItems || []).filter((item) => {
    const k = item.nameKey || normalizeWatcherNameKey(item.name, false);
    const sk = normalizeWatcherNameKey(item.name, true);
    return !(cov.coveredExact.has(k) || (sk && cov.coveredStripped.has(sk)));
  });

  watcher.seenKeys = [...seenSet];
  watcher.detectedItems = [...newlyDetected, ...keptDetected];
  watcher.initialPendingScanned = true;
  watcher.lastCheckedAt = nowIso;
  watcher.lastError = "";

  return {
    totalRemote: remoteEntries.length,
    addedNewCount,
    newlyDetected,
    changed: seenChanged || addedNewCount > 0 || keptDetected.length !== prevLen,
  };
}

async function checkAllWatchers({ watcherId = "", silent = false, skipIds = null, includeMissingIds = null, includeCatalogMissing = false } = {}) {
  if (watchersState.checking) return;
  const skipSet = skipIds instanceof Set ? skipIds : null;
  const missingSet = includeMissingIds instanceof Set ? includeMissingIds : null;
  const targets = watcherId
    ? watchersState.watchers.filter((w) => w.id === watcherId)
    : watchersState.watchers.filter((w) => !skipSet || !skipSet.has(w.id));
  if (!targets.length) return;

  watchersState.checking = true;
  watchersState.error = "";
  if (activeSyncFilter === "updates" && state) renderGameList();

  let totalAdded = 0;
  let addedToListsCount = 0;
  let anyChanged = false;
  let firstError = "";

  await Promise.allSettled(
    targets.map(async (watcher) => {
      try {
        const useMissing = Boolean(includeCatalogMissing) || Boolean(missingSet && missingSet.has(watcher.id));
        const res = await checkWatcherForNewEntries(watcher, {
          seedOnly: false,
          includeCatalogMissing: useMissing,
        });
        totalAdded += res.addedNewCount;
        if (res.changed) anyChanged = true;
        if (state?.catalog?.games && Array.isArray(res.newlyDetected) && res.newlyDetected.length > 0) {
          const matchingApps = state.catalog.games.filter(
            (g) =>
              g &&
              isMultiGameAppEntry(g) &&
              normalizeCompatibleGamesList(g.compatibleGames).length > 0 &&
              doesWatcherMatchMultiApp(watcher, g)
          );
          for (const app of matchingApps) {
            addedToListsCount += appendEntriesToMultiAppCompatList(app, res.newlyDetected, {
              allowPromote: false,
              preserveAutoLinked: false,
            });
          }
        }
      } catch (error) {
        watcher.lastError = error?.message || "No se pudo revisar este proyecto.";
        if (!firstError) firstError = watcher.lastError;
      }
    })
  );

  watchersState.checking = false;
  if (anyChanged) {
    await enqueueWatchersSave(true);
  } else {
    writeWatchersLocalCache(watchersState.watchers, watchersState.dismissedDefaults);
  }
  if (addedToListsCount > 0) {
    catalogListCache = null;
    updatePublishUi();
  }
  if (state) {
    renderGameList();
    if (isMultiGameAppEntry(currentGame())) renderMultiAppCompatEditor();
  }

  if (!silent) {
    if (firstError && totalAdded === 0) {
      notice(firstError, "error");
    } else if (addedToListsCount > 0) {
      notice(
        `Se ${addedToListsCount === 1 ? "agregó" : "agregaron"} ${addedToListsCount} ${addedToListsCount === 1 ? "juego nuevo" : "juegos nuevos"} a la lista general (pendiente de publicar).`,
        "success"
      );
    } else if (totalAdded > 0) {
      notice(`Se ${totalAdded === 1 ? "detectó" : "detectaron"} ${totalAdded} ${totalAdded === 1 ? "juego pendiente" : "juegos pendientes"}.`, "success");
    } else {
      notice("Sin novedades: todos los juegos ya están en el catálogo o revisados.", "success");
    }
  }
}

async function loadAndCheckWatchers() {
  if (watchersState.loading) return;
  watchersState.loading = true;
  watchersState.error = "";
  const cached = readWatchersLocalCache();
  if (cached.watchers.length && !watchersState.watchers.length) {
    watchersState.watchers = cached.watchers;
    watchersState.dismissedDefaults = cached.dismissedDefaults;
    if (state) renderGameList();
  }

  try {
    const res = await readProjectWatchers({ pat: getStoredGithubPat() || pat });
    if (!res.missing && Array.isArray(res.data?.watchers)) {
      watchersState.watchers = res.data.watchers.map(normalizeWatcherEntry);
      watchersState.dismissedDefaults = normalizeDismissedDefaults(
        res.data?.dismissedDefaults?.length
          ? res.data.dismissedDefaults
          : cached.dismissedDefaults
      );
      watchersState.loaded = true;
    } else if (cached.watchers.length) {
      watchersState.watchers = cached.watchers;
      watchersState.dismissedDefaults = cached.dismissedDefaults;
      watchersState.loaded = true;
    } else {
      watchersState.watchers = [];
      watchersState.dismissedDefaults = [];
      watchersState.loaded = true;
    }
  } catch (error) {
    watchersState.error = error?.message || "No se pudieron cargar los proyectos monitoreados.";
    if (cached.watchers.length) {
      watchersState.watchers = cached.watchers;
      watchersState.dismissedDefaults = cached.dismissedDefaults;
      watchersState.loaded = true;
    }
  }

  const dismissedSet = new Set(watchersState.dismissedDefaults || []);
  const seedOnlyIds = new Set();
  const includeMissingIds = new Set();
  let defaultsSeeded = false;

  for (const def of DEFAULT_PROJECT_WATCHERS) {
    if (dismissedSet.has(def.id)) continue;
    const defRepoLower = String(def.repoSlug || "").toLowerCase();
    const defSourceLower = String(def.sourceUrl || "").replace(/\/+$/, "").toLowerCase();
    const existingWatcher = watchersState.watchers.find(
      (w) =>
        w.id === def.id ||
        (defRepoLower && String(w.repoSlug || "").toLowerCase() === defRepoLower) ||
        (defSourceLower && String(w.sourceUrl || "").replace(/\/+$/, "").toLowerCase() === defSourceLower)
    );
    if (existingWatcher) {
      if (def.seedMissingOnAdd && !existingWatcher.initialPendingScanned) {
        includeMissingIds.add(existingWatcher.id);
      }
      continue;
    }

    const seeded = normalizeWatcherEntry(def);
    watchersState.watchers.push(seeded);
    defaultsSeeded = true;
    if (def.seedMissingOnAdd) {
      includeMissingIds.add(seeded.id);
    } else {
      seedOnlyIds.add(seeded.id);
      try {
        await checkWatcherForNewEntries(seeded, { seedOnly: true });
      } catch {
        // Keep seeded watcher; user can retry check manually
      }
    }
  }

  if (defaultsSeeded) {
    try {
      await enqueueWatchersSave(true);
    } catch {
      // Local cache already persisted
    }
  }

  watchersState.loading = false;

  if (state) renderGameList();
  if (watchersState.watchers.length > 0) {
    void checkAllWatchers({
      silent: true,
      skipIds: seedOnlyIds,
      includeMissingIds,
    });
  }
}

function findWatcherPortTemplate(watcher) {
  const games = state?.catalog?.games || [];
  const watcherNameKey = normalizeMultiAppKey(watcher?.name);
  const watcherGitea = parseGiteaRepo(watcher?.sourceUrl);
  const multiApp = games.find(
    (g) => isMultiGameAppEntry(g) && (
      (watcherNameKey && normalizeMultiAppKey(g.name).includes(watcherNameKey)) ||
      (g.ports || []).some((p) => doesPortBelongToWatcher(p, watcher))
    )
  );
  const sourcePort = multiApp?.ports?.[0] ||
    games.flatMap((g) => g.ports || []).find((p) => doesPortBelongToWatcher(p, watcher)) ||
    null;

  if (sourcePort) {
    const out = {
      project: String(sourcePort.project || multiApp?.name || watcher.name || "").trim(),
    };
    for (const field of MULTI_APP_SHARED_FIELDS) {
      out[field] = field === "down" || field === "manualCheck" || field === "dualScreen" ? Boolean(sourcePort[field]) : String(sourcePort[field] ?? "");
    }
    if (watcherGitea && String(out.url || "").toLowerCase() !== watcherGitea.repoUrl.toLowerCase()) {
      out.developer = watcherGitea.owner;
      out.url = watcherGitea.repoUrl;
      out.githubRepo = "";
      out.syncProvider = "gitea";
      out.syncTarget = watcherGitea.repoUrl;
      out.link = watcherGitea.host === "codeberg.org" ? "Free (Codeberg)" : "Free (Gitea)";
    }
    return out;
  }

  if (watcherGitea) {
    return {
      project: watcher.name || watcherGitea.repo || "Proyecto",
      developer: watcherGitea.owner,
      version: "",
      lastUpdate: "",
      link: watcherGitea.host === "codeberg.org" ? "Free (Codeberg)" : "Free (Gitea)",
      url: watcherGitea.repoUrl,
      controller: "",
      githubRepo: "",
      syncProvider: "gitea",
      syncTarget: watcherGitea.repoUrl,
      githubStatus: "",
    };
  }

  const repoUrl = watcher.repoSlug
    ? `https://github.com/${watcher.repoSlug}`
    : (watcher.sourceUrl || "");
  const developer = watcher.repoSlug ? watcher.repoSlug.split("/")[0] : "";
  return {
    project: watcher.name || "Proyecto",
    developer,
    version: "",
    lastUpdate: "",
    link: watcher.repoSlug ? "Free (Github)" : "",
    url: repoUrl,
    controller: "",
    githubRepo: watcher.repoSlug || "",
    syncProvider: watcher.repoSlug ? "github" : "",
    syncTarget: watcher.repoSlug || "",
    githubStatus: "",
  };
}

function resolveDefaultPlatformForWatcher(watcher, item = null) {
  const platforms = [
    ...(state?.catalog?.platformOrder || []),
    ...(state?.catalog?.games || []).map((g) => g.platform).filter(Boolean),
  ];
  const norm = (val) => normalizeMultiAppKey(val).replace(/\s+/g, " ").trim();
  const hint = norm(item?.platformHint || "");
  const subtitle = norm(item?.subtitle || "");
  const repoLower = String(watcher?.repoSlug || "").toLowerCase();

  if (hint === "nintendo switch 2" || subtitle.includes("switch 2")) {
    const sw2 = platforms.find((p) => norm(p) === "nintendo switch 2") ||
      platforms.find((p) => norm(p).includes("switch 2"));
    if (sw2) return sw2;
  }
  if (hint === "nintendo switch") {
    const sw = platforms.find((p) => norm(p) === "nintendo switch");
    if (sw) return sw;
  }

  const preferred = String(watcher?.defaultPlatform || "").trim();
  if (preferred) {
    const preferredNorm = norm(preferred);
    const matched = platforms.find((p) => norm(p) === preferredNorm);
    return matched || preferred;
  }

  if (repoLower === "igawa6/peanuts-native" || repoLower === "hidayat077/polar") {
    const sw = platforms.find((p) => norm(p) === "nintendo switch") ||
      platforms.find((p) => norm(p).includes("switch"));
    if (sw) return sw;
  }
  return "";
}

function addDetectedWatcherEntryToCatalog(watcherId, itemKey) {
  const watcher = watchersState.watchers.find((w) => w.id === watcherId);
  const item = watcher?.detectedItems?.find((d) => d.key === itemKey);
  if (!watcher || !item || !state?.catalog?.games) return;

  const cov = buildCatalogCoverageForWatcher(watcher);
  const strippedKey = normalizeWatcherNameKey(item.name, true);
  const existingGame =
    cov.exactGamesByName.get(item.nameKey) ||
    (strippedKey && cov.strippedGamesByName.get(strippedKey)) ||
    null;

  syncEditedMultiAppBeforeSwitch();
  openReportPopoverPortId = "";

  const template = findWatcherPortTemplate(watcher);

  // Consume from detectedItems (key already stays in seenKeys)
  watcher.detectedItems = (watcher.detectedItems || []).filter((d) => d.key !== itemKey);
  void enqueueWatchersSave();

  // Leave dateAdded empty so games/ports added from Multi-Game Apps never flood New Games on the index.
  if (existingGame) {
    const newPort = {
      portId: generateUniquePortId(existingGame),
      ...template,
      files: "",
      dataUrl: "",
      dateAdded: "",
      notes: "",
    };
    if (!Array.isArray(existingGame.ports)) existingGame.ports = [];
    existingGame.ports.unshift(newPort);
    selectedGameRef = existingGame;
    selectedSlug = existingGame.slug;
    activeAdminView = "catalog";
    activeMobilePane = "editor";
    captureActiveMultiAppBaseline(existingGame);
    renderAll();
    updatePublishUi();
    notice(`Port de ${watcher.name} agregado a «${existingGame.name}».`, "success");
    return;
  }

  const platform = resolveDefaultPlatformForWatcher(watcher, item);
  const baseSlug = makeSlug(item.name) || "nuevo-juego";
  let slug = baseSlug;
  let n = 2;
  while (state.catalog.games.some((g) => g.slug === slug)) {
    slug = `${baseSlug}-${n++}`;
  }
  const newGame = {
    name: item.name,
    slug,
    platform,
    platforms: platform ? [platform] : [],
    year: "",
    coverUrl: "",
    genre: "",
    description: "",
    ports: [],
  };
  newGame.ports.push({
    portId: generateUniquePortId(newGame),
    ...template,
    files: "",
    dataUrl: "",
    dateAdded: "",
    notes: "",
  });
  state.catalog.games.unshift(newGame);
  selectedGameRef = newGame;
  selectedSlug = slug;
  activeAdminView = "catalog";
  activeMobilePane = "editor";
  captureActiveMultiAppBaseline(newGame);
  renderAll();
  updatePublishUi();
  notice(`Juego «${newGame.name}» creado con port de ${watcher.name}.`, "success");
}

function renderWatchersSidebarView(q, visibleRows) {
  const listEl = $("game-list");
  if (!listEl) return;

  const query = String(q || "").trim().toLowerCase();
  const allMultiApps = getAllMultiGameApps();
  const pendingByApp = new Map();
  const matchedWatcherIds = new Set();
  const unmatchedRows = [];

  for (const row of visibleRows) {
    const matchedApp = findMultiAppForWatcher(row.watcher, allMultiApps);
    if (matchedApp) {
      matchedWatcherIds.add(row.watcher.id);
      if (!pendingByApp.has(matchedApp)) pendingByApp.set(matchedApp, []);
      pendingByApp.get(matchedApp).push(row);
    } else {
      unmatchedRows.push(row);
    }
  }

  const appCards = allMultiApps
    .map((app) => {
      const pendingRows = pendingByApp.get(app) || [];
      const linkedCount = Number(
        app._isAutoMultiApp
          ? (app._linkedGamesCount || 0)
          : findAssociatedPortsForMultiApp(app, getBaselineKeysForApp(app)).gameCount
      );
      const watcherNames = findWatchersForMultiApp(app).map((w) => w.name);
      return {
        app,
        newCount: pendingRows.length,
        linkedCount,
        pendingRows,
        searchText: [
          app.name,
          app.slug,
          ...watcherNames,
          ...pendingRows.map((r) => r.item.name),
        ].filter(Boolean).join(" ").toLowerCase(),
      };
    })
    .filter((entry) => !query || entry.searchText.includes(query))
    .sort((a, b) =>
      (b.newCount - a.newCount) ||
      String(a.app.name || "").localeCompare(String(b.app.name || ""), "es", { sensitivity: "base" })
    );

  const filteredUnmatched = unmatchedRows.filter(({ watcher, item, existingGame }) => {
    if (!query) return true;
    return [item.name, item.subtitle, item.since, watcher.name, existingGame?.name, existingGame?.platform]
      .join(" ")
      .toLowerCase()
      .includes(query);
  });

  const platformOptions = [...new Set([
    ...(state?.catalog?.platformOrder || []),
    ...(state?.catalog?.games || []).map((g) => g.platform).filter(Boolean),
  ].filter((p) => !isMultiGameAppsPlatform(p)))];

  const headerHtml = `
    <div class="watchers-panel-head">
      <div class="watchers-panel-meta">
        <strong>Novedades</strong>
        <small>${allMultiApps.length} Multi-Game App(s) · ${visibleRows.length} port(s) nuevo(s)</small>
      </div>
      <div class="watchers-head-actions">
        <button type="button" class="button small secondary" data-toggle-add-watcher>${watchersState.addFormOpen ? "Cerrar" : "+ Proyecto"}</button>
        <button type="button" class="button small secondary" data-check-all-watchers ${watchersState.checking ? "disabled" : ""} title="Buscar ports nuevos en los proyectos monitoreados">
          ${watchersState.checking ? "Revisando…" : "↻ Revisar"}
        </button>
      </div>
    </div>
    ${watchersState.error ? `<p class="watchers-error">${esc(watchersState.error)}</p>` : ""}`;

  const addFormHtml = watchersState.addFormOpen ? `
    <form id="add-watcher-form" class="watcher-add-form">
      <label>Nombre del proyecto
        <input name="name" type="text" required placeholder="Ej: Polar, Asterwake, Machlator…">
      </label>
      <label>Repositorio GitHub o URL de lista
        <input name="sourceUrl" type="text" required placeholder="https://github.com/usuario/repo o URL .json/.md">
      </label>
      <label>Plataforma por defecto (opcional)
        <input name="defaultPlatform" type="text" list="watcher-platform-options" placeholder="Ej: PlayStation 2, Nintendo 3DS…">
        <datalist id="watcher-platform-options">${platformOptions.map((p) => `<option value="${esc(p)}">`).join("")}</datalist>
      </label>
      <label class="watcher-check-label">
        <input name="includeMissing" type="checkbox">
        <span>También listar juegos que aún faltan en el catálogo al agregar</span>
      </label>
      <button type="submit" class="button small primary" ${watchersState.checking ? "disabled" : ""}>Agregar proyecto</button>
    </form>` : "";

  const trackedListHtml = watchersState.watchers.length ? `
    <details class="watchers-sources-details">
      <summary>Fuentes monitoreadas (${watchersState.watchers.length})</summary>
      <div class="watchers-sources-list">
        ${watchersState.watchers.map((w) => `
          <div class="watcher-source-row">
            <div class="watcher-source-copy">
              <strong>${esc(w.name)}</strong>
              <small>${esc(w.repoSlug || w.sourceUrl)}${w.lastCheckedAt ? ` · ${esc(formatCommunityTimestamp(w.lastCheckedAt))}` : ""}</small>
              ${w.lastError ? `<small class="watchers-error">${esc(w.lastError)}</small>` : ""}
            </div>
            <div class="watcher-source-actions">
              <button type="button" class="button small secondary" data-check-single-watcher="${esc(w.id)}" ${watchersState.checking ? "disabled" : ""} title="Revisar novedades de ${esc(w.name)}">Revisar</button>
              <button type="button" class="button small quiet" data-scan-missing-watcher="${esc(w.id)}" ${watchersState.checking ? "disabled" : ""} title="Detectar juegos faltantes en el catálogo">Faltantes</button>
              <button type="button" class="watcher-delete-btn" data-remove-watcher="${esc(w.id)}" title="Dejar de monitorear ${esc(w.name)}" aria-label="Eliminar proyecto ${esc(w.name)}">×</button>
            </div>
          </div>`).join("")}
      </div>
    </details>` : "";

  const appsSectionHtml = appCards.length ? `
    <div class="watchers-section-head">
      <span>Multi-Game Apps (${appCards.length})</span>
      ${visibleRows.length > 1 ? `<button type="button" class="link-button danger-link" data-clear-all-detected>Limpiar avisos</button>` : ""}
    </div>
    <div class="watchers-apps-list">
      ${appCards.map(({ app, newCount, linkedCount }) => {
        const isAuto = Boolean(app._isAutoMultiApp);
        const isSelected = app.slug === selectedSlug && activeAdminView === "catalog";
        const subText = `${newCount > 0 ? `${newCount} ${newCount === 1 ? "port nuevo" : "ports nuevos"}` : "Sin novedades"} · ${linkedCount} vinculados${isAuto ? " · Auto" : ""}`;
        return `
          <button type="button" class="watcher-app-card ${isSelected ? "active" : ""} ${newCount > 0 ? "has-new" : ""}" data-open-watcher-app="${esc(app.slug)}" data-open-watcher-auto="${isAuto ? "1" : "0"}">
            <div class="watcher-app-main">
              <strong>${esc(app.name || "Multi-Game App")}</strong>
              <small>${esc(subText)}</small>
            </div>
            <span class="watcher-app-count ${newCount === 0 ? "is-zero" : ""}" title="${newCount > 0 ? `${newCount} ports nuevos detectados` : "Sin ports nuevos"}">${newCount}</span>
          </button>`;
      }).join("")}
    </div>`
    : `<p class="muted">${watchersState.loading ? "Cargando Multi-Game Apps…" : (query ? "Sin coincidencias en Multi-Game Apps." : "Todavía no hay Multi-Game Apps en el catálogo.")}</p>`;

  const unmatchedSectionHtml = filteredUnmatched.length ? `
    <div class="watchers-section-head">
      <span>Otros sin ficha (${filteredUnmatched.length})</span>
    </div>
    <div class="watchers-list">
      ${filteredUnmatched.map(({ watcher, item, existingGame }) => {
        const statusBadge = existingGame
          ? `<span class="watcher-badge is-existing" title="Ya existe en ${esc(existingGame.platform || "sin consola")}">Falta port</span>`
          : `<span class="watcher-badge">Nuevo</span>`;
        const sinceBadge = item.since ? `<span class="watcher-since-badge">v${esc(item.since)}</span>` : "";
        const subParts = [watcher.name, existingGame?.platform || watcher.defaultPlatform || "", item.subtitle || ""].filter(Boolean);
        return `
          <div class="watcher-item-card">
            <div class="watcher-item-main">
              <div class="watcher-item-title-row">
                <strong>${esc(item.name)}</strong>
                <span class="watcher-item-badges">${sinceBadge}${statusBadge}</span>
              </div>
              <small>${esc(subParts.join(" · "))}</small>
            </div>
            <div class="watcher-item-actions">
              <button type="button" class="button small watcher-add-btn" data-add-detected-entry="${esc(watcher.id)}" data-item-key="${esc(item.key)}">${existingGame ? "+ Port" : "+ Juego"}</button>
              <button type="button" class="watcher-delete-btn" data-dismiss-detected-entry="${esc(watcher.id)}" data-item-key="${esc(item.key)}" title="Eliminar aviso" aria-label="Eliminar ${esc(item.name)}">×</button>
            </div>
          </div>`;
      }).join("")}
    </div>` : "";

  listEl.innerHTML = `<div class="watchers-sidebar-panel">${headerHtml}${addFormHtml}${trackedListHtml}${appsSectionHtml}${unmatchedSectionHtml}</div>`;
}

let catalogListCache = null;
let searchDebounceTimer = null;

function buildSearchTextForEntry(entry) {
  const parts = [
    entry.name,
    entry.slug,
    entry.platform,
    ...(entry.platforms || []),
  ];
  for (const port of entry.ports || []) {
    parts.push(
      port.project,
      port.developer,
      port.portId,
      port.url,
      port.githubRepo,
      ...(port.platforms || [])
    );
  }
  return parts.filter(Boolean).join(" ").toLowerCase();
}

function rebuildCatalogListCache() {
  const games = state?.catalog?.games || [];
  const platforms = [
    ...new Set([
      ...(state?.catalog?.platformOrder || []),
      ...games.map((g) => g.platform).filter(Boolean),
    ]),
  ];
  const alertCtx = buildAlertContext();
  const alertsBySlug = new Map();
  let alertGamesCount = 0;
  let totalPorts = 0;
  const gameMeta = new Map();

  for (const game of games) {
    const gameAlerts = getGameAlerts(game, alertCtx);
    alertsBySlug.set(game.slug, gameAlerts);
    if (gameAlerts.length > 0) alertGamesCount++;
    const portCount = (game.ports || []).length;
    totalPorts += portCount;
    const synced = gameSyncStatus(game);
    const hasUnsynced = gameHasUnsyncedPorts(game);
    const hasManualCheck = (game.ports || []).some((p) => Boolean(p?.manualCheck));
    const extraPlatCount = Math.max(0, computeGamePlatformsList(game).length - 1);
    gameMeta.set(game, {
      searchText: buildSearchTextForEntry(game),
      synced,
      hasUnsynced,
      hasManualCheck,
      extraPlatCount,
      portCount,
      hasAlerts: gameAlerts.length > 0,
    });
  }

  const { dirtySlugs } = computePendingChanges();
  const autoMultiApps = buildAutoGeneratedMultiGameApps(games);
  for (const app of autoMultiApps) {
    gameMeta.set(app, {
      searchText: buildSearchTextForEntry(app),
      synced: gameSyncStatus(app),
      hasUnsynced: gameHasUnsyncedPorts(app),
      hasManualCheck: false,
      extraPlatCount: 0,
      portCount: (app.ports || []).length,
      hasAlerts: false,
    });
  }

  catalogListCache = {
    games,
    platforms,
    alertCtx,
    alertsBySlug,
    alertGamesCount,
    dirtySlugs,
    autoMultiApps,
    totalPorts,
    gameMeta,
  };
  return catalogListCache;
}

function renderGameList({ useSearchCache = false } = {}) {
  const searchEl = $("search");
  const clearSearchEl = $("clear-search");
  if (clearSearchEl && searchEl) {
    clearSearchEl.hidden = !searchEl.value;
  }
  const q = (searchEl?.value || "").trim().toLowerCase();
  const mode = activeSyncFilter;
  const isFiltering = Boolean(q) || mode !== "all";

  const cache = (useSearchCache && catalogListCache) ? catalogListCache : rebuildCatalogListCache();
  const {
    games,
    platforms,
    alertsBySlug,
    alertGamesCount,
    dirtySlugs,
    autoMultiApps,
    totalPorts,
    gameMeta,
  } = cache;

  const alertsCountEl = $("alerts-filter-count");
  if (alertsCountEl) {
    alertsCountEl.textContent = String(alertGamesCount);
    alertsCountEl.hidden = alertGamesCount === 0;
  }

  const visibleUpdates = useSearchCache && activeSyncFilter !== "updates"
    ? null
    : refreshWatchersFilterCount();

  if (!useSearchCache || activeSyncFilter === "updates") {
    syncNavCounts({
      catalogCount: games.length,
      alertsCount: alertGamesCount,
      updatesCount: visibleUpdates ? visibleUpdates.length : undefined,
    });
  }

  if (mode === "updates") {
    const updatesList = visibleUpdates || refreshWatchersFilterCount();
    $("catalog-count").textContent = `${updatesList.length} novedad(es) · ${watchersState.watchers.length} proyecto(s)`;
    renderWatchersSidebarView(q, updatesList);
    return;
  }

  const filtered = [];
  for (const game of games) {
    const meta = gameMeta.get(game);
    if (!meta) continue;
    if (mode === "synced" && !meta.synced) continue;
    if (mode === "unsynced" && !meta.hasUnsynced) continue;
    if (mode === "alerts" && !meta.hasAlerts) continue;
    if (q && !meta.searchText.includes(q)) continue;
    filtered.push(game);
  }

  const filteredAutoApps = [];
  for (const app of autoMultiApps) {
    const meta = gameMeta.get(app);
    if (!meta) continue;
    if (mode === "synced" && !meta.synced) continue;
    if (mode === "unsynced" && !meta.hasUnsynced) continue;
    if (mode === "alerts") continue;
    if (q && !meta.searchText.includes(q)) continue;
    filteredAutoApps.push(app);
  }

  const allPlatformsSet = new Set(platforms);
  for (const g of filtered) {
    if (g.platform) allPlatformsSet.add(g.platform);
  }
  if (filteredAutoApps.length > 0 || filtered.some((g) => isMultiGameAppEntry(g))) {
    allPlatformsSet.add("Multi-Game Apps");
  }

  const entriesByPlatform = new Map();
  const getEntriesForPlatform = (platform) => {
    if (entriesByPlatform.has(platform)) return entriesByPlatform.get(platform);
    let entries;
    if (isMultiGameAppsPlatform(platform)) {
      const explicitTagged = filtered.filter((game) => isMultiGameAppEntry(game));
      entries = [...explicitTagged, ...filteredAutoApps].sort((a, b) => {
        if (mode === "alerts") {
          return (alertsBySlug.get(b.slug)?.length || 0) - (alertsBySlug.get(a.slug)?.length || 0);
        }
        return Number(Boolean(gameMeta.get(a)?.synced)) - Number(Boolean(gameMeta.get(b)?.synced)) ||
          String(a.name || "").localeCompare(String(b.name || ""), "es", { sensitivity: "base" });
      });
    } else {
      entries = filtered
        .filter((game) => game.platform === platform)
        .sort((a, b) => {
          if (mode === "alerts") {
            return (alertsBySlug.get(b.slug)?.length || 0) - (alertsBySlug.get(a.slug)?.length || 0);
          }
          return Number(Boolean(gameMeta.get(a)?.synced)) - Number(Boolean(gameMeta.get(b)?.synced));
        });
    }
    entriesByPlatform.set(platform, entries);
    return entries;
  };

  $("catalog-count").textContent = `${filtered.length} / ${games.length} juegos · ${totalPorts} ports`;
  const orderedPlatforms = [...allPlatformsSet]
    .filter((platform) => !isFiltering || getEntriesForPlatform(platform).length > 0);

  const renderPlatform = (platform) => {
    const entries = getEntriesForPlatform(platform);
    // Auto-expand matching accordions while searching without mutating openPlatforms.
    const isOpen = Boolean(q) || openPlatforms.has(platform);
    return `<div class="platform-accordion-wrap">
      <details class="platform-accordion" data-platform-accordion="${esc(platform)}" ${isOpen ? "open" : ""}>
        <summary><span class="platform-accordion-title">${esc(platform)}</span><span class="platform-summary-meta">${entries.length} ${isMultiGameAppsPlatform(platform) ? "apps" : "juegos"}</span></summary>
        <div class="platform-accordion-content">
          ${entries.map((game) => {
            const isAutoApp = Boolean(game._isAutoMultiApp);
            const meta = gameMeta.get(game) || { synced: false, hasManualCheck: false, extraPlatCount: 0, portCount: 0 };
            const gameAlerts = isAutoApp ? [] : (alertsBySlug.get(game.slug) || []);
            const isDirty = !isAutoApp && dirtySlugs.has(game.slug);
            const hasDanger = gameAlerts.some((a) => a.level === "danger");
            const alertBadge = gameAlerts.length
              ? `<span class="game-item-alert ${hasDanger ? "" : "is-warn"}" title="${esc(gameAlerts.map((a) => a.detail).join(" | "))}">${esc(gameAlerts.length === 1 ? gameAlerts[0].short : `${gameAlerts.length} alertas`)}</span>`
              : "";
            const autoBadge = isAutoApp ? `<span class="game-item-manual" title="Generada automáticamente por proyecto compartido en ${game._linkedGamesCount} juegos">Auto</span>` : "";
            const localBadge = isDirty ? `<span class="game-item-local" title="Cambios sin publicar">Local</span>` : "";
            const manualBadge = !isAutoApp && meta.hasManualCheck ? `<span class="game-item-manual" title="Marcado para revisión manual de actualizaciones">Manual</span>` : "";
            const extraPlatText = meta.extraPlatCount > 0 ? ` · +${meta.extraPlatCount} plat.` : "";
            const subMeta = isAutoApp
              ? `${meta.synced ? "Sync" : "No sync"} · ${game._linkedGamesCount} juegos vinculados`
              : `${meta.synced ? "Sync" : "No sync"} · ${meta.portCount} ports${extraPlatText}`;
            const selectAttr = isAutoApp ? `data-select-auto-app="${esc(game.slug)}"` : `data-select-game="${esc(game.slug)}"`;
            return `<button type="button" class="game-item ${game.slug === selectedSlug ? "active" : ""}" ${selectAttr}><div class="game-item-head"><strong>${esc(game.name || "Sin nombre")}</strong><span class="game-item-badges">${localBadge}${autoBadge}${manualBadge}${alertBadge}</span></div><small><span class="sync-dot ${meta.synced ? "is-synced" : ""}"></span>${subMeta}</small></button>`;
          }).join("") || '<p class="muted">No hay juegos en esta plataforma.</p>'}
        </div>
      </details>
      <button type="button" class="platform-add-btn category-add-outside" data-add-port-platform="${esc(platform)}" title="Agregar juego en ${esc(platform)}">+ Juego</button>
    </div>`;
  };

  const grouped = new Map(ADMIN_PLATFORM_GROUP_ORDER.map((group) => [group, []]));
  for (const platform of orderedPlatforms) {
    const group = getAdminPlatformGroup(platform);
    if (!grouped.has(group)) grouped.set(group, []);
    grouped.get(group).push(platform);
  }
  const sectionsHtml = [...grouped.entries()]
    .filter(([, groupPlatforms]) => groupPlatforms.length > 0)
    .map(([group, groupPlatforms]) => `<section class="admin-maker-group"><h3>${esc(group)}</h3>${groupPlatforms.map(renderPlatform).join("")}</section>`)
    .join("");
  $("game-list").innerHTML = sectionsHtml || '<p class="muted">No hay resultados.</p>';
}

function detectMetadataSource(rawUrl) {
  let url;
  try { url = new URL(rawUrl); } catch { throw new Error("El enlace no es una URL válida."); }
  const rawHost = url.hostname.toLowerCase();
  const host = rawHost.startsWith("www.") ? rawHost.slice(4) : rawHost;
  if (host === "store.steampowered.com" || host === "steamcommunity.com") return "steam";
  if (host === "launchbox-app.com" || host.endsWith(".launchbox-app.com")) return "launchbox";
  if (host === "itch.io" || host.endsWith(".itch.io")) return "itch";
  if (host === "myabandonware.com" || host.endsWith(".myabandonware.com")) return "myabandonware";
  if (host === "dedomil.net" || host.endsWith(".dedomil.net")) return "dedomil";
  if (host === "javagames.cc" || host.endsWith(".javagames.cc")) return "javagames";
  throw new Error("No reconozco el sitio. Usá un enlace de Steam, LaunchBox, itch.io, My Abandonware, Dedomil o JavaGames.cc.");
}
function getPortRepoStatusMeta(port) {
  if (port?.down) {
    return String(port?.mirrorUrl || "").trim()
      ? { cls: "down", label: "Down · Mirror" }
      : { cls: "down", label: "Down" };
  }
  const rawStatus = String(port?.githubStatus || "").trim().toLowerCase();
  if (rawStatus === "down") {
    return { cls: "down", label: "Caído" };
  }
  if (rawStatus === "moved") {
    return { cls: "moved", label: "Movido" };
  }
  if (rawStatus === "ok" || (port?.syncProvider && port?.syncTarget)) {
    return { cls: "ok", label: "Activo" };
  }
  return { cls: "", label: "Sin verificar" };
}
function getAdminGroupedPlatforms() {
  const platforms = [...new Set([
    ...(state?.catalog?.platformOrder || []),
    ...(state?.catalog?.games || []).flatMap((g) => [g?.platform, ...(Array.isArray(g?.platforms) ? g.platforms : [])]).filter(Boolean),
  ])];
  const groupedPlatforms = new Map(ADMIN_PLATFORM_GROUP_ORDER.map(group => [group, []]));
  for (const p of platforms) {
    const group = getAdminPlatformGroup(p);
    if (!groupedPlatforms.has(group)) groupedPlatforms.set(group, []);
    groupedPlatforms.get(group).push(p);
  }
  return { platforms, groupedPlatforms };
}

function renderGamePlatformsEditor(game, groupedPlatforms = getAdminGroupedPlatforms().groupedPlatforms) {
  const host = $("game-extra-platforms");
  if (!host) return;
  if (!game) {
    host.innerHTML = "";
    return;
  }
  const extras = getGameExtraPlatforms(game);
  const usedKeys = new Set(normalizePortPlatformList(extras, game.platform).map((p) => p.toLowerCase()));
  const optionsHtml = [...groupedPlatforms.entries()]
    .map(([group, list]) => {
      const available = list.filter((p) => !usedKeys.has(p.toLowerCase()));
      if (!available.length) return "";
      return `<optgroup label="${esc(group)}">${available.map((p) => `<option value="${esc(p)}">${esc(p)}</option>`).join("")}</optgroup>`;
    })
    .join("");
  host.classList.toggle("has-chips", extras.length > 0);
  host.innerHTML = `
    <div class="game-platforms-editor-row">
      <div class="game-platforms-chips">
        ${extras.length
          ? extras.map((plat) => `<span class="game-platform-chip">${esc(plat)} <button type="button" class="game-platform-chip-remove" data-remove-game-platform="${esc(plat)}" aria-label="Quitar ${esc(plat)}" title="Quitar ${esc(plat)}">×</button></span>`).join("")
          : `<span class="game-platforms-empty-hint">Otras plataformas compatibles</span>`}
      </div>
      <select id="game-add-platform-select" class="game-platform-add-select" aria-label="Agregar plataforma compatible">
        <option value="">＋ Agregar otra…</option>
        ${optionsHtml}
        <option value="__add_new__">＋ Nueva plataforma…</option>
      </select>
    </div>
  `;
}

function renderEditor() {
  const game = currentGame();
  $("empty-state").hidden = Boolean(game);
  $("game-form").hidden = !game;
  if (!game) {
    renderGamePlatformsEditor(null);
    renderEditorAlerts();
    renderMultiAppBanner();
    renderMultiAppCompatEditor();
    return;
  }
  $("editor-title").textContent = game.name || "Nuevo juego";
  renderEditorAlerts();
  renderMultiAppBanner();
  renderMultiAppCompatEditor();
  const form = $("game-form");
  for (const key of ["name","slug","platform","year","genre","coverUrl","description"]) {
    const field = form.elements.namedItem(key);
    if (field) field.value = game[key] ?? "";
  }
  const metadataUrl = game.steamUrl || game.launchboxUrl || game.itchUrl || "";
  $("metadata-url").value = metadataUrl;
  $("metadata-url").dataset.source = game.steamUrl ? "steam" : game.launchboxUrl ? "launchbox" : game.itchUrl ? "itch" : "";
  renderCoverPreview(game.coverUrl);
  $("port-count").textContent = (game.ports || []).length + " ports";
  const platformSelect = form.elements.namedItem("platform");
  const { platforms, groupedPlatforms } = getAdminGroupedPlatforms();
  platformSelect.innerHTML = [...groupedPlatforms.entries()]
    .filter(([, list]) => list.length > 0)
    .map(([group, list]) => `<optgroup label="${esc(group)}">${list.map(p=>`<option value="${esc(p)}">${esc(p)}</option>`).join("")}</optgroup>`)
    .join("")
    + '<option value="__add_new__">＋ Agregar nueva plataforma…</option>';
  if (game.platform && !platforms.includes(game.platform)) platformSelect.insertAdjacentHTML("afterbegin",`<option value="${esc(game.platform)}">${esc(game.platform)}</option>`);
  platformSelect.value = game.platform || "";
  renderGamePlatformsEditor(game, groupedPlatforms);
  $("ports-list").innerHTML = (game.ports || []).map((port, i) => {
    const repoStatus = getPortRepoStatusMeta(port);
    const openUrl = resolvePortOpenUrl(port);
    const isDownChecked = Boolean(port.down);
    const isManualChecked = Boolean(port.manualCheck);
    const isDualScreenChecked = Boolean(port.dualScreen);
    const mirrorOpenUrl = resolveHttpUrl(port.mirrorUrl);
    const isRepoDown = isDownChecked || isRepoDownPortLabel(port.link);
    return `
    <article class="port-card" data-port-card="${i}">
      <div class="port-head">
        <strong>Port ${i + 1} · ${esc(port.project || "Sin proyecto")}</strong>
        <div class="port-head-badges">
          <span class="port-reports-slot" data-port-reports="${i}">${renderPortReportsHtml(port)}</span>
          <span class="gh-badge ${repoStatus.cls}" title="Estado del repositorio">${esc(repoStatus.label)}</span>
        </div>
      </div>
      <div class="port-source-row">${portField(i,"url","Enlace del port",port.url,"url")}<button type="button" class="button secondary" data-inspect-port="${i}">Obtener datos del enlace</button></div>
      <div class="port-mirror-row" data-port-mirror-row ${isDownChecked ? "" : "hidden"}>
        <label>Enlace del mirror<input type="url" data-port-index="${i}" data-port-field="mirrorUrl" value="${esc(port.mirrorUrl || "")}" placeholder="https://... (mirror de respaldo)"></label>
        <a class="button secondary port-mirror-open-link${mirrorOpenUrl ? "" : " is-disabled"}" data-open-mirror="${i}"${mirrorOpenUrl ? ` href="${esc(mirrorOpenUrl)}" target="_blank" rel="noopener noreferrer"` : ' aria-disabled="true" tabindex="-1"'} title="${esc(mirrorOpenUrl || "Agregá un enlace de mirror para abrirlo")}">Abrir mirror ↗</a>
      </div>
      <div class="port-fields">
        ${portField(i,"project","Proyecto",port.project)}
        ${portField(i,"link","Etiqueta de URL",port.link)}
        ${portField(i,"developer","Desarrollador",port.developer)}
        ${portField(i,"version","Versión",port.version)}
        ${portField(i,"lastUpdate","Última actualización",port.lastUpdate)}
        ${portField(i,"files","Archivos de juego",port.files)}
        ${portField(i,"dataUrl","URL de archivos",port.dataUrl,"url")}
        ${portField(i,"notes","Notas",port.notes,"textarea",true)}
      </div>
      <details class="port-data-details"><summary>ID y fecha de alta</summary><div class="port-fields">
        ${portField(i,"portId","ID",port.portId)}
        ${portField(i,"dateAdded","Fecha de alta",port.dateAdded)}
      </div></details>
      <div class="port-card-footer">
        <button type="button" class="button small danger-button" data-remove-port="${i}">Eliminar port</button>
        <a class="button small secondary port-open-link${isRepoDown ? " is-repo-down" : ""}${openUrl ? "" : " is-disabled"}" data-open-port="${i}"${openUrl ? ` href="${esc(openUrl)}" target="_blank" rel="noopener noreferrer"` : ' aria-disabled="true" tabindex="-1"'} title="${esc(openUrl || "Agregá un enlace del port para abrirlo")}">Abrir port ↗</a>
        <button type="button" class="button small secondary" data-sync-game="${i}" title="Sincronizar este juego desde sus fuentes (GitHub, GitLab o Play Store)">Sync</button>
        <label class="port-down-toggle${isDownChecked ? " is-checked" : ""}" title="Marcar este proyecto como caído y habilitar un enlace mirror">
          <input type="checkbox" data-port-index="${i}" data-port-field="down" ${isDownChecked ? "checked" : ""}>
          <span>Down</span>
        </label>
        <label class="port-manual-toggle${isManualChecked ? " is-checked" : ""}" title="Marcar este port para revisar actualizaciones manualmente">
          <input type="checkbox" data-port-index="${i}" data-port-field="manualCheck" ${isManualChecked ? "checked" : ""}>
          <span>Manual</span>
        </label>
        <label class="port-dual-screen-toggle${isDualScreenChecked ? " is-checked" : ""}" title="Marcar este port como compatible con doble pantalla (Dual Screen)">
          <input type="checkbox" data-port-index="${i}" data-port-field="dualScreen" ${isDualScreenChecked ? "checked" : ""}>
          <span>Dual Screen</span>
        </label>
      </div>
    </article>`;
  }).join("") || '<p class="muted">Esta ficha todavía no tiene ports.</p>';
}

function resolveHttpUrl(rawValue) {
  const rawUrl = String(rawValue || "").trim();
  if (!rawUrl) return "";
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.href;
    }
  } catch {
    return "";
  }
  return "";
}

function resolvePortOpenUrl(port) {
  const direct = resolveHttpUrl(port?.url);
  if (direct) return direct;
  const repo = String(port?.githubRepo || "").trim();
  if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) {
    return `https://github.com/${repo}`;
  }
  return "";
}

function isRepoDownPortLabel(value) {
  return /\b(?:repo|app)\s*down\b/i.test(String(value ?? "").trim());
}

function syncPortOpenLink(card) {
  if (!card) return;
  const index = Number(card.dataset.portCard);
  const urlInput = card.querySelector('[data-port-field="url"]');
  const linkLabelInput = card.querySelector('[data-port-field="link"]');
  const downInput = card.querySelector('[data-port-field="down"]');
  const mirrorInput = card.querySelector('[data-port-field="mirrorUrl"]');
  const port = currentGame()?.ports?.[index] || {};
  const isDownChecked = downInput ? Boolean(downInput.checked) : Boolean(port.down);
  const mirrorVal = mirrorInput ? mirrorInput.value : port.mirrorUrl;

  const linkEl = card.querySelector("[data-open-port]");
  if (linkEl) {
    const openUrl = resolvePortOpenUrl({
      ...port,
      url: urlInput ? urlInput.value : port.url,
    });
    const isRepoDown = isDownChecked || isRepoDownPortLabel(linkLabelInput ? linkLabelInput.value : port.link);
    linkEl.classList.toggle("is-repo-down", isRepoDown);
    if (openUrl) {
      linkEl.href = openUrl;
      linkEl.target = "_blank";
      linkEl.rel = "noopener noreferrer";
      linkEl.classList.remove("is-disabled");
      linkEl.removeAttribute("aria-disabled");
      linkEl.removeAttribute("tabindex");
      linkEl.title = openUrl;
    } else {
      linkEl.removeAttribute("href");
      linkEl.removeAttribute("target");
      linkEl.removeAttribute("rel");
      linkEl.classList.add("is-disabled");
      linkEl.setAttribute("aria-disabled", "true");
      linkEl.setAttribute("tabindex", "-1");
      linkEl.title = "Agregá un enlace del port para abrirlo";
    }
  }

  const mirrorLinkEl = card.querySelector("[data-open-mirror]");
  if (mirrorLinkEl) {
    const mirrorOpenUrl = resolveHttpUrl(mirrorVal);
    if (mirrorOpenUrl) {
      mirrorLinkEl.href = mirrorOpenUrl;
      mirrorLinkEl.target = "_blank";
      mirrorLinkEl.rel = "noopener noreferrer";
      mirrorLinkEl.classList.remove("is-disabled");
      mirrorLinkEl.removeAttribute("aria-disabled");
      mirrorLinkEl.removeAttribute("tabindex");
      mirrorLinkEl.title = mirrorOpenUrl;
    } else {
      mirrorLinkEl.removeAttribute("href");
      mirrorLinkEl.removeAttribute("target");
      mirrorLinkEl.removeAttribute("rel");
      mirrorLinkEl.classList.add("is-disabled");
      mirrorLinkEl.setAttribute("aria-disabled", "true");
      mirrorLinkEl.setAttribute("tabindex", "-1");
      mirrorLinkEl.title = "Agregá un enlace de mirror para abrirlo";
    }
  }

  const badgeEl = card.querySelector(".port-head .gh-badge");
  if (badgeEl) {
    const meta = getPortRepoStatusMeta({
      ...port,
      down: isDownChecked,
      mirrorUrl: mirrorVal,
    });
    badgeEl.className = `gh-badge ${meta.cls}`.trim();
    badgeEl.textContent = meta.label;
  }
}

const SUGGEST_FIELDS = new Set(["link", "developer", "files"]);
let suggestCloseTimers = new WeakMap();

function normalizeSuggestText(value) {
  return String(value ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

function isValidSuggestionValue(value) {
  const trimmed = String(value ?? "").trim();
  if (!trimmed) return false;
  if (/^[-–—_.]+$/.test(trimmed)) return false;
  return true;
}

function getFieldSuggestionPools() {
  const buckets = new Map();
  for (const field of SUGGEST_FIELDS) buckets.set(field, new Map());
  for (const game of state?.catalog?.games || []) {
    for (const port of game?.ports || []) {
      for (const field of SUGGEST_FIELDS) {
        const raw = String(port?.[field] ?? "").trim();
        if (!isValidSuggestionValue(raw)) continue;
        const key = raw.toLowerCase();
        const fieldMap = buckets.get(field);
        let entry = fieldMap.get(key);
        if (!entry) {
          entry = { total: 0, variants: new Map() };
          fieldMap.set(key, entry);
        }
        entry.total += 1;
        entry.variants.set(raw, (entry.variants.get(raw) || 0) + 1);
      }
    }
  }
  const pools = new Map();
  for (const [field, fieldMap] of buckets.entries()) {
    const items = [];
    for (const entry of fieldMap.values()) {
      let bestValue = "";
      let bestCount = -1;
      for (const [variant, count] of entry.variants.entries()) {
        if (count > bestCount) {
          bestValue = variant;
          bestCount = count;
        }
      }
      items.push({
        value: bestValue,
        norm: normalizeSuggestText(bestValue),
        count: entry.total,
      });
    }
    items.sort((a, b) => b.count - a.count || a.value.localeCompare(b.value, "es"));
    pools.set(field, items);
  }
  return pools;
}

function getTopSuggestions(field, rawQuery, limit = 3) {
  if (!SUGGEST_FIELDS.has(field)) return [];
  const pool = getFieldSuggestionPools().get(field) || [];
  if (!pool.length) return [];
  const trimmedRaw = String(rawQuery ?? "").trim();
  const query = normalizeSuggestText(trimmedRaw);
  if (!query) return pool.slice(0, limit);
  const startsWith = [];
  const contains = [];
  for (const item of pool) {
    if (item.value === trimmedRaw) continue;
    if (item.norm.startsWith(query)) {
      startsWith.push(item);
    } else if (item.norm.includes(query)) {
      contains.push(item);
    }
  }
  return [...startsWith, ...contains].slice(0, limit);
}

function closeSuggestMenus(exceptWrap = null) {
  const container = $("ports-list");
  if (!container) return;
  container.querySelectorAll(".field-suggest-wrap").forEach((wrap) => {
    if (exceptWrap && wrap === exceptWrap) return;
    const menu = wrap.querySelector(".suggest-menu");
    const input = wrap.querySelector("[data-port-field]");
    if (menu) {
      menu.hidden = true;
      menu.innerHTML = "";
    }
    if (input) input.setAttribute("aria-expanded", "false");
  });
}

function renderSuggestMenuForInput(input) {
  const wrap = input?.closest(".field-suggest-wrap");
  const menu = wrap?.querySelector(".suggest-menu");
  if (!wrap || !menu) return;
  const field = input.dataset.portField;
  const items = getTopSuggestions(field, input.value, 3);
  if (!items.length) {
    menu.hidden = true;
    menu.innerHTML = "";
    input.setAttribute("aria-expanded", "false");
    return;
  }
  menu.innerHTML = items
    .map(
      (item) =>
        `<button type="button" class="suggest-option" role="option" data-suggest-value="${esc(item.value)}"><span class="suggest-option-text">${esc(item.value)}</span><span class="suggest-option-count">${item.count}</span></button>`
    )
    .join("");
  menu.hidden = false;
  input.setAttribute("aria-expanded", "true");
}

function applySuggestionToInput(input, value) {
  if (!input) return;
  input.value = value;
  if (input.dataset.portField === "link") {
    syncPortOpenLink(input.closest("[data-port-card]"));
  }
  closeSuggestMenus();
  readDraft();
  updatePublishUi();
}

function portField(i, key, label, value, type = "text", wide = false) {
  const useSuggest = type !== "textarea" && SUGGEST_FIELDS.has(key);
  const control = type === "textarea"
    ? `<textarea data-port-index="${i}" data-port-field="${key}" rows="2">${esc(value)}</textarea>`
    : `<input type="${type}" data-port-index="${i}" data-port-field="${key}" value="${esc(value)}"${useSuggest ? ' autocomplete="off" aria-autocomplete="list" aria-expanded="false"' : ""}>`;
  if (useSuggest) {
    return `<label class="${wide ? "wide" : ""}">${label}<div class="field-suggest-wrap">${control}<div class="suggest-menu" role="listbox" hidden></div></div></label>`;
  }
  return `<label class="${wide ? "wide" : ""}">${label}${control}</label>`;
}
function readDraft({ promoteAuto = false } = {}) {
  const game = currentGame();
  if (!game) return null;
  if (promoteAuto && game._isAutoMultiApp) {
    promoteVirtualMultiApp(game);
  }
  selectedGameRef = game;
  const form = $("game-form");
  const prevPrimaryKey = String(game.platform || "").trim().toLowerCase();
  const prevExtras = getGameExtraPlatforms(game);
  for (const key of ["name","slug","platform","year","genre","coverUrl","description"]) {
    const rawVal = String(form.elements.namedItem(key)?.value || "").trim();
    if (key === "platform" && rawVal === "__add_new__") continue;
    game[key] = rawVal;
  }
  const nextPrimaryKey = String(game.platform || "").trim().toLowerCase();
  if (!game.slug) game.slug = makeSlug(game.name);
  if (game.slug) selectedSlug = game.slug;
  game.ports = [...$("ports-list").querySelectorAll("[data-port-card]")].map((card) => {
    const index = Number(card.dataset.portCard);
    const existing = game.ports[index] || {};
    const next = { ...existing };
    card.querySelectorAll("[data-port-field]").forEach((field) => {
      if (field.type === "checkbox") {
        next[field.dataset.portField] = Boolean(field.checked);
      } else {
        next[field.dataset.portField] = field.value.trim();
      }
    });
    delete next.platforms;
    delete next.year;
    delete next.works;
    if (!next.portId) next.portId = generateUniquePortId(game);
    return next;
  });
  const keptExtras = prevPrimaryKey && nextPrimaryKey !== prevPrimaryKey
    ? prevExtras.filter((label) => label.toLowerCase() !== prevPrimaryKey)
    : prevExtras;
  game.platforms = normalizePortPlatformList(keptExtras, game.platform);
  if (!game._isAutoMultiApp) {
    ensureUniqueCatalogPortIds();
  }
  return game;
}
async function loadState({ ignoreLocalDraft = false } = {}) {
  const result = await readAdminCatalogState();
  const remoteState = normalizeState(result.state);
  remoteStateSha = String(result.sha || "");
  capturePublishedBaseline(remoteState.catalog, remoteState.lastSync);
  pendingCoversMap.clear();
  repoCoverPreviewCache.clear();

  let activeState = remoteState;
  hasLocalDraftSaved = false;
  lastSavedDraftSnapshot = canonicalizeCatalog(remoteState.catalog);

  if (!ignoreLocalDraft) {
    const draft = await readLocalDraftRecord();
    if (draft?.state?.catalog) {
      const candidate = normalizeState(draft.state);
      const sameSyncRun =
        Boolean(candidate?.lastSync?.at) &&
        candidate.lastSync.at === remoteState?.lastSync?.at;
      const lastSyncDiffers =
        sameSyncRun &&
        serializeLastSyncPorts(candidate.lastSync) !== serializeLastSyncPorts(remoteState.lastSync);
      const differsFromRemote =
        canonicalizeCatalog(candidate.catalog) !== canonicalizeCatalog(remoteState.catalog) ||
        lastSyncDiffers;
      if (differsFromRemote) {
        const sameRemoteBase = !draft.baseSha || draft.baseSha === remoteStateSha;
        const shouldRestore = sameRemoteBase || confirm(
          "Tenés un borrador local sin publicar, pero el catálogo en GitHub cambió desde entonces. ¿Querés conservar tu borrador local?"
        );
        if (shouldRestore) {
          if (!sameSyncRun && remoteState.lastSync) {
            candidate.lastSync = remoteState.lastSync;
          }
          activeState = candidate;
          hasLocalDraftSaved = true;
          lastSavedDraftSnapshot = canonicalizeCatalog(candidate.catalog);
          await loadPendingCoversIntoMemory();
          setTimeout(() => {
            notice("Se restauró tu borrador local pendiente de publicar.", "success");
          }, 50);
        } else {
          await clearLocalDraftRecord();
          await clearPendingCoversStorage();
        }
      } else {
        await clearLocalDraftRecord();
        await clearPendingCoversStorage();
      }
    } else {
      await clearPendingCoversStorage();
    }
  } else {
    await clearPendingCoversStorage();
  }

  state = activeState;
  selectedGameRef = state.catalog.games[0] || null;
  selectedSlug = selectedGameRef?.slug || "";
  captureActiveMultiAppBaseline(selectedGameRef);
  renderAll();
  void refreshPendingLinkReports();
  void loadAndCheckWatchers();
}
async function handleLoginSubmit() {
  if (busy) return;
  $("login-message").textContent = "";
  if (loginMode === "unlock") {
    const password = $("admin-password").value;
    if (!password) {
      $("login-message").textContent = "Ingresá tu contraseña.";
      $("admin-password").focus();
      return;
    }
    setBusy(true, "Descifrando y verificando acceso en GitHub…");
    $("login-submit").textContent = "Verificando acceso…";
    let unlockedResult = null;
    try {
      unlockedResult = await unlockGithubVaultWithPassword(password);
      pat = getStoredGithubPat();
    } catch (error) {
      lockGithubSession();
      pat = "";
      setBusy(false);
      showLogin(error.message || "No se pudo desbloquear el acceso.");
      return;
    }

    try {
      $("login-submit").textContent = "Cargando catálogo…";
      await loadState();
      $("admin-password").value = "";
      showAdmin();
      notice("Conectado como " + (unlockedResult.user?.login || "administrador") + ".", "success");
    } catch (error) {
      lockGithubSession();
      pat = "";
      showLogin("Acceso verificado, pero falló la carga del catálogo: " + (error.message || "error desconocido"));
    } finally {
      setBusy(false);
    }
    return;
  }

  const rawPat = $("github-pat").value.trim();
  const password = $("setup-password").value;
  const confirmPassword = $("setup-password-confirm").value;
  if (!useLegacyMigrationPat && !rawPat) {
    $("login-message").textContent = "Ingresá tu GitHub Fine-grained PAT.";
    $("github-pat").focus();
    return;
  }
  if (password.length < 8) {
    $("login-message").textContent = "La contraseña debe tener al menos 8 caracteres.";
    $("setup-password").focus();
    return;
  }
  if (password !== confirmPassword) {
    $("login-message").textContent = "Las contraseñas no coinciden.";
    $("setup-password-confirm").focus();
    return;
  }

  setBusy(true, "Validando permisos en GitHub y cifrando acceso…");
  $("login-submit").textContent = "Cifrando y verificando…";
  let setupResult = null;
  try {
    setupResult = await setupGithubPasswordVault({
      pat: rawPat,
      password,
      useLegacyPat: useLegacyMigrationPat,
    });
    pat = getStoredGithubPat();
    useLegacyMigrationPat = false;
    loginMode = "unlock";
  } catch (error) {
    lockGithubSession();
    pat = "";
    setBusy(false);
    showLogin(error.message || "No se pudo configurar la contraseña.");
    return;
  }

  try {
    $("login-submit").textContent = "Cargando catálogo…";
    await loadState();
    $("github-pat").value = "";
    $("setup-password").value = "";
    $("setup-password-confirm").value = "";
    showAdmin();
    notice("Contraseña configurada. Conectado como " + (setupResult.user?.login || "administrador") + ".", "success");
  } catch (error) {
    lockGithubSession();
    pat = "";
    loginMode = hasEncryptedGithubVault() ? "unlock" : "setup";
    showLogin("Contraseña guardada, pero falló la carga del catálogo: " + (error.message || "error desconocido"));
  } finally {
    setBusy(false);
  }
}
let activeDeployGeneration = 0;

async function monitorBackgroundPagesDeploy(workflowFile, dispatchedAt, generation) {
  const isStale = () => generation !== activeDeployGeneration || !getStoredGithubPat();
  try {
    const run = await waitForDispatchedWorkflow(workflowFile, dispatchedAt, {
      timeoutMs: 300000,
      pollIntervalMs: 4000,
      includeJobs: false,
      shouldStop: isStale,
      onProgress: (progress) => {
        if (isStale()) return;
        const label = progress.status === "completed" ? "Publicación Pages finalizada" : "Publicando en Pages…";
        $("connection-state").textContent = label;
      },
    });
    if (!run || isStale()) return;
    $("connection-state").textContent = formatConnectionState();
    updatePublishUi();
    $("save-hint").textContent = "Cambios publicados en GitHub Pages.";
    notice("Cambios publicados en GitHub Pages.", "success");
  } catch (error) {
    if (isStale()) return;
    $("connection-state").textContent = formatConnectionState();
    updatePublishUi();
    $("save-hint").textContent = "Publicado en GitHub, pero falló la publicación en Pages.";
    notice(error?.message || "Publicado en GitHub, pero falló la publicación en GitHub Pages.", "error");
  }
}

function validateCatalogBeforePersist(targetGame = null) {
  if (targetGame && (!targetGame.name || !targetGame.slug)) {
    throw new Error("El juego necesita nombre y slug.");
  }
  const seen = new Set();
  for (const g of state?.catalog?.games || []) {
    if (!g.name || !g.slug) {
      throw new Error("Todos los juegos deben tener nombre y slug.");
    }
    if (seen.has(g.slug)) {
      throw new Error(`Ya existe otro juego con el slug "${g.slug}".`);
    }
    seen.add(g.slug);
  }
}

async function saveLocalDraft() {
  if (busy) return;
  const game = readDraft({ promoteAuto: true });
  const multiSync = propagateMultiGameAppUpdates(game);
  validateCatalogBeforePersist(game);
  pruneUnusedPendingCovers();
  await syncPendingCoversToDb(getReferencedPendingCoverEntries());
  const ok = await writeLocalDraftRecord({
    baseSha: remoteStateSha,
    savedAt: new Date().toISOString(),
    state,
  });
  hasLocalDraftSaved = true;
  lastSavedDraftSnapshot = canonicalizeCatalog(state.catalog);
  captureActiveMultiAppBaseline(game);
  renderAll();
  $("save-hint").textContent = ok
    ? "Guardado localmente · Pendiente de publicar arriba."
    : "Guardado en memoria de sesión · Pendiente de publicar arriba.";
  const syncExtra = multiSync.updatedPorts > 0
    ? ` También se ${multiSync.updatedPorts === 1 ? "actualizó" : "actualizaron"} ${multiSync.updatedPorts} ${multiSync.updatedPorts === 1 ? "port" : "ports"} en ${multiSync.updatedGames} ${multiSync.updatedGames === 1 ? "juego asociado" : "juegos asociados"}.`
    : "";
  notice(`Guardado localmente.${syncExtra} Usá «Publicar» arriba para subir los cambios.`, "success");
}

function isPublicExternalCoverUrl(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl || "").trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    const host = String(parsed.hostname || "").trim().toLowerCase().replace(/^\[|\]$/g, "");
    if (!host) return false;
    if (
      host === "localhost" ||
      host === "127.0.0.1" ||
      host === "0.0.0.0" ||
      host === "::1" ||
      host.endsWith(".localhost") ||
      host.endsWith(".local") ||
      host.endsWith(".internal")
    ) {
      return false;
    }
    const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (ipv4) {
      const a = Number(ipv4[1]);
      const b = Number(ipv4[2]);
      if (
        a === 10 ||
        a === 127 ||
        a === 0 ||
        (a === 169 && b === 254) ||
        (a === 172 && b >= 16 && b <= 31) ||
        (a === 192 && b === 168)
      ) {
        return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}

async function prepareStaticExternalCoverFiles(dirtySlugs) {
  const urls = [];
  const seen = new Set();
  for (const game of state?.catalog?.games || []) {
    if (!dirtySlugs?.has(game?.slug)) continue;
    const rawCover = String(game?.coverUrl || "").trim();
    if (!rawCover || seen.has(rawCover) || !isPublicExternalCoverUrl(rawCover)) continue;
    seen.add(rawCover);
    urls.push(rawCover);
  }
  if (!urls.length) {
    return { files: [], copiedCount: 0, fallbackOptimizeUrls: [] };
  }

  const activePat = getStoredGithubPat() || pat;
  let manifest = null;
  try {
    manifest = await readCoverManifestSafe({ pat: activePat });
  } catch {
    return { files: [], copiedCount: 0, fallbackOptimizeUrls: urls };
  }

  const missingUrls = urls.filter((url) => !manifest.covers?.[url]);
  if (!missingUrls.length) {
    return { files: [], copiedCount: 0, fallbackOptimizeUrls: [] };
  }

  const files = [];
  const fallbackOptimizeUrls = [];
  let copiedCount = 0;

  const CONCURRENCY = Math.min(3, missingUrls.length);
  let cursor = 0;
  async function worker() {
    while (cursor < missingUrls.length) {
      const url = missingUrls[cursor++];
      try {
        const fetched = await fetchRemoteCoverForImport(url, { pat: activePat });
        let blob = fetched?.blob || null;
        if (!blob && fetched?.dataUrl) {
          const res = await fetch(fetched.dataUrl);
          blob = await res.blob();
        }
        if (!blob) throw new Error("Empty image response");

        const optimized = await renderCoverToOptimizedBlob(blob, {
          maxWidth: 480,
          maxHeight: 1600,
        });
        const outBuffer = await optimized.blob.arrayBuffer();
        const base64 = arrayBufferToBase64(outBuffer);
        const urlBytes = new TextEncoder().encode(url);
        const hash24 = (await computeSha256Hex(urlBytes)).slice(0, 24);
        const fileName = `${hash24}-w480.${optimized.ext}`;
        const relativePath = `assets/covers/${fileName}`;

        files.push({
          path: `public/${relativePath}`,
          content: base64,
          isBase64: true,
        });
        manifest.covers[url] = relativePath;
        copiedCount += 1;
      } catch {
        fallbackOptimizeUrls.push(url);
      }
    }
  }

  await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));

  if (copiedCount > 0) {
    const sortedEntries = Object.entries(manifest.covers).sort(([a], [b]) =>
      a.localeCompare(b)
    );
    const nextManifest = {
      version: 1,
      width: 480,
      generatedAt: new Date().toISOString(),
      covers: Object.fromEntries(sortedEntries),
    };
    files.push({
      path: "public/assets/covers/manifest.json",
      content: JSON.stringify(nextManifest, null, 2) + "\n",
    });
  }

  return { files, copiedCount, fallbackOptimizeUrls };
}

async function publishCatalog({ forcePublic = false } = {}) {
  if (busy) return;
  const activeGame = currentGame() ? readDraft({ promoteAuto: true }) : null;
  if (activeGame && isMultiGameAppEntry(activeGame)) {
    propagateMultiGameAppUpdates(activeGame);
  }
  ensureUniqueCatalogPortIds();
  validateCatalogBeforePersist(activeGame);
  const pending = computePendingChanges();
  const stagedCovers = getReferencedPendingCoverEntries();
  if (!forcePublic && pending.totalChanges === 0 && stagedCovers.length === 0) {
    notice("No hay cambios pendientes para publicar.", "");
    updatePublishUi();
    return;
  }

  // Persist a recovery copy before any network request. A failed GitHub
  // publish must never discard the current catalog draft or staged covers.
  const localDraftSaved = await writeLocalDraftRecord({
    baseSha: remoteStateSha,
    savedAt: new Date().toISOString(),
    state,
  });
  if (!localDraftSaved) {
    throw new Error("No se pudo guardar una copia local de seguridad. No se inició la publicación; mantené esta pestaña abierta e intentá guardar el borrador nuevamente.");
  }
  hasLocalDraftSaved = true;
  lastSavedDraftSnapshot = canonicalizeCatalog(state.catalog);

  if (stagedCovers.length > 0) {
    const localCoversSaved = await syncPendingCoversToDb(stagedCovers);
    if (!localCoversSaved) {
      throw new Error("El catálogo quedó respaldado localmente, pero no se pudieron respaldar las portadas pendientes. No se inició la publicación; mantené esta pestaña abierta.");
    }
  }

  const onlyLastSyncChanged =
    !forcePublic &&
    pending.lastSyncChanged &&
    pending.addedCount === 0 &&
    pending.modifiedCount === 0 &&
    pending.deletedCount === 0 &&
    !pending.platformOrderChanged &&
    stagedCovers.length === 0;

  const commitSummary =
    onlyLastSyncChanged
      ? "NAPL Admin: clear dismissed sync error(s)"
      : forcePublic && pending.totalChanges === 0 && activeGame?.name
        ? `NAPL Admin: republish ${activeGame.name}`
        : pending.totalChanges === 1 && activeGame?.name && pending.dirtySlugs.has(activeGame.slug)
          ? `NAPL Admin: ${activeGame.name}`
          : `NAPL Admin: publish ${Math.max(1, pending.totalChanges)} catalog change(s)`;

  activeDeployGeneration += 1;
  setBusy(true, onlyLastSyncChanged ? "Guardando estado de alertas en GitHub…" : "Preparando portadas y publicando catálogo…");
  let deployRun = null;
  let fallbackOptimizeUrls = [];
  try {
    const externalCoverSync = onlyLastSyncChanged
      ? { files: [], copiedCount: 0, fallbackOptimizeUrls: [] }
      : await prepareStaticExternalCoverFiles(pending.dirtySlugs);
    fallbackOptimizeUrls = externalCoverSync.fallbackOptimizeUrls;
    const extraFiles = [
      ...stagedCovers.map((entry) => ({
        path: entry.repoPath,
        content: entry.base64,
        isBase64: true,
      })),
      ...externalCoverSync.files,
    ];
    const totalUploadedCovers = stagedCovers.length + externalCoverSync.copiedCount;
    $("connection-state").textContent =
      onlyLastSyncChanged
        ? "Guardando alertas de sync en GitHub…"
        : totalUploadedCovers > 0
          ? `Subiendo ${totalUploadedCovers} portada(s) y publicando catálogo…`
          : "Publicando catálogo en GitHub…";

    const saved = await saveAndPublishCatalogState(state, {
      publishPublic: !onlyLastSyncChanged,
      message: commitSummary,
      extraFiles,
      baseStateSha: remoteStateSha,
    });
    for (const cover of stagedCovers) {
      if (cover.publicPath && cover.dataUrl) {
        recentlyPublishedCoversMap.set(cover.publicPath, cover.dataUrl);
      }
    }
    pendingCoversMap.clear();
    await clearPendingCoversStorage();
    state = normalizeState(saved.state);
    remoteStateSha = saved.stateBlobSha || remoteStateSha;
    capturePublishedBaseline(state.catalog, state.lastSync);
    await clearLocalDraftRecord();
    hasLocalDraftSaved = false;
    lastSavedDraftSnapshot = canonicalizeCatalog(state.catalog);
    const targetSlug = activeGame?.slug || state.catalog.games[0]?.slug || "";
    selectedGameRef = state.catalog.games.find((g) => g.slug === targetSlug) || state.catalog.games[0] || null;
    selectedSlug = selectedGameRef?.slug || "";
    captureActiveMultiAppBaseline(selectedGameRef);
    renderAll();

    if (onlyLastSyncChanged) {
      $("save-hint").textContent = "Alertas de sync actualizadas en GitHub.";
      notice("Errores de sync actualizados en GitHub.", "success");
    } else {
      if (saved.deploymentDispatchError) {
        $("save-hint").textContent = "Publicado en GitHub, pero falló iniciar el workflow de Pages.";
        notice(
          `El catálogo se guardó en GitHub, pero no se pudo iniciar GitHub Pages: ${saved.deploymentDispatchError}`,
          "error"
        );
      } else {
        deployRun = saved.deploymentDispatch;
        const activeCompatCount =
          activeGame && isMultiGameAppEntry(activeGame)
            ? normalizeCompatibleGamesList(activeGame.compatibleGames).length
            : 0;
        const compatSuffix = activeCompatCount > 0 ? ` (${activeCompatCount} juegos compatibles incluidos)` : "";
        $("save-hint").textContent = "Publicado en GitHub · Publicando en Pages en segundo plano…";
        notice(
          totalUploadedCovers > 0
            ? `Publicado en GitHub con ${totalUploadedCovers} portada(s) guardada(s)${compatSuffix}. Publicación en Pages iniciada…`
            : `Publicado en GitHub${compatSuffix}. Publicación en GitHub Pages iniciada…`,
          "success"
        );
      }
    }
  } finally {
    setBusy(false);
  }
  if (fallbackOptimizeUrls.length > 0) {
    void (async () => {
      for (const url of fallbackOptimizeUrls) {
        try {
          await dispatchWorkflow("lookup-metadata.yml", {
            mode: "optimize_cover",
            url,
          });
        } catch {
          // Best-effort background fallback; daily catalog sync also retries
        }
      }
    })();
  }
  if (deployRun) {
    const generation = ++activeDeployGeneration;
    $("connection-state").textContent = "Publicando en Pages…";
    void monitorBackgroundPagesDeploy(deployRun.workflowFile, deployRun.dispatchedAt, generation);
  }
}
function renderSyncSteps(run) {
  const jobs = Array.isArray(run.jobs) ? run.jobs : [];
  const steps = jobs.flatMap((job) => job.steps || []);
  const total = steps.length;
  const completed = steps.filter((step) => step.status === "completed").length;
  const active = steps.find((step) => step.status === "in_progress");
  const failed = steps.find((step) => step.conclusion === "failure");
  const percent = run.status === "completed" ? 100 : total ? Math.min(95, Math.round(((completed + (active ? 0.35 : 0)) / total) * 100)) : 5;
  $("sync-progress-bar").style.width = percent + "%";
  $("sync-progress-percent").textContent = percent + "%";
  $("sync-progress-label").textContent = run.status === "completed" ? "Workflow finalizado" : active?.name || failed?.name || "Ejecutando workflow";
  $("sync-status").textContent = run.status === "completed"
    ? "Workflow " + (run.conclusion || "finalizado") + ". Cargando resultados por port…"
    : "GitHub Actions está procesando la sincronización. El avance corresponde a las etapas reales del workflow.";
  $("sync-live-results").innerHTML = jobs.map((job) => {
    const rows = (job.steps || []).map((step) => {
      const icon = step.conclusion === "success" ? "✓" : step.conclusion === "failure" ? "✕" : step.status === "in_progress" ? "…" : "○";
      return '<div class="sync-result-row"><span>' + esc(step.name) + '</span><strong>' + icon + '</strong></div>';
    }).join("");
    return '<div class="sync-job-group"><strong>' + esc(job.name) + '</strong>' + rows + '</div>';
  }).join("") || '<span>Esperando a que GitHub Actions inicie el job…</span>';
  $("sync-workflow-link").innerHTML = run.htmlUrl ? '<a href="' + esc(run.htmlUrl) + '" target="_blank" rel="noopener">Ver ejecución en GitHub Actions</a>' : "";
}
function renderSyncResults(lastSync) {
  const ports = Array.isArray(lastSync?.ports) ? lastSync.ports : [];
  $("sync-stats").innerHTML = [
    ["Ports", lastSync?.total ?? ports.length],
    ["Revisados", lastSync?.checked ?? 0],
    ["Actualizados", lastSync?.updated ?? 0],
    ["Con error", lastSync?.errors ?? 0],
  ].map(([label,value]) => '<div class="sync-stat"><small>' + esc(label) + '</small><strong>' + Number(value || 0).toLocaleString("es-UY") + '</strong></div>').join("");
  $("sync-results-title").textContent = "Resultado por port · " + ports.length;
  $("sync-live-results").innerHTML = ports.map((port) => {
    const status = port.status === "error" || port.status === "down" ? "Error" :
      port.status === "skipped" ? "Omitido" : port.changed ? "Actualizado" : "Sin cambios";
    const icon = status === "Error" ? "✕" : status === "Actualizado" ? "✓" : status === "Omitido" ? "—" : "·";
    const name = port.project || port.portId || port.gameSlug || "Port sin nombre";
    const detail = [port.gameSlug, port.message].filter(Boolean).join(" · ");
    return '<div class="sync-result-row"><span><strong>' + esc(name) + '</strong>' + (detail ? '<small>' + esc(detail) + '</small>' : '') + '</span><strong>' + icon + ' ' + status + '</strong></div>';
  }).join("") || '<span>No hay resultados individuales disponibles.</span>';
  $("sync-status").textContent = "Sincronización finalizada: " + (lastSync?.updated || 0) + " actualizados, " + (lastSync?.errors || 0) + " con error y " + (lastSync?.skipped || 0) + " omitidos.";
}
async function runSync(importSheets = false) {
  if (busy) return;
  const allPorts = (state?.catalog?.games || []).flatMap((game) => (game.ports || []).map((port) => ({
    name: port.project || port.portId || game.name,
    game: game.name || game.slug,
  })));
  $("sync-dialog").showModal();
  $("sync-status").textContent = importSheets ? "Importando CSV y preparando sincronización…" : "Preparando sincronización…";
  $("sync-progress-bar").style.width = "0%";
  $("sync-progress-percent").textContent = "0%";
  $("sync-progress-label").textContent = "Esperando workflow";
  $("sync-stats").innerHTML = "";
  $("sync-results-title").textContent = "Ports incluidos en esta ejecución · " + allPorts.length;
  $("sync-live-results").innerHTML = allPorts.map((port) =>
    '<div class="sync-result-row"><span><strong>' + esc(port.name) + '</strong><small>' + esc(port.game) + '</small></span><strong>En espera</strong></div>'
  ).join("") || "<span>No hay ports en el catálogo.</span>";
  $("sync-workflow-link").textContent = "";
  setBusy(true, importSheets ? "Importando CSV y sincronizando…" : "Sincronizando fuentes…");
  try {
    const run = await triggerCatalogSync({ importSheets, optimizeCovers: true, timeoutMs: 900000, pollIntervalMs: 2500,
      onProgress: (progress) => {
        $("connection-state").textContent = "Sync: " + progress.status + (progress.conclusion ? " · " + progress.conclusion : "");
        renderSyncSteps(progress);
      } });
    await loadState();
    renderSyncResults(state?.lastSync);
    $("sync-progress-bar").style.width = "100%";
    $("sync-progress-percent").textContent = "100%";
    notice(importSheets ? "Importación y sincronización completadas." : "Sincronización completada.", "success");
    return run;
  } catch (error) {
    $("sync-status").textContent = error.message || "La sincronización falló.";
    $("sync-progress-label").textContent = "Error";
    $("sync-live-results").insertAdjacentHTML("afterbegin", '<div class="sync-result-row"><strong>La ejecución no pudo completarse.</strong><span>✕</span></div>');
    throw error;
  } finally {
    setBusy(false);
  }
}
let communityState = null;
let resolvingCommunityReportKey = "";
let communityRefreshing = false;
let communityLoading = false;
let activeAdminView = "catalog";
let activeMobilePane = "list";
let activeCommunityTab = "overview";
let communitySearchQuery = "";
let communityLinkFilter = "all";
let communityCompatFilter = "all";
let communityRatingSort = "votes";
let communityPopularitySort = "all_time";
let communitySearchTimer = null;

const COMMUNITY_TAB_LABELS = {
  overview: "Resumen",
  links: "Enlaces",
  compat: "Compatibilidad",
  ratings: "Ratings",
  popularity: "Popularidad",
};

function openMoreMenu() {
  const menu = $("admin-more-menu");
  const backdrop = $("admin-more-backdrop");
  const toggle = document.querySelector('#admin-bottom-nav [data-bottom-nav="more"]');
  if (!menu || !backdrop) return;
  backdrop.hidden = false;
  menu.hidden = false;
  menu.setAttribute("aria-hidden", "false");
  if (toggle) {
    toggle.setAttribute("aria-expanded", "true");
    toggle.classList.add("active");
  }
}

function closeMoreMenu() {
  const menu = $("admin-more-menu");
  const backdrop = $("admin-more-backdrop");
  const toggle = document.querySelector('#admin-bottom-nav [data-bottom-nav="more"]');
  if (!menu || !backdrop) return;
  menu.hidden = true;
  backdrop.hidden = true;
  menu.setAttribute("aria-hidden", "true");
  if (toggle) {
    toggle.setAttribute("aria-expanded", "false");
    toggle.classList.toggle("active", activeAdminView === "catalog" && activeSyncFilter === "alerts");
  }
}

function syncNavCounts({ catalogCount, alertsCount, updatesCount } = {}) {
  const setCount = (id, value, hideZero = true) => {
    const el = $(id);
    if (!el || value === undefined) return;
    el.textContent = String(value);
    el.hidden = hideZero ? value <= 0 : false;
  };
  void catalogCount;
  if (alertsCount !== undefined) {
    setCount("more-alerts-count", alertsCount, true);
    const dot = $("bottom-nav-more-dot");
    if (dot) dot.hidden = alertsCount <= 0;
  }
  if (updatesCount !== undefined) {
    setCount("bottom-nav-updates-count", updatesCount, true);
  }

  let pendingLinks = 0;
  if (communityState) {
    pendingLinks = Number(
      communityState.totals?.linkReports ??
      (communityState.reports || []).filter((r) => r.status !== "resolved").length
    );
    const compatTotal = Number(communityState.totals?.compatibilityReports ?? (communityState.compatibility || []).length);
    const ratingsTotal = Number((communityState.ratings || []).length);
    const popTotal = Number((communityState.popularity || []).length);

    setCount("tab-links-count", pendingLinks, true);
    const tabLinks = $("tab-links-count");
    if (tabLinks) tabLinks.classList.toggle("is-warn", pendingLinks > 0);
    setCount("tab-compat-count", compatTotal, true);
    setCount("tab-ratings-count", ratingsTotal, true);
    setCount("tab-popularity-count", popTotal, true);
  } else {
    for (const rows of pendingReportsByPortId.values()) {
      pendingLinks += Array.isArray(rows) ? rows.length : 0;
    }
    setCount("tab-links-count", pendingLinks, true);
    const tabLinks = $("tab-links-count");
    if (tabLinks) tabLinks.classList.toggle("is-warn", pendingLinks > 0);
  }
  setCount("bottom-nav-links-count", pendingLinks, true);
}

function syncNavUi() {
  const workspace = $("workspace");
  const communityView = $("community-view");
  const breadcrumb = $("topbar-breadcrumb");
  const isCommunity = activeAdminView === "community";
  const moreMenuOpen = Boolean($("admin-more-menu") && !$("admin-more-menu").hidden);

  if (workspace) {
    workspace.hidden = isCommunity;
    workspace.dataset.mobilePane = activeMobilePane;
  }
  if (communityView) {
    communityView.hidden = !isCommunity;
  }

  if (breadcrumb) {
    if (isCommunity) {
      breadcrumb.textContent = `Comunidad · ${COMMUNITY_TAB_LABELS[activeCommunityTab] || "Resumen"}`;
    } else if (activeSyncFilter === "updates") {
      breadcrumb.textContent = "Novedades";
    } else if (activeSyncFilter === "alerts") {
      breadcrumb.textContent = "Alertas";
    } else if (activeMobilePane === "editor" && selectedSlug) {
      breadcrumb.textContent = currentGame()?.name || "Editor";
    } else {
      breadcrumb.textContent = "Catálogo";
    }
  }

  const isCatalogArea = !isCommunity && activeSyncFilter !== "updates" && activeSyncFilter !== "alerts";
  document.querySelectorAll("#admin-bottom-nav [data-bottom-nav]").forEach((btn) => {
    const key = btn.dataset.bottomNav;
    let isActive = false;
    if (key === "community") {
      isActive = isCommunity;
    } else if (key === "updates") {
      isActive = !isCommunity && activeSyncFilter === "updates";
    } else if (key === "more") {
      isActive = moreMenuOpen || (!isCommunity && activeSyncFilter === "alerts");
    } else if (key === "editor") {
      isActive = isCatalogArea && activeMobilePane === "editor";
    } else if (key === "catalog") {
      isActive = isCatalogArea && activeMobilePane !== "editor";
    }
    btn.classList.toggle("active", isActive);
  });

  document.querySelectorAll("#community-tabs [data-community-tab]").forEach((btn) => {
    const active = btn.dataset.communityTab === activeCommunityTab;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-selected", active ? "true" : "false");
  });

  syncNavCounts();
}

function setAdminView(view, { communityTab = null, syncFilter = null, mobilePane = null, forceLoadCommunity = false } = {}) {
  if (view === "community") {
    activeAdminView = "community";
    if (communityTab && COMMUNITY_TAB_LABELS[communityTab]) {
      activeCommunityTab = communityTab;
    }
    syncNavUi();
    if (!communityState || forceLoadCommunity) {
      void loadCommunity();
    } else {
      renderCommunityActiveTab();
    }
    window.scrollTo({ top: 0, behavior: "instant" });
    return;
  }

  activeAdminView = "catalog";
  if (syncFilter) {
    activeSyncFilter = syncFilter;
    $("sync-filter")?.querySelectorAll("[data-sync-filter]").forEach((item) => {
      item.classList.toggle("active", item.dataset.syncFilter === syncFilter);
    });
    if (syncFilter === "updates" && !watchersState.loaded && !watchersState.loading) {
      void loadAndCheckWatchers();
    }
    renderGameList();
  }
  if (mobilePane) {
    activeMobilePane = mobilePane;
  }
  syncNavUi();
  window.scrollTo({ top: 0, behavior: "instant" });
}

function formatCommunityTimestamp(iso) {
  if (!iso) return "";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  return new Date(ms).toLocaleString("es-UY");
}

function safeExternalUrl(raw) {
  const value = String(raw || "").trim();
  if (!value) return "";
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.href : "";
  } catch {
    return "";
  }
}

function buildCommunityCatalogLookup() {
  const games = state?.catalog?.games || [];
  const byPortId = new Map();
  const byGameKey = new Map();

  const registerGame = (entry, isAuto = false) => {
    if (!entry) return;
    const slug = String(entry.slug || "").trim();
    const name = String(entry.name || slug || "").trim();
    if (slug) byGameKey.set(slug.toLowerCase(), { gameName: name, gameSlug: slug, isAuto });
    if (entry.popularityKey) {
      byGameKey.set(String(entry.popularityKey).toLowerCase(), { gameName: name, gameSlug: slug, isAuto });
    }
    if (name) byGameKey.set(makeSlug(name), { gameName: name, gameSlug: slug, isAuto });
    if (isAuto && slug) {
      byPortId.set(`app:${slug}`, { gameName: name, gameSlug: slug, portName: "Multi-Game App", isAuto: true });
    }
    for (const port of entry.ports || []) {
      const pid = String(port.portId || "").trim();
      if (!pid) continue;
      byPortId.set(pid, {
        gameName: name,
        gameSlug: slug,
        portName: String(port.project || port.developer || "").trim(),
        isAuto,
      });
    }
  };

  for (const game of games) registerGame(game, false);
  for (const app of buildAutoGeneratedMultiGameApps(games)) registerGame(app, true);

  return { byPortId, byGameKey };
}

function resolveCommunityPort(lookup, portId) {
  const id = String(portId || "").trim();
  if (!id) return { gameName: "Sin identificar", gameSlug: "", portName: "", portId: "", isAuto: false };
  const hit = lookup.byPortId.get(id);
  if (hit) return { ...hit, portId: id };
  if (id.startsWith("app:")) {
    const guessSlug = id.slice(4);
    const appHit = lookup.byGameKey.get(guessSlug.toLowerCase());
    if (appHit) return { ...appHit, portName: "Multi-Game App", portId: id };
  }
  return { gameName: "", gameSlug: "", portName: "", portId: id, isAuto: false };
}

function resolveCommunityGame(lookup, gameKey) {
  const key = String(gameKey || "").trim();
  if (!key) return { gameName: "Sin identificar", gameSlug: "", gameKey: "", isAuto: false };
  const hit = lookup.byGameKey.get(key.toLowerCase()) || lookup.byGameKey.get(makeSlug(key));
  if (hit) return { ...hit, gameKey: key };
  return { gameName: "", gameSlug: "", gameKey: key, isAuto: false };
}

function formatCompatStatusMeta(statusRaw, works) {
  const s = String(statusRaw || "").trim().toLowerCase();
  if (s === "playable_60" || s === "60fps" || s === "great") return { label: "60fps", cls: "is-good" };
  if (s === "playable_30" || s === "30fps" || s === "playable") return { label: "30fps", cls: "is-good" };
  if (s === "low_fps" || s === "slow") return { label: "Low FPS", cls: "is-warn" };
  if (s === "crash" || s === "broken" || s === "unplayable") return { label: "Crash", cls: "is-bad" };
  if (s) return { label: statusRaw, cls: works ? "is-good" : "is-bad" };
  return { label: works ? "Funciona" : "No funciona", cls: works ? "is-good" : "is-bad" };
}

function openJumpBtnHtml(slug, portId = "", isAuto = false) {
  if (!slug) return "";
  return `<button type="button" class="button quiet small community-jump-btn" data-open-community-game="${esc(slug)}" data-open-community-port="${esc(portId)}" data-open-community-auto="${isAuto ? "1" : "0"}">Abrir</button>`;
}

function renderCommunitySubfilters(items, activeValue, dataAttr) {
  return items.map(([value, label]) =>
    `<button type="button" class="community-filter-btn ${activeValue === value ? "active" : ""}" ${dataAttr}="${esc(value)}">${esc(label)}</button>`
  ).join("");
}

function renderCommunityTable(rows, columns) {
  const content = Array.isArray(rows) ? rows : [];
  return `<div class="table-wrap community-table-wrap"><table class="community-table"><thead><tr>${columns.map((c) => `<th>${esc(c.label)}</th>`).join("")}</tr></thead><tbody>${content.map((row) => `<tr>${columns.map((c) => `<td class="${esc(c.cls || "")}">${typeof c.html === "function" ? c.html(row) : esc(typeof c.value === "function" ? c.value(row) : row[c.key])}</td>`).join("")}</tr>`).join("") || `<tr><td colspan="${columns.length}">Sin registros que coincidan con el filtro actual.</td></tr>`}</tbody></table></div>`;
}

function renderCommunityActiveTab() {
  const container = $("community-data");
  const toolbar = $("community-toolbar");
  const subfilters = $("community-subfilters");
  const searchInput = $("community-search");
  const clearBtn = $("clear-community-search");
  if (!container) return;

  if (clearBtn && searchInput) clearBtn.hidden = !searchInput.value;

  if (!communityState) {
    if (toolbar) toolbar.hidden = true;
    container.innerHTML = communityLoading
      ? `<div class="community-loading-line"></div><div class="community-loading-line"></div><div class="community-loading-line"></div>`
      : `<div class="community-empty-state">Todavía no se cargaron datos comunitarios.</div>`;
    return;
  }

  const lookup = buildCommunityCatalogLookup();
  const reports = Array.isArray(communityState.reports) ? communityState.reports : [];
  const compatibility = Array.isArray(communityState.compatibility) ? communityState.compatibility : [];
  const ratings = Array.isArray(communityState.ratings) ? communityState.ratings : [];
  const popularity = Array.isArray(communityState.popularity) ? communityState.popularity : [];
  const totals = communityState.totals || {};
  const q = communitySearchQuery.trim().toLowerCase();

  if (activeCommunityTab === "overview") {
    if (toolbar) toolbar.hidden = true;
    const pendingList = reports.filter((r) => r.status !== "resolved");
    const recentCompat = [...compatibility]
      .sort((a, b) => (Date.parse(b.updated_at || "") || 0) - (Date.parse(a.updated_at || "") || 0))
      .slice(0, 5);
    const topRatings = [...ratings]
      .sort((a, b) => (Number(b.votes || 0) - Number(a.votes || 0)) || (Number(b.avg || 0) - Number(a.avg || 0)))
      .slice(0, 5);
    const topPop = [...popularity]
      .sort((a, b) => Number(b.all_time_visits || 0) - Number(a.all_time_visits || 0))
      .slice(0, 5);

    const kpis = [
      ["Enlaces pendientes", totals.linkReports ?? pendingList.length, pendingList.length > 0],
      ["Enlaces resueltos", totals.resolvedLinkReports ?? (reports.length - pendingList.length), false],
      ["Compatibilidad", totals.compatibilityReports ?? compatibility.length, false],
      ["Votos totales", totals.ratingVotes ?? 0, false],
      ["Juegos con visitas", totals.gamesTracked ?? popularity.length, false],
      ["Visitas totales", totals.allTimeVisits ?? 0, false],
    ];

    container.innerHTML =
      `<div class="community-kpi-grid">${kpis.map(([label, val, attn]) =>
        `<div class="community-kpi ${attn ? "is-attention" : ""}"><small>${esc(label)}</small><strong>${Number(val || 0).toLocaleString("es-UY")}</strong></div>`
      ).join("")}</div>` +
      `<div class="community-overview-grid">` +
        `<section class="community-panel">` +
          `<div class="community-panel-head"><h3>Reportes pendientes · ${pendingList.length}</h3><button type="button" class="community-panel-link" data-community-tab-jump="links">Ver todos →</button></div>` +
          `<div class="community-panel-list">${pendingList.slice(0, 5).map((r) => {
            const p = resolveCommunityPort(lookup, r.port_id);
            return `<div class="community-summary-row"><div class="community-summary-main"><strong>${esc(p.gameName || r.port_id || "Port")}</strong><small>${esc([r.reason, r.note].filter(Boolean).join(" · ") || r.url || "")}</small></div><span class="community-summary-metric is-warn">Pendiente</span></div>`;
          }).join("") || `<p class="community-summary-empty">No hay enlaces pendientes de revisión.</p>`}</div>` +
        `</section>` +
        `<section class="community-panel">` +
          `<div class="community-panel-head"><h3>Compatibilidad reciente · ${compatibility.length}</h3><button type="button" class="community-panel-link" data-community-tab-jump="compat">Ver todos →</button></div>` +
          `<div class="community-panel-list">${recentCompat.map((r) => {
            const p = resolveCommunityPort(lookup, r.port_id);
            const meta = formatCompatStatusMeta(r.status, r.works);
            return `<div class="community-summary-row"><div class="community-summary-main"><strong>${esc(p.gameName || r.port_id || "Port")}</strong><small>${esc([r.device_name, r.port_version].filter(Boolean).join(" · ") || "Dispositivo sin especificar")}</small></div><span class="community-summary-metric ${meta.cls === "is-bad" ? "is-danger" : (meta.cls === "is-warn" ? "is-warn" : "")}">${esc(meta.label)}</span></div>`;
          }).join("") || `<p class="community-summary-empty">Sin reportes de compatibilidad aún.</p>`}</div>` +
        `</section>` +
        `<section class="community-panel">` +
          `<div class="community-panel-head"><h3>Más votados · ${ratings.length}</h3><button type="button" class="community-panel-link" data-community-tab-jump="ratings">Ver todos →</button></div>` +
          `<div class="community-panel-list">${topRatings.map((r) => {
            const p = resolveCommunityPort(lookup, r.port_id);
            return `<div class="community-summary-row"><div class="community-summary-main"><strong>${esc(p.gameName || r.port_id || "Port")}</strong><small>${esc(p.portName || r.port_id || "")}</small></div><span class="community-summary-metric">${Number(r.avg || 0).toFixed(2)} · ${Number(r.votes || 0)}v</span></div>`;
          }).join("") || `<p class="community-summary-empty">Sin calificaciones aún.</p>`}</div>` +
        `</section>` +
        `<section class="community-panel">` +
          `<div class="community-panel-head"><h3>Más visitados · ${popularity.length}</h3><button type="button" class="community-panel-link" data-community-tab-jump="popularity">Ver todos →</button></div>` +
          `<div class="community-panel-list">${topPop.map((r) => {
            const g = resolveCommunityGame(lookup, r.game_key);
            return `<div class="community-summary-row"><div class="community-summary-main"><strong>${esc(g.gameName || r.game_key || "Juego")}</strong><small>${esc(`Semana ${Number(r.week_visits || 0).toLocaleString("es-UY")} · Mes ${Number(r.month_visits || 0).toLocaleString("es-UY")}`)}</small></div><span class="community-summary-metric">${Number(r.all_time_visits || 0).toLocaleString("es-UY")}</span></div>`;
          }).join("") || `<p class="community-summary-empty">Sin métricas de visitas aún.</p>`}</div>` +
        `</section>` +
      `</div>`;
    return;
  }

  if (toolbar) toolbar.hidden = false;

  if (activeCommunityTab === "links") {
    const pendingCount = reports.filter((r) => r.status !== "resolved").length;
    const resolvedCount = reports.length - pendingCount;
    if (searchInput) searchInput.placeholder = "Buscar por juego, port, motivo, nota o URL…";
    if (subfilters) {
      subfilters.innerHTML = renderCommunitySubfilters([
        ["all", `Todos (${reports.length})`],
        ["pending", `Pendientes (${pendingCount})`],
        ["resolved", `Resueltos (${resolvedCount})`],
      ], communityLinkFilter, "data-community-link-filter");
    }
    const rows = reports.filter((r) => {
      if (communityLinkFilter === "pending" && r.status === "resolved") return false;
      if (communityLinkFilter === "resolved" && r.status !== "resolved") return false;
      if (!q) return true;
      const p = resolveCommunityPort(lookup, r.port_id);
      return [p.gameName, p.portName, r.port_id, r.reason, r.note, r.url]
        .filter(Boolean).join(" ").toLowerCase().includes(q);
    });
    container.innerHTML =
      `<div class="community-table-meta"><span>${rows.length} de ${reports.length} reportes</span></div>` +
      renderCommunityTable(rows, [
        { label: "Juego / Port", html: (r) => {
          const p = resolveCommunityPort(lookup, r.port_id);
          return `<div class="community-cell-title"><strong>${esc(p.gameName || "Sin vínculo en catálogo")}</strong><span class="community-cell-sub">${esc(p.portName ? `${p.portName} · ${r.port_id}` : (r.port_id || ""))}</span></div>`;
        }},
        { label: "Motivo", html: (r) => {
          const accountTag = r.has_account
            ? ` <span class="port-report-account-badge" title="Enviado desde una cuenta: puede recibir notificación">Cuenta</span>`
            : "";
          const noteHtml = r.status === "resolved" && r.resolution_note
            ? `<div class="community-cell-sub">Respuesta: ${esc(r.resolution_note)}</div>`
            : "";
          return `<div>${esc(r.reason || "")}${accountTag}${noteHtml}</div>`;
        }},
        { label: "Nota", key: "note" },
        { label: "URL", html: (r) => {
          const href = safeExternalUrl(r.url);
          if (!href) return esc(r.url || "");
          return `<a class="community-cell-url" href="${esc(href)}" target="_blank" rel="noopener noreferrer" title="${esc(href)}">${esc(href)}</a>`;
        }},
        { label: "Fecha", cls: "community-cell-date", value: (r) => formatCommunityTimestamp(r.updated_at || r.created_at) },
        { label: "Estado", html: (r) => `<span class="community-status-text ${r.status === "resolved" ? "is-resolved" : "is-pending"}">${r.status === "resolved" ? "Resuelto" : "Pendiente"}</span>` },
        { label: "Acciones", html: (r) => {
          const p = resolveCommunityPort(lookup, r.port_id);
          const next = r.status === "resolved" ? "pending" : "resolved";
          const label = r.status === "resolved" ? "Reabrir" : "Resolver";
          const isOpenReply = resolvingCommunityReportKey === r.reportKey && r.status !== "resolved";
          if (isOpenReply) {
            return `<div class="community-resolve-inline" data-community-resolve-form="${esc(r.reportKey)}">
              <input type="text" class="community-resolve-input" data-community-resolve-note maxlength="500" placeholder="Motivo / respuesta (opcional)" autocomplete="off">
              <div class="community-row-actions">
                <button type="button" class="button small primary report-status-btn" data-confirm-resolve-report="${esc(r.reportKey)}" data-report-id="${esc(r.id ?? "")}" data-port-id="${esc(r.port_id || "")}">Cerrar</button>
                <button type="button" class="button small quiet report-status-btn" data-cancel-resolve-report>Cancelar</button>
              </div>
            </div>`;
          }
          return `<div class="community-row-actions">${openJumpBtnHtml(p.gameSlug, r.port_id, p.isAuto)}<button type="button" class="button secondary report-status-btn" data-toggle-report="${esc(r.reportKey)}" data-next-status="${esc(next)}">${label}</button></div>`;
        }},
      ]);
    return;
  }

  if (activeCommunityTab === "compat") {
    if (searchInput) searchInput.placeholder = "Buscar por juego, dispositivo, versión o nota…";
    if (subfilters) {
      subfilters.innerHTML = renderCommunitySubfilters([
        ["all", "Todos"],
        ["playable_60", "60fps"],
        ["playable_30", "30fps"],
        ["low_fps", "Low FPS"],
        ["crash", "Crash"],
      ], communityCompatFilter, "data-community-compat-filter");
    }
    const rows = compatibility
      .filter((r) => {
        if (communityCompatFilter !== "all") {
          const raw = String(r.status || "").trim().toLowerCase();
          if (raw !== communityCompatFilter) return false;
        }
        if (!q) return true;
        const p = resolveCommunityPort(lookup, r.port_id);
        return [p.gameName, p.portName, r.port_id, r.device_name, r.port_version, r.status, r.notes, r.note, r.resolution, r.ram]
          .filter(Boolean).join(" ").toLowerCase().includes(q);
      })
      .sort((a, b) => (Date.parse(b.updated_at || "") || 0) - (Date.parse(a.updated_at || "") || 0));

    container.innerHTML =
      `<div class="community-table-meta"><span>${rows.length} de ${compatibility.length} reportes</span></div>` +
      renderCommunityTable(rows, [
        { label: "Juego / Port", html: (r) => {
          const p = resolveCommunityPort(lookup, r.port_id);
          return `<div class="community-cell-title"><strong>${esc(p.gameName || "Sin vínculo en catálogo")}</strong><span class="community-cell-sub">${esc(p.portName ? `${p.portName} · ${r.port_id}` : (r.port_id || ""))}</span></div>`;
        }},
        { label: "Estado", html: (r) => {
          const meta = formatCompatStatusMeta(r.status, r.works);
          return `<span class="community-status-text ${meta.cls}">${esc(meta.label)}</span>`;
        }},
        { label: "Dispositivo", html: (r) => {
          const details = [r.ram, r.resolution, r.touch_support === true ? "Touch" : "", r.controller_support === true ? "Mando" : ""].filter(Boolean).join(" · ");
          return `<div class="community-cell-title"><strong>${esc(r.device_name || "—")}</strong>${details ? `<span class="community-cell-sub">${esc(details)}</span>` : ""}</div>`;
        }},
        { label: "Versión", value: (r) => r.port_version || "—" },
        { label: "Fecha", cls: "community-cell-date", value: (r) => formatCommunityTimestamp(r.updated_at) },
        { label: "Juego", html: (r) => {
          const p = resolveCommunityPort(lookup, r.port_id);
          return openJumpBtnHtml(p.gameSlug, r.port_id, p.isAuto) || "—";
        }},
      ]);
    return;
  }

  if (activeCommunityTab === "ratings") {
    if (searchInput) searchInput.placeholder = "Buscar por juego o port ID…";
    if (subfilters) {
      subfilters.innerHTML = renderCommunitySubfilters([
        ["votes", "Más votados"],
        ["avg", "Mejor promedio"],
        ["score", "Puntaje"],
      ], communityRatingSort, "data-community-rating-sort");
    }
    const rows = ratings
      .filter((r) => {
        if (!q) return true;
        const p = resolveCommunityPort(lookup, r.port_id);
        return [p.gameName, p.portName, r.port_id].filter(Boolean).join(" ").toLowerCase().includes(q);
      })
      .sort((a, b) => {
        if (communityRatingSort === "avg") return Number(b.avg || 0) - Number(a.avg || 0);
        if (communityRatingSort === "score") return Number(b.score || 0) - Number(a.score || 0);
        return (Number(b.votes || 0) - Number(a.votes || 0)) || (Number(b.avg || 0) - Number(a.avg || 0));
      });

    container.innerHTML =
      `<div class="community-table-meta"><span>${rows.length} de ${ratings.length} entradas calificadas</span></div>` +
      renderCommunityTable(rows, [
        { label: "Juego / Port", html: (r) => {
          const p = resolveCommunityPort(lookup, r.port_id);
          return `<div class="community-cell-title"><strong>${esc(p.gameName || "Sin vínculo en catálogo")}</strong><span class="community-cell-sub">${esc(p.portName ? `${p.portName} · ${r.port_id}` : (r.port_id || ""))}</span></div>`;
        }},
        { label: "Votos", cls: "community-cell-num", value: (r) => Number(r.votes || 0).toLocaleString("es-UY") },
        { label: "Promedio", cls: "community-cell-num", value: (r) => Number(r.avg || 0).toFixed(2) },
        { label: "Puntaje", cls: "community-cell-num", value: (r) => Number(r.score || 0).toFixed(3) },
        { label: "Juego", html: (r) => {
          const p = resolveCommunityPort(lookup, r.port_id);
          return openJumpBtnHtml(p.gameSlug, r.port_id, p.isAuto) || "—";
        }},
      ]);
    return;
  }

  if (activeCommunityTab === "popularity") {
    if (searchInput) searchInput.placeholder = "Buscar por juego o slug…";
    if (subfilters) {
      subfilters.innerHTML = renderCommunitySubfilters([
        ["all_time", "Totales"],
        ["week", "Semana"],
        ["month", "Mes"],
      ], communityPopularitySort, "data-community-pop-sort");
    }
    const rows = popularity
      .filter((r) => {
        if (!q) return true;
        const g = resolveCommunityGame(lookup, r.game_key);
        return [g.gameName, g.gameSlug, r.game_key].filter(Boolean).join(" ").toLowerCase().includes(q);
      })
      .sort((a, b) => {
        if (communityPopularitySort === "week") return Number(b.week_visits || 0) - Number(a.week_visits || 0);
        if (communityPopularitySort === "month") return Number(b.month_visits || 0) - Number(a.month_visits || 0);
        return Number(b.all_time_visits || 0) - Number(a.all_time_visits || 0);
      });

    container.innerHTML =
      `<div class="community-table-meta"><span>${rows.length} de ${popularity.length} juegos con visitas</span></div>` +
      renderCommunityTable(rows, [
        { label: "Juego", html: (r) => {
          const g = resolveCommunityGame(lookup, r.game_key);
          return `<div class="community-cell-title"><strong>${esc(g.gameName || r.game_key || "Juego")}</strong><span class="community-cell-sub">${esc(r.game_key || "")}</span></div>`;
        }},
        { label: "Totales", cls: "community-cell-num", value: (r) => Number(r.all_time_visits || 0).toLocaleString("es-UY") },
        { label: "Semana", cls: "community-cell-num", value: (r) => Number(r.week_visits || 0).toLocaleString("es-UY") },
        { label: "Mes", cls: "community-cell-num", value: (r) => Number(r.month_visits || 0).toLocaleString("es-UY") },
        { label: "Actualizado", cls: "community-cell-date", value: (r) => formatCommunityTimestamp(r.updated_at) },
        { label: "Juego", html: (r) => {
          const g = resolveCommunityGame(lookup, r.game_key);
          return openJumpBtnHtml(g.gameSlug, "", g.isAuto) || "—";
        }},
      ]);
  }
}

function renderCommunityDashboard(data) {
  communityState = data;
  syncNavCounts();
  renderCommunityActiveTab();

  if (!data.hasSummaryFile && !data.hasReportsFile) {
    $("community-status").textContent = "Todavía no hay datos comunitarios disponibles en Supabase.";
    return;
  }
  const parts = ["Supabase"];
  if (data.generatedAt) parts.push("Actualizado: " + formatCommunityTimestamp(data.generatedAt));
  if (data.reportsUpdatedAt) parts.push("Historial: " + formatCommunityTimestamp(data.reportsUpdatedAt));
  if (!data.hasReportsFile) parts.push("Sin historial de reportes aún");
  $("community-status").textContent = parts.join(" · ");
}

async function loadCommunity() {
  if (communityLoading) return;
  communityLoading = true;
  $("community-status").textContent = "Consultando reportes y datos comunitarios en Supabase…";
  renderCommunityActiveTab();
  try {
    const data = await fetchCommunityAdminDashboard({ pat: getStoredGithubPat() || pat });
    syncPendingReportsIndex(data?.reports || []);
    if (state) {
      renderGameList();
      renderEditorAlerts();
      syncPortsPendingReportsUi();
    }
    communityLoading = false;
    renderCommunityDashboard(data);
  } catch (error) {
    communityLoading = false;
    $("community-status").textContent = error.message || "No se pudo cargar el dashboard desde GitHub.";
    renderCommunityActiveTab();
  }
}

async function refreshCommunityFromActions() {
  if (communityRefreshing) return;
  communityRefreshing = true;
  const button = $("refresh-community");
  if (button) button.disabled = true;
  $("community-status").textContent = "Iniciando actualización en GitHub Actions…";
  try {
    await triggerCommunitySummarySync({
      pat,
      timeoutMs: 300000,
      pollIntervalMs: 2000,
      onProgress: (run) => {
        $("community-status").textContent = "GitHub Actions (" + (run.status || "running") + (run.conclusion ? " · " + run.conclusion : "") + ")…";
      },
    });
    await loadCommunity();
    notice("Datos comunitarios actualizados desde GitHub Actions.", "success");
  } catch (error) {
    $("community-status").textContent = error.message || "No se pudo ejecutar la actualización en GitHub Actions.";
  } finally {
    communityRefreshing = false;
    if (button) button.disabled = false;
  }
}

$("login-form").addEventListener("submit", (event) => {
  event.preventDefault();
  handleLoginSubmit();
});
$("switch-to-setup").addEventListener("click", () => {
  loginMode = "setup";
  useLegacyMigrationPat = false;
  $("login-message").textContent = "";
  syncLoginModeUi();
});
$("switch-to-unlock").addEventListener("click", () => {
  loginMode = "unlock";
  useLegacyMigrationPat = false;
  $("login-message").textContent = "";
  syncLoginModeUi();
});
$("use-new-pat-btn").addEventListener("click", () => {
  useLegacyMigrationPat = false;
  $("login-message").textContent = "";
  syncLoginModeUi();
});
$("toggle-vault-transfer").addEventListener("click", () => {
  const panel = $("vault-transfer-panel");
  panel.hidden = !panel.hidden;
});
$("export-vault-btn").addEventListener("click", async () => {
  try {
    const serialized = exportEncryptedGithubVault();
    $("vault-transfer-input").value = serialized;
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(serialized);
      $("login-message").textContent = "Bóveda cifrada copiada al portapapeles.";
    } else {
      $("vault-transfer-input").select();
      $("login-message").textContent = "Bóveda cifrada lista para copiar abajo.";
    }
  } catch (error) {
    $("login-message").textContent = error.message || "No se pudo exportar la bóveda.";
  }
});
$("import-vault-btn").addEventListener("click", () => {
  try {
    importEncryptedGithubVault($("vault-transfer-input").value);
    useLegacyMigrationPat = false;
    loginMode = "unlock";
    $("vault-transfer-panel").hidden = true;
    $("vault-transfer-input").value = "";
    syncLoginModeUi();
    $("login-message").textContent = "Bóveda importada. Ingresá tu contraseña para entrar.";
  } catch (error) {
    $("login-message").textContent = error.message || "No se pudo importar la bóveda.";
  }
});
$("forget-vault").addEventListener("click", () => {
  if (!confirm("¿Eliminar el acceso guardado en este navegador?")) return;
  clearEncryptedGithubVault();
  pat = "";
  useLegacyMigrationPat = false;
  loginMode = "setup";
  $("admin-password").value = "";
  $("login-message").textContent = "Acceso eliminado de este navegador.";
  syncLoginModeUi();
});
$("logout-button").addEventListener("click", () => {
  lockGithubSession();
  pat = "";
  state = null;
  selectedGameRef = null;
  selectedSlug = "";
  activeMultiAppBaseline = null;
  remoteStateSha = "";
  publishedGameSnapshots = new Map();
  hasLocalDraftSaved = false;
  lastSavedDraftSnapshot = "";
  pendingReportsByPortId = new Map();
  pendingCoversMap.clear();
  recentlyPublishedCoversMap.clear();
  repoCoverPreviewCache.clear();
  if (watchersSaveTimer) {
    clearTimeout(watchersSaveTimer);
    watchersSaveTimer = null;
  }
  if (searchDebounceTimer) {
    clearTimeout(searchDebounceTimer);
    searchDebounceTimer = null;
  }
  if (communitySearchTimer) {
    clearTimeout(communitySearchTimer);
    communitySearchTimer = null;
  }
  catalogListCache = null;
  communityState = null;
  communityLoading = false;
  activeAdminView = "catalog";
  activeMobilePane = "list";
  activeCommunityTab = "overview";
  communitySearchQuery = "";
  closeMoreMenu();
  watchersState = {
    loaded: false,
    loading: false,
    checking: false,
    saving: false,
    addFormOpen: false,
    error: "",
    watchers: [],
    dismissedDefaults: [],
  };
  loginMode = hasEncryptedGithubVault() ? "unlock" : "setup";
  $("admin-password").value = "";
  showLogin("Sesión bloqueada.");
});
$("search").addEventListener("input", () => {
  const searchEl = $("search");
  const clearEl = $("clear-search");
  if (clearEl && searchEl) clearEl.hidden = !searchEl.value;
  if (searchDebounceTimer) clearTimeout(searchDebounceTimer);
  searchDebounceTimer = setTimeout(() => {
    searchDebounceTimer = null;
    renderGameList({ useSearchCache: true });
  }, 90);
});
$("search").addEventListener("keydown", (event) => {
  if (event.key === "Enter" || event.key === "Escape") {
    if (event.key === "Escape" && $("search").value) {
      $("search").value = "";
    }
    if (searchDebounceTimer) {
      clearTimeout(searchDebounceTimer);
      searchDebounceTimer = null;
    }
    renderGameList({ useSearchCache: true });
  }
});
$("clear-search")?.addEventListener("click", () => {
  const searchEl = $("search");
  if (!searchEl) return;
  searchEl.value = "";
  if (searchDebounceTimer) {
    clearTimeout(searchDebounceTimer);
    searchDebounceTimer = null;
  }
  renderGameList({ useSearchCache: true });
  searchEl.focus();
});
$("sync-filter").addEventListener("click", (event) => {
  const button = event.target.closest("[data-sync-filter]");
  if (!button) return;
  activeSyncFilter = button.dataset.syncFilter;
  $("sync-filter").querySelectorAll("[data-sync-filter]").forEach((item) => item.classList.toggle("active", item === button));
  if (activeSyncFilter === "updates" && !watchersState.loaded && !watchersState.loading) {
    void loadAndCheckWatchers();
  }
  renderGameList({ useSearchCache: true });
  syncNavUi();
});
$("game-form").elements.namedItem("platform").addEventListener("change", (event) => {
  if (event.target.value !== "__add_new__") {
    const game = readDraft({ promoteAuto: true });
    if (!isMultiGameAppEntry(game)) {
      activeMultiAppBaseline = null;
    } else if (!activeMultiAppBaseline || activeMultiAppBaseline.gameRef !== game) {
      captureActiveMultiAppBaseline(game);
    }
    renderEditor();
    renderEditorAlerts();
    renderGameList();
    renderMultiAppBanner();
    updatePublishUi();
    return;
  }
  const name = prompt("Nombre de la nueva plataforma:");
  if (!name?.trim()) { event.target.value = currentGame()?.platform || ""; return; }
  const platform = name.trim();
  if (!state.catalog.platformOrder.includes(platform)) state.catalog.platformOrder.push(platform);
  event.target.insertAdjacentHTML("beforeend", `<option value="${esc(platform)}">${esc(platform)}</option>`);
  event.target.value = platform;
  const game = readDraft({ promoteAuto: true });
  if (!isMultiGameAppEntry(game)) {
    activeMultiAppBaseline = null;
  } else {
    captureActiveMultiAppBaseline(game);
  }
  renderEditor();
  renderEditorAlerts();
  renderGameList();
  renderMultiAppBanner();
  updatePublishUi();
});
$("game-extra-platforms")?.addEventListener("change", (event) => {
  const select = event.target.closest("#game-add-platform-select");
  if (!select) return;
  let chosen = String(select.value || "").trim();
  select.value = "";
  if (!chosen) return;
  if (chosen === "__add_new__") {
    const created = prompt("Nombre de la nueva plataforma:");
    if (!created?.trim()) return;
    chosen = created.trim();
    if (!state.catalog.platformOrder.includes(chosen)) {
      state.catalog.platformOrder.push(chosen);
    }
  }
  const game = readDraft({ promoteAuto: true });
  if (!game) return;
  const extras = getGameExtraPlatforms(game);
  game.platforms = normalizePortPlatformList([...extras, chosen], game.platform);
  if (isMultiGameAppEntry(game) && (!activeMultiAppBaseline || activeMultiAppBaseline.gameRef !== game)) {
    captureActiveMultiAppBaseline(game);
  }
  renderGamePlatformsEditor(game);
  renderMultiAppBanner();
  renderMultiAppCompatEditor();
  renderGameList();
  updatePublishUi();
});
$("game-extra-platforms")?.addEventListener("click", (event) => {
  const removeBtn = event.target.closest("[data-remove-game-platform]");
  if (!removeBtn) return;
  const targetPlatform = String(removeBtn.dataset.removeGamePlatform || "").trim().toLowerCase();
  const game = readDraft({ promoteAuto: true });
  if (!game || !targetPlatform) return;
  const remainingExtras = getGameExtraPlatforms(game).filter(
    (label) => label.toLowerCase() !== targetPlatform
  );
  game.platforms = normalizePortPlatformList(remainingExtras, game.platform);
  for (const port of game.ports || []) delete port.platforms;
  if (!isMultiGameAppEntry(game)) {
    activeMultiAppBaseline = null;
  }
  renderGamePlatformsEditor(game);
  renderMultiAppBanner();
  renderMultiAppCompatEditor();
  renderGameList();
  updatePublishUi();
});
$("editor-alerts").addEventListener("click", (event) => {
  const jumpBtn = event.target.closest("[data-jump-game]");
  if (jumpBtn) {
    const targetSlug = jumpBtn.dataset.jumpGame || "";
    const targetGame = (state?.catalog?.games || []).find((g) => g.slug === targetSlug);
    if (targetGame) {
      selectedGameRef = targetGame;
      selectedSlug = targetGame.slug;
      activeAdminView = "catalog";
      activeMobilePane = "editor";
      if (targetGame.platform) openPlatforms.add(targetGame.platform);
      captureActiveMultiAppBaseline(targetGame);
      renderAll();
    }
    return;
  }

  const dismissAllBtn = event.target.closest("[data-dismiss-all-sync]");
  if (dismissAllBtn) {
    const removed = clearAllSyncErrors();
    renderEditorAlerts();
    renderGameList();
    updatePublishUi();
    if (removed > 0) {
      notice(`Se descartaron ${removed} ${removed === 1 ? "error de sync" : "errores de sync"}. Tocá Publicar para guardarlo.`, "success");
    }
    return;
  }

  const dismissBtn = event.target.closest("[data-dismiss-sync-port], [data-dismiss-sync-slug]");
  if (dismissBtn) {
    const removed = clearPortSyncErrors({
      portId: dismissBtn.dataset.dismissSyncPort || "",
      gameSlug: dismissBtn.dataset.dismissSyncSlug || "",
    });
    renderEditorAlerts();
    renderGameList();
    updatePublishUi();
    if (removed > 0) {
      notice("Error de sync descartado. Tocá Publicar para guardarlo.", "success");
    }
  }
});
$("game-list").addEventListener("toggle", (event) => {
  const accordion = event.target.closest("[data-platform-accordion]");
  if (!accordion) return;
  if (($("search")?.value || "").trim()) return;
  const platform = accordion.dataset.platformAccordion;
  if (accordion.open) openPlatforms.add(platform); else openPlatforms.delete(platform);
}, true);
function syncEditedMultiAppBeforeSwitch() {
  const prev = currentGame();
  if (!prev) return null;
  if (prev._isAutoMultiApp) {
    readDraft({ promoteAuto: false });
    if (hasMultiAppSharedPortChanged(prev)) {
      promoteVirtualMultiApp(prev);
      const syncRes = propagateMultiGameAppUpdates(prev);
      if (syncRes.updatedPorts > 0) {
        notice(
          `Se ${syncRes.updatedPorts === 1 ? "actualizó" : "actualizaron"} ${syncRes.updatedPorts} ${syncRes.updatedPorts === 1 ? "port" : "ports"} en ${syncRes.updatedGames} ${syncRes.updatedGames === 1 ? "juego asociado" : "juegos asociados"} a ${prev.name || "la Multi-Game App"}.`,
          "success"
        );
      }
    }
    return prev;
  }
  readDraft();
  if (hasMultiAppSharedPortChanged(prev)) {
    const syncRes = propagateMultiGameAppUpdates(prev);
    if (syncRes.updatedPorts > 0) {
      notice(
        `Se ${syncRes.updatedPorts === 1 ? "actualizó" : "actualizaron"} ${syncRes.updatedPorts} ${syncRes.updatedPorts === 1 ? "port" : "ports"} en ${syncRes.updatedGames} ${syncRes.updatedGames === 1 ? "juego asociado" : "juegos asociados"} a ${prev.name || "la Multi-Game App"}.`,
        "success"
      );
    }
  }
  return prev;
}
$("game-list").addEventListener("submit", async (event) => {
  const form = event.target.closest("#add-watcher-form");
  if (!form) return;
  event.preventDefault();
  if (watchersState.checking) return;
  const name = String(form.elements.namedItem("name")?.value || "").trim();
  const sourceUrl = String(form.elements.namedItem("sourceUrl")?.value || "").trim();
  const defaultPlatform = String(form.elements.namedItem("defaultPlatform")?.value || "").trim();
  const includeMissing = Boolean(form.elements.namedItem("includeMissing")?.checked);
  if (!name || !sourceUrl) return;

  const repoSlug = normalizeGithubSlug(sourceUrl) || "";
  const baseId = makeSlug(name || repoSlug || "proyecto") || "proyecto";
  let id = baseId;
  let n = 2;
  while (watchersState.watchers.some((w) => w.id === id)) id = `${baseId}-${n++}`;

  const nextWatcher = normalizeWatcherEntry({
    id,
    name,
    sourceUrl: sourceUrl.includes("://") ? sourceUrl : (repoSlug ? `https://github.com/${repoSlug}` : sourceUrl),
    repoSlug,
    defaultPlatform,
  });

  watchersState.checking = true;
  watchersState.error = "";
  renderGameList();
  try {
    const res = await checkWatcherForNewEntries(nextWatcher, {
      seedOnly: !includeMissing,
      includeCatalogMissing: includeMissing,
    });
    const repoLower = String(repoSlug || "").toLowerCase();
    const sourceLower = String(nextWatcher.sourceUrl || "").replace(/\/+$/, "").toLowerCase();
    watchersState.dismissedDefaults = (watchersState.dismissedDefaults || []).filter((defId) => {
      const def = DEFAULT_PROJECT_WATCHERS.find((d) => d.id === defId);
      const defRepoLower = String(def?.repoSlug || "").toLowerCase();
      const defSourceLower = String(def?.sourceUrl || "").replace(/\/+$/, "").toLowerCase();
      return !(
        def &&
        (def.id === id ||
          (repoLower && defRepoLower === repoLower) ||
          (sourceLower && defSourceLower === sourceLower))
      );
    });
    watchersState.watchers.push(nextWatcher);
    watchersState.addFormOpen = false;
    await enqueueWatchersSave(true);
    if (includeMissing) {
      notice(
        `«${nextWatcher.name}» agregado: ${res.addedNewCount} faltante(s) de ${res.totalRemote} título(s).`,
        "success"
      );
    } else {
      notice(
        `«${nextWatcher.name}» agregado (${res.totalRemote} títulos fijados como base). Solo avisará cuando sume juegos nuevos.`,
        "success"
      );
    }
  } catch (error) {
    watchersState.error = error?.message || "No se pudo leer la lista de juegos de esa fuente.";
    notice(watchersState.error, "error");
  } finally {
    watchersState.checking = false;
    renderGameList();
  }
});
$("game-list").addEventListener("click", (event) => {
  const toggleAddBtn = event.target.closest("[data-toggle-add-watcher]");
  if (toggleAddBtn) {
    watchersState.addFormOpen = !watchersState.addFormOpen;
    watchersState.error = "";
    renderGameList();
    return;
  }
  const checkAllBtn = event.target.closest("[data-check-all-watchers]");
  if (checkAllBtn) {
    void checkAllWatchers({ silent: false });
    return;
  }
  const scanMissingBtn = event.target.closest("[data-scan-missing-watcher]");
  if (scanMissingBtn) {
    void checkAllWatchers({
      watcherId: scanMissingBtn.dataset.scanMissingWatcher,
      silent: false,
      includeCatalogMissing: true,
    });
    return;
  }
  const checkSingleBtn = event.target.closest("[data-check-single-watcher]");
  if (checkSingleBtn) {
    void checkAllWatchers({ watcherId: checkSingleBtn.dataset.checkSingleWatcher, silent: false });
    return;
  }
  const openWatcherAppBtn = event.target.closest("[data-open-watcher-app]");
  if (openWatcherAppBtn) {
    syncEditedMultiAppBeforeSwitch();
    openReportPopoverPortId = "";
    const slug = openWatcherAppBtn.dataset.openWatcherApp || "";
    const isAuto = openWatcherAppBtn.dataset.openWatcherAuto === "1";
    const games = state?.catalog?.games || [];
    const targetApp = isAuto
      ? (buildAutoGeneratedMultiGameApps(games).find((a) => a.slug === slug) || games.find((g) => g.slug === slug))
      : games.find((g) => g.slug === slug);
    if (targetApp) {
      selectedGameRef = targetApp;
      selectedSlug = targetApp.slug;
      activeAdminView = "catalog";
      activeMobilePane = "editor";
      captureActiveMultiAppBaseline(targetApp);
      renderAll();
      window.scrollTo({ top: 0, behavior: "instant" });
    }
    return;
  }
  const addDetectedBtn = event.target.closest("[data-add-detected-entry]");
  if (addDetectedBtn) {
    addDetectedWatcherEntryToCatalog(
      addDetectedBtn.dataset.addDetectedEntry,
      addDetectedBtn.dataset.itemKey
    );
    return;
  }
  const dismissBtn = event.target.closest("[data-dismiss-detected-entry]");
  if (dismissBtn) {
    const watcher = watchersState.watchers.find((w) => w.id === dismissBtn.dataset.dismissDetectedEntry);
    const key = dismissBtn.dataset.itemKey;
    if (!watcher || !key) return;
    watcher.detectedItems = (watcher.detectedItems || []).filter((d) => d.key !== key);
    renderGameList();
    void enqueueWatchersSave();
    return;
  }
  const clearAllBtn = event.target.closest("[data-clear-all-detected]");
  if (clearAllBtn) {
    for (const watcher of watchersState.watchers) {
      watcher.detectedItems = [];
    }
    renderGameList();
    void enqueueWatchersSave(true);
    return;
  }
  const removeWatcherBtn = event.target.closest("[data-remove-watcher]");
  if (removeWatcherBtn) {
    const targetId = removeWatcherBtn.dataset.removeWatcher;
    const watcher = watchersState.watchers.find((w) => w.id === targetId);
    if (!watcher || !confirm(`¿Dejar de monitorear «${watcher.name}»?`)) return;
    watchersState.watchers = watchersState.watchers.filter((w) => w.id !== targetId);
    if (DEFAULT_PROJECT_WATCHERS.some((d) => d.id === targetId)) {
      watchersState.dismissedDefaults = normalizeDismissedDefaults([
        ...(watchersState.dismissedDefaults || []),
        targetId,
      ]);
    }
    renderGameList();
    void enqueueWatchersSave(true);
    notice(`Proyecto «${watcher.name}» eliminado de Novedades.`, "success");
    return;
  }
  const addPortButton = event.target.closest("[data-add-port-platform]");
  if (addPortButton) {
    syncEditedMultiAppBeforeSwitch();
    const platform = addPortButton.dataset.addPortPlatform;
    const base = {name:"Nuevo juego",slug:"nuevo-juego",platform,year:"",coverUrl:"",genre:"",description:"",ports:[]};
    let slug=base.slug,n=2; while(state.catalog.games.some(g=>g.slug===slug)) slug=base.slug+"-"+n++;
    base.slug=slug;
    base.ports.push({portId:generateUniquePortId(base),project:"",developer:"",version:"",controller:"",dualScreen:false,files:"",link:"",url:"",dataUrl:"",githubRepo:"",lastUpdate:"",dateAdded:new Date().toISOString().slice(0,10),notes:""});
    state.catalog.games.unshift(base);
    selectedGameRef = base;
    selectedSlug = slug;
    activeAdminView = "catalog";
    activeMobilePane = "editor";
    captureActiveMultiAppBaseline(base);
    renderAll();
    return;
  }
  const autoButton = event.target.closest("[data-select-auto-app]");
  if (autoButton) {
    syncEditedMultiAppBeforeSwitch();
    openReportPopoverPortId = "";
    const autoSlug = autoButton.dataset.selectAutoApp;
    const autoApp = buildAutoGeneratedMultiGameApps(state.catalog.games).find((a) => a.slug === autoSlug) || null;
    if (autoApp) {
      selectedGameRef = autoApp;
      selectedSlug = autoApp.slug;
      activeAdminView = "catalog";
      activeMobilePane = "editor";
      openPlatforms.add("Multi-Game Apps");
      captureActiveMultiAppBaseline(autoApp);
      renderAll();
    }
    return;
  }
  const button = event.target.closest("[data-select-game]");
  if (!button) return;
  syncEditedMultiAppBeforeSwitch();
  openReportPopoverPortId = "";
  const nextSlug = button.dataset.selectGame;
  selectedGameRef = state.catalog.games.find((g) => g.slug === nextSlug) || null;
  selectedSlug = nextSlug;
  activeAdminView = "catalog";
  activeMobilePane = "editor";
  captureActiveMultiAppBaseline(selectedGameRef);
  renderAll();
});

$("new-game").addEventListener("click", () => {
  syncEditedMultiAppBeforeSwitch();
  openReportPopoverPortId = "";
  const base = { name:"Nuevo juego", slug:"nuevo-juego", platform:"", year:"", coverUrl:"", genre:"", description:"", ports:[] };
  let slug = base.slug, n = 2;
  while (state.catalog.games.some(g=>g.slug===slug)) slug = base.slug + "-" + n++;
  base.slug = slug;
  state.catalog.games.unshift(base);
  selectedGameRef = base;
  selectedSlug = slug;
  activeAdminView = "catalog";
  activeMobilePane = "editor";
  captureActiveMultiAppBaseline(base);
  renderAll();
});
$("delete-game").addEventListener("click", async () => {
  const game = currentGame();
  if (!game) return;
  if (game._isAutoMultiApp) {
    notice("Esta entrada se genera automáticamente por los juegos que comparten el mismo proyecto. Editá el proyecto en esos juegos para quitarla.", "");
    return;
  }
  if (!confirm("¿Eliminar " + game.name + " del catálogo? Se aplicará localmente hasta que publiques.")) return;
  openReportPopoverPortId = "";
  state.catalog.games = state.catalog.games.filter(g => g !== game);
  selectedGameRef = state.catalog.games[0] || null;
  selectedSlug = selectedGameRef?.slug || "";
  captureActiveMultiAppBaseline(selectedGameRef);
  await writeLocalDraftRecord({
    baseSha: remoteStateSha,
    savedAt: new Date().toISOString(),
    state,
  });
  hasLocalDraftSaved = true;
  lastSavedDraftSnapshot = canonicalizeCatalog(state.catalog);
  renderAll();
  notice("Juego eliminado localmente. Hacé clic en «Publicar» arriba para subir los cambios.", "success");
});
$("add-port").addEventListener("click", () => {
  const game = readDraft({ promoteAuto: true });
  game.ports.unshift({portId:generateUniquePortId(game),project:"",developer:"",version:"",controller:"",dualScreen:false,files:"",link:"",url:"",dataUrl:"",githubRepo:"",lastUpdate:"",dateAdded:new Date().toISOString().slice(0,10),notes:""});
  renderEditor();
  updatePublishUi();
});
$("ports-list").addEventListener("focusin", (event) => {
  const input = event.target.closest("[data-port-field]");
  if (!input || !SUGGEST_FIELDS.has(input.dataset.portField)) return;
  const wrap = input.closest(".field-suggest-wrap");
  if (!wrap) return;
  const pendingTimer = suggestCloseTimers.get(wrap);
  if (pendingTimer) {
    clearTimeout(pendingTimer);
    suggestCloseTimers.delete(wrap);
  }
  closeSuggestMenus(wrap);
  renderSuggestMenuForInput(input);
});
$("ports-list").addEventListener("input", (event) => {
  const input = event.target.closest("[data-port-field]");
  if (!input) return;
  if (
    input.dataset.portField === "url" ||
    input.dataset.portField === "link" ||
    input.dataset.portField === "mirrorUrl"
  ) {
    syncPortOpenLink(input.closest("[data-port-card]"));
  }
  if (!SUGGEST_FIELDS.has(input.dataset.portField)) return;
  renderSuggestMenuForInput(input);
});
$("ports-list").addEventListener("change", (event) => {
  const downCheckbox = event.target.closest('input[type="checkbox"][data-port-field="down"]');
  if (downCheckbox) {
    const card = downCheckbox.closest("[data-port-card]");
    const mirrorRow = card?.querySelector("[data-port-mirror-row]");
    const toggleLabel = downCheckbox.closest(".port-down-toggle");
    const isChecked = Boolean(downCheckbox.checked);
    if (mirrorRow) mirrorRow.hidden = !isChecked;
    if (toggleLabel) toggleLabel.classList.toggle("is-checked", isChecked);
    syncPortOpenLink(card);
    readDraft();
    renderEditorAlerts();
    renderGameList();
    updatePublishUi();
    if (isChecked) {
      const mirrorInput = card?.querySelector('[data-port-field="mirrorUrl"]');
      if (mirrorInput && !mirrorInput.value.trim()) {
        mirrorInput.focus();
      }
    }
    return;
  }

  const manualCheckbox = event.target.closest('input[type="checkbox"][data-port-field="manualCheck"]');
  if (manualCheckbox) {
    const toggleLabel = manualCheckbox.closest(".port-manual-toggle");
    if (toggleLabel) toggleLabel.classList.toggle("is-checked", Boolean(manualCheckbox.checked));
    readDraft();
    renderGameList();
    updatePublishUi();
    return;
  }

  const dualScreenCheckbox = event.target.closest('input[type="checkbox"][data-port-field="dualScreen"]');
  if (dualScreenCheckbox) {
    const toggleLabel = dualScreenCheckbox.closest(".port-dual-screen-toggle");
    if (toggleLabel) toggleLabel.classList.toggle("is-checked", Boolean(dualScreenCheckbox.checked));
    readDraft();
    renderGameList();
    updatePublishUi();
  }
});
$("ports-list").addEventListener("focusout", (event) => {
  const wrap = event.target.closest(".field-suggest-wrap");
  if (!wrap) return;
  const pendingTimer = suggestCloseTimers.get(wrap);
  if (pendingTimer) clearTimeout(pendingTimer);
  const timer = setTimeout(() => {
    suggestCloseTimers.delete(wrap);
    if (!wrap.contains(document.activeElement)) {
      const menu = wrap.querySelector(".suggest-menu");
      const input = wrap.querySelector("[data-port-field]");
      if (menu) {
        menu.hidden = true;
        menu.innerHTML = "";
      }
      if (input) input.setAttribute("aria-expanded", "false");
    }
  }, 160);
  suggestCloseTimers.set(wrap, timer);
});
$("ports-list").addEventListener("mousedown", (event) => {
  if (event.target.closest("[data-suggest-value]")) {
    event.preventDefault();
  }
});
$("ports-list").addEventListener("keydown", (event) => {
  if (event.key === "Enter" && event.target?.matches?.("[data-port-report-reply-input]")) {
    event.preventDefault();
    return;
  }
  const input = event.target.closest("[data-port-field]");
  if (!input || !SUGGEST_FIELDS.has(input.dataset.portField)) return;
  const wrap = input.closest(".field-suggest-wrap");
  const menu = wrap?.querySelector(".suggest-menu");
  if (!menu) return;
  if (event.key === "Escape" && !menu.hidden) {
    event.preventDefault();
    closeSuggestMenus();
    return;
  }
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    if (menu.hidden) renderSuggestMenuForInput(input);
    const options = [...menu.querySelectorAll(".suggest-option")];
    if (!options.length) return;
    event.preventDefault();
    const activeIndex = options.findIndex((opt) => opt.classList.contains("is-active"));
    const delta = event.key === "ArrowDown" ? 1 : -1;
    const nextIndex = activeIndex === -1
      ? (delta > 0 ? 0 : options.length - 1)
      : (activeIndex + delta + options.length) % options.length;
    options.forEach((opt, idx) => opt.classList.toggle("is-active", idx === nextIndex));
    return;
  }
  if (event.key === "Enter" && !menu.hidden) {
    const active = menu.querySelector(".suggest-option.is-active");
    if (active) {
      event.preventDefault();
      applySuggestionToInput(input, active.dataset.suggestValue || "");
    }
  }
});
$("ports-list").addEventListener("click", async (event) => {
  const disabledOpenLink = event.target.closest("[data-open-port].is-disabled, [data-open-mirror].is-disabled");
  if (disabledOpenLink) {
    event.preventDefault();
    return;
  }
  const suggestButton = event.target.closest("[data-suggest-value]");
  if (suggestButton) {
    const wrap = suggestButton.closest(".field-suggest-wrap");
    const input = wrap?.querySelector("[data-port-field]");
    applySuggestionToInput(input, suggestButton.dataset.suggestValue || "");
    return;
  }
  const removeButton = event.target.closest("[data-remove-port]");
  if (removeButton) {
    const game = readDraft();
    game.ports.splice(Number(removeButton.dataset.removePort),1);
    renderEditor();
    updatePublishUi();
    return;
  }
  const toggleReportButton = event.target.closest("[data-toggle-port-report-popover]");
  if (toggleReportButton) {
    const portId = String(toggleReportButton.dataset.togglePortReportPopover || "").trim();
    openReportPopoverPortId = openReportPopoverPortId === portId ? "" : portId;
    updateOpenReportPopoverUi();
    return;
  }
  const closeReportButton = event.target.closest("[data-close-port-report-popover]");
  if (closeReportButton) {
    openReportPopoverPortId = "";
    updateOpenReportPopoverUi();
    return;
  }
  const resolveReportButton = event.target.closest("[data-resolve-port-reports]");
  if (resolveReportButton) {
    if (resolveReportButton.disabled) return;
    if (busy) {
      notice("Esperá a que termine la operación actual.", "error");
      return;
    }
    let reportKeys = [];
    try {
      const parsed = JSON.parse(resolveReportButton.dataset.reportKeys || "[]");
      if (Array.isArray(parsed)) reportKeys = parsed.filter(Boolean);
    } catch {
      reportKeys = [];
    }
    if (!reportKeys.length) return;
    const reportsBox = resolveReportButton.closest(".port-report-popover");
    const replyInput = reportsBox?.querySelector("[data-port-report-reply-input]");
    const resolutionNote = String(replyInput?.value || "").replace(/\s+/g, " ").trim().slice(0, 500);
    const portId = String(resolveReportButton.dataset.resolvePortReports || "").trim();
    const boxButtons = [...(reportsBox?.querySelectorAll(".port-report-resolve-btn") || [resolveReportButton])];
    const previousLabels = new Map(boxButtons.map((btn) => [btn, btn.textContent]));
    boxButtons.forEach((btn) => { btn.disabled = true; });
    if (replyInput) replyInput.disabled = true;
    resolveReportButton.textContent = "Cerrando…";
    try {
      const token = getStoredGithubPat() || pat;
      const result = await updateCommunityLinkReportStatus(reportKeys, "resolved", {
        pat: token,
        resolutionNote,
      });
      const updatedReports = result.reports || [];
      const keySet = new Set(reportKeys);
      const closedIds = updatedReports
        .filter((item) => keySet.has(item.reportKey) && item.id !== null && item.id !== undefined && String(item.id).trim() !== "")
        .map((item) => String(item.id).trim());
      let notifySuffix = "";
      if (closedIds.length > 0) {
        const activeGame = currentGame();
        const activePort = (activeGame?.ports || []).find((p) => String(p?.portId || "").trim() === portId) || null;
        try {
          const notifyRes = await sendLinkReportResolutionNotifications(closedIds, {
            message: resolutionNote,
            gameSlug: activeGame?.slug || "",
            gameName: activeGame?.name || "",
            portName: activePort?.project || "",
            pat: token,
          });
          if (notifyRes.notified > 0) {
            notifySuffix = ` Se notificó a ${notifyRes.notified} ${notifyRes.notified === 1 ? "usuario" : "usuarios"}.`;
          }
        } catch {
          notifySuffix = " (No se pudo enviar la notificación; verificá el deploy de Supabase.)";
        }
      }
      syncPendingReportsIndex(updatedReports);
      if (communityState) {
        const pendingCount = updatedReports.filter((item) => item.status !== "resolved").length;
        communityState = {
          ...communityState,
          reportsUpdatedAt: result.updatedAt,
          hasReportsFile: true,
          totals: {
            ...communityState.totals,
            linkReports: pendingCount,
            resolvedLinkReports: updatedReports.length - pendingCount,
            totalLinkReports: updatedReports.length,
          },
          reports: updatedReports,
        };
      }
      if (state) {
        renderGameList();
        renderEditorAlerts();
        syncPortsPendingReportsUi();
      }
      notice(
        (reportKeys.length > 1
          ? `Se cerraron ${reportKeys.length} reportes como corregidos.`
          : "Reporte cerrado como corregido.") + notifySuffix,
        "success"
      );
    } catch (error) {
      boxButtons.forEach((btn) => {
        btn.disabled = false;
        btn.textContent = previousLabels.get(btn) || "Cerrar como corregido";
      });
      if (replyInput) replyInput.disabled = false;
      notice(error.message || "No se pudo cerrar el reporte.", "error");
    }
    return;
  }
  const syncGameButton = event.target.closest("[data-sync-game]");
  if (syncGameButton) {
    if (busy) return;
    await syncCurrentGameSources();
    return;
  }
  const inspectButton = event.target.closest("[data-inspect-port]");
  if (!inspectButton || busy) return;
  const game = readDraft();
  const port = game.ports[Number(inspectButton.dataset.inspectPort)];
  const target = port?.githubRepo || port?.url || port?.link;
  if (!target) return notice("Este port no tiene una fuente para consultar.", "error");
  setBusy(true, "Consultando fuente del port…");
  try {
    const result = await runGithubLookup("port_source", target, { timeoutMs:180000, pollIntervalMs:1000 });
    const info = result?.data || result;
    const fields = {project:info.project || info.name,developer:info.developer,version:info.version,files:info.files,link:info.link,url:info.repoUrl || info.url || target,githubRepo:info.githubRepo || info.syncTarget,portId:info.portId,lastUpdate:info.lastUpdate};
    for (const [key,value] of Object.entries(fields)) if (value && !port[key]) port[key] = value;
    if (info?.status) port.githubStatus = info.status;
    if (info?.syncProvider) port.syncProvider = info.syncProvider;
    if (info?.syncTarget) port.syncTarget = info.syncTarget;
    if (info?.status && info.status !== "down") {
      port.lastCheckedAt = new Date().toISOString();
      clearPortSyncErrors({ portId: port.portId, gameSlug: game.slug });
    }
    const multiSync = propagateMultiGameAppUpdates(game);
    if (multiSync.updatedPorts > 0) captureActiveMultiAppBaseline(game);
    renderAll();
    const syncExtra = multiSync.updatedPorts > 0
      ? ` También se ${multiSync.updatedPorts === 1 ? "actualizó" : "actualizaron"} ${multiSync.updatedPorts} ${multiSync.updatedPorts === 1 ? "port" : "ports"} en ${multiSync.updatedGames} ${multiSync.updatedGames === 1 ? "juego asociado" : "juegos asociados"}.`
      : "";
    notice(`Fuente consultada. Se completaron los datos disponibles;${syncExtra} guardá localmente cuando termines.`, "success");
  } catch (error) {
    notice(error.message || "No se pudo consultar la fuente.", "error");
  } finally {
    setBusy(false);
  }
});

async function syncCurrentGameSources() {
  const game = readDraft();
  if (!game) return;
  const targets = (game.ports || [])
    .map((port) => ({ port, syncInfo: resolvePortSyncTarget(port) }))
    .filter(({ syncInfo }) => Boolean(syncInfo.provider && syncInfo.target));

  if (!targets.length) {
    notice("Este juego no tiene ports con fuente sincronizable (GitHub, GitLab, Gitea/Codeberg o Play Store).", "error");
    return;
  }

  setBusy(true, `Sincronizando ${game.name || "juego"}…`);
  let updatedCount = 0;
  let downCount = 0;
  let errorCount = 0;
  let firstError = "";

  try {
    const outcomes = await Promise.allSettled(
      targets.map(async ({ port, syncInfo }) => {
        const lookupTarget =
          syncInfo.provider === "gitlab" && !/^https?:\/\//i.test(syncInfo.target)
            ? `https://gitlab.com/${syncInfo.target.replace(/^\/+/, "")}`
            : syncInfo.target;
        const result = await runGithubLookup("port_source", lookupTarget, {
          bypassCache: true,
          timeoutMs: 180000,
          pollIntervalMs: 1000,
        });
        const info = result?.data || result || {};
        const now = new Date().toISOString();

        if (info.status === "down") {
          const downLabel = syncInfo.provider === "playstore" ? "App Down" : "Repo Down";
          const currentLink = String(port.link || "").trim();
          // Preserve intentional labels such as "Mirror" or "Free (Dev Site)".
          // Only use a down label when no label exists or a previous down label is stale.
          const nextLink =
            !currentLink || /^(repo|app)\s*down$/i.test(currentLink)
              ? downLabel
              : currentLink;
          const changed =
            port.githubStatus !== "down" ||
            port.link !== nextLink ||
            port.syncProvider !== syncInfo.provider ||
            port.syncTarget !== syncInfo.target;
          Object.assign(port, {
            githubRepo: syncInfo.githubRepo || "",
            syncProvider: syncInfo.provider,
            syncTarget: syncInfo.target,
            githubStatus: "down",
            link: nextLink,
            lastCheckedAt: now,
          });
          return { status: "down", changed };
        }

        const nextVersion = info.version || port.version;
        const nextLastUpdate = info.lastUpdate || port.lastUpdate;
        const nextLink =
          port.link === "Repo Down" ||
          port.link === "App Down" ||
          !port.link ||
          /github|gitlab|gitea|codeberg|play\s*store|playstore/i.test(port.link)
            ? (info.link || port.link)
            : port.link;

        let nextUrl = port.url;
        if (syncInfo.provider === "github") {
          const parsed = parseGithubRepo(port.url);
          if (
            !nextUrl ||
            info.moved ||
            (parsed && info.apkUrl && /\/releases\/|github\.com/i.test(nextUrl))
          ) {
            nextUrl = info.repoUrl || nextUrl;
          }
        } else if (syncInfo.provider === "gitlab") {
          const parsed = parseGitlabProject(port.url, { allowAnyHost: true });
          if (
            !nextUrl ||
            info.moved ||
            (parsed && info.apkUrl && /\/releases\/|gitlab\./i.test(nextUrl))
          ) {
            nextUrl = info.apkUrl || info.repoUrl || nextUrl;
          }
        } else if (syncInfo.provider === "gitea") {
          const parsed = parseGiteaRepo(port.url, { allowAnyHost: true });
          if (
            !nextUrl ||
            info.moved ||
            (parsed && info.apkUrl && /\/releases\//i.test(nextUrl))
          ) {
            nextUrl =
              parsed && info.apkUrl && /\/releases\//i.test(nextUrl || "")
                ? info.apkUrl
                : (info.repoUrl || nextUrl);
          }
        } else if (syncInfo.provider === "playstore" && !nextUrl) {
          nextUrl = info.storeUrl || info.repoUrl || nextUrl;
        }

        const nextGithubRepo =
          syncInfo.provider === "github"
            ? (info.githubRepo || syncInfo.githubRepo || "")
            : "";
        const nextSyncTarget = info.syncTarget || syncInfo.target;
        const nextStatus = info.status || "ok";
        const changed =
          nextVersion !== port.version ||
          nextLastUpdate !== port.lastUpdate ||
          nextGithubRepo !== port.githubRepo ||
          syncInfo.provider !== (port.syncProvider || "") ||
          nextSyncTarget !== (port.syncTarget || "") ||
          nextUrl !== port.url ||
          nextLink !== port.link ||
          port.githubStatus !== nextStatus;

        Object.assign(port, {
          githubRepo: nextGithubRepo,
          syncProvider: syncInfo.provider,
          syncTarget: nextSyncTarget,
          githubStatus: nextStatus,
          version: nextVersion,
          lastUpdate: nextLastUpdate,
          url: nextUrl,
          link: nextLink,
          lastCheckedAt: now,
        });
        clearPortSyncErrors({ portId: port.portId, gameSlug: game.slug });
        return { status: nextStatus, changed };
      })
    );

    for (const outcome of outcomes) {
      if (outcome.status === "fulfilled") {
        if (outcome.value.status === "down") downCount++;
        if (outcome.value.changed) updatedCount++;
      } else {
        errorCount++;
        if (!firstError) firstError = outcome.reason?.message || "Error consultando fuente.";
      }
    }

    const multiSync = propagateMultiGameAppUpdates(game);
    if (multiSync.updatedPorts > 0) {
      captureActiveMultiAppBaseline(game);
    }

    renderAll();

    if (errorCount > 0 && updatedCount === 0 && downCount === 0) {
      notice(`Error al sincronizar ${game.name || "el juego"}: ${firstError}`, "error");
    } else {
      const details = [];
      if (updatedCount > 0) details.push(`${updatedCount} port(s) actualizado(s)`);
      if (multiSync.updatedPorts > 0) details.push(`${multiSync.updatedPorts} port(s) en ${multiSync.updatedGames} juego(s) asociado(s)`);
      if (downCount > 0) details.push(`${downCount} caído(s)`);
      if (errorCount > 0) details.push(`${errorCount} con error`);
      const summary = details.length ? details.join(", ") : "sin cambios nuevos";
      notice(
        `Sync de ${game.name || "juego"} completado (${summary}). Guardá localmente cuando termines.`,
        errorCount > 0 || downCount > 0 ? "error" : "success"
      );
    }
  } finally {
    setBusy(false);
  }
}
$("game-form").addEventListener("input", (event) => {
  const game = currentGame();
  if (!game) return;
  if (event.target?.name === "platform" && event.target.value === "__add_new__") return;
  readDraft({ promoteAuto: true });
  if (event.target?.name === "coverUrl") {
    renderCoverPreview(event.target.value.trim());
  }
  if (event.target?.name === "name") {
    $("editor-title").textContent = event.target.value.trim() || "Nuevo juego";
    renderEditorAlerts();
    renderGameList();
  }
  if (
    isMultiGameAppEntry(game) &&
    (event.target?.name === "name" || event.target?.dataset?.portField === "project")
  ) {
    renderMultiAppBanner();
    renderMultiAppCompatEditor();
  }
  updatePublishUi();
});

$("multi-app-compat-editor")?.addEventListener("error", (event) => {
  if (event.target?.matches?.("img.multi-app-compat-cover")) {
    event.target.hidden = true;
  }
}, true);

$("multi-app-compat-editor")?.addEventListener("input", (event) => {
  const game = currentGame();
  if (event.target?.matches?.("[data-compat-url-input]")) {
    if (!game || !isMultiGameAppEntry(game)) return;
    if (game._isAutoMultiApp) promoteVirtualMultiApp(game);
    game.compatibleGamesUrl = String(event.target.value || "").trim();
    updatePublishUi();
    return;
  }
  if (event.target?.matches?.("[data-compat-picker-search]")) {
    if (!multiAppCompatActivePicker || multiAppCompatActivePicker.gameRef !== game) return;
    const nextQuery = String(event.target.value || "");
    multiAppCompatActivePicker.query = nextQuery;
    const picker = event.target.closest(".multi-app-compat-inline-picker");
    const select = picker?.querySelector("[data-compat-existing-game]");
    if (select) {
      select.innerHTML = buildExistingCatalogGameOptionsHtml(
        multiAppCompatActivePicker.selectedSlug || "",
        nextQuery
      );
      multiAppCompatActivePicker.selectedSlug = String(select.value || "");
    }
    return;
  }
  if (!event.target?.matches?.("[data-compat-filter-input]")) return;
  multiAppCompatFilterQuery = event.target.value || "";
  const cursorPos = event.target.selectionStart ?? multiAppCompatFilterQuery.length;
  renderMultiAppCompatEditor();
  const nextInput = $("multi-app-compat-editor")?.querySelector("[data-compat-filter-input]");
  if (nextInput) {
    nextInput.focus();
    try { nextInput.setSelectionRange(cursorPos, cursorPos); } catch {}
  }
});

$("multi-app-compat-editor")?.addEventListener("change", (event) => {
  if (!event.target?.matches?.("[data-compat-existing-game]")) return;
  const game = currentGame();
  if (!multiAppCompatActivePicker || multiAppCompatActivePicker.gameRef !== game) return;
  multiAppCompatActivePicker.selectedSlug = String(event.target.value || "");
});

$("multi-app-compat-editor")?.addEventListener("keydown", (event) => {
  const game = currentGame();
  if (!game || !isMultiGameAppEntry(game)) return;
  if (event.key === "Escape" && multiAppCompatActivePicker) {
    event.preventDefault();
    multiAppCompatActivePicker = null;
    renderMultiAppCompatEditor();
    return;
  }
  if (event.key !== "Enter") return;
  if (event.target?.matches?.("[data-compat-url-input]")) {
    event.preventDefault();
    void fetchCompatibleGamesFromUrl(game, event.target.value);
    return;
  }
  if (event.target?.matches?.("[data-compat-picker-search]")) {
    event.preventDefault();
    const picker = event.target.closest(".multi-app-compat-inline-picker");
    picker?.querySelector("[data-compat-picker-confirm]")?.click();
    return;
  }
  if (event.target?.matches?.("[data-compat-add-name], [data-compat-add-meta]")) {
    event.preventDefault();
    $("multi-app-compat-editor")?.querySelector("[data-compat-add-btn]")?.click();
  }
});

$("multi-app-compat-editor")?.addEventListener("click", (event) => {
  const game = currentGame();
  if (!game || !isMultiGameAppEntry(game)) return;

  const fetchUrlBtn = event.target.closest("[data-fetch-compat-url-btn]");
  if (fetchUrlBtn) {
    const urlInput = $("multi-app-compat-editor")?.querySelector("[data-compat-url-input]");
    void fetchCompatibleGamesFromUrl(game, urlInput?.value ?? game.compatibleGamesUrl ?? "");
    return;
  }

  const useSuggestedBtn = event.target.closest("[data-use-suggested-compat-url]");
  if (useSuggestedBtn) {
    const suggestedUrl = String(useSuggestedBtn.dataset.useSuggestedCompatUrl || "").trim();
    if (!suggestedUrl) return;
    if (game._isAutoMultiApp) promoteVirtualMultiApp(game);
    game.compatibleGamesUrl = suggestedUrl;
    setMultiAppCompatFeedback(game, "", "");
    renderMultiAppCompatEditor();
    updatePublishUi();
    const urlInput = $("multi-app-compat-editor")?.querySelector("[data-compat-url-input]");
    if (urlInput) urlInput.focus();
    return;
  }

  const addBtn = event.target.closest("[data-compat-add-btn]");
  if (addBtn) {
    const host = $("multi-app-compat-editor");
    const nameInput = host?.querySelector("[data-compat-add-name]");
    const metaInput = host?.querySelector("[data-compat-add-meta]");
    const name = String(nameInput?.value || "").trim();
    const subtitle = String(metaInput?.value || "").trim();
    if (!name) return;
    if (game._isAutoMultiApp) promoteVirtualMultiApp(game);
    game.compatibleGames = normalizeCompatibleGamesList([
      ...(Array.isArray(game.compatibleGames) ? game.compatibleGames : []),
      { name, subtitle, version: "", platform: "" },
    ]);
    renderMultiAppCompatEditor();
    updatePublishUi();
    return;
  }

  const openPickerBtn = event.target.closest("[data-compat-open-picker]");
  if (openPickerBtn) {
    const mode = openPickerBtn.dataset.compatOpenPicker === "add-port" ? "add-port" : "link-existing";
    const rowId = openPickerBtn.dataset.rowId || "";
    const isSameOpen =
      multiAppCompatActivePicker &&
      multiAppCompatActivePicker.gameRef === game &&
      multiAppCompatActivePicker.rowId === rowId &&
      multiAppCompatActivePicker.mode === mode;
    if (isSameOpen) {
      multiAppCompatActivePicker = null;
      renderMultiAppCompatEditor();
      return;
    }
    multiAppCompatActivePicker = {
      gameRef: game,
      rowId,
      mode,
      name: openPickerBtn.dataset.entryName || "",
      subtitle: openPickerBtn.dataset.entrySubtitle || "",
      platform: openPickerBtn.dataset.entryPlatform || "",
      watcherId: openPickerBtn.dataset.watcherId || "",
      itemKey: openPickerBtn.dataset.itemKey || "",
      query: "",
      selectedSlug: mode === "link-existing" ? (openPickerBtn.dataset.linkedSlug || "") : "",
    };
    renderMultiAppCompatEditor();
    const searchInput = $("multi-app-compat-editor")?.querySelector("[data-compat-picker-search]");
    if (searchInput) searchInput.focus();
    return;
  }

  const cancelPickerBtn = event.target.closest("[data-compat-picker-cancel]");
  if (cancelPickerBtn) {
    multiAppCompatActivePicker = null;
    renderMultiAppCompatEditor();
    return;
  }

  const confirmPickerBtn = event.target.closest("[data-compat-picker-confirm]");
  if (confirmPickerBtn) {
    if (!multiAppCompatActivePicker || multiAppCompatActivePicker.gameRef !== game) return;
    const pickerEl = confirmPickerBtn.closest(".multi-app-compat-inline-picker");
    const select = pickerEl?.querySelector("[data-compat-existing-game]");
    const targetSlug = String(select?.value || "").trim();
    if (!targetSlug) {
      notice(
        multiAppCompatActivePicker.mode === "add-port"
          ? "Seleccioná un juego existente para agregar el port."
          : "Seleccioná un juego existente para vincularlo.",
        "error"
      );
      return;
    }
    const payload = { ...multiAppCompatActivePicker };
    if (payload.mode === "add-port") {
      addGameOrPortFromMultiApp(game, {
        name: payload.name,
        subtitle: payload.subtitle,
        platformHint: payload.platform,
        watcherId: payload.watcherId,
        itemKey: payload.itemKey,
        mode: "add-port",
        targetSlug,
      });
    } else {
      linkMultiAppCompatEntryToExistingGame(game, {
        name: payload.name,
        gameSlug: targetSlug,
        watcherId: payload.watcherId,
        itemKey: payload.itemKey,
        subtitle: payload.subtitle,
        platform: payload.platform,
      });
    }
    return;
  }

  const addPortBtn = event.target.closest("[data-compat-add-port]");
  if (addPortBtn) {
    addGameOrPortFromMultiApp(game, {
      name: addPortBtn.dataset.entryName || "",
      subtitle: addPortBtn.dataset.entrySubtitle || "",
      platformHint: addPortBtn.dataset.entryPlatform || "",
      watcherId: addPortBtn.dataset.watcherId || "",
      itemKey: addPortBtn.dataset.itemKey || "",
      mode: "add-port",
    });
    return;
  }

  const addGameBtn = event.target.closest("[data-compat-add-game]");
  if (addGameBtn) {
    addGameOrPortFromMultiApp(game, {
      name: addGameBtn.dataset.entryName || "",
      subtitle: addGameBtn.dataset.entrySubtitle || "",
      platformHint: addGameBtn.dataset.entryPlatform || "",
      watcherId: addGameBtn.dataset.watcherId || "",
      itemKey: addGameBtn.dataset.itemKey || "",
      mode: "add-game",
    });
    return;
  }

  const dismissDetectedBtn = event.target.closest("[data-compat-dismiss-detected]");
  if (dismissDetectedBtn) {
    const watcher = watchersState.watchers.find((w) => w.id === dismissDetectedBtn.dataset.compatDismissDetected);
    const key = dismissDetectedBtn.dataset.itemKey;
    if (!watcher || !key) return;
    watcher.detectedItems = (watcher.detectedItems || []).filter((d) => d.key !== key);
    if (multiAppCompatActivePicker?.rowId === `detected:${watcher.id}:${key}`) {
      multiAppCompatActivePicker = null;
    }
    renderMultiAppCompatEditor();
    renderGameList();
    void enqueueWatchersSave();
    return;
  }

  const clearDetectedBtn = event.target.closest("[data-compat-clear-detected]");
  if (clearDetectedBtn) {
    const matchedWatchers = findWatchersForMultiApp(game);
    for (const w of matchedWatchers) {
      w.detectedItems = [];
    }
    if (multiAppCompatActivePicker?.rowId?.startsWith("detected:")) {
      multiAppCompatActivePicker = null;
    }
    renderMultiAppCompatEditor();
    renderGameList();
    void enqueueWatchersSave(true);
    notice(`Avisos de novedades limpiados para ${game.name || "esta app"}.`, "success");
    return;
  }

  const addToListBtn = event.target.closest("[data-compat-add-to-list]");
  if (addToListBtn) {
    const added = appendEntriesToMultiAppCompatList(
      game,
      [{
        name: addToListBtn.dataset.entryName || "",
        subtitle: addToListBtn.dataset.entrySubtitle || "",
        since: addToListBtn.dataset.entryVersion || "",
        platformHint: addToListBtn.dataset.entryPlatform || "",
      }],
      { allowPromote: true, preserveAutoLinked: true }
    );
    if (added > 0) {
      catalogListCache = null;
      renderMultiAppCompatEditor();
      renderGameList();
      updatePublishUi();
      notice(`«${addToListBtn.dataset.entryName || "Juego"}» agregado a la lista general (pendiente de publicar).`, "success");
    }
    return;
  }

  const addAllDetectedBtn = event.target.closest("[data-compat-add-all-detected-to-list]");
  if (addAllDetectedBtn) {
    const pendingRows = getPendingDetectedForMultiApp(game);
    const added = appendEntriesToMultiAppCompatList(
      game,
      pendingRows.map(({ item }) => item),
      { allowPromote: true, preserveAutoLinked: true }
    );
    if (added > 0) {
      catalogListCache = null;
      renderMultiAppCompatEditor();
      renderGameList();
      updatePublishUi();
      notice(`Se ${added === 1 ? "agregó" : "agregaron"} ${added} ${added === 1 ? "juego" : "juegos"} a la lista general (pendiente de publicar).`, "success");
    }
    return;
  }

  const removeBtn = event.target.closest("[data-remove-app-compat]");
  if (removeBtn) {
    const targetKey = removeBtn.dataset.removeAppCompat;
    if (game._isAutoMultiApp) promoteVirtualMultiApp(game);
    game.compatibleGames = normalizeCompatibleGamesList(
      (game.compatibleGames || []).filter(
        (item) => normalizeWatcherNameKey(typeof item === "string" ? item : item?.name, false) !== targetKey
      )
    );
    let watcherChanged = false;
    for (const w of findWatchersForMultiApp(game)) {
      const before = (w.detectedItems || []).length;
      w.detectedItems = (w.detectedItems || []).filter(
        (d) => (d.nameKey || normalizeWatcherNameKey(d.name, false)) !== targetKey
      );
      if (w.detectedItems.length !== before) watcherChanged = true;
    }
    if (watcherChanged) void enqueueWatchersSave();
    if (multiAppCompatActivePicker?.rowId === `compat:${targetKey}`) {
      multiAppCompatActivePicker = null;
    }
    renderMultiAppCompatEditor();
    renderGameList();
    updatePublishUi();
    return;
  }

  const republishBtn = event.target.closest("[data-republish-app-compat]");
  if (republishBtn) {
    void publishCatalog({ forcePublic: true }).catch((error) => {
      notice(error?.message || "Error republicando el catálogo en GitHub.", "error");
    });
    return;
  }

  const clearBtn = event.target.closest("[data-clear-app-compat]");
  if (clearBtn) {
    const prevCount = normalizeCompatibleGamesList(game.compatibleGames).length;
    if (game._isAutoMultiApp) promoteVirtualMultiApp(game);
    game.compatibleGamesUrl = "";
    game.compatibleGames = [];
    multiAppCompatFilterQuery = "";
    multiAppCompatActivePicker = null;
    const msg = prevCount > 0
      ? `Se borró la lista completa (${prevCount} juegos). Guardá y publicá para volver al método anterior (juegos vinculados por proyecto), o volvé a buscar el mismo enlace para republicarla.`
      : "Lista vacía: esta app vuelve a usar los juegos vinculados por proyecto en el catálogo.";
    setMultiAppCompatFeedback(game, "success", msg);
    notice(msg, "success");
    renderMultiAppCompatEditor();
    renderGameList();
    updatePublishUi();
  }
});
window.addEventListener("beforeunload", (event) => {
  if (!state?.catalog) return;
  const formUnsaved = Boolean(lastSavedDraftSnapshot && canonicalizeCatalog(state.catalog) !== lastSavedDraftSnapshot);
  if (formUnsaved) {
    event.preventDefault();
    event.returnValue = "";
  }
});
$("game-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  try { await saveLocalDraft(); } catch (error) { notice(error.message || "Error guardando localmente.", "error"); }
});
$("publish-button").addEventListener("click", async () => {
  try { await publishCatalog(); } catch (error) { notice(error.message || "Error publicando en GitHub.", "error"); }
});
$("discard-draft-button").addEventListener("click", async () => {
  if (busy || !confirm("¿Descartar todos los cambios locales sin publicar y recargar desde GitHub?")) return;
  setBusy(true, "Recargando catálogo desde GitHub…");
  try {
    await clearLocalDraftRecord();
    await clearPendingCoversStorage();
    pendingCoversMap.clear();
    await loadState({ ignoreLocalDraft: true });
    notice("Borrador local descartado. Se restauró la versión de GitHub.", "success");
  } catch (error) {
    notice(error.message || "No se pudo recargar desde GitHub.", "error");
  } finally {
    setBusy(false);
  }
});
$("admin-bottom-nav")?.addEventListener("click", (event) => {
  const btn = event.target.closest("[data-bottom-nav]");
  if (!btn) return;
  const key = btn.dataset.bottomNav;
  if (key === "more") {
    const menu = $("admin-more-menu");
    if (menu && !menu.hidden) closeMoreMenu();
    else openMoreMenu();
    return;
  }
  closeMoreMenu();
  if (key === "community") {
    setAdminView("community", { communityTab: activeCommunityTab || "overview" });
    return;
  }
  if (key === "updates") {
    setAdminView("catalog", { syncFilter: "updates", mobilePane: "list" });
    return;
  }
  if (key === "editor") {
    const nextFilter = activeSyncFilter === "updates" || activeSyncFilter === "alerts" ? "all" : null;
    setAdminView("catalog", { syncFilter: nextFilter, mobilePane: "editor" });
    document.querySelector(".editor")?.scrollIntoView({ behavior: "smooth", block: "start" });
    return;
  }
  // catalog
  const nextFilter = activeSyncFilter === "updates" || activeSyncFilter === "alerts" ? "all" : null;
  setAdminView("catalog", { syncFilter: nextFilter, mobilePane: "list" });
});
$("admin-more-backdrop")?.addEventListener("click", closeMoreMenu);
$("more-alerts-btn")?.addEventListener("click", () => {
  closeMoreMenu();
  setAdminView("catalog", { syncFilter: "alerts", mobilePane: "list" });
});
$("community-tabs")?.addEventListener("click", (event) => {
  const btn = event.target.closest("[data-community-tab]");
  if (!btn) return;
  const tab = btn.dataset.communityTab;
  if (!COMMUNITY_TAB_LABELS[tab]) return;
  activeCommunityTab = tab;
  syncNavUi();
  renderCommunityActiveTab();
});
$("community-search")?.addEventListener("input", () => {
  const input = $("community-search");
  const clearBtn = $("clear-community-search");
  if (clearBtn && input) clearBtn.hidden = !input.value;
  if (communitySearchTimer) clearTimeout(communitySearchTimer);
  communitySearchTimer = setTimeout(() => {
    communitySearchTimer = null;
    communitySearchQuery = input?.value || "";
    renderCommunityActiveTab();
  }, 90);
});
$("community-search")?.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && $("community-search").value) {
    $("community-search").value = "";
    communitySearchQuery = "";
    if (communitySearchTimer) {
      clearTimeout(communitySearchTimer);
      communitySearchTimer = null;
    }
    renderCommunityActiveTab();
  }
});
$("clear-community-search")?.addEventListener("click", () => {
  const input = $("community-search");
  if (!input) return;
  input.value = "";
  communitySearchQuery = "";
  if (communitySearchTimer) {
    clearTimeout(communitySearchTimer);
    communitySearchTimer = null;
  }
  renderCommunityActiveTab();
  input.focus();
});
$("community-subfilters")?.addEventListener("click", (event) => {
  const linkBtn = event.target.closest("[data-community-link-filter]");
  if (linkBtn) {
    communityLinkFilter = linkBtn.dataset.communityLinkFilter;
    renderCommunityActiveTab();
    return;
  }
  const compatBtn = event.target.closest("[data-community-compat-filter]");
  if (compatBtn) {
    communityCompatFilter = compatBtn.dataset.communityCompatFilter;
    renderCommunityActiveTab();
    return;
  }
  const ratingBtn = event.target.closest("[data-community-rating-sort]");
  if (ratingBtn) {
    communityRatingSort = ratingBtn.dataset.communityRatingSort;
    renderCommunityActiveTab();
    return;
  }
  const popBtn = event.target.closest("[data-community-pop-sort]");
  if (popBtn) {
    communityPopularitySort = popBtn.dataset.communityPopSort;
    renderCommunityActiveTab();
  }
});
$("sync-button").addEventListener("click", async () => {
  closeMoreMenu();
  try { await runSync(false); } catch (error) { notice(error.message || "Falló la sincronización.", "error"); }
});
$("import-button").addEventListener("click", async () => {
  closeMoreMenu();
  if (!confirm("Importar el CSV puede modificar juegos y ports. ¿Continuar?")) return;
  try { await runSync(true); } catch (error) { notice(error.message || "Falló la importación.", "error"); }
});
$("community-button").addEventListener("click", () => {
  closeMoreMenu();
  setAdminView("community", { communityTab: "overview", forceLoadCommunity: true });
});
$("refresh-community").addEventListener("click", refreshCommunityFromActions);
$("close-sync").addEventListener("click", () => $("sync-dialog").close());
$("community-data").addEventListener("click", async (event) => {
  const tabJump = event.target.closest("[data-community-tab-jump]");
  if (tabJump) {
    const targetTab = tabJump.dataset.communityTabJump;
    if (COMMUNITY_TAB_LABELS[targetTab]) {
      activeCommunityTab = targetTab;
      syncNavUi();
      renderCommunityActiveTab();
      window.scrollTo({ top: 0, behavior: "instant" });
    }
    return;
  }

  const jumpGameBtn = event.target.closest("[data-open-community-game]");
  if (jumpGameBtn) {
    const slug = jumpGameBtn.dataset.openCommunityGame || "";
    const isAuto = jumpGameBtn.dataset.openCommunityAuto === "1";
    const games = state?.catalog?.games || [];
    const targetGame = isAuto
      ? (buildAutoGeneratedMultiGameApps(games).find((a) => a.slug === slug) || games.find((g) => g.slug === slug))
      : games.find((g) => g.slug === slug);
    if (targetGame) {
      syncEditedMultiAppBeforeSwitch();
      openReportPopoverPortId = "";
      selectedGameRef = targetGame;
      selectedSlug = targetGame.slug;
      activeAdminView = "catalog";
      activeMobilePane = "editor";
      if (isAuto) openPlatforms.add("Multi-Game Apps");
      else if (targetGame.platform) openPlatforms.add(targetGame.platform);
      captureActiveMultiAppBaseline(targetGame);
      renderAll();
      window.scrollTo({ top: 0, behavior: "instant" });
    } else {
      notice("Ese juego ya no figura en el catálogo actual.", "error");
    }
    return;
  }

  if (event.target.closest("[data-cancel-resolve-report]")) {
    resolvingCommunityReportKey = "";
    if (communityState) renderCommunityDashboard(communityState);
    return;
  }

  const confirmResolveBtn = event.target.closest("[data-confirm-resolve-report]");
  if (confirmResolveBtn && !confirmResolveBtn.disabled) {
    const reportKey = confirmResolveBtn.dataset.confirmResolveReport;
    const reportId = String(confirmResolveBtn.dataset.reportId || "").trim();
    const portId = String(confirmResolveBtn.dataset.portId || "").trim();
    const formEl = confirmResolveBtn.closest("[data-community-resolve-form]");
    const inputEl = formEl?.querySelector("[data-community-resolve-note]");
    const resolutionNote = String(inputEl?.value || "").replace(/\s+/g, " ").trim().slice(0, 500);
    confirmResolveBtn.disabled = true;
    confirmResolveBtn.textContent = "Cerrando…";
    if (inputEl) inputEl.disabled = true;
    $("community-status").textContent = "Guardando estado del reporte en Supabase…";
    try {
      const token = getStoredGithubPat() || pat;
      const result = await updateCommunityLinkReportStatus(reportKey, "resolved", {
        pat: token,
        resolutionNote,
      });
      let notifySuffix = "";
      if (reportId) {
        const lookup = buildCommunityCatalogLookup();
        const portInfo = resolveCommunityPort(lookup, portId);
        try {
          const notifyRes = await sendLinkReportResolutionNotifications([reportId], {
            message: resolutionNote,
            gameSlug: portInfo.gameSlug || "",
            gameName: portInfo.gameName || "",
            portName: portInfo.portName || "",
            pat: token,
          });
          if (notifyRes.notified > 0) {
            notifySuffix = ` Se notificó a ${notifyRes.notified} usuario.`;
          }
        } catch {
          notifySuffix = " (No se pudo enviar la notificación; verificá el deploy de Supabase.)";
        }
      }
      resolvingCommunityReportKey = "";
      if (communityState) {
        const updatedReports = (result.reports || []).map((item) => ({
          ...item,
          reportKey: item.reportKey || (
            item.id !== null && item.id !== undefined && String(item.id).trim() !== ""
              ? `id:${String(item.id).trim()}`
              : `key:${item.port_id}|${item.created_at || item.updated_at}|${item.url}`
          ),
        }));
        const pendingCount = updatedReports.filter((item) => item.status !== "resolved").length;
        syncPendingReportsIndex(updatedReports);
        if (state) {
          renderGameList();
          renderEditorAlerts();
          syncPortsPendingReportsUi();
        }
        renderCommunityDashboard({
          ...communityState,
          reportsUpdatedAt: result.updatedAt,
          hasReportsFile: true,
          totals: {
            ...communityState.totals,
            linkReports: pendingCount,
            resolvedLinkReports: updatedReports.length - pendingCount,
            totalLinkReports: updatedReports.length,
          },
          reports: updatedReports,
        });
      } else {
        await loadCommunity();
      }
      notice(`Reporte cerrado como corregido.${notifySuffix}`, "success");
    } catch (error) {
      $("community-status").textContent = error.message || "No se pudo actualizar el estado del reporte.";
      confirmResolveBtn.disabled = false;
      confirmResolveBtn.textContent = "Cerrar";
      if (inputEl) inputEl.disabled = false;
    }
    return;
  }

  const button = event.target.closest("[data-toggle-report]");
  if (!button || button.disabled) return;
  const reportKey = button.dataset.toggleReport;
  const nextStatus = button.dataset.nextStatus;
  if (nextStatus === "resolved") {
    resolvingCommunityReportKey = reportKey;
    if (communityState) renderCommunityDashboard(communityState);
    const input = $("community-data")?.querySelector(`[data-community-resolve-form="${CSS.escape(reportKey)}"] [data-community-resolve-note]`);
    if (input) input.focus();
    return;
  }
  button.disabled = true;
  button.textContent = "Guardando…";
  $("community-status").textContent = "Guardando estado del reporte en Supabase…";
  try {
    const result = await updateCommunityLinkReportStatus(reportKey, nextStatus, {
      pat: getStoredGithubPat() || pat,
    });
    if (communityState) {
      const updatedReports = (result.reports || []).map((item) => ({
        ...item,
        reportKey: item.reportKey || (
          item.id !== null && item.id !== undefined && String(item.id).trim() !== ""
            ? `id:${String(item.id).trim()}`
            : `key:${item.port_id}|${item.created_at || item.updated_at}|${item.url}`
        ),
      }));
      const pendingCount = updatedReports.filter((item) => item.status !== "resolved").length;
      syncPendingReportsIndex(updatedReports);
      if (state) {
        renderGameList();
        renderEditorAlerts();
        syncPortsPendingReportsUi();
      }
      renderCommunityDashboard({
        ...communityState,
        reportsUpdatedAt: result.updatedAt,
        hasReportsFile: true,
        totals: {
          ...communityState.totals,
          linkReports: pendingCount,
          resolvedLinkReports: updatedReports.length - pendingCount,
          totalLinkReports: updatedReports.length,
        },
        reports: updatedReports,
      });
    } else {
      await loadCommunity();
    }
  } catch (error) {
    $("community-status").textContent = error.message || "No se pudo actualizar el estado del reporte.";
    button.disabled = false;
    button.textContent = nextStatus === "resolved" ? "Resolver" : "Reabrir";
  }
});
$("lookup-metadata").addEventListener("click", async () => {
  const url = $("metadata-url").value.trim();
  if (!url) return notice("Ingresá la URL del juego.", "error");
  setBusy(true, "Consultando metadatos…");
  try {
    const mode = detectMetadataSource(url);
    const data = await runGithubLookup(mode, url, {
      timeoutMs: 180000,
      pollIntervalMs: 2500,
      onStatus: (msg) => {
        if (busy) $("connection-state").textContent = msg;
      },
    });
    const game = readDraft();
    const payload = data?.data || data;
    const isPlaceholderName = !game.name || /^nuevo juego$/i.test(game.name.trim());
    const wasPlaceholderSlug = !game.slug || /^nuevo-juego(?:-\d+)?$/i.test(game.slug.trim());
    const aliases = {title:"name",name:"name",year:"year",coverUrl:"coverUrl",cover_url:"coverUrl",genre:"genre",description:"description"};
    for (const [source,target] of Object.entries(aliases)) {
      if (!payload?.[source]) continue;
      if (target === "name") {
        if (isPlaceholderName) game.name = payload[source];
      } else if (!game[target]) {
        game[target] = payload[source];
      }
    }
    if (game.name && !/^nuevo juego$/i.test(game.name.trim()) && wasPlaceholderSlug) {
      const baseSlug = makeSlug(game.name) || "juego";
      let nextSlug = baseSlug;
      let n = 2;
      while (state.catalog.games.some((g) => g !== game && g.slug === nextSlug)) {
        nextSlug = `${baseSlug}-${n++}`;
      }
      game.slug = nextSlug;
      selectedSlug = nextSlug;
    }
    game.steamUrl = mode === "steam" ? url : "";
    game.launchboxUrl = mode === "launchbox" ? url : "";
    game.itchUrl = mode === "itch" ? url : "";
    renderAll();
    notice("Consulta completada. Revisá los campos y guardá localmente.", "success");
  } catch (error) { notice(error.message || "No se pudieron obtener los metadatos.", "error"); }
  finally { setBusy(false); }
});
$("optimize-cover")?.addEventListener("click", async () => {
  const game = readDraft();
  const url = game.coverUrl || $("metadata-url").value.trim();
  if (!url) return notice("El juego no tiene una URL de portada.", "error");
  setBusy(true, "Optimizando portada con GitHub Actions…");
  try {
    const result = await runGithubLookup("optimize_cover", url, { timeoutMs:300000, pollIntervalMs:1500 });
    notice("Portada optimizada: " + (result.staticCoverPath || "manifest actualizado") + ". Guardá el catálogo para publicar.", "success");
  } catch (error) { notice(error.message || "No se pudo optimizar la portada.", "error"); }
  finally { setBusy(false); }
});

async function handleSelectedCoverFile(file) {
  if (!file || busy) return;
  if (file.type && !/^image\//i.test(file.type)) {
    notice("Seleccioná un archivo de imagen válido (PNG, JPG, WebP, GIF o AVIF).", "error");
    return;
  }
  setBusy(true, "Procesando portada…");
  try {
    const entry = await processAndStageCoverFileOrBlob(file, file.name);
    notice(
      `Portada lista (${entry.width}×${entry.height}). Hacé clic en «Publicar» para subirla a GitHub.`,
      "success"
    );
  } catch (error) {
    notice(error.message || "No se pudo procesar el archivo de imagen.", "error");
  } finally {
    setBusy(false);
  }
}

$("upload-cover-btn")?.addEventListener("click", () => {
  if (busy) return;
  $("cover-file-input")?.click();
});

$("cover-file-input")?.addEventListener("change", async (event) => {
  const input = event.target;
  const file = input?.files?.[0];
  if (file) {
    await handleSelectedCoverFile(file);
  }
  if (input) input.value = "";
});

$("clear-pending-cover-btn")?.addEventListener("click", async () => {
  if (busy) return;
  await clearPendingCoverForCurrentGame();
});

const coverDropZone = $("cover-drop-zone");
if (coverDropZone) {
  let dropDepth = 0;
  coverDropZone.addEventListener("dragenter", (event) => {
    if (busy) return;
    event.preventDefault();
    dropDepth += 1;
    coverDropZone.classList.add("is-dragover");
  });
  coverDropZone.addEventListener("dragover", (event) => {
    if (busy) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
    coverDropZone.classList.add("is-dragover");
  });
  coverDropZone.addEventListener("dragleave", () => {
    dropDepth = Math.max(0, dropDepth - 1);
    if (dropDepth === 0) coverDropZone.classList.remove("is-dragover");
  });
  coverDropZone.addEventListener("drop", async (event) => {
    event.preventDefault();
    dropDepth = 0;
    coverDropZone.classList.remove("is-dragover");
    if (busy) return;
    const file = event.dataTransfer?.files?.[0];
    if (file) {
      await handleSelectedCoverFile(file);
    }
  });
}

document.addEventListener("click", (event) => {
  if (!openReportPopoverPortId) return;
  if (event.target.closest(".port-report-popover-wrap")) return;
  openReportPopoverPortId = "";
  updateOpenReportPopoverUi();
});

document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  if (openReportPopoverPortId) {
    openReportPopoverPortId = "";
    updateOpenReportPopoverUi();
    return;
  }
  if ($("admin-more-menu") && !$("admin-more-menu").hidden) {
    closeMoreMenu();
  }
});

async function boot() {
  if (!pat) {
    loginMode = hasEncryptedGithubVault() ? "unlock" : "setup";
    useLegacyMigrationPat = !hasEncryptedGithubVault() && hasLegacyPlaintextPat();
    return showLogin();
  }
  try {
    await loginWithGithubPat(pat);
    await loadState();
    showAdmin();
  } catch (error) {
    clearGithubSession();
    pat = "";
    showLogin("La sesión anterior ya no es válida. " + (error.message || ""));
  }
}
boot();
