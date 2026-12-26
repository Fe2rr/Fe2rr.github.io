/*
 * NAPL — CHECK COMPATIBILITY VIEW CONTROLLER (SPA)
 */

import {
    isRenderableCoverUrl,
    normalizeText,
} from "../lib/helpers.js";
import { loadOptimizedCoverImage } from "../lib/cover-fallback.js";
import {
    COMPAT_STATUSES,
    getCompatStatusMeta,
    normalizeCompatPortVersion,
    normalizeCompatRam,
    normalizeCompatResolution,
    loadDevices,
    buildHardwareIndex,
    searchHardwareCatalog,
    searchCompatibilityByHardware,
    groupIdenticalCompatReports,
    getStoredUserDevice,
    getMyCompatReportsList,
    getPopularHardwarePresets,
} from "../lib/compatibility-api.js?v=14";
import { createPlatformIcon } from "./platform-icons.js";
import {
    isMultiGameApp,
    buildCompatGamePortId,
} from "./multi-game-apps.js?v=15";

const FALLBACK_POPULAR_SOCS = [
    { type: "soc", value: "MediaTek Helio G99" },
    { type: "soc", value: "Snapdragon 8 Gen 2" },
    { type: "soc", value: "MediaTek Dimensity 7300" },
    { type: "soc", value: "MediaTek Dimensity 8300" },
    { type: "soc", value: "MediaTek Dimensity 8400" },
    { type: "soc", value: "Snapdragon 8s Gen 3" },
    { type: "soc", value: "Snapdragon 8 Gen 3" },
    { type: "soc", value: "Snapdragon 865" },
    { type: "soc", value: "Snapdragon 870" },
    { type: "soc", value: "Snapdragon 695" },
    { type: "soc", value: "Snapdragon 7+ Gen 2" },
    { type: "soc", value: "Snapdragon 8 Gen 1" },
    { type: "soc", value: "MediaTek Dimensity 1100" },
    { type: "soc", value: "Snapdragon 7s Gen 2" },
    { type: "soc", value: "Unisoc T618" },
    { type: "soc", value: "Snapdragon G3x Gen 2" },
    { type: "soc", value: "MediaTek Helio G85" },
    { type: "soc", value: "Exynos 2200" },
];

const FALLBACK_POPULAR_DEVICES = [
    { type: "device", value: "AYN Thor" },
    { type: "device", value: "POCO X7 Pro" },
    { type: "device", value: "POCO X6 Pro 5G" },
    { type: "device", value: "POCO F6" },
    { type: "device", value: "CMF by Nothing Phone 1" },
    { type: "device", value: "AYN Odin 2" },
    { type: "device", value: "Retroid Pocket 5" },
    { type: "device", value: "Retroid Pocket 4 Pro" },
    { type: "device", value: "POCO F5" },
    { type: "device", value: "Logitech G Cloud" },
    { type: "device", value: "Anbernic RG556" },
    { type: "device", value: "Xiaomi Pad 6" },
    { type: "device", value: "Galaxy S23 Ultra" },
    { type: "device", value: "Retroid Pocket Flip 2" },
    { type: "device", value: "AYANEO Pocket S" },
    { type: "device", value: "POCO X3 Pro" },
    { type: "device", value: "Redmi Note 13 Pro" },
    { type: "device", value: "Steam Deck (Android)" },
];

