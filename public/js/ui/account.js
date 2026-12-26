/*
 * NAPL — OPTIONAL ACCOUNT MODAL & SAVED DEVICE PROFILES UI
 */

import {
    deleteAccount,
    getAuthState,
    initAuth,
    signInWithProvider,
    signOut,
    subscribeAuth,
} from "../lib/auth.js?v=6";
import {
    createDeviceProfile,
    deleteActivityRating,
    deleteActivityReport,
    deleteDeviceProfile,
    flushAccountSync,
    getSavedDeviceProfiles,
    getSyncStatus,
    initAccountSync,
    loadMyActivity,
    refreshAccountData,
    subscribeDeviceProfiles,
    subscribeSyncStatus,
    updateActivityRating,
    updateActivityReport,
    updateDeviceProfile,
} from "../lib/account-sync.js?v=13";
import { loadCatalog } from "../lib/data.js";
import {
    COMPAT_INPUT_METHODS,
    COMPAT_STATUSES,
    formatCompatRamDigits,
    getStoredUserDevice,
    loadDevices,
    normalizeCompatInputMethods,
    parseCompatRamInput,
    parseCompatResolutionInput,
    sanitizeCompatResolutionTyping,
    searchDevices,
    setStoredUserDevice,
} from "../lib/compatibility-api.js?v=14";
import { getFavoriteCount } from "../lib/favorites.js?v=2";
import {
    isMultiGameApp,
    buildCompatGamePortId,
    getMultiGameApps,
} from "./multi-game-apps.js?v=13";

const SVG_NS = "http://www.w3.org/2000/svg";

let activeTab = "devices"; // "devices" | "activity" | "privacy"
let editingDeviceId = "";
let formOpen = false;
let confirmDeleteOpen = false;
let activityCache = null;
let activityLoading = false;
let activityError = "";
let editingActivityKey = ""; // "report:<portId>::<deviceId>" | "rating:<portId>"
let confirmDeleteActivityKey = "";
let portInfoMapPromise = null;
let portInfoMap = null;
let authBusy = false;
let modalFeedback = { message: "", type: "" };
let lastFocusEl = null;
let accountDevicesPromise = null;

function formatActivityPortLabel(port) {
    const project = String(port?.project || "").trim();
    if (project) return project;
    const developer = String(port?.developer || "").trim();
    if (developer) return developer;
    const platform = String(port?.platform || "").trim();
    if (platform) return `${platform} port`;
    return "";
}

async function ensurePortInfoMap() {
    if (portInfoMap) return portInfoMap;
    if (!portInfoMapPromise) {
        portInfoMapPromise = loadCatalog()
            .then((catalog) => {
                const map = new Map();
                const games = Array.isArray(catalog?.games) ? catalog.games : [];
                for (const game of games) {
                    const gameName = String(game?.name || "").trim();
                    if (!gameName) continue;
                    const gameSlug = String(game?.slug || "").trim();
                    const slugEntry = { gameName, gameSlug, portName: "" };
                    if (gameSlug) {
                        map.set(gameSlug, slugEntry);
                        map.set(gameSlug.toLowerCase(), slugEntry);
                    }
                    const ports = Array.isArray(game?.ports) ? game.ports : [];
                    for (const port of ports) {
                        const portId = String(port?.portId || "").trim();
                        if (!portId) continue;
                        const entry = {
                            gameName,
                            gameSlug,
                            portName: formatActivityPortLabel(port),
                        };
                        map.set(portId, entry);
                        map.set(portId.toLowerCase(), entry);
                    }
                    if (isMultiGameApp(game) && Array.isArray(game.compatibleGames)) {
                        for (const compat of game.compatibleGames) {
                            const compatName = String(
                                typeof compat === "string"
                                    ? compat
                                    : compat?.name || ""
                            ).trim();
                            if (!compatName) continue;
                            const compatPortId = buildCompatGamePortId(
                                gameSlug,
                                compatName
                            );
                            if (map.has(compatPortId)) continue;
                            const compatEntry = {
                                gameName: compatName,
                                gameSlug,
                                portName: gameName,
                            };
                            map.set(compatPortId, compatEntry);
                            map.set(compatPortId.toLowerCase(), compatEntry);
                        }
                    }
                }
                for (const app of getMultiGameApps(games)) {
                    const appName = String(app?.name || "").trim();
                    const appSlug = String(app?.slug || "").trim();
                    const appPortId = String(app?.portId || "").trim();
                    if (!appName || !appPortId) continue;
                    if (!map.has(appPortId)) {
                        const appEntry = {
                            gameName: appName,
                            gameSlug: appSlug,
                            portName: "Multi-Game App",
                        };
                        map.set(appPortId, appEntry);
                        map.set(appPortId.toLowerCase(), appEntry);
                    }
                    if (appSlug && !map.has(appSlug)) {
                        const slugEntry = {
                            gameName: appName,
                            gameSlug: appSlug,
                            portName: "Multi-Game App",
                        };
                        map.set(appSlug, slugEntry);
                        map.set(appSlug.toLowerCase(), slugEntry);
                    }
                }
                portInfoMap = map;
                return map;
            })
            .catch(() => {
                portInfoMapPromise = null;
                return new Map();
            });
    }
    return portInfoMapPromise;
}

function resolvePortInfo(portId) {
    if (!portInfoMap || !portId) return null;
    const raw = String(portId).trim();
    if (!raw) return null;
    return portInfoMap.get(raw) || portInfoMap.get(raw.toLowerCase()) || null;
}

function createGoogleIcon() {
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("width", "18");
    svg.setAttribute("height", "18");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    const paths = [
        ["#EA4335", "M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"],
        ["#4285F4", "M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"],
        ["#FBBC05", "M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l3.66-2.84z"],
        ["#34A853", "M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"],
    ];
    for (const [fill, d] of paths) {
        const p = document.createElementNS(SVG_NS, "path");
        p.setAttribute("fill", fill);
        p.setAttribute("d", d);
        svg.appendChild(p);
    }
    return svg;
}