export function createCompatViewController() {
    const hardwareForm = document.getElementById("hardware-search-form");
    const hardwareInput = document.getElementById("hardware-search-input");
    const suggestionsBox = document.getElementById("hardware-suggestions");
    const activeBar = document.getElementById("hardware-active-bar");
    const activeKind = document.getElementById("hardware-active-kind");
    const activeLabel = document.getElementById("hardware-active-label");
    const activeMeta = document.getElementById("hardware-active-meta");
    const clearHardwareBtn = document.getElementById("hardware-clear-button");
    const myReportsTopBtn = document.getElementById("compat-my-reports-button");
    const myReportsCountEl = document.getElementById("compat-my-reports-count");
    const summaryStrip = document.getElementById("compat-summary-strip");

    const resultsToolbar = document.getElementById("results-toolbar");
    const filterInput = document.getElementById("results-filter-input");
    const sortDropdown = document.getElementById("compat-sort-dropdown");
    const sortTrigger = document.getElementById("compat-sort-trigger");
    const sortValueEl = document.getElementById("compat-sort-value");
    const sortMenu = document.getElementById("compat-sort-menu");
    const sortOptions = Array.from(
        document.querySelectorAll(".compat-sort-option")
    );
    const sortDirectionBtn = document.getElementById("compat-sort-direction");
    const statusFilterBtns = document.querySelectorAll(".compat-status-filter");

    const statusLine = document.getElementById("compat-status");
    const emptyPrompt = document.getElementById("compat-empty-prompt");
    const quickPresetsBox = document.getElementById("compat-quick-presets");
    const resultsContainer = document.getElementById("compat-results");

    const state = {
        catalog: null,
        portMap: new Map(),
        hardwareIndex: null,
        devicesPromise: null,
        popularPresets: null,
        popularPresetsPromise: null,
        selection: null,
        rawReports: [],
        filterQuery: "",
        statusFilter: "all",
        sortBy: "best",
        sortDescending: false,
        loadingReports: false,
        initialized: false,
        active: false,
    };

    function setStatusMessage(message) {
        if (statusLine) {
            statusLine.textContent = message;
        }
    }

    function updateSortDirectionUI() {
        if (!sortDirectionBtn) return;
        sortDirectionBtn.textContent = state.sortDescending ? "↑" : "↓";
    }

    function syncSortDropdownUI() {
        let activeLabel = "";
        for (const opt of sortOptions) {
            const isActive = opt.dataset.sort === state.sortBy;
            opt.classList.toggle("active", isActive);
            opt.setAttribute("aria-selected", isActive ? "true" : "false");
            if (isActive) {
                activeLabel =
                    opt.querySelector("span")?.textContent?.trim() ||
                    opt.textContent?.trim() ||
                    "";
            }
        }
        if (sortValueEl && activeLabel) {
            sortValueEl.textContent = activeLabel;
        }
    }

    function closeSortMenu({ returnFocus = false } = {}) {
        if (!sortDropdown || !sortMenu || !sortTrigger) return;
        if (sortMenu.hidden) return;
        sortMenu.hidden = true;
        sortDropdown.classList.remove("is-open");
        sortTrigger.setAttribute("aria-expanded", "false");
        if (returnFocus) {
            sortTrigger.focus();
        }
    }

    function openSortMenu() {
        if (!sortDropdown || !sortMenu || !sortTrigger) return;
        closeSuggestions();
        closeAllReportPopovers();
        sortMenu.hidden = false;
        sortDropdown.classList.add("is-open");
        sortTrigger.setAttribute("aria-expanded", "true");
    }

    function formatReportDate(isoString) {
        if (!isoString) return "";
        const date = new Date(isoString);
        if (!Number.isFinite(date.getTime())) return "";
        return date.toISOString().slice(0, 10);
    }

    function buildPortLookup(catalog) {
        const map = new Map();
        if (!catalog || !Array.isArray(catalog.games)) return map;

        for (const game of catalog.games) {
            for (const port of game.ports || []) {
                if (!port?.portId) continue;
                if (!map.has(port.portId)) {
                    map.set(port.portId, { game, port });
                }
            }
            if (isMultiGameApp(game) && Array.isArray(game.compatibleGames)) {
                const appPort = game.ports?.[0] || {};
                for (const compat of game.compatibleGames) {
                    const compatName = String(
                        typeof compat === "string" ? compat : compat?.name || ""
                    ).trim();
                    if (!compatName) continue;
                    const compatPortId = buildCompatGamePortId(
                        game.slug,
                        compatName
                    );
                    if (map.has(compatPortId)) continue;
                    const compatPlatform =
                        (typeof compat === "object" && compat?.platform) ||
                        game.platforms?.find(
                            (p) =>
                                p &&
                                p.toLowerCase() !== "multi-game apps" &&
                                p.toLowerCase() !== "multi game apps"
                        ) ||
                        game.platform ||
                        "";
                    map.set(compatPortId, {
                        game: {
                            ...game,
                            name: compatName,
                            platform: compatPlatform,
                        },
                        port: {
                            ...appPort,
                            portId: compatPortId,
                            project: game.name,
                            version:
                                (typeof compat === "object" && compat?.version) ||
                                appPort.version ||
                                "",
                        },
                    });
                }
            }
        }
        return map;
    }

    function syncUrlWithSelection() {
        if (!state.active) return;

        const url = new URL("./", window.location.href);
        url.searchParams.set("page", "compatibility");

        if (state.selection) {
            if (state.selection.type === "my_reports") {
                url.searchParams.set("mine", "1");
            } else if (state.selection.type === "device" && state.selection.device) {
                url.searchParams.set("device", state.selection.device.id);
            } else if (state.selection.type === "soc" && state.selection.soc) {
                url.searchParams.set("soc", state.selection.soc);
            } else if (
                state.selection.type === "query" &&
                state.selection.query
            ) {
                url.searchParams.set("q", state.selection.query);
            }
        }

        try {
            window.history.replaceState({}, "", url.pathname + url.search);
        } catch {
            // Ignore history errors in restricted frames
        }
    }

    function updateMyReportsButtonUI() {
        if (!myReportsTopBtn) return;
        const count = getMyCompatReportsList().length;
        const isActive = state.selection?.type === "my_reports";
        myReportsTopBtn.classList.toggle("is-active", isActive);
        myReportsTopBtn.setAttribute("aria-pressed", isActive ? "true" : "false");
        if (myReportsCountEl) {
            myReportsCountEl.hidden = count <= 0;
            myReportsCountEl.textContent = String(count);
        }
    }

    function renderActiveSelectionBar() {
        updateMyReportsButtonUI();
        if (!activeBar || !activeLabel || !activeMeta) return;

        if (!state.selection) {
            activeBar.hidden = true;
            if (activeKind) activeKind.textContent = "";
            return;
        }

        activeBar.hidden = false;

        if (state.selection.type === "my_reports") {
            if (activeKind) activeKind.textContent = "Personal";
            activeLabel.textContent = "My Reports";
            activeMeta.textContent = "Reports submitted from this browser";
        } else if (state.selection.type === "device" && state.selection.device) {
            const device = state.selection.device;
            if (activeKind) activeKind.textContent = "Device";
            activeLabel.textContent = device.model || device.name;
            activeMeta.textContent = [device.soc, device.deviceType]
                .filter(Boolean)
                .join(" · ");
        } else if (state.selection.type === "soc") {
            if (activeKind) activeKind.textContent = "Chipset";
            activeLabel.textContent = state.selection.soc;
            activeMeta.textContent = "All devices sharing this SoC";
        } else {
            if (activeKind) activeKind.textContent = "Search";
            activeLabel.textContent = `"${state.selection.query}"`;
            activeMeta.textContent = "Matching device model or SoC text";
        }
    }

    function closeSuggestions() {
        if (!suggestionsBox) return;
        suggestionsBox.hidden = true;
        suggestionsBox.replaceChildren();
    }

    function renderHardwareSuggestions() {
        if (!suggestionsBox || !hardwareInput || !state.hardwareIndex) return;

        const query = hardwareInput.value.trim();
        suggestionsBox.replaceChildren();

        if (query.length < 2) {
            suggestionsBox.hidden = true;
            return;
        }

        const { socs, devices } = searchHardwareCatalog(
            state.hardwareIndex,
            query,
            {
                socLimit: 6,
                deviceLimit: 18,
            }
        );

        if (socs.length === 0 && devices.length === 0) {
            const empty = document.createElement("div");
            empty.className = "compat-suggestion-empty";
            empty.textContent =
                "No exact catalog match. Press Search to query community reports by text.";
            suggestionsBox.appendChild(empty);
            suggestionsBox.hidden = false;
            return;
        }

        if (socs.length > 0) {
            const header = document.createElement("div");
            header.className = "compat-suggestion-group-title";
            header.textContent = "Processors (SoC)";
            suggestionsBox.appendChild(header);

            for (const item of socs) {
                const btn = document.createElement("button");
                btn.type = "button";
                btn.className = "compat-suggestion-item";

                const primary = document.createElement("span");
                primary.className = "compat-suggestion-primary";
                primary.textContent = item.soc;

                const meta = document.createElement("span");
                meta.className = "compat-suggestion-meta";
                meta.textContent = `${item.count} device${item.count === 1 ? "" : "s"}`;

                btn.append(primary, meta);
                btn.addEventListener("click", () => {
                    selectHardware({ type: "soc", soc: item.soc });
                });
                suggestionsBox.appendChild(btn);
            }
        }

        if (devices.length > 0) {
            const header = document.createElement("div");
            header.className = "compat-suggestion-group-title";
            header.textContent = "Devices";
            suggestionsBox.appendChild(header);

            for (const device of devices) {
                const btn = document.createElement("button");
                btn.type = "button";
                btn.className = "compat-suggestion-item";

                const primary = document.createElement("span");
                primary.className = "compat-suggestion-primary";
                primary.textContent = device.model || device.name;

                const meta = document.createElement("span");
                meta.className = "compat-suggestion-meta";
                meta.textContent = [device.soc, device.deviceType]
                    .filter(Boolean)
                    .join(" · ");

                btn.append(primary, meta);
                btn.addEventListener("click", () => {
                    selectHardware({ type: "device", device });
                });
                suggestionsBox.appendChild(btn);
            }
        }

        suggestionsBox.hidden = false;
    }

    function renderLoadingSkeletons() {
        if (!resultsContainer) return;
        resultsContainer.hidden = false;
        resultsContainer.replaceChildren();
        const list = document.createElement("div");
        list.className = "compat-skeleton-list";
        for (let i = 0; i < 4; i++) {
            const card = document.createElement("div");
            card.className = "compat-skeleton-card skeleton-shimmer";
            list.appendChild(card);
        }
        resultsContainer.appendChild(list);
    }

    function computeGroupedGames() {
        const query = normalizeText(state.filterQuery);
        const statusFilter = state.statusFilter;

        const portGroupsMap = new Map();

        for (const report of state.rawReports) {
            if (!report.portId) continue;

            const lookup = state.portMap.get(report.portId);
            const game = lookup?.game || {
                name: `Port ${report.portId}`,
                slug: "",
                year: "",
                genre: "",
                coverUrl: "",
            };
            const port = lookup?.port || {
                portId: report.portId,
                project: report.portId,
                platform: "",
                version: "",
                developer: "",
            };

            if (statusFilter !== "all" && report.status !== statusFilter) {
                continue;
            }

            if (query) {
                const searchable = normalizeText(
                    [
                        game.name,
                        game.genre,
                        port.project,
                        port.platform,
                        ...(Array.isArray(game.platforms) ? game.platforms : []),
                        ...(Array.isArray(port.platforms) ? port.platforms : []),
                        port.developer,
                        port.version,
                        report.deviceName,
                        report.deviceSoc,
                    ]
                        .filter(Boolean)
                        .join(" ")
                );
                if (!searchable.includes(query)) continue;
            }

            if (!portGroupsMap.has(report.portId)) {
                portGroupsMap.set(report.portId, {
                    game,
                    port,
                    reports: [],
                    counts: { playable_60: 0, playable_30: 0, low_fps: 0, crash: 0 },
                    bestScore: 0,
                    avgScore: 0,
                    latestTimestamp: 0,
                });
            }

            const pGroup = portGroupsMap.get(report.portId);
            pGroup.reports.push(report);
            if (pGroup.counts[report.status] !== undefined) {
                pGroup.counts[report.status] += 1;
            }
            const score = getCompatStatusMeta(report.status, report.works).score;
            if (score > pGroup.bestScore) pGroup.bestScore = score;
            const ts = Date.parse(report.updatedAt || "") || 0;
            if (ts > pGroup.latestTimestamp) pGroup.latestTimestamp = ts;
        }

        const gameGroupsMap = new Map();

        for (const pGroup of portGroupsMap.values()) {
            const totalReports = pGroup.reports.length;
            const weighted =
                pGroup.counts.playable_60 * 4 +
                pGroup.counts.playable_30 * 3 +
                pGroup.counts.low_fps * 2 +
                pGroup.counts.crash * 1;
            pGroup.avgScore = totalReports > 0 ? weighted / totalReports : 0;
            pGroup.reports.sort((a, b) =>
                String(b.updatedAt || "").localeCompare(String(a.updatedAt || ""))
            );

            const gameKey = pGroup.game.slug
                ? `slug:${pGroup.game.slug}`
                : `name:${normalizeText(pGroup.game.name)}`;

            if (!gameGroupsMap.has(gameKey)) {
                gameGroupsMap.set(gameKey, {
                    game: pGroup.game,
                    ports: [],
                    totalReports: 0,
                    bestAvgScore: 0,
                    maxScore: 0,
                    latestTimestamp: 0,
                });
            }

            const gGroup = gameGroupsMap.get(gameKey);
            gGroup.ports.push(pGroup);
            gGroup.totalReports += totalReports;
            if (pGroup.avgScore > gGroup.bestAvgScore) {
                gGroup.bestAvgScore = pGroup.avgScore;
            }
            if (pGroup.bestScore > gGroup.maxScore) {
                gGroup.maxScore = pGroup.bestScore;
            }
            if (pGroup.latestTimestamp > gGroup.latestTimestamp) {
                gGroup.latestTimestamp = pGroup.latestTimestamp;
            }
        }

        const games = Array.from(gameGroupsMap.values());

        for (const gGroup of games) {
            gGroup.ports.sort(
                (a, b) =>
                    b.avgScore - a.avgScore ||
                    b.reports.length - a.reports.length ||
                    String(a.port.project || "").localeCompare(
                        String(b.port.project || ""),
                        "en"
                    )
            );
        }

        const dir = state.sortDescending ? -1 : 1;
        games.sort((a, b) => {
            let diff = 0;
            switch (state.sortBy) {
                case "reports":
                    diff = b.totalReports - a.totalReports;
                    break;
                case "recent":
                    diff = b.latestTimestamp - a.latestTimestamp;
                    break;
                case "name":
                    diff = a.game.name.localeCompare(b.game.name, "en", {
                        sensitivity: "base",
                    });
                    break;
                case "best":
                default:
                    diff =
                        b.bestAvgScore - a.bestAvgScore ||
                        b.totalReports - a.totalReports;
                    break;
            }
            if (diff !== 0) return diff * dir;
            return a.game.name.localeCompare(b.game.name, "en", {
                sensitivity: "base",
            });
        });

        return games;
    }

    function closeAllReportPopovers(exceptTrigger = null) {
        document.querySelectorAll(".compat-reports-trigger").forEach((trigger) => {
            if (trigger === exceptTrigger) return;
            const pop = trigger.querySelector(".compat-reports-popover");
            const btn = trigger.querySelector(".compat-reports-toggle");
            if (pop) pop.hidden = true;
            if (btn) btn.setAttribute("aria-expanded", "false");
            trigger.classList.remove("is-open");
        });
    }

    function renderSummaryStrip(groupedGames, totalPorts, totalReports) {
        if (!summaryStrip) return;
        if (
            !state.selection ||
            state.loadingReports ||
            state.rawReports.length === 0
        ) {
            summaryStrip.hidden = true;
            summaryStrip.replaceChildren();
            return;
        }

        const counts = { playable_60: 0, playable_30: 0, low_fps: 0, crash: 0 };
        for (const r of state.rawReports) {
            if (counts[r.status] !== undefined) counts[r.status] += 1;
        }
        const total = state.rawReports.length;
        const playable = counts.playable_60 + counts.playable_30;
        const playablePct = total > 0 ? Math.round((playable / total) * 100) : 0;
        const issues = counts.low_fps + counts.crash;

        const metricsWrap = document.createElement("div");
        metricsWrap.className = "compat-summary-metrics";

        const makeMetric = (value, label, extraClass = "") => {
            const box = document.createElement("div");
            box.className = "compat-summary-metric";
            const val = document.createElement("span");
            val.className = `compat-summary-value${extraClass ? ` ${extraClass}` : ""}`;
            val.textContent = value;
            const lbl = document.createElement("span");
            lbl.className = "compat-summary-label";
            lbl.textContent = label;
            box.append(val, lbl);
            return box;
        };

        metricsWrap.append(
            makeMetric(
                String(groupedGames.length),
                `Game${groupedGames.length === 1 ? "" : "s"} · ${totalPorts} port${totalPorts === 1 ? "" : "s"}`
            ),
            makeMetric(`${playablePct}%`, "Playable (30+ fps)", "is-accent"),
            makeMetric(String(counts.playable_60), "60 fps reports", "is-60"),
            makeMetric(
                String(issues),
                `Issue${issues === 1 ? "" : "s"} (low/crash)`,
                issues > 0 ? "is-warn" : ""
            )
        );

        const breakdown = document.createElement("div");
        breakdown.className = "compat-summary-breakdown";

        const bar = document.createElement("div");
        bar.className = "compat-summary-bar";
        bar.setAttribute("role", "img");
        bar.setAttribute(
            "aria-label",
            `${playablePct}% playable across ${totalReports} reports`
        );

        const legend = document.createElement("div");
        legend.className = "compat-summary-legend";

        for (const tier of COMPAT_STATUSES) {
            const count = counts[tier.id] || 0;
            if (count <= 0) continue;
            const key = tier.id.replace(/_/g, "-");

            const seg = document.createElement("div");
            seg.className = `compat-meter-segment is-${key}`;
            seg.style.width = `${(count / total) * 100}%`;
            bar.appendChild(seg);

            const item = document.createElement("span");
            item.className = "compat-legend-item";
            const swatch = document.createElement("span");
            swatch.className = `compat-legend-swatch is-${key}`;
            swatch.setAttribute("aria-hidden", "true");
            const txt = document.createElement("span");
            txt.textContent = `${count} ${tier.shortLabel}`;
            item.append(swatch, txt);
            legend.appendChild(item);
        }

        breakdown.append(bar, legend);
        summaryStrip.replaceChildren(metricsWrap, breakdown);
        summaryStrip.hidden = false;
    }

    function renderEmptyResultsBox(message, actionLabel, onAction) {
        const empty = document.createElement("div");
        empty.className = "compat-empty-results";
        const p = document.createElement("p");
        p.textContent = message;
        empty.appendChild(p);
        if (actionLabel && typeof onAction === "function") {
            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = "compat-empty-results-action";
            btn.textContent = actionLabel;
            btn.addEventListener("click", onAction);
            empty.appendChild(btn);
        }
        resultsContainer.appendChild(empty);
    }

    function renderGroupedResults() {
        if (!resultsContainer) return;

        if (!state.selection) {
            resultsContainer.hidden = true;
            resultsContainer.replaceChildren();
            if (summaryStrip) {
                summaryStrip.hidden = true;
                summaryStrip.replaceChildren();
            }
            if (resultsToolbar) resultsToolbar.hidden = true;
            if (emptyPrompt) emptyPrompt.hidden = false;
            setStatusMessage("");
            return;
        }

        if (emptyPrompt) emptyPrompt.hidden = true;
        if (resultsToolbar) resultsToolbar.hidden = false;

        if (state.loadingReports) {
            if (summaryStrip) {
                summaryStrip.hidden = true;
                summaryStrip.replaceChildren();
            }
            renderLoadingSkeletons();
            return;
        }

        const groupedGames = computeGroupedGames();
        const totalVisiblePorts = groupedGames.reduce(
            (sum, g) => sum + g.ports.length,
            0
        );
        const totalVisibleReports = groupedGames.reduce(
            (sum, g) => sum + g.totalReports,
            0
        );

        renderSummaryStrip(groupedGames, totalVisiblePorts, totalVisibleReports);

        resultsContainer.hidden = false;
        resultsContainer.replaceChildren();

        if (state.rawReports.length === 0) {
            if (state.selection.type === "my_reports") {
                setStatusMessage("0 personal reports saved in this browser.");
                renderEmptyResultsBox(
                    "You haven't submitted any compatibility reports from this browser yet. Open any game port page and tap Works? to log your first test.",
                    "Browse hardware directory",
                    () => selectHardware(null)
                );
                return;
            }
            setStatusMessage("0 reports found for this hardware.");
            renderEmptyResultsBox(
                "No community compatibility reports found for this device or chipset yet. Open any game port page to add the first report.",
                "Browse other hardware",
                () => selectHardware(null)
            );
            return;
        }

        if (groupedGames.length === 0) {
            setStatusMessage("0 matching games after current filters.");
            renderEmptyResultsBox(
                "No tested ports match your active filter text or performance tier.",
                "Reset filters",
                () => {
                    state.filterQuery = "";
                    state.statusFilter = "all";
                    if (filterInput) filterInput.value = "";
                    statusFilterBtns.forEach((b) => {
                        b.classList.toggle("active", (b.dataset.status || "all") === "all");
                    });
                    renderGroupedResults();
                }
            );
            return;
        }

        setStatusMessage(
            `Showing ${groupedGames.length} game${groupedGames.length === 1 ? "" : "s"} · ${totalVisiblePorts} port${totalVisiblePorts === 1 ? "" : "s"} · ${totalVisibleReports} report${totalVisibleReports === 1 ? "" : "s"}`
        );

        const fragment = document.createDocumentFragment();

        for (const group of groupedGames) {
            const { game, ports } = group;
            const card = document.createElement("article");
            card.className = "compat-game-card";

            const header = document.createElement("div");
            header.className = "compat-game-header";

            const lead = document.createElement("div");
            lead.className = "compat-game-lead";

            const coverWrap = document.createElement("div");
            coverWrap.className = "compat-game-cover-wrap";
            if (isRenderableCoverUrl(game.coverUrl)) {
                const img = document.createElement("img");
                img.className = "compat-game-cover";
                img.alt = `${game.name} cover`;
                img.loading = "lazy";
                img.decoding = "async";
                img.referrerPolicy = "no-referrer";
                const markCompatLoaded = () => {
                    coverWrap.classList.add("is-loaded");
                };
                img.addEventListener("load", markCompatLoaded, { once: true });
                coverWrap.appendChild(img);
                loadOptimizedCoverImage(img, game.coverUrl, () => {
                    img.remove();
                    coverWrap.classList.remove("is-loaded");
                    coverWrap.classList.add("cover-unavailable");
                }, 240);
                if (img.complete && img.naturalWidth > 0) {
                    markCompatLoaded();
                }
            } else {
                coverWrap.classList.add("cover-unavailable");
            }

            const info = document.createElement("div");
            info.className = "compat-game-info";

            const gameHref = game.slug
                ? `./?game=${encodeURIComponent(game.slug)}`
                : "";

            const titleEl = gameHref
                ? document.createElement("a")
                : document.createElement("span");
            titleEl.className = "compat-game-title";
            titleEl.textContent = game.name;
            if (gameHref) titleEl.href = gameHref;

            const metaEl = document.createElement("div");
            metaEl.className = "compat-game-meta";
            const metaParts = [
                game.year,
                game.genre,
                `${ports.length} tested port${ports.length === 1 ? "" : "s"}`,
            ].filter(Boolean);
            metaEl.textContent = metaParts.join(" · ");

            info.append(titleEl, metaEl);
            lead.append(coverWrap, info);
            header.appendChild(lead);

            card.appendChild(header);

            const portListEl = document.createElement("div");
            portListEl.className = "compat-port-list";

            for (const pGroup of ports) {
                const { port, reports, counts } = pGroup;
                const total = reports.length;

                const portSection = document.createElement("div");
                portSection.className = "compat-port-section";

                const portTop = document.createElement("div");
                portTop.className = "compat-port-top";

                const portIdentity = document.createElement("div");
                portIdentity.className = "compat-port-identity";

                const portTitle = gameHref
                    ? document.createElement("a")
                    : document.createElement("span");
                portTitle.className = "compat-port-project";
                portTitle.textContent =
                    port.project || port.platform || "Native Port";
                if (gameHref) portTitle.href = gameHref;

                const portMeta = document.createElement("span");
                portMeta.className = "compat-port-meta";

                const portPlatforms = Array.isArray(port.platforms) && port.platforms.length > 0
                    ? [...new Set(port.platforms.map((p) => String(p || "").trim()).filter(Boolean))]
                    : Array.isArray(game.platforms) && game.platforms.length > 0
                      ? [...new Set(game.platforms.map((p) => String(p || "").trim()).filter(Boolean))]
                      : port.platform
                        ? [port.platform]
                        : [];
                if (portPlatforms.length > 0) {
                    const platformChip = document.createElement("span");
                    platformChip.className = "compat-port-platform";
                    const iconWrap = document.createElement("span");
                    iconWrap.className = "compat-port-platform-icon";
                    iconWrap.setAttribute("aria-hidden", "true");
                    iconWrap.appendChild(
                        createPlatformIcon(portPlatforms[0], {
                            className: "compat-port-platform-svg",
                        })
                    );
                    const platformLabel = document.createElement("span");
                    platformLabel.textContent =
                        portPlatforms.length <= 2
                            ? portPlatforms.join(" · ")
                            : `${portPlatforms[0]} · ${portPlatforms[1]} +${portPlatforms.length - 2}`;
                    platformChip.title = portPlatforms.join(", ");
                    platformChip.append(iconWrap, platformLabel);
                    portMeta.appendChild(platformChip);
                }

                const trailingMeta = [
                    port.version ? `v${port.version.replace(/^v/i, "")}` : "",
                    port.developer,
                ]
                    .filter(Boolean)
                    .join(" · ");

                if (trailingMeta) {
                    if (port.platform) {
                        const sep = document.createElement("span");
                        sep.className = "compat-port-meta-sep";
                        sep.setAttribute("aria-hidden", "true");
                        sep.textContent = "·";
                        portMeta.appendChild(sep);
                    }
                    const rest = document.createElement("span");
                    rest.textContent = trailingMeta;
                    portMeta.appendChild(rest);
                }

                portIdentity.append(portTitle);
                if (portMeta.childNodes.length > 0) {
                    portIdentity.append(portMeta);
                }

                const portRight = document.createElement("div");
                portRight.className = "compat-port-right";

                const rawPortUrl = String(port.url || "").trim();
                const validPortUrl = /^https?:\/\/\S+$/i.test(rawPortUrl) ? rawPortUrl : "";
                const rawMirrorUrl = String(port.mirrorUrl || "").trim();
                const validMirrorUrl = /^https?:\/\/\S+$/i.test(rawMirrorUrl) ? rawMirrorUrl : "";
                const isPortDown = Boolean(port.down);
                const targetUrl = isPortDown && validMirrorUrl ? validMirrorUrl : validPortUrl;
                if (targetUrl) {
                    const linkLabel = String(port.link || "").trim();
                    const isRepoDownLabel = /\b(?:repo|app)\s*down\b/i.test(linkLabel);
                    const useRedButton = isRepoDownLabel || (isPortDown && !validMirrorUrl);
                    const downloadLink = document.createElement("a");
                    downloadLink.className = useRedButton
                        ? "compat-port-download is-repo-down"
                        : "compat-port-download";
                    downloadLink.href = targetUrl;
                    downloadLink.target = "_blank";
                    downloadLink.rel = "noopener noreferrer";
                    downloadLink.textContent =
                        isPortDown && validMirrorUrl
                            ? (linkLabel && !isRepoDownLabel ? linkLabel : "Mirror")
                            : (linkLabel || "Download");

                    const arrow = document.createElement("span");
                    arrow.setAttribute("aria-hidden", "true");
                    arrow.textContent = "↗";
                    downloadLink.appendChild(arrow);

                    portRight.appendChild(downloadLink);
                }

                portTop.append(portIdentity, portRight);

                const playablePct =
                    total > 0
                        ? Math.round(
                              ((counts.playable_60 + counts.playable_30) /
                                  total) *
                                  100
                          )
                        : 0;
                const summaryParts = COMPAT_STATUSES.filter(
                    (t) => counts[t.id] > 0
                ).map((t) => `${counts[t.id]} ${t.shortLabel}`);

                const meter = document.createElement("div");
                meter.className = "compat-meter";
                meter.setAttribute("role", "img");
                meter.setAttribute(
                    "aria-label",
                    `${playablePct}% playable (${summaryParts.join(", ")})`
                );

                for (const tier of COMPAT_STATUSES) {
                    const count = counts[tier.id] || 0;
                    if (count <= 0) continue;
                    const seg = document.createElement("div");
                    seg.className = `compat-meter-segment is-${tier.id.replace(/_/g, "-")}`;
                    seg.style.width = `${(count / total) * 100}%`;
                    meter.appendChild(seg);
                }

                const portFooter = document.createElement("div");
                portFooter.className = "compat-port-footer";

                const portSummary = document.createElement("span");
                portSummary.className = "compat-port-summary";
                portSummary.textContent = `${playablePct}% playable (${summaryParts.join(" · ")})`;

                const reportsTrigger = document.createElement("div");
                reportsTrigger.className = "compat-reports-trigger";

                const toggleReportsBtn = document.createElement("button");
                toggleReportsBtn.type = "button";
                toggleReportsBtn.className = "compat-reports-toggle";
                toggleReportsBtn.setAttribute("aria-expanded", "false");

                const toggleLabel = document.createElement("span");
                toggleLabel.textContent = `Devices (${total})`;

                const toggleChevron = document.createElement("span");
                toggleChevron.className = "compat-reports-chevron";
                toggleChevron.setAttribute("aria-hidden", "true");
                toggleChevron.textContent = "▾";

                toggleReportsBtn.append(toggleLabel, toggleChevron);

                const reportsPopover = document.createElement("div");
                reportsPopover.className = "compat-reports-popover";
                reportsPopover.hidden = true;

                const popoverHeader = document.createElement("div");
                popoverHeader.className = "compat-reports-popover-title";
                popoverHeader.textContent = `Reported devices (${total})`;

                const tableHead = document.createElement("div");
                tableHead.className = "compat-report-table-head";
                for (const colTitle of ["Device / SoC", "Date", "Version", "Resolution", "Status"]) {
                    const col = document.createElement("span");
                    col.textContent = colTitle;
                    tableHead.appendChild(col);
                }

                const reportsEl = document.createElement("div");
                reportsEl.className = "compat-report-rows";

                reportsPopover.append(popoverHeader, tableHead, reportsEl);
                reportsTrigger.append(toggleReportsBtn, reportsPopover);

                toggleReportsBtn.addEventListener("click", (event) => {
                    event.stopPropagation();
                    const willOpen = reportsPopover.hidden;
                    closeAllReportPopovers(willOpen ? reportsTrigger : null);
                    reportsPopover.hidden = !willOpen;
                    reportsTrigger.classList.toggle("is-open", willOpen);
                    toggleReportsBtn.setAttribute(
                        "aria-expanded",
                        willOpen ? "true" : "false"
                    );
                });

                const groupedReports = groupIdenticalCompatReports(reports);
                for (const item of groupedReports) {
                    const row = document.createElement("div");
                    row.className = "compat-report-row";

                    const devWrap = document.createElement("div");
                    devWrap.className = "compat-report-device-wrap";

                    const devName = document.createElement("span");
                    devName.className = "compat-report-device";
                    devName.textContent =
                        item.count > 1
                            ? `${item.model} (${item.count})`
                            : item.model;
                    devWrap.appendChild(devName);

                    if (item.soc) {
                        const devSoc = document.createElement("span");
                        devSoc.className = "compat-report-soc";
                        devSoc.textContent = item.soc;
                        devWrap.appendChild(devSoc);
                    }

                    const cleanRam = normalizeCompatRam(item.ram);
                    if (cleanRam) {
                        const devSpecs = document.createElement("span");
                        devSpecs.className = "compat-report-specs";
                        devSpecs.textContent = cleanRam;
                        devWrap.appendChild(devSpecs);
                    }

                    const cleanResolution = normalizeCompatResolution(item.resolution);

                    const metaWrap = document.createElement("div");
                    metaWrap.className = "compat-report-meta-mobile";

                    const dateText = formatReportDate(item.updatedAt);
                    const dateEl = document.createElement("span");
                    dateEl.className = "compat-report-date";
                    dateEl.textContent = dateText || "—";

                    const cleanVersion = normalizeCompatPortVersion(item.portVersion);
                    const versionEl = document.createElement("span");
                    versionEl.className = "compat-report-version";
                    versionEl.textContent = cleanVersion || "—";
                    if (cleanVersion) {
                        versionEl.title = `Tested on port version ${cleanVersion}`;
                    }

                    const resolutionEl = document.createElement("span");
                    resolutionEl.className = cleanResolution
                        ? "compat-report-resolution"
                        : "compat-report-resolution is-empty";
                    resolutionEl.textContent = cleanResolution || "—";
                    if (cleanResolution) {
                        resolutionEl.title = `Resolution ${cleanResolution}`;
                    }

                    metaWrap.append(dateEl, versionEl, resolutionEl);

                    const tier = getCompatStatusMeta(item.status, item.works);
                    const statusEl = document.createElement("span");
                    statusEl.className = `compat-report-status is-${tier.id.replace(/_/g, "-")}`;
                    statusEl.textContent = tier.shortLabel;
                    statusEl.title = tier.label;

                    row.append(devWrap, metaWrap, statusEl);
                    reportsEl.appendChild(row);
                }

                portFooter.append(portSummary, reportsTrigger);
                portSection.append(portTop, meter, portFooter);
                portListEl.appendChild(portSection);
            }

            card.appendChild(portListEl);
            fragment.appendChild(card);
        }

        resultsContainer.appendChild(fragment);
    }

    async function fetchReportsForSelection() {
        if (!state.selection) {
            state.rawReports = [];
            renderGroupedResults();
            return;
        }

        if (state.selection.type === "my_reports") {
            const deviceLookup = new Map();
            for (const dev of state.hardwareIndex?.devices || []) {
                if (dev?.id) deviceLookup.set(dev.id, dev);
            }

            const myReports = getMyCompatReportsList().map((report) => {
                const catalogDevice = report.deviceId
                    ? deviceLookup.get(report.deviceId)
                    : null;
                return {
                    portId: report.portId,
                    deviceId: report.deviceId,
                    deviceName:
                        catalogDevice?.model ||
                        catalogDevice?.name ||
                        report.model ||
                        report.deviceName ||
                        report.deviceId,
                    deviceSoc: report.soc || catalogDevice?.soc || "",
                    deviceType: catalogDevice?.deviceType || "phone",
                    status: report.status,
                    works: report.works,
                    portVersion: report.portVersion || "",
                    ram: report.ram || "",
                    resolution: report.resolution || "",
                    inputMethods: report.inputMethods || [],
                    updatedAt: report.updatedAt || "",
                };
            });

            state.rawReports = myReports;
            state.loadingReports = false;
            renderGroupedResults();
            return;
        }

        state.loadingReports = true;
        setStatusMessage("Searching community compatibility reports...");
        renderGroupedResults();

        try {
            let searchArgs = {};
            if (state.selection.type === "device" && state.selection.device) {
                searchArgs = { deviceId: state.selection.device.id };
            } else if (state.selection.type === "soc") {
                searchArgs = { soc: state.selection.soc };
            } else if (state.selection.type === "query") {
                searchArgs = { query: state.selection.query };
            }

            state.rawReports = await searchCompatibilityByHardware({
                ...searchArgs,
                limit: 600,
            });
        } catch (error) {
            state.loadingReports = false;
            setStatusMessage("");
            if (resultsContainer) {
                resultsContainer.hidden = false;
                resultsContainer.replaceChildren();
                const errBox = document.createElement("div");
                errBox.className = "error";
                const strong = document.createElement("strong");
                strong.textContent = "Could not search compatibility reports.";
                const p = document.createElement("p");
                p.textContent =
                    error instanceof Error
                        ? error.message
                        : "An unexpected error occurred.";
                const retry = document.createElement("button");
                retry.type = "button";
                retry.className = "retry-button";
                retry.textContent = "Try again";
                retry.addEventListener("click", fetchReportsForSelection);
                errBox.append(strong, p, retry);
                resultsContainer.appendChild(errBox);
            }
            return;
        }

        state.loadingReports = false;
        renderGroupedResults();
    }

    function updateClearHardwareButtonUI() {
        if (!clearHardwareBtn) return;
        const hasValue = Boolean(
            String(hardwareInput?.value || "").trim() || state.selection
        );
        clearHardwareBtn.hidden = !hasValue;
    }

    function selectHardware(selection, { syncUrl = true } = {}) {
        state.selection = selection;
        closeSuggestions();

        if (hardwareInput) {
            if (selection?.type === "device" && selection.device) {
                hardwareInput.value =
                    selection.device.model || selection.device.name;
            } else if (selection?.type === "soc") {
                hardwareInput.value = selection.soc;
            } else if (selection?.type === "query") {
                hardwareInput.value = selection.query;
            } else {
                hardwareInput.value = "";
            }
        }

        updateClearHardwareButtonUI();
        renderActiveSelectionBar();
        if (syncUrl) {
            syncUrlWithSelection();
        }
        fetchReportsForSelection();
    }

    function createPresetTypeIcon(kind) {
        const svgNS = "http://www.w3.org/2000/svg";
        const svg = document.createElementNS(svgNS, "svg");
        svg.setAttribute("viewBox", "0 0 24 24");
        svg.setAttribute("width", "14");
        svg.setAttribute("height", "14");
        svg.setAttribute("fill", "none");
        svg.setAttribute("stroke", "currentColor");
        svg.setAttribute("stroke-width", "2");
        svg.setAttribute("stroke-linecap", "round");
        svg.setAttribute("stroke-linejoin", "round");
        svg.setAttribute("class", "compat-preset-icon");
        svg.setAttribute("aria-hidden", "true");

        const appendPath = (d) => {
            const p = document.createElementNS(svgNS, "path");
            p.setAttribute("d", d);
            svg.appendChild(p);
        };
        const appendRect = (attrs) => {
            const r = document.createElementNS(svgNS, "rect");
            for (const [k, v] of Object.entries(attrs)) r.setAttribute(k, v);
            svg.appendChild(r);
        };

        if (kind === "my_reports") {
            appendRect({ x: "8", y: "2", width: "8", height: "4", rx: "1", ry: "1" });
            appendPath("M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2");
            appendPath("M9 12h6");
            appendPath("M9 16h4");
            return svg;
        }

        if (kind === "soc") {
            appendRect({ x: "4", y: "4", width: "16", height: "16", rx: "2" });
            appendRect({ x: "9", y: "9", width: "6", height: "6" });
            appendPath("M15 2v2M15 20v2M2 15h2M2 9h2M20 15h2M20 9h2M9 2v2M9 20v2");
            return svg;
        }

        // Default: Android device
        appendRect({ x: "5", y: "2", width: "14", height: "20", rx: "2", ry: "2" });
        appendPath("M12 18h.01");
        return svg;
    }

    function createHardwareTag({
        label,
        kind,
        count = null,
        isUser = false,
        title = "",
        onClick,
    }) {
        const tag = document.createElement("button");
        tag.type = "button";
        tag.className = "compat-hw-tag";
        if (isUser) tag.classList.add("is-user");
        if (title) tag.title = title;

        tag.appendChild(createPresetTypeIcon(kind));

        const text = document.createElement("span");
        text.className = "compat-hw-tag-label";
        text.textContent = label;
        tag.appendChild(text);

        if (isUser) {
            const yours = document.createElement("span");
            yours.className = "compat-hw-tag-yours";
            yours.textContent = "Yours";
            tag.appendChild(yours);
        } else if (Number.isFinite(count) && count > 0) {
            const countEl = document.createElement("span");
            countEl.className = "compat-hw-tag-count";
            countEl.textContent = String(count);
            tag.appendChild(countEl);
        }

        tag.addEventListener("click", onClick);
        return tag;
    }

    function selectPresetItem(preset) {
        if (preset.type === "my_reports") {
            selectHardware({ type: "my_reports" });
            return;
        }

        if (preset.device) {
            selectHardware({ type: "device", device: preset.device });
            return;
        }

        if (!state.hardwareIndex) {
            if (preset.type === "device" && preset.deviceId) {
                selectHardware({
                    type: "device",
                    device: {
                        id: preset.deviceId,
                        name: preset.value,
                        model: preset.value,
                        soc: preset.soc || "",
                        deviceType: "phone",
                    },
                });
            } else {
                selectHardware(
                    preset.type === "soc"
                        ? { type: "soc", soc: preset.value }
                        : { type: "query", query: preset.value }
                );
            }
            return;
        }

        if (preset.type === "soc") {
            const match = state.hardwareIndex.socs.find(
                (s) => s.soc.toLowerCase() === preset.value.toLowerCase()
            );
            selectHardware({
                type: "soc",
                soc: match ? match.soc : preset.value,
            });
            return;
        }

        const byId = preset.deviceId
            ? state.hardwareIndex.devices.find((d) => d.id === preset.deviceId)
            : null;
        if (byId) {
            selectHardware({ type: "device", device: byId });
            return;
        }

        const matches = searchHardwareCatalog(
            state.hardwareIndex,
            preset.value,
            { socLimit: 0, deviceLimit: 1 }
        ).devices;
        if (matches.length > 0) {
            selectHardware({ type: "device", device: matches[0] });
        } else {
            selectHardware({ type: "query", query: preset.value });
        }
    }

    function renderQuickPresets() {
        if (!quickPresetsBox) return;
        quickPresetsBox.replaceChildren();

        const myReports = getMyCompatReportsList();
        const storedDevice = getStoredUserDevice();

        const catalogById = new Map();
        for (const dev of state.hardwareIndex?.devices || []) {
            if (dev?.id) catalogById.set(dev.id, dev);
        }

        const popularSocCounts = new Map();
        for (const s of state.popularPresets?.socs || []) {
            if (s?.value) popularSocCounts.set(s.value.toLowerCase(), s.count || 0);
        }

        const popularDeviceCountsById = new Map();
        const popularDeviceCountsByName = new Map();
        for (const d of state.popularPresets?.devices || []) {
            if (d?.deviceId) {
                popularDeviceCountsById.set(d.deviceId.toLowerCase(), d.count || 0);
            }
            if (d?.value) {
                popularDeviceCountsByName.set(d.value.toLowerCase(), d.count || 0);
            }
        }

        const userDevices = [];
        const userSocs = [];
        const seenKeys = new Set();

        const addHardwareKey = (type, key) => {
            const clean = String(key || "").trim().toLowerCase();
            if (!clean) return false;
            const fullKey = `${type}:${clean}`;
            if (seenKeys.has(fullKey)) return false;
            seenKeys.add(fullKey);
            return true;
        };

        const addUserDevice = (rawDev) => {
            if (!rawDev || userDevices.length >= 12) return;
            const devId = String(rawDev.deviceId || rawDev.id || "").trim();
            const cat = devId ? catalogById.get(devId) : null;
            const label = String(
                cat?.model || rawDev.model || rawDev.deviceName || rawDev.name || ""
            ).trim();
            const soc = String(cat?.soc || rawDev.soc || "").trim();
            if (!label && !devId) return;
            const keyAdded = addHardwareKey("device", label || devId);
            if (devId) addHardwareKey("deviceId", devId);
            if (!keyAdded) return;

            const communityCount =
                (devId && popularDeviceCountsById.get(devId.toLowerCase())) ||
                popularDeviceCountsByName.get(label.toLowerCase()) ||
                null;

            userDevices.push({
                type: "device",
                deviceId: devId,
                value: label,
                soc,
                count: communityCount,
                isUser: true,
                device: cat || (devId ? {
                    id: devId,
                    name: rawDev.deviceName || rawDev.name || label,
                    model: label,
                    soc,
                    deviceType: rawDev.deviceType || "phone",
                } : null),
                title: soc ? `Your device: ${label} · ${soc}` : `Your device: ${label}`,
            });
        };

        const addUserSoc = (rawSoc) => {
            const soc = String(rawSoc || "").trim();
            if (!soc || userSocs.length >= 12 || !addHardwareKey("soc", soc)) return;
            const communityCount = popularSocCounts.get(soc.toLowerCase()) || null;
            userSocs.push({
                type: "soc",
                value: soc,
                count: communityCount,
                isUser: true,
                title: `Your chipset: ${soc}`,
            });
        };

        if (storedDevice) {
            addUserDevice(storedDevice);
            const cat = storedDevice.id ? catalogById.get(storedDevice.id) : null;
            addUserSoc(storedDevice.soc || cat?.soc);
        }

        for (const report of myReports) {
            addUserDevice(report);
            const cat = report.deviceId ? catalogById.get(report.deviceId) : null;
            addUserSoc(report.soc || cat?.soc);
        }

        const MAX_POPULAR_PER_LIST = 30;
        const popularSocs = [];
        const popularDevices = [];

        const pushUniqueSoc = (preset) => {
            if (popularSocs.length >= MAX_POPULAR_PER_LIST) return;
            if (!addHardwareKey("soc", preset.value)) return;
            popularSocs.push(preset);
        };

        const pushUniqueDevice = (preset) => {
            if (popularDevices.length >= MAX_POPULAR_PER_LIST) return;
            if (preset.deviceId && seenKeys.has(`deviceId:${preset.deviceId.toLowerCase()}`)) {
                return;
            }
            if (!addHardwareKey("device", preset.value)) return;
            popularDevices.push(preset);
        };

        for (const soc of state.popularPresets?.socs || []) pushUniqueSoc(soc);
        for (const fallback of FALLBACK_POPULAR_SOCS) pushUniqueSoc(fallback);

        for (const dev of state.popularPresets?.devices || []) pushUniqueDevice(dev);
        for (const fallback of FALLBACK_POPULAR_DEVICES) pushUniqueDevice(fallback);

        const tagRank = (item, idx) => ({
            ...item,
            kind: item.type === "soc" ? "soc" : "device",
            _rank: idx,
        });

        const userMixed = [
            ...userDevices.map((item, idx) => tagRank(item, idx)),
            ...userSocs.map((item, idx) => tagRank(item, idx)),
        ].sort((a, b) => a._rank - b._rank);

        const popularMixed = [
            ...popularDevices.map((item, idx) => tagRank(item, idx)),
            ...popularSocs.map((item, idx) => tagRank(item, idx)),
        ].sort((a, b) => {
            const countDiff = (b.count || 0) - (a.count || 0);
            if (countDiff !== 0) return countDiff;
            return a._rank - b._rank;
        });

        const MAX_MIXED_TAGS = 15;
        const mixedItems = [...userMixed, ...popularMixed].slice(0, MAX_MIXED_TAGS);

        if (mixedItems.length === 0) {
            const empty = document.createElement("div");
            empty.className = "compat-dir-empty";
            empty.textContent = "No matching chipsets or devices.";
            quickPresetsBox.appendChild(empty);
        } else {
            const wrap = document.createElement("div");
            wrap.className = "compat-tags-wrap";

            for (const preset of mixedItems) {
                const kind = preset.kind;
                const catalogDev = kind === "device" && preset.deviceId
                    ? catalogById.get(preset.deviceId)
                    : null;
                const resolvedSoc = kind === "device"
                    ? String(preset.soc || catalogDev?.soc || "").trim()
                    : "";
                const tooltip = preset.isUser
                    ? preset.title
                    : kind === "device"
                    ? [preset.value, resolvedSoc].filter(Boolean).join(" · ")
                    : preset.count
                    ? `${preset.value} — ${preset.count} report${preset.count === 1 ? "" : "s"}`
                    : preset.value;

                wrap.appendChild(
                    createHardwareTag({
                        label: preset.value,
                        kind,
                        count: preset.count || null,
                        isUser: Boolean(preset.isUser),
                        title: tooltip,
                        onClick: () => selectPresetItem(preset),
                    })
                );
            }

            quickPresetsBox.appendChild(wrap);
        }

        updateMyReportsButtonUI();
    }

    async function ensurePopularPresetsLoaded() {
        if (state.popularPresets) return state.popularPresets;
        if (!state.popularPresetsPromise) {
            state.popularPresetsPromise = getPopularHardwarePresets({
                socLimit: 30,
                deviceLimit: 30,
            })
                .then((presets) => {
                    state.popularPresets = presets;
                    if (state.active) {
                        renderQuickPresets();
                    }
                    return presets;
                })
                .catch(() => ({ socs: [], devices: [] }));
        }
        return state.popularPresetsPromise;
    }

    function bindEventsOnce() {
        if (state.initialized) return;
        state.initialized = true;

        updateSortDirectionUI();
        syncSortDropdownUI();
        renderQuickPresets();

        myReportsTopBtn?.addEventListener("click", () => {
            if (state.selection?.type === "my_reports") {
                state.filterQuery = "";
                if (filterInput) filterInput.value = "";
                selectHardware(null);
            } else {
                selectHardware({ type: "my_reports" });
            }
        });

        let hardwareInputTimer = 0;
        hardwareInput?.addEventListener("input", () => {
            updateClearHardwareButtonUI();
            if (hardwareInputTimer) {
                clearTimeout(hardwareInputTimer);
                hardwareInputTimer = 0;
            }
            if (!String(hardwareInput.value || "").trim()) {
                renderHardwareSuggestions();
                return;
            }
            hardwareInputTimer = setTimeout(() => {
                hardwareInputTimer = 0;
                renderHardwareSuggestions();
            }, 90);
        });

        hardwareForm?.addEventListener("submit", (event) => {
            event.preventDefault();
            const rawQuery = hardwareInput?.value.trim() || "";
            if (!rawQuery) return;

            if (state.hardwareIndex) {
                const exactSoc = state.hardwareIndex.socs.find(
                    (s) => s.soc.toLowerCase() === rawQuery.toLowerCase()
                );
                if (exactSoc) {
                    selectHardware({ type: "soc", soc: exactSoc.soc });
                    return;
                }
                const { socs, devices } = searchHardwareCatalog(
                    state.hardwareIndex,
                    rawQuery,
                    { socLimit: 1, deviceLimit: 1 }
                );
                if (devices.length === 1 && socs.length === 0) {
                    selectHardware({ type: "device", device: devices[0] });
                    return;
                }
            }

            selectHardware({ type: "query", query: rawQuery });
        });

        clearHardwareBtn?.addEventListener("click", () => {
            const hadSelection = Boolean(state.selection);
            if (hardwareInput) hardwareInput.value = "";
            state.filterQuery = "";
            if (filterInput) filterInput.value = "";
            closeSuggestions();
            if (hadSelection) {
                selectHardware(null);
            } else {
                updateClearHardwareButtonUI();
            }
            hardwareInput?.focus();
        });

        updateClearHardwareButtonUI();

        let filterInputTimer = 0;
        filterInput?.addEventListener("input", () => {
            state.filterQuery = filterInput.value;
            if (filterInputTimer) {
                clearTimeout(filterInputTimer);
                filterInputTimer = 0;
            }
            if (!String(filterInput.value || "").trim()) {
                renderGroupedResults();
                return;
            }
            filterInputTimer = setTimeout(() => {
                filterInputTimer = 0;
                renderGroupedResults();
            }, 110);
        });

        sortTrigger?.addEventListener("click", (event) => {
            event.stopPropagation();
            if (sortMenu && !sortMenu.hidden) {
                closeSortMenu();
            } else {
                openSortMenu();
            }
        });

        sortTrigger?.addEventListener("keydown", (event) => {
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault();
                openSortMenu();
                const activeOpt =
                    sortOptions.find((o) => o.dataset.sort === state.sortBy) ||
                    sortOptions[0];
                activeOpt?.focus();
            }
        });

        sortOptions.forEach((btn, idx) => {
            btn.addEventListener("click", () => {
                const nextSort = btn.dataset.sort;
                closeSortMenu({ returnFocus: true });
                if (!nextSort || state.sortBy === nextSort) return;
                state.sortBy = nextSort;
                state.sortDescending = false;
                syncSortDropdownUI();
                updateSortDirectionUI();
                renderGroupedResults();
            });

            btn.addEventListener("keydown", (event) => {
                if (event.key === "ArrowDown") {
                    event.preventDefault();
                    sortOptions[(idx + 1) % sortOptions.length]?.focus();
                } else if (event.key === "ArrowUp") {
                    event.preventDefault();
                    sortOptions[
                        (idx - 1 + sortOptions.length) % sortOptions.length
                    ]?.focus();
                } else if (event.key === "Escape") {
                    event.preventDefault();
                    closeSortMenu({ returnFocus: true });
                }
            });
        });

        sortDirectionBtn?.addEventListener("click", () => {
            state.sortDescending = !state.sortDescending;
            updateSortDirectionUI();
            renderGroupedResults();
        });

        statusFilterBtns.forEach((btn) => {
            btn.addEventListener("click", () => {
                const nextStatus = btn.dataset.status || "all";
                state.statusFilter = nextStatus;
                statusFilterBtns.forEach((other) => {
                    other.classList.toggle(
                        "active",
                        (other.dataset.status || "all") === nextStatus
                    );
                });
                renderGroupedResults();
            });
        });

        document.addEventListener("click", (event) => {
            if (!state.active) return;

            if (
                suggestionsBox &&
                !suggestionsBox.hidden &&
                !suggestionsBox.contains(event.target) &&
                event.target !== hardwareInput
            ) {
                closeSuggestions();
            }

            if (
                sortDropdown &&
                sortMenu &&
                !sortMenu.hidden &&
                !sortDropdown.contains(event.target)
            ) {
                closeSortMenu();
            }

            const clickedTrigger = event.target.closest(
                ".compat-reports-trigger"
            );
            if (!clickedTrigger) {
                closeAllReportPopovers();
            }
        });

        document.addEventListener("keydown", (event) => {
            if (!state.active || event.key !== "Escape") return;
            if (suggestionsBox && !suggestionsBox.hidden) {
                closeSuggestions();
            }
            if (sortMenu && !sortMenu.hidden) {
                closeSortMenu({ returnFocus: true });
            }
            closeAllReportPopovers();
        });
    }

    async function ensureDevicesLoaded() {
        if (state.hardwareIndex) return state.hardwareIndex;
        if (!state.devicesPromise) {
            setStatusMessage("Loading device catalog...");
            state.devicesPromise = loadDevices()
                .then((devices) => {
                    state.hardwareIndex = buildHardwareIndex(devices);
                    return state.hardwareIndex;
                })
                .catch((error) => {
                    state.devicesPromise = null;
                    throw error;
                });
        }
        return state.devicesPromise;
    }

    function syncCatalog(catalog) {
        if (!catalog) return;
        state.catalog = catalog;
        state.portMap = buildPortLookup(catalog);
        if (state.active && state.selection && !state.loadingReports) {
            renderGroupedResults();
        }
    }

    async function open(catalog, params = new URLSearchParams()) {
        state.active = true;
        document.title = "Check Compatibility — NAPL";
        bindEventsOnce();
        syncCatalog(catalog);
        renderQuickPresets();
        ensurePopularPresetsLoaded();

        try {
            await ensureDevicesLoaded();
        } catch {
            // Allow manual SoC / text search even if device catalog failed
        }

        if (!state.active) return;
        renderQuickPresets();
        if (!state.selection) setStatusMessage("");

        const paramMine = params.get("mine")?.trim();
        const paramDevice = params.get("device")?.trim();
        const paramSoc = params.get("soc")?.trim();
        const paramQuery = params.get("q")?.trim();

        if (paramMine === "1" || paramMine === "true") {
            selectHardware({ type: "my_reports" }, { syncUrl: false });
            return;
        }

        if (paramDevice && state.hardwareIndex) {
            const matched = state.hardwareIndex.devices.find(
                (d) => d.id === paramDevice
            );
            if (matched) {
                selectHardware(
                    { type: "device", device: matched },
                    { syncUrl: false }
                );
                return;
            }
        }

        if (paramSoc) {
            selectHardware({ type: "soc", soc: paramSoc }, { syncUrl: false });
            return;
        }

        if (paramQuery) {
            selectHardware(
                { type: "query", query: paramQuery },
                { syncUrl: false }
            );
            return;
        }

        if (!state.selection) {
            renderActiveSelectionBar();
            renderGroupedResults();
        } else if (state.selection.type === "my_reports") {
            fetchReportsForSelection();
        }
    }

    function setActive(isActive) {
        state.active = Boolean(isActive);
        if (!state.active) {
            closeSuggestions();
            closeSortMenu();
            closeAllReportPopovers();
        }
    }

    return {
        open,
        syncCatalog,
        setActive,
    };
}