function createGitHubIcon() {
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("width", "18");
    svg.setAttribute("height", "18");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("fill", "currentColor");
    svg.setAttribute("aria-hidden", "true");
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute(
        "d",
        "M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.53 1.032 1.53 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0 1 12 6.844a9.59 9.59 0 0 1 2.504.337c1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.02 10.02 0 0 0 22 12.017C22 6.484 17.522 2 12 2Z"
    );
    svg.appendChild(path);
    return svg;
}

function formatProviderName(provider) {
    if (provider === "google") return "Google";
    if (provider === "github") return "GitHub";
    return "OAuth";
}

function formatRelativeTime(iso) {
    if (!iso) return "";
    const ts = Date.parse(iso);
    if (!Number.isFinite(ts)) return "";
    const diffMin = Math.max(0, Math.round((Date.now() - ts) / 60_000));
    if (diffMin < 1) return "just now";
    if (diffMin < 60) return `${diffMin}m ago`;
    const diffHr = Math.round(diffMin / 60);
    if (diffHr < 24) return `${diffHr}h ago`;
    return `${Math.round(diffHr / 24)}d ago`;
}

export function initAccount() {
    initAccountSync();

    const headerBtn = document.getElementById("account-button");
    const sideMenuBtn = document.getElementById("side-menu-account-button");
    const sideMenuStatus = document.getElementById("side-menu-account-status");
    const overlay = document.getElementById("account-modal-overlay");
    const modalTitle = document.getElementById("account-modal-title");
    const modalSubtitle = document.getElementById("account-modal-subtitle");
    const modalBody = document.getElementById("account-modal-body");
    const closeBtn = document.getElementById("account-modal-close");

    if (!overlay || !modalBody) return;

    function syncTriggerButtons(auth) {
        const authed = Boolean(auth?.isAuthenticated);
        if (headerBtn) {
            headerBtn.classList.toggle("is-authenticated", authed);
            headerBtn.setAttribute(
                "aria-label",
                authed ? "Account and synced settings" : "Sign in"
            );
            headerBtn.title = authed
                ? `Signed in with ${formatProviderName(auth.user?.provider)}`
                : "Sign in (optional)";
        }
        if (sideMenuBtn) {
            sideMenuBtn.classList.toggle("is-authenticated", authed);
        }
        if (sideMenuStatus) {
            sideMenuStatus.textContent = authed
                ? formatProviderName(auth.user?.provider)
                : "Sign in";
        }
    }

    function setFeedback(message, type = "") {
        modalFeedback = { message, type };
        renderModal();
    }

    function openModal() {
        lastFocusEl = document.activeElement;
        overlay.hidden = false;
        headerBtn?.classList.add("is-open");
        headerBtn?.setAttribute("aria-expanded", "true");
        modalFeedback = { message: "", type: "" };
        confirmDeleteOpen = false;
        if (getAuthState().isAuthenticated) {
            refreshAccountData().catch(() => {});
            if (activeTab === "activity" && !activityLoading) {
                ensureActivityLoaded();
            }
        }
        renderModal();
        closeBtn?.focus();
    }

    function closeModal() {
        overlay.hidden = true;
        headerBtn?.classList.remove("is-open");
        headerBtn?.setAttribute("aria-expanded", "false");
        formOpen = false;
        editingDeviceId = "";
        confirmDeleteOpen = false;
        if (lastFocusEl && typeof lastFocusEl.focus === "function") {
            lastFocusEl.focus();
        }
    }

    function renderFeedbackBanner() {
        if (!modalFeedback.message) return null;
        const p = document.createElement("p");
        p.className = "account-feedback";
        if (modalFeedback.type === "error") p.classList.add("is-error");
        if (modalFeedback.type === "success") p.classList.add("is-success");
        p.setAttribute("role", modalFeedback.type === "error" ? "alert" : "status");
        p.textContent = modalFeedback.message;
        return p;
    }

    function renderSignedOutView() {
        if (modalTitle) modalTitle.textContent = "Sign in to NAPL";
        if (modalSubtitle) modalSubtitle.textContent = "Optional sync across devices";

        const lead = document.createElement("p");
        lead.className = "account-signin-lead";
        lead.textContent =
            "Continue browsing without an account anytime, or sign in with Google or GitHub to sync your data securely.";

        const providers = document.createElement("div");
        providers.className = "account-provider-list";

        const makeProviderBtn = (provider, label, iconNode) => {
            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = "account-provider-btn";
            btn.disabled = authBusy;
            btn.append(iconNode, document.createTextNode(authBusy ? "Connecting…" : label));
            btn.addEventListener("click", async () => {
                if (authBusy) return;
                authBusy = true;
                modalFeedback = { message: "", type: "" };
                renderModal();
                try {
                    const result = await signInWithProvider(provider);
                    if (result?.redirected) return;
                    modalFeedback = {
                        message: `Signed in with ${formatProviderName(provider)}. Syncing your data…`,
                        type: "success",
                    };
                } catch (error) {
                    modalFeedback = {
                        message: error?.message || "Could not sign in.",
                        type: "error",
                    };
                } finally {
                    authBusy = false;
                    renderModal();
                }
            });
            return btn;
        };

        providers.append(
            makeProviderBtn("google", "Continue with Google", createGoogleIcon()),
            makeProviderBtn("github", "Continue with GitHub", createGitHubIcon())
        );

        const benefits = document.createElement("ul");
        benefits.className = "account-benefits";
        for (const text of [
            "Sync favorite games and alert read states across devices",
            "Save device profiles (model, chip and RAM) for quick reporting",
            "Keep your ratings and compatibility reports linked to your account",
        ]) {
            const li = document.createElement("li");
            li.textContent = text;
            benefits.appendChild(li);
        }

        const privacy = document.createElement("p");
        privacy.className = "account-privacy-note";
        privacy.textContent =
            "No passwords stored. NAPL does not save your email, real name, or avatar in its database.";

        const feedback = renderFeedbackBanner();
        modalBody.replaceChildren(
            ...(feedback ? [feedback] : []),
            lead,
            providers,
            benefits,
            privacy
        );
    }

    function createField(labelText, value, options = {}) {
        const wrap = document.createElement("div");
        wrap.className = `account-field${options.full ? " is-full" : ""}`;

        const id = `account-field-${options.name || Math.random().toString(36).slice(2, 7)}`;
        const label = document.createElement("label");
        label.htmlFor = id;
        label.textContent = labelText;

        const input = document.createElement("input");
        input.id = id;
        input.name = options.name || "";
        input.type = "text";
        input.value = value || "";
        input.maxLength = options.maxLength || 120;
        input.placeholder = options.placeholder || "";
        input.autocomplete = "off";
        if (options.required) input.required = true;

        wrap.append(label, input);
        return { wrap, input };
    }

    function renderDeviceForm(existingProfile = null) {
        const form = document.createElement("form");
        form.className = "account-form";

        const grid = document.createElement("div");
        grid.className = "account-form-grid";

        const labelF = createField("Profile name *", existingProfile?.label, {
            name: "label",
            maxLength: 60,
            placeholder: "e.g. Main phone, Tablet",
            required: true,
            full: true,
        });

        const modelWrap = document.createElement("div");
        modelWrap.className = "account-field is-full";
        const modelId = "account-device-model";
        const modelLabel = document.createElement("label");
        modelLabel.htmlFor = modelId;
        modelLabel.textContent = "Model *";
        const modelInput = document.createElement("input");
        modelInput.id = modelId;
        modelInput.type = "search";
        modelInput.autocomplete = "off";
        modelInput.placeholder = "Search model in device database…";
        modelInput.value = existingProfile?.model || existingProfile?.device_name || "";
        modelInput.required = true;
        const modelResults = document.createElement("div");
        modelResults.className = "port-device-results";
        modelResults.hidden = true;
        modelWrap.append(modelLabel, modelInput, modelResults);

        const socWrap = document.createElement("div");
        socWrap.className = "account-field";
        const socLabel = document.createElement("label");
        socLabel.textContent = "Chip";
        const socValue = document.createElement("input");
        socValue.type = "text";
        socValue.readOnly = true;
        socValue.placeholder = "Automatically detected from model";
        socValue.value = existingProfile?.soc || "";
        socWrap.append(socLabel, socValue);

        const ramF = createField("RAM (GB, optional)", formatCompatRamDigits(existingProfile?.ram), {
            name: "ram",
            maxLength: 3,
            placeholder: "e.g. 4, 8, 12",
        });
        ramF.input.inputMode = "numeric";
        ramF.input.pattern = "[0-9]*";
        ramF.input.title = "Whole number in GB (e.g. 2, 4, 12)";
        ramF.input.addEventListener("input", () => {
            const digitsOnly = ramF.input.value.replace(/\D+/g, "").slice(0, 3);
            if (ramF.input.value !== digitsOnly) {
                ramF.input.value = digitsOnly;
            }
        });

        grid.append(labelF.wrap, modelWrap, socWrap, ramF.wrap);

        let selectedDevice = null;
        let devicesList = null;
        let loadingDevices = false;

        const setSelectedDevice = (device) => {
            selectedDevice = device || null;
            socValue.value = selectedDevice?.soc || "";
            modelInput.value = selectedDevice?.model || selectedDevice?.name || "";
            modelResults.hidden = true;
            modelResults.replaceChildren();
        };

        const renderModelResults = (matches) => {
            modelResults.replaceChildren();
            if (!matches.length) {
                const empty = document.createElement("div");
                empty.className = "port-device-empty";
                empty.textContent = "No matching model in the device database.";
                modelResults.appendChild(empty);
                modelResults.hidden = false;
                return;
            }
            for (const device of matches) {
                const option = document.createElement("button");
                option.type = "button";
                option.className = "port-device-option";
                const name = document.createElement("span");
                name.className = "port-device-name";
                name.textContent = device.model || device.name;
                option.appendChild(name);
                if (device.soc) {
                    const chip = document.createElement("span");
                    chip.className = "port-device-soc";
                    chip.textContent = device.soc;
                    option.appendChild(chip);
                }
                option.addEventListener("click", () => setSelectedDevice(device));
                modelResults.appendChild(option);
            }
            modelResults.hidden = false;
        };

        const ensureDeviceCatalog = async () => {
            if (devicesList) return devicesList;
            if (!accountDevicesPromise) {
                accountDevicesPromise = loadDevices().catch((error) => {
                    accountDevicesPromise = null;
                    throw error;
                });
            }
            devicesList = await accountDevicesPromise;
            return devicesList;
        };

        modelInput.addEventListener("input", async () => {
            selectedDevice = null;
            socValue.value = "";
            const query = modelInput.value.trim();
            if (query.length < 2) {
                modelResults.hidden = true;
                modelResults.replaceChildren();
                return;
            }
            if (loadingDevices) return;
            loadingDevices = true;
            try {
                const devices = await ensureDeviceCatalog();
                if (!modelInput.isConnected || modelInput.value.trim() !== query) return;
                renderModelResults(searchDevices(devices, query, 20));
            } catch {
                modelResults.replaceChildren();
                const error = document.createElement("div");
                error.className = "port-device-empty";
                error.textContent = "Could not load device database.";
                modelResults.appendChild(error);
                modelResults.hidden = false;
            } finally {
                loadingDevices = false;
            }
        });

        const resolveExistingDevice = async () => {
            if (!existingProfile?.device_id) return;
            try {
                const devices = await ensureDeviceCatalog();
                const match = devices.find((device) => device.id === existingProfile.device_id);
                if (match) setSelectedDevice(match);
            } catch {
                // Keep the stored model visible; the user can select it again.
            }
        };
        if (existingProfile?.device_id) resolveExistingDevice();

        const defaultWrap = document.createElement("label");
        defaultWrap.className = "account-checkbox-row";
        const defaultCheck = document.createElement("input");
        defaultCheck.type = "checkbox";
        defaultCheck.checked = existingProfile ? Boolean(existingProfile.is_default) : true;
        defaultWrap.append(defaultCheck, document.createTextNode("Use as default profile in reports"));

        const actions = document.createElement("div");
        actions.className = "account-form-actions";
        const cancelBtn = document.createElement("button");
        cancelBtn.type = "button";
        cancelBtn.className = "account-signout-btn";
        cancelBtn.textContent = "Cancel";
        cancelBtn.addEventListener("click", () => {
            formOpen = false;
            editingDeviceId = "";
            renderModal();
        });

        const saveBtn = document.createElement("button");
        saveBtn.type = "submit";
        saveBtn.className = "account-primary-btn";
        saveBtn.textContent = existingProfile ? "Save changes" : "Save device";
        actions.append(cancelBtn, saveBtn);
        form.append(grid, defaultWrap, actions);

        form.addEventListener("submit", async (event) => {
            event.preventDefault();
            const labelValue = labelF.input.value.trim();
            if (!labelValue) {
                setFeedback("Enter a name for this device profile.", "error");
                return;
            }
            if (!selectedDevice?.id && existingProfile?.device_id) {
                try {
                    const devices = await ensureDeviceCatalog();
                    const match = devices.find((device) => device.id === existingProfile.device_id);
                    if (match) setSelectedDevice(match);
                } catch {
                    // The explicit selection below will show a useful validation message.
                }
            }
            if (!selectedDevice?.id) {
                setFeedback("Select a model from the device database.", "error");
                return;
            }
            const parsedRam = parseCompatRamInput(ramF.input.value);
            if (!parsedRam.valid) {
                setFeedback("RAM must be a whole number in GB (e.g. 2, 4, 12 GB).", "error");
                ramF.input.focus();
                return;
            }
            saveBtn.disabled = true;
            saveBtn.textContent = "Saving…";
            const payload = {
                label: labelValue,
                device_id: selectedDevice.id,
                device_name: selectedDevice.name,
                model: selectedDevice.model || selectedDevice.name,
                soc: selectedDevice.soc || "",
                ram: parsedRam.value,
                is_default: defaultCheck.checked,
            };
            try {
                if (existingProfile?.id) {
                    await updateDeviceProfile(existingProfile.id, payload);
                    modalFeedback = { message: "Device profile updated.", type: "success" };
                } else {
                    await createDeviceProfile(payload);
                    modalFeedback = { message: "Device profile saved.", type: "success" };
                }
                const stored = getStoredUserDevice();
                if (payload.is_default || stored?.id === payload.device_id) {
                    setStoredUserDevice({
                        id: payload.device_id,
                        name: payload.device_name,
                        model: payload.model,
                        soc: payload.soc,
                        ...(payload.ram ? { ram: payload.ram } : {}),
                    });
                }
                formOpen = false;
                editingDeviceId = "";
            } catch (error) {
                modalFeedback = {
                    message: error?.message || "Could not save device profile.",
                    type: "error",
                };
            }
            renderModal();
        });

        return form;
    }

    function renderDevicesPanel() {
        const panel = document.createElement("div");
        panel.className = "account-panel";

        const profiles = getSavedDeviceProfiles();
        const headerRow = document.createElement("div");
        headerRow.className = "account-section-row";

        const label = document.createElement("span");
        label.className = "account-section-label";
        label.textContent = `Saved devices (${profiles.length}/12)`;

        const addBtn = document.createElement("button");
        addBtn.type = "button";
        addBtn.className = "account-primary-btn";
        addBtn.textContent = formOpen && !editingDeviceId ? "Editing…" : "Add device";
        addBtn.disabled = formOpen && !editingDeviceId;
        addBtn.addEventListener("click", () => {
            editingDeviceId = "";
            formOpen = true;
            modalFeedback = { message: "", type: "" };
            renderModal();
        });

        headerRow.append(label, addBtn);
        panel.appendChild(headerRow);

        if (formOpen) {
            const target = editingDeviceId
                ? profiles.find((p) => p.id === editingDeviceId) || null
                : null;
            panel.appendChild(renderDeviceForm(target));
        }

        if (profiles.length === 0 && !formOpen) {
            const empty = document.createElement("p");
            empty.className = "account-empty";
            empty.textContent =
                "No saved device profiles yet. Add your phone, tablet, or handheld to auto-fill compatibility reports.";
            panel.appendChild(empty);
            return panel;
        }

        const list = document.createElement("div");
        list.className = "account-device-list";

        for (const profile of profiles) {
            const card = document.createElement("div");
            card.className = `account-device-card${profile.is_default ? " is-default" : ""}`;

            const top = document.createElement("div");
            top.className = "account-device-top";

            const title = document.createElement("span");
            title.className = "account-device-title";
            title.textContent = profile.label;
            top.appendChild(title);

            if (profile.is_default) {
                const tag = document.createElement("span");
                tag.className = "account-device-default-tag";
                tag.textContent = "Default";
                top.appendChild(tag);
            }
            card.appendChild(top);

            const specs = [profile.model, profile.soc, profile.ram].filter(Boolean);

            if (specs.length > 0) {
                const specsEl = document.createElement("div");
                specsEl.className = "account-device-specs";
                for (const spec of specs) {
                    const s = document.createElement("span");
                    s.textContent = spec;
                    specsEl.appendChild(s);
                }
                card.appendChild(specsEl);
            }

            const actions = document.createElement("div");
            actions.className = "account-device-actions";

            if (!profile.is_default) {
                const defBtn = document.createElement("button");
                defBtn.type = "button";
                defBtn.className = "account-link-btn";
                defBtn.textContent = "Set default";
                defBtn.addEventListener("click", async () => {
                    try {
                        await updateDeviceProfile(profile.id, { is_default: true });
                        setFeedback(`"${profile.label}" set as default.`, "success");
                    } catch (error) {
                        setFeedback(error?.message || "Could not update profile.", "error");
                    }
                });
                actions.appendChild(defBtn);
            }

            const editBtn = document.createElement("button");
            editBtn.type = "button";
            editBtn.className = "account-link-btn";
            editBtn.textContent = "Edit";
            editBtn.addEventListener("click", () => {
                editingDeviceId = profile.id;
                formOpen = true;
                modalFeedback = { message: "", type: "" };
                renderModal();
            });

            const delBtn = document.createElement("button");
            delBtn.type = "button";
            delBtn.className = "account-link-btn is-danger";
            delBtn.textContent = "Delete";
            delBtn.addEventListener("click", async () => {
                delBtn.disabled = true;
                try {
                    await deleteDeviceProfile(profile.id);
                    if (editingDeviceId === profile.id) {
                        editingDeviceId = "";
                        formOpen = false;
                    }
                    setFeedback("Device profile removed.", "success");
                } catch (error) {
                    setFeedback(error?.message || "Could not delete profile.", "error");
                }
            });

            actions.append(editBtn, delBtn);
            card.appendChild(actions);
            list.appendChild(card);
        }

        panel.appendChild(list);
        return panel;
    }

    async function ensureActivityLoaded() {
        if (activityLoading) return;
        activityLoading = true;
        activityError = "";
        renderModal();
        try {
            const [activity] = await Promise.all([
                loadMyActivity(),
                ensurePortInfoMap(),
            ]);
            activityCache = activity;
        } catch (error) {
            activityError = error?.message || "Could not load your activity.";
        } finally {
            activityLoading = false;
            if (!overlay.hidden && activeTab === "activity") {
                renderModal();
            }
        }
    }

    function renderActivityPanel() {
        const panel = document.createElement("div");
        panel.className = "account-panel";

        const favCount = getFavoriteCount();
        const ratings = activityCache?.ratings || [];
        const reports = activityCache?.reports || [];

        const stats = document.createElement("div");
        stats.className = "account-activity-stats";
        for (const [val, lbl] of [
            [String(favCount), "Favorites"],
            [activityCache ? String(ratings.length) : "–", "Ratings"],
            [activityCache ? String(reports.length) : "–", "Reports"],
        ]) {
            const box = document.createElement("div");
            box.className = "account-stat-box";
            const v = document.createElement("span");
            v.className = "account-stat-value";
            v.textContent = val;
            const l = document.createElement("span");
            l.className = "account-stat-label";
            l.textContent = lbl;
            box.append(v, l);
            stats.appendChild(box);
        }
        panel.appendChild(stats);

        if (activityLoading) {
            const p = document.createElement("p");
            p.className = "account-empty";
            p.textContent = "Loading your linked ratings and reports…";
            panel.appendChild(p);
            return panel;
        }

        if (activityError) {
            const p = document.createElement("p");
            p.className = "account-feedback is-error";
            p.textContent = activityError;
            panel.appendChild(p);
            return panel;
        }

        if (ratings.length === 0 && reports.length === 0) {
            const empty = document.createElement("p");
            empty.className = "account-empty";
            empty.textContent =
                "No ratings or compatibility reports linked to this account yet. Any previous anonymous votes from this browser link automatically.";
            panel.appendChild(empty);
            return panel;
        }

        const list = document.createElement("div");
        list.className = "account-activity-list";

        for (const rep of reports.slice(0, 20)) {
            const portInfo = resolvePortInfo(rep.port_id);
            const reportKey = `report:${rep.port_id}::${rep.device_id || ""}`;
            const isEditing = editingActivityKey === reportKey;
            const isConfirmingDelete = confirmDeleteActivityKey === reportKey;

            const card = document.createElement("div");
            card.className = "account-activity-card";

            const row = document.createElement("div");
            row.className = "account-activity-item";
            const main = document.createElement("div");
            main.className = "account-activity-main";
            const title = document.createElement("span");
            title.className = "account-activity-port";
            title.textContent = portInfo?.gameName || rep.port_id || "Port report";
            const meta = document.createElement("span");
            meta.className = "account-activity-meta";
            meta.textContent = [
                portInfo?.portName,
                rep.ram,
                rep.resolution,
                formatRelativeTime(rep.updated_at || rep.created_at),
            ]
                .filter(Boolean)
                .join(" · ");
            main.append(title, meta);
            const val = document.createElement("span");
            val.className = "account-activity-value";
            val.textContent = String(rep.status || (rep.works ? "playable" : "issue"))
                .replace(/_/g, " ");
            row.append(main, val);

            const actions = document.createElement("div");
            actions.className = "account-activity-actions";

            if (isConfirmingDelete) {
                const confirmBtn = document.createElement("button");
                confirmBtn.type = "button";
                confirmBtn.className = "account-link-btn is-danger";
                confirmBtn.textContent = "Confirm delete";
                confirmBtn.addEventListener("click", async () => {
                    confirmBtn.disabled = true;
                    try {
                        await deleteActivityReport({
                            portId: rep.port_id,
                            deviceId: rep.device_id,
                        });
                        if (activityCache) {
                            activityCache = {
                                ...activityCache,
                                reports: (activityCache.reports || []).filter(
                                    (entry) =>
                                        !(
                                            entry.port_id === rep.port_id &&
                                            entry.device_id === rep.device_id
                                        )
                                ),
                            };
                        }
                        confirmDeleteActivityKey = "";
                        editingActivityKey = "";
                        setFeedback("Compatibility report deleted.", "success");
                    } catch (error) {
                        setFeedback(error?.message || "Could not delete report.", "error");
                    }
                });

                const cancelBtn = document.createElement("button");
                cancelBtn.type = "button";
                cancelBtn.className = "account-link-btn";
                cancelBtn.textContent = "Cancel";
                cancelBtn.addEventListener("click", () => {
                    confirmDeleteActivityKey = "";
                    renderModal();
                });
                actions.append(confirmBtn, cancelBtn);
            } else {
                const editBtn = document.createElement("button");
                editBtn.type = "button";
                editBtn.className = "account-link-btn";
                editBtn.textContent = isEditing ? "Close" : "Edit";
                editBtn.addEventListener("click", () => {
                    editingActivityKey = isEditing ? "" : reportKey;
                    confirmDeleteActivityKey = "";
                    modalFeedback = { message: "", type: "" };
                    renderModal();
                });

                const delBtn = document.createElement("button");
                delBtn.type = "button";
                delBtn.className = "account-link-btn is-danger";
                delBtn.textContent = "Delete";
                delBtn.addEventListener("click", () => {
                    confirmDeleteActivityKey = reportKey;
                    editingActivityKey = "";
                    renderModal();
                });
                actions.append(editBtn, delBtn);
            }

            card.append(row, actions);

            if (isEditing) {
                const editor = document.createElement("form");
                editor.className = "account-activity-editor";

                const grid = document.createElement("div");
                grid.className = "account-form-grid";

                const statusWrap = document.createElement("div");
                statusWrap.className = "account-field is-full";
                const statusLabel = document.createElement("label");
                statusLabel.textContent = "Status";
                const statusSelect = document.createElement("select");
                statusSelect.className = "port-compat-saved-device-select";
                for (const tier of COMPAT_STATUSES) {
                    const opt = document.createElement("option");
                    opt.value = tier.id;
                    opt.textContent = tier.label;
                    statusSelect.appendChild(opt);
                }
                statusSelect.value =
                    COMPAT_STATUSES.some((t) => t.id === rep.status)
                        ? rep.status
                        : rep.works
                        ? "playable_30"
                        : "crash";
                statusWrap.append(statusLabel, statusSelect);

                const versionWrap = document.createElement("div");
                versionWrap.className = "account-field is-full";
                const versionLabel = document.createElement("label");
                versionLabel.textContent = "Port version (optional)";
                const versionInput = document.createElement("input");
                versionInput.type = "text";
                versionInput.maxLength = 40;
                versionInput.value = rep.port_version || "";
                versionInput.placeholder = "e.g. 1.0.0";
                versionWrap.append(versionLabel, versionInput);

                const ramWrap = document.createElement("div");
                ramWrap.className = "account-field";
                const ramLabel = document.createElement("label");
                ramLabel.textContent = "RAM (GB, optional)";
                const ramInput = document.createElement("input");
                ramInput.type = "text";
                ramInput.maxLength = 3;
                ramInput.inputMode = "numeric";
                ramInput.pattern = "[0-9]*";
                ramInput.placeholder = "e.g. 4, 8, 12";
                ramInput.value = formatCompatRamDigits(rep.ram || "");
                ramInput.addEventListener("input", () => {
                    const digitsOnly = ramInput.value.replace(/\D+/g, "").slice(0, 3);
                    if (ramInput.value !== digitsOnly) ramInput.value = digitsOnly;
                });
                ramWrap.append(ramLabel, ramInput);

                const resWrap = document.createElement("div");
                resWrap.className = "account-field";
                const resLabel = document.createElement("label");
                resLabel.textContent = "Resolution (optional)";
                const resInput = document.createElement("input");
                resInput.type = "text";
                resInput.maxLength = 32;
                resInput.placeholder = "x1.5, 1650x720, 540p, 80%";
                resInput.value = rep.resolution || "";
                resInput.addEventListener("input", () => {
                    const clean = sanitizeCompatResolutionTyping(resInput.value);
                    if (resInput.value !== clean) resInput.value = clean;
                });
                resWrap.append(resLabel, resInput);

                grid.append(statusWrap, versionWrap, ramWrap, resWrap);

                const selectedInputs = new Set(normalizeCompatInputMethods(rep.input_methods));
                const inputsRow = document.createElement("div");
                inputsRow.className = "account-activity-input-row";
                for (const method of COMPAT_INPUT_METHODS) {
                    const btn = document.createElement("button");
                    btn.type = "button";
                    btn.className = `account-activity-input-btn${selectedInputs.has(method.id) ? " is-selected" : ""}`;
                    btn.textContent = method.label;
                    btn.addEventListener("click", () => {
                        if (selectedInputs.has(method.id)) selectedInputs.delete(method.id);
                        else selectedInputs.add(method.id);
                        btn.classList.toggle("is-selected", selectedInputs.has(method.id));
                    });
                    inputsRow.appendChild(btn);
                }

                const formActions = document.createElement("div");
                formActions.className = "account-form-actions";
                const cancelBtn = document.createElement("button");
                cancelBtn.type = "button";
                cancelBtn.className = "account-signout-btn";
                cancelBtn.textContent = "Cancel";
                cancelBtn.addEventListener("click", () => {
                    editingActivityKey = "";
                    renderModal();
                });
                const saveBtn = document.createElement("button");
                saveBtn.type = "submit";
                saveBtn.className = "account-primary-btn";
                saveBtn.textContent = "Save";
                formActions.append(cancelBtn, saveBtn);

                editor.append(grid, inputsRow, formActions);
                editor.addEventListener("submit", async (event) => {
                    event.preventDefault();
                    const ramParsed = parseCompatRamInput(ramInput.value);
                    if (!ramParsed.valid) {
                        setFeedback("RAM must be a whole number in GB (e.g. 2, 4, 12).", "error");
                        return;
                    }
                    const resParsed = parseCompatResolutionInput(resInput.value);
                    if (!resParsed.valid) {
                        setFeedback("Resolution must be x1, x1.5, 1650x720, 540p, or 80%.", "error");
                        return;
                    }
                    saveBtn.disabled = true;
                    saveBtn.textContent = "Saving…";
                    try {
                        const inputMethods = normalizeCompatInputMethods(Array.from(selectedInputs));
                        const updated = await updateActivityReport({
                            portId: rep.port_id,
                            deviceId: rep.device_id,
                            status: statusSelect.value,
                            portVersion: versionInput.value.trim(),
                            ram: ramParsed.value,
                            resolution: resParsed.value,
                            inputMethods,
                        });
                        const nextReport = {
                            ...rep,
                            status: statusSelect.value,
                            works: statusSelect.value === "playable_30" || statusSelect.value === "playable_60",
                            port_version: versionInput.value.trim(),
                            ram: ramParsed.value,
                            resolution: resParsed.value,
                            input_methods: inputMethods,
                            updated_at: updated?.report?.updated_at || new Date().toISOString(),
                        };
                        if (activityCache) {
                            activityCache = {
                                ...activityCache,
                                reports: (activityCache.reports || []).map((entry) =>
                                    entry.port_id === rep.port_id &&
                                    entry.device_id === rep.device_id
                                        ? nextReport
                                        : entry
                                ),
                            };
                        }
                        editingActivityKey = "";
                        setFeedback("Compatibility report updated.", "success");
                    } catch (error) {
                        saveBtn.disabled = false;
                        saveBtn.textContent = "Save";
                        setFeedback(error?.message || "Could not update report.", "error");
                    }
                });

                card.appendChild(editor);
            }

            list.appendChild(card);
        }

        for (const rat of ratings.slice(0, 20)) {
            const portInfo = resolvePortInfo(rat.port_id);
            const ratingKey = `rating:${rat.port_id}`;
            const isEditing = editingActivityKey === ratingKey;
            const isConfirmingDelete = confirmDeleteActivityKey === ratingKey;

            const card = document.createElement("div");
            card.className = "account-activity-card";

            const row = document.createElement("div");
            row.className = "account-activity-item";
            const main = document.createElement("div");
            main.className = "account-activity-main";
            const title = document.createElement("span");
            title.className = "account-activity-port";
            title.textContent = portInfo?.gameName || rat.port_id || "Port rating";
            const meta = document.createElement("span");
            meta.className = "account-activity-meta";
            meta.textContent = [
                portInfo?.portName,
                formatRelativeTime(rat.updated_at),
            ]
                .filter(Boolean)
                .join(" · ");
            main.append(title, meta);
            const val = document.createElement("span");
            val.className = "account-activity-value";
            val.textContent = `${rat.stars}/5 ★`;
            row.append(main, val);

            const actions = document.createElement("div");
            actions.className = "account-activity-actions";

            if (isConfirmingDelete) {
                const confirmBtn = document.createElement("button");
                confirmBtn.type = "button";
                confirmBtn.className = "account-link-btn is-danger";
                confirmBtn.textContent = "Confirm delete";
                confirmBtn.addEventListener("click", async () => {
                    confirmBtn.disabled = true;
                    try {
                        await deleteActivityRating(rat.port_id);
                        if (activityCache) {
                            activityCache = {
                                ...activityCache,
                                ratings: (activityCache.ratings || []).filter(
                                    (entry) => entry.port_id !== rat.port_id
                                ),
                            };
                        }
                        confirmDeleteActivityKey = "";
                        editingActivityKey = "";
                        setFeedback("Rating deleted.", "success");
                    } catch (error) {
                        setFeedback(error?.message || "Could not delete rating.", "error");
                    }
                });

                const cancelBtn = document.createElement("button");
                cancelBtn.type = "button";
                cancelBtn.className = "account-link-btn";
                cancelBtn.textContent = "Cancel";
                cancelBtn.addEventListener("click", () => {
                    confirmDeleteActivityKey = "";
                    renderModal();
                });
                actions.append(confirmBtn, cancelBtn);
            } else {
                const editBtn = document.createElement("button");
                editBtn.type = "button";
                editBtn.className = "account-link-btn";
                editBtn.textContent = isEditing ? "Close" : "Edit";
                editBtn.addEventListener("click", () => {
                    editingActivityKey = isEditing ? "" : ratingKey;
                    confirmDeleteActivityKey = "";
                    modalFeedback = { message: "", type: "" };
                    renderModal();
                });

                const delBtn = document.createElement("button");
                delBtn.type = "button";
                delBtn.className = "account-link-btn is-danger";
                delBtn.textContent = "Delete";
                delBtn.addEventListener("click", () => {
                    confirmDeleteActivityKey = ratingKey;
                    editingActivityKey = "";
                    renderModal();
                });
                actions.append(editBtn, delBtn);
            }

            card.append(row, actions);

            if (isEditing) {
                const editor = document.createElement("div");
                editor.className = "account-activity-editor";
                let selectedStars = Number(rat.stars) || 5;

                const starsRow = document.createElement("div");
                starsRow.className = "account-activity-stars-row";
                const starBtns = [];
                for (let s = 1; s <= 5; s++) {
                    const btn = document.createElement("button");
                    btn.type = "button";
                    btn.className = `account-activity-star-btn${s === selectedStars ? " is-selected" : ""}`;
                    btn.textContent = `${s} ★`;
                    btn.addEventListener("click", () => {
                        selectedStars = s;
                        starBtns.forEach((b, idx) =>
                            b.classList.toggle("is-selected", idx + 1 === selectedStars)
                        );
                    });
                    starBtns.push(btn);
                    starsRow.appendChild(btn);
                }

                const formActions = document.createElement("div");
                formActions.className = "account-form-actions";
                const cancelBtn = document.createElement("button");
                cancelBtn.type = "button";
                cancelBtn.className = "account-signout-btn";
                cancelBtn.textContent = "Cancel";
                cancelBtn.addEventListener("click", () => {
                    editingActivityKey = "";
                    renderModal();
                });
                const saveBtn = document.createElement("button");
                saveBtn.type = "button";
                saveBtn.className = "account-primary-btn";
                saveBtn.textContent = "Save";
                saveBtn.addEventListener("click", async () => {
                    saveBtn.disabled = true;
                    saveBtn.textContent = "Saving…";
                    try {
                        await updateActivityRating(rat.port_id, selectedStars);
                        if (activityCache) {
                            activityCache = {
                                ...activityCache,
                                ratings: (activityCache.ratings || []).map((entry) =>
                                    entry.port_id === rat.port_id
                                        ? {
                                              ...entry,
                                              stars: selectedStars,
                                              updated_at: new Date().toISOString(),
                                          }
                                        : entry
                                ),
                            };
                        }
                        editingActivityKey = "";
                        setFeedback("Rating updated.", "success");
                    } catch (error) {
                        saveBtn.disabled = false;
                        saveBtn.textContent = "Save";
                        setFeedback(error?.message || "Could not update rating.", "error");
                    }
                });
                formActions.append(cancelBtn, saveBtn);
                editor.append(starsRow, formActions);
                card.appendChild(editor);
            }

            list.appendChild(card);
        }

        panel.appendChild(list);
        return panel;
    }

    function renderPrivacyPanel() {
        const panel = document.createElement("div");
        panel.className = "account-panel";

        const note = document.createElement("p");
        note.className = "account-signin-lead";
        note.textContent =
            "NAPL never stores passwords, emails, real names, or profile photos in its public database. Only an opaque account ID connects your favorites, device profiles, ratings, and reports.";
        panel.appendChild(note);

        const danger = document.createElement("div");
        danger.className = "account-danger-box";

        const title = document.createElement("h3");
        title.className = "account-danger-title";
        title.textContent = "Delete account & synced data";

        const desc = document.createElement("p");
        desc.className = "account-danger-text";
        desc.textContent =
            "Permanently removes your account login and deletes all synced favorites and device profiles. Existing anonymous community reports remain unlinked.";

        danger.append(title, desc);

        if (!confirmDeleteOpen) {
            const delBtn = document.createElement("button");
            delBtn.type = "button";
            delBtn.className = "account-danger-btn";
            delBtn.textContent = "Delete my account";
            delBtn.addEventListener("click", () => {
                confirmDeleteOpen = true;
                renderModal();
            });
            danger.appendChild(delBtn);
        } else {
            const row = document.createElement("div");
            row.className = "account-danger-confirm-row";

            const confirmBtn = document.createElement("button");
            confirmBtn.type = "button";
            confirmBtn.className = "account-danger-btn";
            confirmBtn.textContent = "Confirm permanent delete";
            confirmBtn.addEventListener("click", async () => {
                confirmBtn.disabled = true;
                confirmBtn.textContent = "Deleting…";
                try {
                    await deleteAccount();
                    confirmDeleteOpen = false;
                    activityCache = null;
                    modalFeedback = {
                        message: "Your account and synced data have been deleted.",
                        type: "success",
                    };
                } catch (error) {
                    confirmBtn.disabled = false;
                    confirmBtn.textContent = "Confirm permanent delete";
                    modalFeedback = {
                        message: error?.message || "Could not delete your account.",
                        type: "error",
                    };
                }
                renderModal();
            });

            const cancelBtn = document.createElement("button");
            cancelBtn.type = "button";
            cancelBtn.className = "account-signout-btn";
            cancelBtn.textContent = "Cancel";
            cancelBtn.addEventListener("click", () => {
                confirmDeleteOpen = false;
                renderModal();
            });

            row.append(confirmBtn, cancelBtn);
            danger.appendChild(row);
        }

        panel.appendChild(danger);
        return panel;
    }

    function renderSignedInView(auth) {
        if (modalTitle) modalTitle.textContent = "Your Account";
        if (modalSubtitle) {
            modalSubtitle.textContent = `Connected via ${formatProviderName(auth.user?.provider)}`;
        }

        const sync = getSyncStatus();
        const bar = document.createElement("div");
        bar.className = "account-connected-bar";

        const info = document.createElement("div");
        info.className = "account-connected-info";
        const provider = document.createElement("span");
        provider.className = "account-connected-provider";
        provider.textContent = `${formatProviderName(auth.user?.provider)} account`;
        const syncEl = document.createElement("span");
        syncEl.className = "account-connected-sync";
        syncEl.textContent = sync.syncing
            ? "Syncing…"
            : sync.lastError
            ? sync.lastError
            : sync.lastSyncedAt
            ? `Synced ${formatRelativeTime(sync.lastSyncedAt)}`
            : "Connected";
        info.append(provider, syncEl);

        const signOutBtn = document.createElement("button");
        signOutBtn.type = "button";
        signOutBtn.className = "account-signout-btn";
        signOutBtn.textContent = "Sign out";
        signOutBtn.addEventListener("click", async () => {
            await flushAccountSync();
            await signOut();
            activityCache = null;
            formOpen = false;
            editingDeviceId = "";
            editingActivityKey = "";
            confirmDeleteActivityKey = "";
            confirmDeleteOpen = false;
            modalFeedback = { message: "Signed out. Guest mode is active.", type: "success" };
            renderModal();
        });

        bar.append(info, signOutBtn);

        const tabs = document.createElement("div");
        tabs.className = "account-tabs";
        tabs.setAttribute("role", "tablist");
        for (const [id, label] of [
            ["devices", "Devices"],
            ["activity", "Activity"],
            ["privacy", "Privacy"],
        ]) {
            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = `account-tab-btn${activeTab === id ? " is-active" : ""}`;
            btn.setAttribute("role", "tab");
            btn.setAttribute("aria-selected", String(activeTab === id));
            btn.textContent = label;
            btn.addEventListener("click", () => {
                activeTab = id;
                confirmDeleteOpen = false;
                editingActivityKey = "";
                confirmDeleteActivityKey = "";
                if (id === "activity" && !activityCache && !activityLoading) {
                    ensureActivityLoaded();
                }
                renderModal();
            });
            tabs.appendChild(btn);
        }

        const feedback = renderFeedbackBanner();
        const panel =
            activeTab === "activity"
                ? renderActivityPanel()
                : activeTab === "privacy"
                ? renderPrivacyPanel()
                : renderDevicesPanel();

        modalBody.replaceChildren(
            ...(feedback ? [feedback] : []),
            bar,
            tabs,
            panel
        );
    }

    function renderModal() {
        if (overlay.hidden) return;
        const auth = getAuthState();
        if (auth.isAuthenticated) {
            renderSignedInView(auth);
        } else {
            renderSignedOutView();
        }
    }

    headerBtn?.addEventListener("click", () => {
        if (overlay.hidden) openModal();
        else closeModal();
    });

    sideMenuBtn?.addEventListener("click", () => {
        document.getElementById("menu-close")?.click();
        openModal();
    });

    closeBtn?.addEventListener("click", closeModal);
    overlay.addEventListener("click", (event) => {
        if (event.target === overlay) closeModal();
    });
    document.addEventListener("keydown", (event) => {
        if (event.key === "Escape" && !overlay.hidden) {
            closeModal();
        }
    });

    subscribeAuth((auth) => {
        syncTriggerButtons(auth);
        if (!overlay.hidden) renderModal();
    });
    subscribeDeviceProfiles(() => {
        if (!overlay.hidden && activeTab === "devices") renderModal();
    });
    subscribeSyncStatus(() => {
        if (!overlay.hidden) renderModal();
    });

    initAuth().then((auth) => {
        syncTriggerButtons(auth);
    });
}
