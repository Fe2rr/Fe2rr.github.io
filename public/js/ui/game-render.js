/*
 * NAPL — GAME DETAIL RENDERER
 *
 * Renders game summary, port cards, multi-game app lists and ratings.
 * All rating styles live in assets/css/game.css (no CSS injected in JS).
 */

import {
    createSlug,
    isRenderableCoverUrl,
    restoreDescriptionLineBreaks,
    normalizeText,
    normalizePlatformLabel,
    normalizeDeveloperName,
    normalizeYearValue,
    extractGameGenres,
    getDeveloperGameCounts,
    parseLastUpdate as parseCatalogLastUpdate,
} from "../lib/helpers.js";
import { loadOptimizedCoverImage } from "../lib/cover-fallback.js";
import { createFavoriteButton } from "../lib/favorites.js?v=2";
import { createPlatformIcon } from "./platform-icons.js";
import {
    createSourceIcon,
    resolvePortSource,
    buildObtainiumUrl,
    createObtainiumIcon,
} from "./source-icons.js?v=10";
import {
    isMultiGameApp,
    isNonUniqueProjectName,
    findGamesUsingApp,
    aggregateRatingsForPortIds,
    buildCompatGamePortId,
    getMultiGameApps,
    buildProjectToMultiAppMap,
    resolveMultiGameAppForPort,
} from "./multi-game-apps.js?v=20";
import {
    COMPAT_STATUSES,
    COMPAT_INPUT_METHODS,
    getCompatStatusMeta,
    normalizeCompatSummary,
    normalizeCompatPortVersion,
    normalizeCompatRam,
    normalizeCompatResolution,
    formatCompatRamDigits,
    sanitizeCompatResolutionTyping,
    parseCompatRamInput,
    parseCompatResolutionInput,
    normalizeCompatInputMethods,
    loadDevices,
    searchDevices,
    getStoredUserDevice,
    setStoredUserDevice,
    parseDeviceDisplayParts,
    groupIdenticalCompatReports,
    reconcileMissingCompatForAccount,
    subscribeCompatibilityUpdates,
} from "../lib/compatibility-api.js?v=16";
import { getCommunitySummaryTimestamp } from "../lib/community-summary.js?v=3";
import {
    reconcileMissingRatingsForAccount,
    subscribeRatingUpdates,
} from "../lib/ratings.js?v=7";
import {
    getSavedDeviceProfiles,
    subscribeDeviceProfiles,
    getAccountActivity,
    subscribeAccountActivity,
} from "../lib/account-sync.js?v=15";


let ratingPopoverEventsInitialized = false;
let activeTitleResizeObserver = null;

const RECENT_UPDATE_WINDOW_MS = 48 * 60 * 60 * 1000;

function parseLastUpdate(value) {
    const raw = String(value || "").trim();
    if (!raw) return 0;

    // D1 stores timestamps as Montevideo local time without a timezone suffix.
    const localMatch = raw.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2})?)$/);
    if (localMatch) {
        const time = localMatch[2].length === 5 ? `${localMatch[2]}:00` : localMatch[2];
        const timestamp = Date.parse(`${localMatch[1]}T${time}-03:00`);
        return Number.isFinite(timestamp) ? timestamp : 0;
    }

    const parsedDate = parseCatalogLastUpdate(raw);
    if (parsedDate) {
        return parsedDate.getTime();
    }

    const timestamp = Date.parse(raw);
    return Number.isFinite(timestamp) ? timestamp : 0;
}

function isPortRecentlyUpdated(port, now = Date.now()) {
    const timestamp = parseLastUpdate(port?.lastUpdate);
    if (!timestamp) return false;
    const ageMs = now - timestamp;
    return ageMs >= -24 * 60 * 60 * 1000 && ageMs <= RECENT_UPDATE_WINDOW_MS;
}

function formatRecentUpdateAge(port, now = Date.now()) {
    const timestamp = parseLastUpdate(port?.lastUpdate);
    if (!timestamp) return "";
    const diffDays = Math.max(0, Math.floor((now - timestamp) / (24 * 60 * 60 * 1000)));
    if (diffDays <= 0) return "Today";
    if (diffDays === 1) return "Yesterday";
    return `${diffDays}d ago`;
}

const POPOVER_GROUPS = [
    {
        container: ".port-rating",
        popover: ".port-rating-popover",
        button: ".port-rating-button",
        trigger: ".port-rating-trigger",
    },
    {
        container: ".port-compat-trigger",
        popover: ".port-compat-popover",
        button: ".port-compat-button",
    },
    {
        container: ".port-compat-list-trigger",
        popover: ".port-compat-list-popover",
        button: ".port-compat-toggle",
    },
    {
        container: ".port-report-link-trigger",
        popover: ".port-report-link-popover",
        button: ".port-report-link-button",
    },
    {
        container: ".game-share-trigger",
        popover: ".game-share-popover",
        button: ".game-share-button",
    },
];

function closePopoverGroup(container, group = null) {
    if (!container) return;
    const def =
        group ||
        POPOVER_GROUPS.find((entry) => container.matches?.(entry.container));
    if (!def) return;

    const popover = container.querySelector(def.popover);
    const button = container.querySelector(def.button);
    const trigger = def.trigger ? container.querySelector(def.trigger) : container;

    if (popover) popover.hidden = true;
    if (button) button.setAttribute("aria-expanded", "false");
    if (trigger) trigger.classList.remove("is-open");
}

function closeAllPopovers(exceptTarget = null) {
    for (const group of POPOVER_GROUPS) {
        const keep = exceptTarget?.closest
            ? exceptTarget.closest(group.container)
            : exceptTarget;
        document.querySelectorAll(group.container).forEach((container) => {
            if (container !== keep) {
                closePopoverGroup(container, group);
            }
        });
    }
}

function initializeRatingPopoverEvents() {
    if (ratingPopoverEventsInitialized) return;
    ratingPopoverEventsInitialized = true;

    document.addEventListener("click", (event) => {
        closeAllPopovers(event.target);
    });

    document.addEventListener("keydown", (event) => {
        if (event.key === "Escape") {
            closeAllPopovers();
        }
    });
}

function triggerStarBurst(element) {
    if (!element) return;
    element.classList.remove("is-animating");
    void element.offsetWidth;
    element.classList.add("is-animating");
}

function createRatingStars(average, animate = false) {
    const stars = document.createElement("span");
    stars.className = "port-rating-stars";
    stars.setAttribute("aria-label", `${average.toFixed(1)} out of 5`);

    for (let i = 1; i <= 5; i++) {
        const star = document.createElement("span");
        star.className = "port-rating-star";
        star.style.setProperty("--star-index", String(i - 1));
        star.textContent = "★";

        const fill = document.createElement("span");
        fill.className = "port-rating-star-fill";
        fill.textContent = "★";

        const percentage = Math.max(
            0,
            Math.min(100, (average - i + 1) * 100)
        );
        fill.style.width = `${percentage}%`;

        star.appendChild(fill);
        stars.appendChild(star);
    }

    if (animate) {
        triggerStarBurst(stars);
    }

    return stars;
}

function createPortRating(
    port,
    ratings,
    ratingActions,
    onRatingUpdated = null,
    ratingPortIds = null,
    ratingTargetPortId = "",
    ratingAppMeta = null
) {
    const sourcePortId = String(port?.portId || "").trim();
    const targetPortId = String(ratingTargetPortId || sourcePortId).trim();
    if (!targetPortId) return null;

    const isMigratedToApp = Boolean(ratingAppMeta?.name) && targetPortId !== sourcePortId;
    const sharedIds =
        Array.isArray(ratingPortIds) && ratingPortIds.length > 0
            ? Array.from(new Set([targetPortId, sourcePortId, ...ratingPortIds].filter(Boolean)))
            : Array.from(new Set([targetPortId, sourcePortId].filter(Boolean)));
    const resolveDisplayRating = (sourceRatings) =>
        sharedIds.length > 1
            ? aggregateRatingsForPortIds(sourceRatings, sharedIds)
            : sourceRatings?.[targetPortId] || {};

    const isSharedAppRating = Boolean(ratingAppMeta?.name) || sharedIds.length > 1;
    const appLabel = String(ratingAppMeta?.name || "").trim();

    const container = document.createElement("div");
    container.className = "port-rating";
    if (isMigratedToApp) {
        container.dataset.ratingTargetPortId = targetPortId;
    }

    const summaryElement = document.createElement("div");
    summaryElement.className = `port-rating-summary${appLabel ? " is-app-rating" : ""}`;
    summaryElement.setAttribute("role", "button");
    summaryElement.tabIndex = 0;
    summaryElement.title = appLabel
        ? `Rate ${appLabel} (shared across its games)`
        : isSharedAppRating
          ? "Rate this app"
          : "Rate this port";
    summaryElement.setAttribute(
        "aria-label",
        appLabel
            ? `Open rating for ${appLabel}`
            : isSharedAppRating
              ? "Open app rating"
              : "Open port rating"
    );

    let currentRating = resolveDisplayRating(ratings);
    let starsElement = createRatingStars(Number(currentRating.avg) || 0);
    summaryElement.appendChild(starsElement);

    const averageElement = document.createElement("span");
    averageElement.className = "port-rating-average";

    const countElement = document.createElement("span");
    countElement.className = "port-rating-count";

    function updateRatingDisplay(rating, animate = false) {
        currentRating = rating || {};
        const average = Number(currentRating.avg) || 0;
        const votes = Number(currentRating.votes) || 0;

        const newStars = createRatingStars(votes > 0 ? average : 0, animate);
        starsElement.replaceWith(newStars);
        starsElement = newStars;

        averageElement.textContent = votes > 0 ? average.toFixed(1) : "—";
        countElement.textContent = `(${votes})`;
        countElement.title = `${votes} ${votes === 1 ? "vote" : "votes"}`;
    }

    updateRatingDisplay(currentRating);
    summaryElement.append(averageElement, countElement);
    container.appendChild(summaryElement);

    const rateButton = document.createElement("button");
    rateButton.type = "button";
    rateButton.className = "port-rating-button";
    rateButton.textContent = "Rate";
    rateButton.setAttribute("aria-expanded", "false");

    const popover = document.createElement("div");
    popover.className = "port-rating-popover";
    popover.hidden = true;

    const heading = document.createElement("h4");
    heading.className = "port-rating-popover-title";
    heading.textContent = appLabel
        ? `Rate ${appLabel}`
        : isSharedAppRating
          ? "Rate this app"
          : "Rate this port";

    const description = document.createElement("p");
    description.className = "port-rating-popover-description";
    description.textContent = appLabel
        ? `Shared rating across ${appLabel} and its compatible games`
        : isSharedAppRating
          ? "Combined with ratings from linked ports"
          : "Choose your rating";

    popover.append(heading, description);

    if (appLabel && ratingAppMeta?.slug) {
        const appLink = document.createElement("a");
        appLink.className = "port-rating-app-link";
        appLink.href = `./?game=${encodeURIComponent(ratingAppMeta.slug)}`;
        appLink.textContent = `Open ${appLabel} →`;
        appLink.addEventListener("click", (event) => {
            event.stopPropagation();
        });
        popover.appendChild(appLink);
    }

    const options = [
        "AI Slop",
        "Just emulate it bro",
        "Decent",
        "Good Port",
        "Gem",
    ];

    let selectedRating = 0;
    let previousRating = 0;
    let legacyPortVote = 0;
    let voteSourcePortId = targetPortId;
    let loadingVote = false;
    let submitting = false;

    const optionButtons = [];
    const actionsRow = document.createElement("div");
    actionsRow.className = "port-popover-actions";

    const submit = document.createElement("button");
    submit.type = "button";
    submit.className = "port-rating-submit";
    submit.textContent = "Submit vote";
    submit.disabled = true;

    const removeBtn = document.createElement("button");
    removeBtn.type = "button";
    removeBtn.className = "port-popover-delete-btn";
    removeBtn.textContent = "Delete";
    removeBtn.hidden = true;
    removeBtn.title = "Remove your rating";

    actionsRow.append(submit, removeBtn);

    const feedback = document.createElement("p");
    feedback.className = "port-rating-feedback";
    feedback.textContent = "Select one of the five options.";

    function setFeedback(message, type = "") {
        feedback.className = "port-rating-feedback";
        if (type) feedback.classList.add(type);
        feedback.textContent = message;
    }

    function updateSubmitButton() {
        submit.disabled = !selectedRating || loadingVote || submitting;
        submit.textContent =
            previousRating > 0 ? "Update vote" : "Submit vote";
        removeBtn.hidden = previousRating <= 0 || loadingVote;
        removeBtn.disabled = submitting || loadingVote || !ratingActions?.removeVote;
    }

    function selectRating(score, animate = true) {
        selectedRating = score;
        optionButtons.forEach((button, idx) => {
            const isMatch = idx + 1 === score;
            button.classList.toggle("selected", isMatch);
            if (!isMatch) {
                button.classList.remove("is-animating");
            } else if (animate) {
                triggerStarBurst(button);
            }
        });
        updateSubmitButton();
        setFeedback(`Selected: ${options[score - 1]}`);
    }

    options.forEach((label, index) => {
        const score = index + 1;
        const option = document.createElement("button");
        option.type = "button";
        option.className = "port-rating-option";

        const optionLabel = document.createElement("span");
        optionLabel.textContent = label;

        const optionStars = document.createElement("span");
        optionStars.className = "port-rating-option-stars";
        optionStars.setAttribute("aria-hidden", "true");
        for (let s = 0; s < score; s++) {
            const starSpan = document.createElement("span");
            starSpan.className = "port-rating-option-star";
            starSpan.style.setProperty("--star-index", String(s));
            starSpan.textContent = "★";
            optionStars.appendChild(starSpan);
        }

        option.append(optionLabel, optionStars);
        option.addEventListener("click", () => {
            if (loadingVote || submitting) return;
            selectRating(score, true);
        });

        optionButtons.push(option);
        popover.appendChild(option);
    });

    async function loadPreviousVote() {
        if (!ratingActions?.getMyVote) {
            setFeedback("Rating service is unavailable.", "error");
            return;
        }

        loadingVote = true;
        selectedRating = 0;
        optionButtons.forEach((btn) => {
            btn.classList.remove("selected");
            btn.disabled = true;
        });
        updateSubmitButton();
        setFeedback("Loading your previous vote...");

        try {
            const vote = await ratingActions.getMyVote(targetPortId);
            const appVote = Number(vote) || 0;
            legacyPortVote = 0;
            voteSourcePortId = targetPortId;

            if (
                Number.isInteger(appVote) &&
                appVote >= 1 &&
                appVote <= 5
            ) {
                previousRating = appVote;
                selectedRating = appVote;
                optionButtons[appVote - 1].classList.add("selected");
                setFeedback(
                    `Your current rating: ${options[appVote - 1]}`
                );
            } else if (isMigratedToApp && sourcePortId) {
                const oldVote = Number(await ratingActions.getMyVote(sourcePortId)) || 0;
                if (Number.isInteger(oldVote) && oldVote >= 1 && oldVote <= 5) {
                    legacyPortVote = oldVote;
                    previousRating = oldVote;
                    selectedRating = oldVote;
                    voteSourcePortId = sourcePortId;
                    optionButtons[oldVote - 1].classList.add("selected");
                    setFeedback(
                        `Your previous vote (${options[oldVote - 1]}) will move to ${appLabel} when saved.`
                    );
                } else {
                    previousRating = 0;
                    selectedRating = 0;
                    setFeedback("Select one of the five options.");
                }
            } else {
                previousRating = 0;
                selectedRating = 0;
                setFeedback("Select one of the five options.");
            }
        } catch (error) {
            console.error("Could not load previous vote:", error);
            previousRating = 0;
            selectedRating = 0;
            legacyPortVote = 0;
            voteSourcePortId = targetPortId;
            setFeedback(
                error.message || "Could not load your previous vote.",
                "error"
            );
        } finally {
            loadingVote = false;
            optionButtons.forEach((btn) => {
                btn.disabled = false;
            });
            updateSubmitButton();
        }
    }

    submit.addEventListener("click", async () => {
        if (
            !selectedRating ||
            submitting ||
            loadingVote ||
            !ratingActions?.submitVote
        ) {
            return;
        }

        submitting = true;
        optionButtons.forEach((btn) => {
            btn.disabled = true;
        });
        updateSubmitButton();
        setFeedback("Sending your rating...");

        try {
            const result = await ratingActions.submitVote(
                targetPortId,
                selectedRating
            );
            previousRating = selectedRating;

            if (result?.rating) {
                if (ratings && typeof ratings === "object") {
                    ratings[targetPortId] = result.rating;
                }
                onRatingUpdated?.(targetPortId, result.rating);
            }

            if (
                legacyPortVote > 0 &&
                sourcePortId &&
                sourcePortId !== targetPortId &&
                ratingActions?.removeVote
            ) {
                const oldStars = legacyPortVote;
                legacyPortVote = 0;
                try {
                    const removedOld = await ratingActions.removeVote(sourcePortId, oldStars);
                    if (removedOld?.rating) {
                        if (ratings && typeof ratings === "object") {
                            ratings[sourcePortId] = removedOld.rating;
                        }
                        onRatingUpdated?.(sourcePortId, removedOld.rating);
                    }
                } catch (migrationErr) {
                    console.warn("Could not remove legacy port vote after migration:", migrationErr);
                }
            }
            voteSourcePortId = targetPortId;

            if (result?.rating) {
                updateRatingDisplay(resolveDisplayRating(ratings), true);
            }

            container.dispatchEvent(new CustomEvent("napl:personal-activity", { bubbles: true, detail: { type: "rating", active: true } }));
            setFeedback(
                appLabel ? `Your ${appLabel} rating has been saved!` : "Your rating has been saved!",
                "success"
            );
            rateButton.textContent = "Rated";
            submit.textContent = "Saved";

            setTimeout(() => {
                closePopoverGroup(container);
            }, 900);
        } catch (error) {
            console.error("Vote submission failed:", error);
            setFeedback(
                error.message || "Could not submit your rating.",
                "error"
            );
        } finally {
            submitting = false;
            optionButtons.forEach((btn) => {
                btn.disabled = false;
            });
            updateSubmitButton();
        }
    });

    removeBtn.addEventListener("click", async () => {
        if (
            previousRating <= 0 ||
            submitting ||
            loadingVote ||
            !ratingActions?.removeVote
        ) {
            return;
        }

        const starsToRemove = previousRating;
        const removeTargetId = voteSourcePortId || targetPortId;
        submitting = true;
        optionButtons.forEach((btn) => {
            btn.disabled = true;
        });
        updateSubmitButton();
        setFeedback("Removing your rating...");

        try {
            const result = await ratingActions.removeVote(removeTargetId, starsToRemove);
            previousRating = 0;
            selectedRating = 0;
            legacyPortVote = 0;
            voteSourcePortId = targetPortId;
            optionButtons.forEach((btn) => {
                btn.classList.remove("selected", "is-animating");
            });

            if (result?.rating) {
                if (ratings && typeof ratings === "object") {
                    ratings[removeTargetId] = result.rating;
                }
                updateRatingDisplay(resolveDisplayRating(ratings), false);
                onRatingUpdated?.(removeTargetId, result.rating);
            }

            container.dispatchEvent(new CustomEvent("napl:personal-activity", { bubbles: true, detail: { type: "rating", active: false } }));
            setFeedback("Your rating has been removed.", "success");
            setTimeout(() => {
                closePopoverGroup(container);
            }, 800);
        } catch (error) {
            console.error("Vote removal failed:", error);
            setFeedback(
                error.message || "Could not remove your rating.",
                "error"
            );
        } finally {
            submitting = false;
            optionButtons.forEach((btn) => {
                btn.disabled = false;
            });
            updateSubmitButton();
        }
    });

    popover.append(actionsRow, feedback);

    const trigger = document.createElement("div");
    trigger.className = "port-rating-trigger";
    trigger.append(rateButton, popover);

    async function toggleRatingPopover(event) {
        event.stopPropagation();

        if (!popover.hidden) {
            closePopoverGroup(container);
            return;
        }

        closeAllPopovers(container);

        popover.hidden = false;
        trigger.classList.add("is-open");
        rateButton.setAttribute("aria-expanded", "true");
        await loadPreviousVote();
    }

    summaryElement.addEventListener("click", (event) => {
        triggerStarBurst(starsElement);
        toggleRatingPopover(event);
    });

    summaryElement.addEventListener("keydown", (event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        triggerStarBurst(starsElement);
        toggleRatingPopover(event);
    });

    rateButton.addEventListener("click", toggleRatingPopover);

    let ratingWasConnected = false;
    const unsubRatingUpdates = subscribeRatingUpdates((updatedPortId, updatedRating) => {
        if (container.isConnected) {
            ratingWasConnected = true;
        } else if (ratingWasConnected) {
            unsubRatingUpdates();
            return;
        }
        if (!updatedPortId || !updatedRating || !sharedIds.includes(updatedPortId)) return;
        if (ratings && typeof ratings === "object") {
            ratings[updatedPortId] = updatedRating;
        }
        updateRatingDisplay(resolveDisplayRating(ratings), false);
    });

    container.appendChild(trigger);
    return container;
}

function formatCompatReportDate(isoString) {
    if (!isoString) return "—";
    const ts = Date.parse(String(isoString));
    if (!Number.isFinite(ts)) return "—";
    return new Date(ts).toISOString().slice(0, 10);
}

function createPortCompatibility(
    port,
    compatibility,
    compatibilityActions,
    onCompatibilityUpdated = null,
    onSummaryRendered = null
) {
    if (!port.portId) return null;

    const container = document.createElement("div");
    container.className = "port-compat";

    let summary = normalizeCompatSummary(compatibility?.[port.portId]);

    const bar = document.createElement("div");
    bar.className = "port-compat-bar";

    const mainGroup = document.createElement("div");
    mainGroup.className = "port-compat-main";

    const summaryGroup = document.createElement("div");
    summaryGroup.className = "port-compat-summary-group";

    const summaryTitle = document.createElement("span");
    summaryTitle.className = "port-compat-title";
    summaryTitle.textContent = "Compatibility";

    const summaryText = document.createElement("span");
    summaryText.className = "port-compat-summary";

    summaryGroup.append(summaryTitle, summaryText);

    const actionsGroup = document.createElement("div");
    actionsGroup.className = "port-compat-actions";

    const listTrigger = document.createElement("div");
    listTrigger.className = "port-compat-list-trigger";

    const toggleListButton = document.createElement("button");
    toggleListButton.type = "button";
    toggleListButton.className = "port-compat-toggle";
    toggleListButton.setAttribute("aria-haspopup", "dialog");
    toggleListButton.setAttribute("aria-expanded", "false");

    const listPopover = document.createElement("div");
    listPopover.className = "port-compat-list-popover";
    listPopover.setAttribute("role", "dialog");
    listPopover.setAttribute("aria-label", "Tested devices");
    listPopover.hidden = true;

    const listPopoverTitle = document.createElement("h4");
    listPopoverTitle.className = "port-rating-popover-title";
    listPopoverTitle.textContent = "Tested devices";

    const listPopoverDesc = document.createElement("p");
    listPopoverDesc.className = "port-rating-popover-description";

    const listScroll = document.createElement("div");
    listScroll.className = "port-compat-list-scroll";

    const listFooter = document.createElement("p");
    listFooter.className = "port-compat-list-footer";
    listFooter.hidden = true;

    listPopover.append(listPopoverTitle, listPopoverDesc, listScroll, listFooter);
    listTrigger.append(toggleListButton, listPopover);

    const meter = document.createElement("div");
    meter.className = "port-compat-meter";
    meter.setAttribute("role", "img");

    const meter60 = document.createElement("div");
    meter60.className = "port-compat-meter-segment is-playable-60";

    const meter30 = document.createElement("div");
    meter30.className = "port-compat-meter-segment is-playable-30";

    const meterLow = document.createElement("div");
    meterLow.className = "port-compat-meter-segment is-low-fps";

    const meterCrash = document.createElement("div");
    meterCrash.className = "port-compat-meter-segment is-crash";

    meter.append(meter60, meter30, meterLow, meterCrash);

    function renderCompatibilitySummary(nextSummary) {
        summary = normalizeCompatSummary(nextSummary);
        const { counts, total, reports } = summary;

        if (total === 0) {
            summaryText.textContent = "No reports yet";
            summaryText.classList.add("is-empty");
            meter.classList.add("is-empty");
            meter60.style.width = "0%";
            meter30.style.width = "0%";
            meterLow.style.width = "0%";
            meterCrash.style.width = "0%";
            meter.setAttribute("aria-label", "No compatibility reports yet");
            listPopoverDesc.textContent = "No reports yet";
        } else {
            const playablePct = Math.round(
                ((counts.playable_60 + counts.playable_30) / total) * 100
            );
            const parts = COMPAT_STATUSES.filter((tier) => counts[tier.id] > 0).map(
                (tier) => `${counts[tier.id]} ${tier.shortLabel}`
            );

            summaryText.textContent = `${playablePct}% playable (${parts.join(" · ")})`;
            summaryText.classList.remove("is-empty");
            meter.classList.remove("is-empty");
            meter60.style.width = `${(counts.playable_60 / total) * 100}%`;
            meter30.style.width = `${(counts.playable_30 / total) * 100}%`;
            meterLow.style.width = `${(counts.low_fps / total) * 100}%`;
            meterCrash.style.width = `${(counts.crash / total) * 100}%`;
            meter.setAttribute(
                "aria-label",
                `${playablePct}% playable (${parts.join(", ")})`
            );
            listPopoverDesc.textContent = `${playablePct}% playable · ${parts.join(" · ")}`;
        }

        if (reports.length === 0) {
            listTrigger.hidden = true;
            closePopoverGroup(listTrigger);
            listScroll.replaceChildren();
            listFooter.hidden = true;
        } else {
            listTrigger.hidden = false;
            toggleListButton.textContent = `Devices (${reports.length})`;
            listScroll.replaceChildren();

            const headRow = document.createElement("div");
            headRow.className = "port-compat-table-head";
            headRow.setAttribute("aria-hidden", "true");
            for (const colLabel of ["Device", "Date", "Version", "Resolution", "Status"]) {
                const headCell = document.createElement("span");
                headCell.className = "port-compat-col-head";
                headCell.textContent = colLabel;
                headRow.appendChild(headCell);
            }
            listScroll.appendChild(headRow);

            const groupedReports = groupIdenticalCompatReports(reports);
            for (const item of groupedReports) {
                const row = document.createElement("div");
                row.className = "port-compat-row";

                const nameWrap = document.createElement("div");
                nameWrap.className = "port-compat-device-wrap";

                const name = document.createElement("span");
                name.className = "port-compat-device";
                name.textContent =
                    item.count > 1
                        ? `${item.model} (${item.count})`
                        : item.model;
                nameWrap.appendChild(name);

                if (item.soc) {
                    const socLabel = document.createElement("span");
                    socLabel.className = "port-compat-soc";
                    socLabel.textContent = item.soc;
                    nameWrap.appendChild(socLabel);
                }

                const cleanRam = normalizeCompatRam(item.ram);
                if (cleanRam) {
                    const specsLabel = document.createElement("span");
                    specsLabel.className = "port-compat-specs";
                    specsLabel.textContent = cleanRam;
                    nameWrap.appendChild(specsLabel);
                }

                const cleanResolution = normalizeCompatResolution(item.resolution);
                const resolutionCell = document.createElement("span");
                resolutionCell.className = cleanResolution
                    ? "port-compat-resolution"
                    : "port-compat-resolution is-empty";
                resolutionCell.textContent = cleanResolution || "—";
                if (cleanResolution) {
                    resolutionCell.title = cleanResolution;
                }

                const dateCell = document.createElement("span");
                dateCell.className = "port-compat-date";
                dateCell.textContent = formatCompatReportDate(item.updatedAt);

                const cleanVersion = normalizeCompatPortVersion(item.portVersion);
                const versionCell = document.createElement("span");
                versionCell.className = cleanVersion
                    ? "port-compat-version"
                    : "port-compat-version is-empty";
                versionCell.textContent = cleanVersion || "—";
                if (cleanVersion) {
                    versionCell.title = cleanVersion;
                }

                const tier = getCompatStatusMeta(item.status, item.works);
                const status = document.createElement("span");
                status.className = `port-compat-status is-${tier.id.replace(/_/g, "-")}`;
                status.textContent = tier.shortLabel;
                status.title = tier.label;
                status.setAttribute("aria-label", tier.label);

                row.append(nameWrap, dateCell, versionCell, resolutionCell, status);
                listScroll.appendChild(row);
            }

            if (groupedReports.length > 20) {
                listFooter.textContent = `${groupedReports.length} devices · Scroll to see more`;
                listFooter.hidden = false;
            } else {
                listFooter.hidden = true;
            }
        }

        onSummaryRendered?.(summary);
    }

    toggleListButton.addEventListener("click", (event) => {
        event.stopPropagation();

        if (!listPopover.hidden) {
            closePopoverGroup(listTrigger);
            return;
        }

        closeAllPopovers(listTrigger);

        listPopover.style.right = "";
        listPopover.hidden = false;
        listTrigger.classList.add("is-open");
        toggleListButton.setAttribute("aria-expanded", "true");

        const rect = listPopover.getBoundingClientRect();
        if (rect.left < 12) {
            listPopover.style.right = `${Math.round(rect.left - 12)}px`;
        }
    });

    const reportButton = document.createElement("button");
    reportButton.type = "button";
    reportButton.className = "port-compat-button";
    reportButton.textContent = "Works?";
    reportButton.setAttribute("aria-expanded", "false");

    const popover = document.createElement("div");
    popover.className = "port-compat-popover";
    popover.hidden = true;

    const title = document.createElement("h4");
    title.className = "port-rating-popover-title";
    title.textContent = "Device compatibility";

    const subtitle = document.createElement("p");
    subtitle.className = "port-rating-popover-description";
    subtitle.textContent = "How does this port run on your Android device?";

    const tiersGroup = document.createElement("div");
    tiersGroup.className = "port-compat-tiers";

    let selectedStatus = "";
    const statusButtons = new Map();

    for (const tier of COMPAT_STATUSES) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = `port-compat-choice is-${tier.id.replace(/_/g, "-")}`;
        btn.textContent = tier.label;
        btn.addEventListener("click", () => {
            if (submitting) return;
            selectedStatus = tier.id;
            for (const [id, otherBtn] of statusButtons.entries()) {
                otherBtn.classList.toggle("selected", id === tier.id);
            }
            updateCompatSubmitState();
        });
        statusButtons.set(tier.id, btn);
        tiersGroup.appendChild(btn);
    }

    const deviceField = document.createElement("div");
    deviceField.className = "port-device-field";

    const deviceLabel = document.createElement("label");
    deviceLabel.className = "port-device-label";
    deviceLabel.textContent = "Device model / SoC (select from list)";

    const deviceInput = document.createElement("input");
    deviceInput.type = "text";
    deviceInput.className = "port-device-input";
    deviceInput.placeholder = "Search model or SoC (e.g. Poco F5, Odin 2, Snapdragon 8 Gen 2)";
    deviceInput.autocomplete = "off";

    const resultsBox = document.createElement("div");
    resultsBox.className = "port-device-results";
    resultsBox.hidden = true;

    const selectedNote = document.createElement("div");
    selectedNote.className = "port-device-selected";
    selectedNote.hidden = true;

    deviceField.append(deviceLabel, deviceInput, resultsBox, selectedNote);

    const defaultPortVersion = normalizeCompatPortVersion(port.version);
    const versionField = document.createElement("div");
    versionField.className = "port-compat-field";

    const versionInputId = `port-compat-version-${createSlug(
        port.portId || port.project || "port"
    )}-${Math.random().toString(36).slice(2, 7)}`;

    const versionLabel = document.createElement("label");
    versionLabel.className = "port-compat-label";
    versionLabel.htmlFor = versionInputId;
    versionLabel.textContent = "Port version";

    const versionInput = document.createElement("input");
    versionInput.id = versionInputId;
    versionInput.type = "text";
    versionInput.className = "port-compat-version-input";
    versionInput.maxLength = 40;
    versionInput.autocomplete = "off";
    versionInput.placeholder = "e.g. 1.0.0";
    versionInput.value = defaultPortVersion;

    versionField.append(versionLabel, versionInput);

    const specFieldSuffix = `${createSlug(
        port.portId || port.project || "port"
    )}-${Math.random().toString(36).slice(2, 7)}`;

    const specsRow = document.createElement("div");
    specsRow.className = "port-compat-specs-row";

    const ramField = document.createElement("div");
    ramField.className = "port-compat-field";

    const ramInputId = `port-compat-ram-${specFieldSuffix}`;
    const ramLabel = document.createElement("label");
    ramLabel.className = "port-compat-label";
    ramLabel.htmlFor = ramInputId;
    ramLabel.textContent = "RAM (GB, optional)";

    const ramInput = document.createElement("input");
    ramInput.id = ramInputId;
    ramInput.type = "text";
    ramInput.inputMode = "numeric";
    ramInput.pattern = "[0-9]*";
    ramInput.className = "port-compat-version-input port-compat-spec-input";
    ramInput.maxLength = 3;
    ramInput.autocomplete = "off";
    ramInput.placeholder = "e.g. 4, 8, 12";
    ramInput.title = "Whole number in GB (e.g. 2, 4, 12)";

    ramField.append(ramLabel, ramInput);

    const resolutionField = document.createElement("div");
    resolutionField.className = "port-compat-field";

    const resolutionInputId = `port-compat-resolution-${specFieldSuffix}`;
    const resolutionLabel = document.createElement("label");
    resolutionLabel.className = "port-compat-label";
    resolutionLabel.htmlFor = resolutionInputId;
    resolutionLabel.textContent = "Resolution (optional)";

    const resolutionInput = document.createElement("input");
    resolutionInput.id = resolutionInputId;
    resolutionInput.type = "text";
    resolutionInput.className = "port-compat-version-input port-compat-spec-input";
    resolutionInput.maxLength = 32;
    resolutionInput.autocomplete = "off";
    resolutionInput.placeholder = "x1.5, 1650x720, 540p, 80%";
    resolutionInput.title = "Format: x1, x1.5, 1650x720, 540p, or 80%";

    resolutionField.append(resolutionLabel, resolutionInput);
    specsRow.append(ramField, resolutionField);

    const inputsField = document.createElement("div");
    inputsField.className = "port-compat-field";

    const inputsLabel = document.createElement("span");
    inputsLabel.className = "port-compat-label";
    inputsLabel.textContent = "Supported input methods";

    const inputsGroup = document.createElement("div");
    inputsGroup.className = "port-compat-inputs-group";
    inputsGroup.setAttribute("role", "group");
    inputsGroup.setAttribute("aria-label", "Supported input methods");

    const selectedInputs = new Set();
    const inputMethodButtons = new Map();

    function syncInputMethodButtonsUI() {
        for (const [id, btn] of inputMethodButtons.entries()) {
            const active = selectedInputs.has(id);
            btn.classList.toggle("selected", active);
            btn.setAttribute("aria-pressed", active ? "true" : "false");
        }
    }

    for (const method of COMPAT_INPUT_METHODS) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "port-compat-input-choice";
        btn.dataset.inputMethod = method.id;
        btn.setAttribute("aria-pressed", "false");
        btn.appendChild(createInputSvg(method.id));

        const labelSpan = document.createElement("span");
        labelSpan.textContent = method.label;
        btn.appendChild(labelSpan);

        btn.addEventListener("click", () => {
            if (submitting) return;
            if (selectedInputs.has(method.id)) {
                selectedInputs.delete(method.id);
            } else {
                selectedInputs.add(method.id);
            }
            syncInputMethodButtonsUI();
        });

        inputMethodButtons.set(method.id, btn);
        inputsGroup.appendChild(btn);
    }

    inputsField.append(inputsLabel, inputsGroup);

    const compatActionsRow = document.createElement("div");
    compatActionsRow.className = "port-popover-actions";

    const submitBtn = document.createElement("button");
    submitBtn.type = "button";
    submitBtn.className = "port-rating-submit";
    submitBtn.textContent = "Submit report";
    submitBtn.disabled = true;

    const deleteReportBtn = document.createElement("button");
    deleteReportBtn.type = "button";
    deleteReportBtn.className = "port-popover-delete-btn";
    deleteReportBtn.textContent = "Delete";
    deleteReportBtn.hidden = true;
    deleteReportBtn.title = "Remove your compatibility report";

    compatActionsRow.append(submitBtn, deleteReportBtn);

    const feedback = document.createElement("p");
    feedback.className = "port-rating-feedback";
    feedback.textContent = "Choose a performance level and select an exact device.";

    const savedProfileField = document.createElement("div");
    savedProfileField.className = "port-compat-field";
    savedProfileField.hidden = true;

    const savedProfileSelectId = `port-compat-saved-device-${specFieldSuffix}`;
    const savedProfileLabel = document.createElement("label");
    savedProfileLabel.className = "port-compat-label";
    savedProfileLabel.htmlFor = savedProfileSelectId;
    savedProfileLabel.textContent = "Saved device profile";

    const savedProfileSelect = document.createElement("select");
    savedProfileSelect.id = savedProfileSelectId;
    savedProfileSelect.className = "port-compat-saved-device-select";

    savedProfileField.append(savedProfileLabel, savedProfileSelect);

    popover.append(
        title,
        subtitle,
        tiersGroup,
        savedProfileField,
        deviceField,
        versionField,
        specsRow,
        inputsField,
        compatActionsRow,
        feedback
    );

    let hasExistingReport = false;
    let existingReportDeviceId = "";

    let selectedDevice = getStoredUserDevice();
    let devicesList = null;

    function getDefaultDeviceProfile() {
        const profiles = getSavedDeviceProfiles();
        return profiles.find((profile) => profile?.is_default) || profiles[0] || null;
    }

    function ensureDefaultAccountDevice() {
        if (selectedDevice?.id) return selectedDevice;
        const defaultProfile = getDefaultDeviceProfile();
        if (!defaultProfile) return null;
        const savedId = String(defaultProfile.device_id || "").trim();
        if (!savedId || savedId.startsWith("custom:")) return null;
        const displayModel =
            defaultProfile.model || defaultProfile.device_name || defaultProfile.label;
        const profileRam = normalizeCompatRam(defaultProfile.ram);
        selectedDevice = {
            id: savedId,
            name: defaultProfile.device_name || displayModel,
            model: displayModel,
            soc: defaultProfile.soc || "",
            ...(profileRam ? { ram: profileRam } : {}),
        };
        updateSelectedDeviceUI();
        updateCompatSubmitState();
        return selectedDevice;
    }

    function getRamForDevice(device) {
        const directRam = normalizeCompatRam(
            device?.ram ?? device?.ram_gb ?? device?.ramGb
        );
        if (directRam) return directRam;
        const deviceId = String(device?.id || "").trim();
        if (deviceId) {
            const matchingProfile = getSavedDeviceProfiles().find(
                (profile) =>
                    String(profile?.device_id || "").trim() === deviceId &&
                    Boolean(normalizeCompatRam(profile?.ram))
            );
            if (matchingProfile) return normalizeCompatRam(matchingProfile.ram);
            return "";
        }
        const defaultProfile = getDefaultDeviceProfile();
        return defaultProfile ? normalizeCompatRam(defaultProfile.ram) : "";
    }

    function syncSpecFieldValidation(inputEl, parsed) {
        const invalid = !parsed.valid;
        inputEl.classList.toggle("is-invalid", invalid);
        inputEl.setAttribute("aria-invalid", invalid ? "true" : "false");
    }

    function validateSpecFields({ normalize = false } = {}) {
        const ramResult = parseCompatRamInput(ramInput.value);
        const resResult = parseCompatResolutionInput(resolutionInput.value);
        syncSpecFieldValidation(ramInput, ramResult);
        syncSpecFieldValidation(resolutionInput, resResult);
        if (normalize) {
            if (ramResult.valid) ramInput.value = formatCompatRamDigits(ramResult.value);
            if (resResult.valid) resolutionInput.value = resResult.value;
        }
        return { ramResult, resResult };
    }

    function prefillRamFromSelectedDevice({ overwrite = false } = {}) {
        if (!overwrite && ramInput.value.trim()) return false;
        ensureDefaultAccountDevice();
        const deviceRam = getRamForDevice(selectedDevice);
        if (!deviceRam) return false;
        ramInput.value = formatCompatRamDigits(deviceRam);
        syncSpecFieldValidation(ramInput, { valid: true, value: deviceRam });
        return true;
    }

    function syncSavedProfileSelection() {
        const deviceId = String(selectedDevice?.id || "").trim();
        if (!deviceId) {
            savedProfileSelect.value = "";
            return;
        }
        const match = getSavedDeviceProfiles().find(
            (profile) => String(profile?.device_id || "").trim() === deviceId
        );
        savedProfileSelect.value = match ? match.id : "";
    }

    const clearSpecErrorFeedback = (prefix) => {
        if (feedback.classList.contains("error") && feedback.textContent.startsWith(prefix)) {
            setCompatFeedback(
                selectedStatus && selectedDevice?.id
                    ? "Ready to submit."
                    : "Choose a performance level and select an exact device."
            );
        }
    };

    ramInput.addEventListener("input", () => {
        const digitsOnly = ramInput.value.replace(/\D+/g, "").slice(0, 3);
        if (ramInput.value !== digitsOnly) {
            ramInput.value = digitsOnly;
        }
        const parsed = parseCompatRamInput(ramInput.value);
        if (parsed.valid || !ramInput.value.trim()) {
            syncSpecFieldValidation(ramInput, { valid: true, value: parsed.value });
            clearSpecErrorFeedback("RAM ");
        }
    });
    ramInput.addEventListener("blur", () => {
        const digitsOnly = ramInput.value.replace(/\D+/g, "").slice(0, 3);
        if (ramInput.value !== digitsOnly) {
            ramInput.value = digitsOnly;
        }
        const parsed = parseCompatRamInput(ramInput.value);
        syncSpecFieldValidation(ramInput, parsed);
        if (parsed.valid) {
            ramInput.value = formatCompatRamDigits(parsed.value);
            if (parsed.value && selectedDevice?.id) {
                selectedDevice = { ...selectedDevice, ram: parsed.value };
                setStoredUserDevice(selectedDevice);
            }
            clearSpecErrorFeedback("RAM ");
        } else {
            setCompatFeedback("RAM must be a whole number in GB (e.g. 2, 4, 12).", "error");
        }
    });

    resolutionInput.addEventListener("input", () => {
        const sanitized = sanitizeCompatResolutionTyping(resolutionInput.value);
        if (resolutionInput.value !== sanitized) {
            resolutionInput.value = sanitized;
        }
        const parsed = parseCompatResolutionInput(resolutionInput.value);
        if (parsed.valid || !resolutionInput.value.trim()) {
            syncSpecFieldValidation(resolutionInput, { valid: true, value: parsed.value });
            clearSpecErrorFeedback("Resolution ");
        }
    });
    resolutionInput.addEventListener("blur", () => {
        const sanitized = sanitizeCompatResolutionTyping(resolutionInput.value);
        if (resolutionInput.value !== sanitized) {
            resolutionInput.value = sanitized;
        }
        const parsed = parseCompatResolutionInput(resolutionInput.value);
        syncSpecFieldValidation(resolutionInput, parsed);
        if (parsed.valid) {
            resolutionInput.value = parsed.value;
            clearSpecErrorFeedback("Resolution ");
        } else {
            setCompatFeedback("Resolution must be x1, 1650x720, 540p, or 80%.", "error");
        }
    });

    async function applySavedProfile(profile) {
        if (!profile) return;
        const displayModel = profile.model || profile.device_name || profile.label;
        const profileRam = normalizeCompatRam(profile.ram);
        if (profileRam) {
            ramInput.value = formatCompatRamDigits(profileRam);
            syncSpecFieldValidation(ramInput, { valid: true, value: profileRam });
        }

        const savedId = String(profile.device_id || "").trim();
        if (savedId && !savedId.startsWith("custom:")) {
            selectedDevice = {
                id: savedId,
                name: profile.device_name || displayModel,
                model: displayModel,
                soc: profile.soc || "",
                ...(profileRam ? { ram: profileRam } : {}),
            };
            setStoredUserDevice(selectedDevice);
            resultsBox.hidden = true;
            updateSelectedDeviceUI();
            updateCompatSubmitState();
            return;
        }

        selectedDevice = null;
        deviceInput.value = displayModel || "";
        updateSelectedDeviceUI();
        updateCompatSubmitState();

        const query = String(displayModel || "").trim();
        if (query.length >= 2) {
            const list = await ensureDevicesLoaded();
            if (!list) return;
            const matches = searchDevices(list, query, 25);
            const normalizedQuery = query.toLowerCase();
            const exact = matches.find(
                (d) =>
                    String(d.model || d.name || "").trim().toLowerCase() === normalizedQuery ||
                    String(d.name || "").trim().toLowerCase() === normalizedQuery
            );
            if (exact) {
                const resolvedRam =
                    profileRam ||
                    normalizeCompatRam(exact.ram ?? exact.ram_gb ?? exact.ramGb);
                selectedDevice = {
                    id: exact.id,
                    name: exact.name,
                    model: exact.model || exact.name,
                    soc: exact.soc || profile.soc || "",
                    ...(resolvedRam ? { ram: resolvedRam } : {}),
                };
                if (resolvedRam) {
                    ramInput.value = formatCompatRamDigits(resolvedRam);
                    syncSpecFieldValidation(ramInput, { valid: true, value: resolvedRam });
                }
                setStoredUserDevice(selectedDevice);
                resultsBox.hidden = true;
                updateSelectedDeviceUI();
                updateCompatSubmitState();
                setCompatFeedback("Saved profile applied.");
                return;
            }
            if (matches.length > 0) {
                renderDeviceResults(matches);
                setCompatFeedback(
                    profileRam
                        ? "RAM filled — select the exact device from the list."
                        : "Select the exact device from the list."
                );
                return;
            }
        }
        setCompatFeedback(
            profileRam
                ? "RAM filled — search and select your device from the list."
                : "Search and select your device from the list."
        );
    }

    function syncSavedProfilesDropdown() {
        const profiles = getSavedDeviceProfiles();
        if (!profiles.length) {
            savedProfileField.hidden = true;
            savedProfileSelect.replaceChildren();
            return;
        }
        savedProfileField.hidden = false;
        savedProfileSelect.replaceChildren();

        const placeholder = document.createElement("option");
        placeholder.value = "";
        placeholder.textContent = "Fill from a saved device…";
        savedProfileSelect.appendChild(placeholder);

        for (const profile of profiles) {
            const option = document.createElement("option");
            option.value = profile.id;
            const detail = [profile.model || "", normalizeCompatRam(profile.ram)]
                .filter(Boolean)
                .join(" · ");
            option.textContent = detail
                ? `${profile.label} (${detail})`
                : profile.label;
            savedProfileSelect.appendChild(option);
        }
        syncSavedProfileSelection();
    }

    savedProfileSelect.addEventListener("change", () => {
        const chosenId = savedProfileSelect.value;
        if (!chosenId) return;
        const profile = getSavedDeviceProfiles().find((p) => p.id === chosenId);
        if (profile) applySavedProfile(profile);
    });

    subscribeDeviceProfiles(() => {
        if (!popover.isConnected) return;
        syncSavedProfilesDropdown();
        prefillRamFromSelectedDevice({ overwrite: false });
        syncSavedProfileSelection();
    });
    syncSavedProfilesDropdown();
    prefillRamFromSelectedDevice({ overwrite: false });
    let loadingDevices = false;
    let submitting = false;

    function setCompatFeedback(message, type = "") {
        feedback.className = "port-rating-feedback";
        if (type) feedback.classList.add(type);
        feedback.textContent = message;
    }

    function updateSelectedDeviceUI() {
        if (selectedDevice) {
            const parts = parseDeviceDisplayParts(
                selectedDevice.model || selectedDevice.name,
                selectedDevice.soc || ""
            );
            const displayModel = selectedDevice.model || parts.model || selectedDevice.name;
            const displaySoc = selectedDevice.soc || parts.soc;
            selectedNote.hidden = false;
            selectedNote.textContent = displaySoc
                ? `Selected: ${displayModel} · ${displaySoc}`
                : `Selected: ${displayModel}`;
            if (deviceInput.value !== displayModel) {
                deviceInput.value = displayModel;
            }
        } else {
            selectedNote.hidden = true;
            selectedNote.textContent = "";
        }
    }

    function updateCompatSubmitState() {
        submitBtn.disabled =
            submitting ||
            !selectedStatus ||
            !selectedDevice ||
            !selectedDevice.id;
        submitBtn.textContent = hasExistingReport ? "Update report" : "Submit report";
        deleteReportBtn.hidden = !hasExistingReport;
        deleteReportBtn.disabled = submitting || !compatibilityActions?.deleteReport;
    }

    updateSelectedDeviceUI();
    updateCompatSubmitState();

    async function ensureDevicesLoaded() {
        if (devicesList) return devicesList;
        if (loadingDevices) return null;
        loadingDevices = true;
        setCompatFeedback("Loading Android device database...");
        try {
            devicesList = await loadDevices();
            setCompatFeedback("Choose a performance level and select an exact device.");
            return devicesList;
        } catch (error) {
            setCompatFeedback(
                error.message || "Could not load device list.",
                "error"
            );
            return null;
        } finally {
            loadingDevices = false;
        }
    }

    function renderDeviceResults(matches) {
        resultsBox.replaceChildren();
        if (!matches || matches.length === 0) {
            resultsBox.hidden = true;
            return;
        }

        for (const device of matches) {
            const option = document.createElement("button");
            option.type = "button";
            option.className = "port-device-option";

            const modelSpan = document.createElement("span");
            modelSpan.className = "port-device-name";
            modelSpan.textContent = device.model || device.name;
            option.appendChild(modelSpan);

            if (device.soc) {
                const socSpan = document.createElement("span");
                socSpan.className = "port-device-soc";
                socSpan.textContent = device.soc;
                option.appendChild(socSpan);
            }

            option.addEventListener("click", () => {
                const resolvedRam = getRamForDevice(device);
                selectedDevice = {
                    id: device.id,
                    name: device.name,
                    model: device.model || device.name,
                    soc: device.soc || "",
                    ...(resolvedRam ? { ram: resolvedRam } : {}),
                };
                if (resolvedRam) {
                    ramInput.value = formatCompatRamDigits(resolvedRam);
                    syncSpecFieldValidation(ramInput, { valid: true, value: resolvedRam });
                }
                setStoredUserDevice(selectedDevice);
                syncSavedProfileSelection();
                resultsBox.hidden = true;
                updateSelectedDeviceUI();
                updateCompatSubmitState();
                setCompatFeedback("Ready to submit.");
            });
            resultsBox.appendChild(option);
        }
        resultsBox.hidden = false;
    }

    deviceInput.addEventListener("input", async () => {
        // Strict rule: typing invalidates any previous selection until clicked from list
        selectedDevice = null;
        updateSelectedDeviceUI();
        updateCompatSubmitState();

        const query = deviceInput.value.trim();
        if (query.length < 2) {
            resultsBox.hidden = true;
            resultsBox.replaceChildren();
            return;
        }

        const list = await ensureDevicesLoaded();
        if (!list) return;

        const matches = searchDevices(list, query, 25);
        if (matches.length === 0) {
            resultsBox.replaceChildren();
            const empty = document.createElement("div");
            empty.className = "port-device-empty";
            empty.textContent = "No matching Android device found.";
            resultsBox.appendChild(empty);
            resultsBox.hidden = false;
            return;
        }

        renderDeviceResults(matches);
    });

    submitBtn.addEventListener("click", async () => {
        if (
            submitting ||
            !selectedStatus ||
            !selectedDevice ||
            !compatibilityActions?.submitReport
        ) {
            return;
        }

        const { ramResult, resResult } = validateSpecFields({ normalize: true });
        if (!ramResult.valid) {
            ramInput.focus();
            setCompatFeedback("RAM must be a whole number in GB (e.g. 2, 4, 12 GB).", "error");
            return;
        }
        if (!resResult.valid) {
            resolutionInput.focus();
            setCompatFeedback("Resolution must be x1, 1650x720, 540p, or 80%.", "error");
            return;
        }

        if (ramResult.value && selectedDevice?.id) {
            selectedDevice = { ...selectedDevice, ram: ramResult.value };
            setStoredUserDevice(selectedDevice);
        }

        submitting = true;
        updateCompatSubmitState();
        setCompatFeedback("Saving compatibility report...");

        try {
            const result = await compatibilityActions.submitReport({
                portId: port.portId,
                deviceId: selectedDevice.id,
                deviceName: selectedDevice.name,
                deviceModel: selectedDevice.model,
                deviceSoc: selectedDevice.soc,
                status: selectedStatus,
                portVersion: versionInput.value,
                ram: ramResult.value,
                resolution: resResult.value,
                inputMethods: normalizeCompatInputMethods(
                    Array.from(selectedInputs)
                ),
            });

            hasExistingReport = true;
            existingReportDeviceId = selectedDevice.id;

            if (result?.summary) {
                renderCompatibilitySummary(result.summary);
                onCompatibilityUpdated?.(port.portId, result.summary);
            }

            trigger.dispatchEvent(new CustomEvent("napl:personal-activity", { bubbles: true, detail: { type: "report", active: true } }));
            setCompatFeedback("Report saved!", "success");
            setTimeout(() => {
                closePopoverGroup(trigger);
            }, 800);
        } catch (error) {
            setCompatFeedback(
                error.message || "Could not save your report.",
                "error"
            );
        } finally {
            submitting = false;
            updateCompatSubmitState();
        }
    });

    deleteReportBtn.addEventListener("click", async () => {
        if (
            submitting ||
            !hasExistingReport ||
            !compatibilityActions?.deleteReport
        ) {
            return;
        }

        submitting = true;
        updateCompatSubmitState();
        setCompatFeedback("Removing your report...");

        try {
            const result = await compatibilityActions.deleteReport({
                portId: port.portId,
                deviceId: existingReportDeviceId || selectedDevice?.id || "",
            });

            hasExistingReport = false;
            existingReportDeviceId = "";
            selectedStatus = "";
            for (const btn of statusButtons.values()) {
                btn.classList.remove("selected");
            }
            resolutionInput.value = "";
            selectedInputs.clear();
            syncInputMethodButtonsUI();

            if (result?.summary) {
                renderCompatibilitySummary(result.summary);
                onCompatibilityUpdated?.(port.portId, result.summary);
            }

            trigger.dispatchEvent(new CustomEvent("napl:personal-activity", { bubbles: true, detail: { type: "report", active: false } }));
            setCompatFeedback("Report removed.", "success");
            setTimeout(() => {
                closePopoverGroup(trigger);
            }, 800);
        } catch (error) {
            setCompatFeedback(
                error.message || "Could not remove your report.",
                "error"
            );
        } finally {
            submitting = false;
            updateCompatSubmitState();
        }
    });

    const trigger = document.createElement("div");
    trigger.className = "port-compat-trigger";
    trigger.append(reportButton, popover);

    reportButton.addEventListener("click", async (event) => {
        event.stopPropagation();

        if (!popover.hidden) {
            closePopoverGroup(trigger);
            return;
        }

        closeAllPopovers(trigger);

        if (compatibilityActions?.getMyReport) {
            try {
                const myReport = await compatibilityActions.getMyReport(port.portId);
                if (myReport) {
                    hasExistingReport = true;
                    existingReportDeviceId = myReport.deviceId || "";
                    if (myReport.deviceId) {
                        selectedDevice = {
                            id: myReport.deviceId,
                            name: myReport.deviceName || myReport.model || "",
                            model: myReport.model || myReport.deviceName || "",
                            soc: myReport.soc || "",
                            ...(myReport.ram ? { ram: myReport.ram } : {}),
                        };
                        updateSelectedDeviceUI();
                    }
                    if (myReport.status && statusButtons.has(myReport.status)) {
                        selectedStatus = myReport.status;
                        for (const [id, btn] of statusButtons.entries()) {
                            btn.classList.toggle("selected", id === selectedStatus);
                        }
                    }
                    versionInput.value = myReport.portVersion || defaultPortVersion;
                    ensureDefaultAccountDevice();
                    const initialRam =
                        normalizeCompatRam(myReport.ram) || getRamForDevice(selectedDevice) || "";
                    ramInput.value = formatCompatRamDigits(initialRam);
                    resolutionInput.value = normalizeCompatResolution(myReport.resolution) || "";
                    syncSpecFieldValidation(ramInput, { valid: true, value: initialRam });
                    syncSpecFieldValidation(resolutionInput, { valid: true, value: resolutionInput.value });
                    selectedInputs.clear();
                    for (const methodId of myReport.inputMethods || []) {
                        selectedInputs.add(methodId);
                    }
                    syncInputMethodButtonsUI();
                    updateCompatSubmitState();
                } else {
                    hasExistingReport = false;
                    existingReportDeviceId = "";
                    if (!versionInput.value.trim()) {
                        versionInput.value = defaultPortVersion;
                    }
                    prefillRamFromSelectedDevice({ overwrite: false });
                    updateCompatSubmitState();
                }
            } catch {
                hasExistingReport = false;
                existingReportDeviceId = "";
                prefillRamFromSelectedDevice({ overwrite: false });
                updateCompatSubmitState();
            }
        } else {
            if (!versionInput.value.trim()) {
                versionInput.value = defaultPortVersion;
            }
            prefillRamFromSelectedDevice({ overwrite: false });
        }
        syncSavedProfileSelection();

        popover.hidden = false;
        trigger.classList.add("is-open");
        reportButton.setAttribute("aria-expanded", "true");

        // Load public compatibility data only when the user opens this panel.
        if (compatibilityActions?.loadSummary) {
            setCompatFeedback("Loading compatibility results...");
            try {
                const latestSummary = await compatibilityActions.loadSummary(port.portId);
                if (latestSummary) renderCompatibilitySummary(latestSummary);
                setCompatFeedback("Choose a performance level and select an exact device.");
            } catch (error) {
                setCompatFeedback(error.message || "Could not load compatibility results.", "error");
            }
        }
        await ensureDevicesLoaded();
    });

    mainGroup.append(summaryGroup, meter);
    actionsGroup.append(listTrigger, trigger);
    bar.append(mainGroup, actionsGroup);
    container.append(bar);

    let compatWasConnected = false;
    const unsubCompatUpdates = subscribeCompatibilityUpdates((updatedPortId, updatedSummary) => {
        if (container.isConnected) {
            compatWasConnected = true;
        } else if (compatWasConnected) {
            unsubCompatUpdates();
            return;
        }
        if (!updatedPortId || updatedPortId !== port.portId || !updatedSummary) return;
        if (compatibility && typeof compatibility === "object") {
            compatibility[port.portId] = updatedSummary;
        }
        renderCompatibilitySummary(updatedSummary);
    });

    renderCompatibilitySummary(summary);
    return container;
}

function createInputSvg(kind) {
    const svgNS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(svgNS, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("width", "16");
    svg.setAttribute("height", "16");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "1.9");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("aria-hidden", "true");

    if (kind === "controller") {
        const lines = [
            { x1: "6", y1: "11", x2: "10", y2: "11" },
            { x1: "8", y1: "9", x2: "8", y2: "13" },
            { x1: "15", y1: "12", x2: "15.01", y2: "12" },
            { x1: "18", y1: "10", x2: "18.01", y2: "10" },
        ];
        for (const attrs of lines) {
            const line = document.createElementNS(svgNS, "line");
            for (const [k, v] of Object.entries(attrs)) line.setAttribute(k, v);
            svg.appendChild(line);
        }
        const path = document.createElementNS(svgNS, "path");
        path.setAttribute(
            "d",
            "M17.32 5H6.68a4 4 0 0 0-3.978 3.59c-.006.052-.01.101-.017.152C2.604 9.416 2 14.456 2 16a3 3 0 0 0 3 3c1 0 1.5-.5 2-1l1.414-1.414A2 2 0 0 1 9.828 16h4.344a2 2 0 0 1 1.414.586L17 18c.5.5 1 1 2 1a3 3 0 0 0 3-3c0-1.545-.604-6.584-.685-7.258-.007-.05-.011-.1-.017-.151A4 4 0 0 0 17.32 5z"
        );
        svg.appendChild(path);
        return svg;
    }

    const touchPaths = [
        "M18 11v-1a2 2 0 0 0-2-2a2 2 0 0 0-2 2",
        "M14 10V9a2 2 0 0 0-2-2a2 2 0 0 0-2 2v1",
        "M10 9.5V4a2 2 0 0 0-2-2a2 2 0 0 0-2 2v10",
        "M18 11a2 2 0 1 1 4 0v3a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15",
    ];
    for (const d of touchPaths) {
        const path = document.createElementNS(svgNS, "path");
        path.setAttribute("d", d);
        svg.appendChild(path);
    }
    return svg;
}

function createSupportedInputsValue(rawValue, compatSummary = null) {
    const text = String(rawValue || "").trim();
    const normalized = text.toLowerCase();
    const hasCatalogController =
        normalized.includes("controller") || normalized.includes("gamepad");
    const hasCatalogTouch = normalized.includes("touch");

    const touchCount = Math.max(0, Number(compatSummary?.inputCounts?.touch) || 0);
    const controllerCount = Math.max(
        0,
        Number(compatSummary?.inputCounts?.controller) || 0
    );
    const hasReportedInputs = touchCount > 0 || controllerCount > 0;

    if (!hasCatalogController && !hasCatalogTouch && !hasReportedInputs) {
        return !text || text === "-" ? "-" : text;
    }

    const showController = hasCatalogController || controllerCount > 0;
    const showTouch = hasCatalogTouch || touchCount > 0;

    const ariaParts = [];
    if (showController) {
        ariaParts.push(
            hasReportedInputs
                ? `Controller (${controllerCount} ${controllerCount === 1 ? "report" : "reports"})`
                : "Controller"
        );
    }
    if (showTouch) {
        ariaParts.push(
            hasReportedInputs
                ? `Touch controls (${touchCount} ${touchCount === 1 ? "report" : "reports"})`
                : "Touch controls"
        );
    }

    const wrapper = document.createElement("div");
    wrapper.className = "port-detail-value port-inputs-icons";
    const summaryLabel = ariaParts.join(" · ") || text;
    wrapper.setAttribute("aria-label", summaryLabel);
    wrapper.title = summaryLabel;

    if (showController) {
        const item = document.createElement("span");
        item.className = "port-input-icon";
        item.title = hasReportedInputs
            ? `Controller: ${controllerCount} ${controllerCount === 1 ? "report" : "reports"}`
            : "Controller";
        item.appendChild(createInputSvg("controller"));
        if (hasReportedInputs) {
            const countSpan = document.createElement("span");
            countSpan.className = "port-input-count";
            countSpan.textContent = String(controllerCount);
            item.appendChild(countSpan);
        }
        wrapper.appendChild(item);
    }

    if (showTouch) {
        const item = document.createElement("span");
        item.className = "port-input-icon";
        item.title = hasReportedInputs
            ? `Touch controls: ${touchCount} ${touchCount === 1 ? "report" : "reports"}`
            : "Touch controls";
        item.appendChild(createInputSvg("touch"));
        if (hasReportedInputs) {
            const countSpan = document.createElement("span");
            countSpan.className = "port-input-count";
            countSpan.textContent = String(touchCount);
            item.appendChild(countSpan);
        }
        wrapper.appendChild(item);
    }

    return wrapper;
}

function createPortDetail(label, value, url = "", linkOptions = null) {
    const detail = document.createElement("div");
    detail.className = "port-detail";

    const labelElement = document.createElement("span");
    labelElement.className = "port-detail-label";
    labelElement.textContent = label;

    if (typeof Node !== "undefined" && value instanceof Node) {
        detail.append(labelElement, value);
        return detail;
    }

    const textValue = String(value ?? "").trim() || "-";
    const trimmedUrl = String(url || "").trim();
    const isExternalUrl = /^https?:\/\/\S+$/i.test(trimmedUrl);
    const isInternalHref = Boolean(linkOptions?.internal && trimmedUrl);
    const hasUrl = textValue !== "-" && (isExternalUrl || isInternalHref);
    const valueElement = hasUrl
        ? document.createElement("a")
        : document.createElement("div");

    valueElement.className = "port-detail-value";
    if (linkOptions?.className && hasUrl) {
        valueElement.classList.add(linkOptions.className);
    }
    valueElement.textContent = textValue;

    if (hasUrl) {
        valueElement.href = trimmedUrl;
        if (isExternalUrl && !linkOptions?.internal) {
            valueElement.target = "_blank";
            valueElement.rel = "noopener noreferrer";
        }
        if (linkOptions?.title) {
            valueElement.title = linkOptions.title;
        }
        if (linkOptions?.ariaLabel) {
            valueElement.setAttribute("aria-label", linkOptions.ariaLabel);
        }
    }

    detail.append(labelElement, valueElement);
    return detail;
}

function createExpandableDescription(description) {
    const container = document.createElement("div");
    container.className = "game-summary-description-container";

    const text = document.createElement("p");
    text.className = "game-summary-description";
    text.textContent = restoreDescriptionLineBreaks(description);

    const collapsedStyles = {
        display: "-webkit-box",
        overflow: "hidden",
        WebkitBoxOrient: "vertical",
        WebkitLineClamp: "4",
    };

    Object.assign(text.style, collapsedStyles);
    container.appendChild(text);

    requestAnimationFrame(() => {
        if (!text.isConnected) return;

        const isLong = text.scrollHeight > text.clientHeight + 1;
        if (!isLong) {
            text.style.display = "block";
            text.style.overflow = "visible";
            text.style.webkitLineClamp = "unset";
            return;
        }

        const button = document.createElement("button");
        button.type = "button";
        button.className = "game-description-toggle";
        button.textContent = "Show more";
        button.setAttribute("aria-expanded", "false");

        button.addEventListener("click", () => {
            const expanded = button.getAttribute("aria-expanded") === "true";

            if (expanded) {
                Object.assign(text.style, collapsedStyles);
                button.textContent = "Show more";
                button.setAttribute("aria-expanded", "false");
            } else {
                text.style.display = "block";
                text.style.overflow = "visible";
                text.style.webkitLineClamp = "unset";
                text.style.webkitBoxOrient = "initial";
                button.textContent = "Show less";
                button.setAttribute("aria-expanded", "true");
            }
        });

        container.appendChild(button);
    });

    return container;
}

function formatShortDateDisplay(value) {
    const raw = String(value || "").trim();
    if (!raw) return "";
    return raw.replace(/^(\d{4}-\d{2}-\d{2})[ T].*$/, "$1");
}

function createCoverFallback(gameName) {
    const fallback = document.createElement("div");
    fallback.className = "game-cover-fallback";
    fallback.setAttribute("aria-hidden", "true");
    fallback.innerHTML =
        '<svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><line x1="6" y1="11" x2="10" y2="11"/><line x1="8" y1="9" x2="8" y2="13"/><line x1="15" y1="12" x2="15.01" y2="12"/><line x1="18" y1="10" x2="18.01" y2="10"/><path d="M17.32 5H6.68a4 4 0 0 0-3.978 3.59c-.006.052-.01.101-.017.152C2.604 9.416 2 14.456 2 16a3 3 0 0 0 3 3c1 0 1.5-.5 2-1l1.414-1.414A2 2 0 0 1 9.828 16h4.344a2 2 0 0 1 1.414.586L17 18c.5.5 1 1 2 1a3 3 0 0 0 3-3c0-1.545-.604-6.584-.685-7.258-.007-.05-.011-.1-.017-.151A4 4 0 0 0 17.32 5z"/></svg>';

    const caption = document.createElement("span");
    caption.className = "game-cover-fallback-title";
    caption.textContent = gameName;
    fallback.appendChild(caption);
    return fallback;
}

function createShareSvg(kind) {
    const svgNS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(svgNS, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");

    if (kind === "share") {
        svg.setAttribute("width", "16");
        svg.setAttribute("height", "16");
        svg.setAttribute("fill", "none");
        svg.setAttribute("stroke", "currentColor");
        svg.setAttribute("stroke-width", "2");
        svg.setAttribute("stroke-linecap", "round");
        svg.setAttribute("stroke-linejoin", "round");

        const circles = [
            { cx: "18", cy: "5", r: "3" },
            { cx: "6", cy: "12", r: "3" },
            { cx: "18", cy: "19", r: "3" },
        ];
        for (const attrs of circles) {
            const circle = document.createElementNS(svgNS, "circle");
            for (const [k, v] of Object.entries(attrs)) circle.setAttribute(k, v);
            svg.appendChild(circle);
        }

        const lines = [
            { x1: "8.59", y1: "13.51", x2: "15.42", y2: "17.49" },
            { x1: "15.41", y1: "6.51", x2: "8.59", y2: "10.49" },
        ];
        for (const attrs of lines) {
            const line = document.createElementNS(svgNS, "line");
            for (const [k, v] of Object.entries(attrs)) line.setAttribute(k, v);
            svg.appendChild(line);
        }
        return svg;
    }

    if (kind === "close") {
        svg.setAttribute("width", "14");
        svg.setAttribute("height", "14");
        svg.setAttribute("fill", "none");
        svg.setAttribute("stroke", "currentColor");
        svg.setAttribute("stroke-width", "2.2");
        svg.setAttribute("stroke-linecap", "round");
        const lines = [
            { x1: "18", y1: "6", x2: "6", y2: "18" },
            { x1: "6", y1: "6", x2: "18", y2: "18" },
        ];
        for (const attrs of lines) {
            const line = document.createElementNS(svgNS, "line");
            for (const [k, v] of Object.entries(attrs)) line.setAttribute(k, v);
            svg.appendChild(line);
        }
        return svg;
    }

    if (kind === "check") {
        svg.setAttribute("width", "14");
        svg.setAttribute("height", "14");
        svg.setAttribute("fill", "none");
        svg.setAttribute("stroke", "currentColor");
        svg.setAttribute("stroke-width", "2.4");
        svg.setAttribute("stroke-linecap", "round");
        svg.setAttribute("stroke-linejoin", "round");

        const polyline = document.createElementNS(svgNS, "polyline");
        polyline.setAttribute("points", "20 6 9 17 4 12");
        svg.appendChild(polyline);
        return svg;
    }

    if (kind === "whatsapp") {
        svg.setAttribute("width", "24");
        svg.setAttribute("height", "24");
        svg.setAttribute("fill", "currentColor");
        const path = document.createElementNS(svgNS, "path");
        path.setAttribute("fill-rule", "evenodd");
        path.setAttribute("clip-rule", "evenodd");
        path.setAttribute(
            "d",
            "M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413Z"
        );
        svg.appendChild(path);
        return svg;
    }

    if (kind === "reddit") {
        svg.setAttribute("width", "28");
        svg.setAttribute("height", "28");

        const stem = document.createElementNS(svgNS, "path");
        stem.setAttribute("d", "M12 9.2L13.4 4.3L16.7 5.0");
        stem.setAttribute("fill", "none");
        stem.setAttribute("stroke", "#ffffff");
        stem.setAttribute("stroke-width", "1.6");
        stem.setAttribute("stroke-linecap", "round");
        stem.setAttribute("stroke-linejoin", "round");

        const tip = document.createElementNS(svgNS, "circle");
        tip.setAttribute("cx", "18.2");
        tip.setAttribute("cy", "5.2");
        tip.setAttribute("r", "1.7");
        tip.setAttribute("fill", "#ffffff");

        const leftEar = document.createElementNS(svgNS, "circle");
        leftEar.setAttribute("cx", "4.8");
        leftEar.setAttribute("cy", "12.6");
        leftEar.setAttribute("r", "2.1");
        leftEar.setAttribute("fill", "#ffffff");

        const rightEar = document.createElementNS(svgNS, "circle");
        rightEar.setAttribute("cx", "19.2");
        rightEar.setAttribute("cy", "12.6");
        rightEar.setAttribute("r", "2.1");
        rightEar.setAttribute("fill", "#ffffff");

        const head = document.createElementNS(svgNS, "ellipse");
        head.setAttribute("cx", "12");
        head.setAttribute("cy", "14.2");
        head.setAttribute("rx", "7.6");
        head.setAttribute("ry", "5.6");
        head.setAttribute("fill", "#ffffff");

        const leftEye = document.createElementNS(svgNS, "circle");
        leftEye.setAttribute("cx", "9.1");
        leftEye.setAttribute("cy", "13.5");
        leftEye.setAttribute("r", "1.25");
        leftEye.setAttribute("fill", "#ff4500");

        const rightEye = document.createElementNS(svgNS, "circle");
        rightEye.setAttribute("cx", "14.9");
        rightEye.setAttribute("cy", "13.5");
        rightEye.setAttribute("r", "1.25");
        rightEye.setAttribute("fill", "#ff4500");

        const smile = document.createElementNS(svgNS, "path");
        smile.setAttribute("d", "M8.8 16.3c1.4 1.3 5.0 1.3 6.4 0");
        smile.setAttribute("fill", "none");
        smile.setAttribute("stroke", "#ff4500");
        smile.setAttribute("stroke-width", "1.35");
        smile.setAttribute("stroke-linecap", "round");

        svg.append(stem, tip, leftEar, rightEar, head, leftEye, rightEye, smile);
        return svg;
    }

    if (kind === "x") {
        svg.setAttribute("width", "20");
        svg.setAttribute("height", "20");
        svg.setAttribute("fill", "currentColor");
        const path = document.createElementNS(svgNS, "path");
        path.setAttribute(
            "d",
            "M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z"
        );
        svg.appendChild(path);
        return svg;
    }

    // Facebook official flush-bottom white 'f' mark inside #1877F2 circle
    svg.setAttribute("width", "44");
    svg.setAttribute("height", "44");
    svg.setAttribute("fill", "currentColor");
    const path = document.createElementNS(svgNS, "path");
    path.setAttribute(
        "d",
        "M13.5 24v-9.4h3.15l.47-3.65H13.5V8.62c0-1.06.29-1.78 1.81-1.78h1.93V3.57c-.33-.04-1.48-.14-2.81-.14-2.78 0-4.68 1.7-4.68 4.81v2.71H6.6v3.65h3.15V24h3.75z"
    );
    svg.appendChild(path);
    return svg;
}

async function copyTextToClipboard(text) {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
        try {
            await navigator.clipboard.writeText(text);
            return true;
        } catch {
            // Fall through to execCommand fallback
        }
    }

    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.setAttribute("readonly", "");
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    textarea.style.pointerEvents = "none";
    document.body.appendChild(textarea);
    textarea.select();

    let copied = false;
    try {
        copied = document.execCommand("copy");
    } catch {
        copied = false;
    } finally {
        textarea.remove();
    }
    return copied;
}

let activeShareToastTimer = null;
let activeShareToastRemoveTimer = null;

function showShareToast(message) {
    let toast = document.getElementById("napl-share-toast");
    if (!toast) {
        toast = document.createElement("div");
        toast.id = "napl-share-toast";
        toast.className = "game-share-toast";
        toast.setAttribute("role", "status");
        toast.setAttribute("aria-live", "polite");
        document.body.appendChild(toast);
    }

    if (activeShareToastTimer) clearTimeout(activeShareToastTimer);
    if (activeShareToastRemoveTimer) clearTimeout(activeShareToastRemoveTimer);

    toast.replaceChildren(createShareSvg("check"));
    const label = document.createElement("span");
    label.textContent = message;
    toast.appendChild(label);

    toast.classList.remove("is-visible");
    void toast.offsetWidth;
    toast.classList.add("is-visible");

    activeShareToastTimer = setTimeout(() => {
        toast.classList.remove("is-visible");
        activeShareToastTimer = null;
        activeShareToastRemoveTimer = setTimeout(() => {
            toast.remove();
            activeShareToastRemoveTimer = null;
        }, 220);
    }, 2200);
}

function createGameShareControl(game) {
    initializeRatingPopoverEvents();

    const shareUrl = new URL("./", window.location.href);
    if (game?.slug) {
        shareUrl.searchParams.set("game", game.slug);
    } else {
        const currentSlug = new URLSearchParams(window.location.search).get("game");
        if (currentSlug) shareUrl.searchParams.set("game", currentSlug);
    }

    const canonicalUrl = shareUrl.href;
    const shareTitle = `${game.name} — NAPL`;
    const shareText = `Check out ${game.name} native Android ports on NAPL`;

    const trigger = document.createElement("div");
    trigger.className = "game-share-trigger";

    const shareButton = document.createElement("button");
    shareButton.type = "button";
    shareButton.className = "game-share-button";
    shareButton.title = "Share";
    shareButton.setAttribute("aria-label", `Share ${game.name}`);
    shareButton.setAttribute("aria-expanded", "false");
    shareButton.setAttribute("aria-haspopup", "dialog");
    shareButton.appendChild(createShareSvg("share"));

    const popover = document.createElement("div");
    popover.className = "game-share-popover";
    popover.hidden = true;
    popover.setAttribute("role", "dialog");
    popover.setAttribute("aria-label", `Share ${game.name}`);

    const popHead = document.createElement("div");
    popHead.className = "game-share-popover-head";

    const popTitle = document.createElement("h4");
    popTitle.className = "game-share-popover-title";
    popTitle.textContent = "Share";

    const closeButton = document.createElement("button");
    closeButton.type = "button";
    closeButton.className = "game-share-close";
    closeButton.setAttribute("aria-label", "Close share menu");
    closeButton.appendChild(createShareSvg("close"));
    closeButton.addEventListener("click", (event) => {
        event.stopPropagation();
        closePopoverGroup(trigger);
        shareButton.focus();
    });

    popHead.append(popTitle, closeButton);

    const platformsGrid = document.createElement("div");
    platformsGrid.className = "game-share-platforms";

    const platforms = [
        {
            id: "whatsapp",
            label: "WhatsApp",
            href: `https://api.whatsapp.com/send?text=${encodeURIComponent(`${shareText} ${canonicalUrl}`)}`,
        },
        {
            id: "reddit",
            label: "Reddit",
            href: `https://www.reddit.com/submit?url=${encodeURIComponent(canonicalUrl)}&title=${encodeURIComponent(shareTitle)}`,
        },
        {
            id: "x",
            label: "X",
            href: `https://twitter.com/intent/tweet?text=${encodeURIComponent(shareText)}&url=${encodeURIComponent(canonicalUrl)}`,
        },
        {
            id: "facebook",
            label: "Facebook",
            href: `https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(canonicalUrl)}`,
        },
    ];

    for (const platform of platforms) {
        const anchor = document.createElement("a");
        anchor.className = `game-share-platform is-${platform.id}`;
        anchor.href = platform.href;
        anchor.target = "_blank";
        anchor.rel = "noopener noreferrer";
        anchor.setAttribute("aria-label", `Share on ${platform.label}`);

        const iconBox = document.createElement("span");
        iconBox.className = "game-share-platform-icon";
        iconBox.appendChild(createShareSvg(platform.id));

        const label = document.createElement("span");
        label.className = "game-share-platform-label";
        label.textContent = platform.label;

        anchor.append(iconBox, label);
        platformsGrid.appendChild(anchor);
    }

    const copyBox = document.createElement("div");
    copyBox.className = "game-share-copy-box";

    const urlInput = document.createElement("input");
    urlInput.type = "text";
    urlInput.readOnly = true;
    urlInput.className = "game-share-url-input";
    urlInput.value = canonicalUrl;
    urlInput.setAttribute("aria-label", "Direct game link");
    urlInput.addEventListener("click", () => {
        urlInput.select();
    });

    const copyButton = document.createElement("button");
    copyButton.type = "button";
    copyButton.className = "game-share-copy-btn";
    copyButton.textContent = "Copy Link";

    let resetTimer = null;
    copyButton.addEventListener("click", async () => {
        const copied = await copyTextToClipboard(canonicalUrl);
        if (!copied) {
            urlInput.select();
            return;
        }

        if (resetTimer) clearTimeout(resetTimer);
        copyBox.classList.add("is-copied");
        copyButton.classList.add("is-copied");
        const copiedLabel = document.createElement("span");
        copiedLabel.textContent = "Copied!";
        copyButton.replaceChildren(createShareSvg("check"), copiedLabel);
        showShareToast("Link Copied!");

        resetTimer = setTimeout(() => {
            copyBox.classList.remove("is-copied");
            copyButton.classList.remove("is-copied");
            copyButton.textContent = "Copy Link";
            resetTimer = null;
        }, 1800);
    });

    copyBox.append(urlInput, copyButton);
    popover.append(popHead, platformsGrid, copyBox);
    trigger.append(shareButton, popover);

    shareButton.addEventListener("click", (event) => {
        event.stopPropagation();

        if (!popover.hidden) {
            closePopoverGroup(trigger);
            return;
        }

        closeAllPopovers(trigger);

        popover.hidden = false;
        trigger.classList.add("is-open");
        shareButton.setAttribute("aria-expanded", "true");
    });

    popover.addEventListener("click", (event) => {
        event.stopPropagation();
    });

    return trigger;
}

function collectGamePlatforms(game) {
    const seen = new Set();
    const platforms = [];
    const candidates = [
        game?.platform,
        ...(Array.isArray(game?.platforms) ? game.platforms : []),
        ...(Array.isArray(game?.ports)
            ? game.ports.flatMap((p) => [
                  p?.platform,
                  ...(Array.isArray(p?.platforms) ? p.platforms : []),
              ])
            : []),
    ];
    for (const raw of candidates) {
        const label = normalizePlatformLabel(raw);
        if (!label) continue;
        const key = normalizeText(label);
        if (!key || seen.has(key)) continue;
        seen.add(key);
        platforms.push(label);
    }
    return platforms;
}

function displayGameSummary(game, parentElement) {
    parentElement.replaceChildren();
    parentElement.className = "game-header game-summary-card game-hero";

    const backdropLayer = document.createElement("div");
    backdropLayer.className = "game-hero-backdrop-layer";
    backdropLayer.setAttribute("aria-hidden", "true");

    const backdropImg = document.createElement("img");
    backdropImg.className = "game-hero-backdrop";
    backdropImg.alt = "";
    backdropImg.decoding = "async";
    backdropImg.referrerPolicy = "no-referrer";
    backdropLayer.appendChild(backdropImg);

    const syncBackdrop = (src) => {
        if (src) {
            backdropImg.src = src;
            backdropImg.classList.add("is-loaded");
        } else {
            backdropImg.classList.remove("is-loaded");
            backdropImg.removeAttribute("src");
        }
    };

    const heroGrid = document.createElement("div");
    heroGrid.className = "game-summary-top";

    const media = document.createElement("div");
    media.className = "game-hero-media";

    const coverUrl = String(game.coverUrl || "").trim();
    if (isRenderableCoverUrl(coverUrl)) {
        media.classList.add("is-cover-loading");
        const cover = document.createElement("img");
        cover.className = "game-summary-cover";
        cover.alt = `${game.name} cover`;
        cover.loading = "eager";
        cover.decoding = "async";
        cover.referrerPolicy = "no-referrer";
        const markLoaded = () => {
            media.classList.remove("is-cover-loading");
            media.classList.add("is-loaded");
            syncBackdrop(cover.currentSrc || cover.src);
        };
        cover.addEventListener("load", markLoaded, { once: true });
        media.appendChild(cover);
        loadOptimizedCoverImage(
            cover,
            coverUrl,
            () => {
                media.classList.remove("is-cover-loading", "is-loaded");
                syncBackdrop("");
                cover.replaceWith(createCoverFallback(game.name));
            },
            480
        );
        if (cover.complete && cover.naturalWidth > 0) {
            markLoaded();
        }
    } else {
        media.appendChild(createCoverFallback(game.name));
    }

    const headerInfo = document.createElement("div");
    headerInfo.className = "game-summary-info";

    const headerTop = document.createElement("div");
    headerTop.className = "game-summary-head";

    const title = document.createElement("h1");
    title.id = "game-title";
    title.className = "game-summary-title";
    title.textContent = game.name;

    const headActions = document.createElement("div");
    headActions.className = "game-summary-actions";
    if (game?.slug) {
        headActions.appendChild(
            createFavoriteButton(game, {
                variant: "detail",
                iconSize: 18,
            })
        );
    }
    headActions.appendChild(createGameShareControl(game));

    headerTop.append(title);
    headerInfo.appendChild(headerTop);

    const factsBar = document.createElement("div");
    factsBar.className = "game-summary-facts";

    const appendFact = (labelText, valueNode, extraClass = "") => {
        const fact = document.createElement("div");
        fact.className = extraClass
            ? `game-summary-fact ${extraClass}`
            : "game-summary-fact";

        const label = document.createElement("span");
        label.className = "game-summary-fact-label";
        label.textContent = labelText;

        const value = document.createElement("div");
        value.className = "game-summary-fact-value";
        value.appendChild(valueNode);

        fact.append(label, value);
        factsBar.appendChild(fact);
    };

    const gamePlatforms = collectGamePlatforms(game);
    if (gamePlatforms.length > 0) {
        const platformRow = document.createElement("div");
        platformRow.className = "game-summary-platforms";
        for (const platformLabel of gamePlatforms) {
            const platformLink = document.createElement("a");
            platformLink.className = "game-summary-platform-link";
            platformLink.href = `./?platform=${encodeURIComponent(
                platformLabel
            )}`;

            const emblem = document.createElement("span");
            emblem.className = "game-summary-platform-emblem";
            emblem.setAttribute("aria-hidden", "true");
            emblem.appendChild(createPlatformIcon(platformLabel));

            const platformName = document.createElement("span");
            platformName.className = "game-summary-platform-name";
            platformName.textContent = platformLabel;

            platformLink.append(emblem, platformName);
            platformLink.title = `View all ${platformLabel} games`;
            platformLink.setAttribute(
                "aria-label",
                `Filter games by platform ${platformLabel}`
            );
            platformRow.appendChild(platformLink);
        }
        appendFact(
            gamePlatforms.length > 1 ? "Platforms" : "Platform",
            platformRow,
            "is-platform"
        );
    }

    if (game.year) {
        const cleanYear = normalizeYearValue(game.year);
        if (cleanYear) {
            const yearLink = document.createElement("a");
            yearLink.className = "game-summary-year game-summary-meta-link";
            yearLink.href = `./?year=${encodeURIComponent(cleanYear)}`;
            yearLink.textContent = cleanYear;
            yearLink.title = `View all games from ${cleanYear}`;
            yearLink.setAttribute(
                "aria-label",
                `Filter games released in ${cleanYear}`
            );
            appendFact("Released", yearLink, "is-year");
        } else {
            const yearSpan = document.createElement("span");
            yearSpan.className = "game-summary-year";
            yearSpan.textContent = String(game.year);
            appendFact("Released", yearSpan, "is-year");
        }
    }

    if (game.genre) {
        const genres = extractGameGenres(game.genre);
        const genreWrap = document.createElement("span");
        genreWrap.className = "game-summary-genre";

        if (genres.length > 0) {
            genres.forEach((genreLabel, idx) => {
                if (idx > 0) {
                    const sep = document.createElement("span");
                    sep.className = "game-summary-meta-sep";
                    sep.setAttribute("aria-hidden", "true");
                    sep.textContent = " · ";
                    genreWrap.appendChild(sep);
                }
                const genreLink = document.createElement("a");
                genreLink.className = "game-summary-meta-link";
                genreLink.href = `./?genre=${encodeURIComponent(
                    genreLabel
                )}`;
                genreLink.textContent = genreLabel;
                genreLink.title = `View all ${genreLabel} games`;
                genreLink.setAttribute(
                    "aria-label",
                    `Filter games by genre ${genreLabel}`
                );
                genreWrap.appendChild(genreLink);
            });
        } else {
            genreWrap.textContent = String(game.genre);
        }

        appendFact("Genre", genreWrap, "is-genre");
    }

    const heroBody = document.createElement("div");
    heroBody.className = "game-hero-body";
    if (game.description) {
        heroBody.appendChild(createExpandableDescription(game.description));
    } else {
        const emptyDesc = document.createElement("p");
        emptyDesc.className = "game-summary-description is-muted";
        emptyDesc.textContent =
            "Compare available native Android ports, community ratings, and device compatibility reports below.";
        heroBody.appendChild(emptyDesc);
    }

    heroGrid.append(media, headerInfo);
    if (factsBar.childElementCount > 0) {
        heroGrid.appendChild(factsBar);
    }
    heroGrid.appendChild(heroBody);
    parentElement.classList.add("is-entering");
    parentElement.addEventListener(
        "animationend",
        () => parentElement.classList.remove("is-entering"),
        { once: true }
    );
    parentElement.append(backdropLayer, headActions, heroGrid);

    const syncSingleLineTitle = () => {
        if (!headerTop.isConnected || !title.firstChild) return;
        const range = document.createRange();
        range.selectNodeContents(title);
        const rects = Array.from(range.getClientRects()).filter(
            (rect) => rect.width > 0.5 && rect.height > 0.5
        );
        if (rects.length === 0) return;

        let minTop = Infinity;
        let maxBottom = -Infinity;
        for (const rect of rects) {
            if (rect.top < minTop) minTop = rect.top;
            if (rect.bottom > maxBottom) maxBottom = rect.bottom;
        }
        const computed = window.getComputedStyle(title);
        const fontSize = parseFloat(computed.fontSize) || 24;
        const parsedLineHeight = parseFloat(computed.lineHeight);
        const lineHeight = Number.isFinite(parsedLineHeight)
            ? parsedLineHeight
            : fontSize * 1.15;

        const isSingleLine = maxBottom - minTop <= lineHeight * 1.45;
        headerTop.classList.toggle("is-single-line", isSingleLine);
    };

    if (activeTitleResizeObserver) {
        activeTitleResizeObserver.disconnect();
        activeTitleResizeObserver = null;
    }

    syncSingleLineTitle();
    requestAnimationFrame(syncSingleLineTitle);
    if (document.fonts?.ready) {
        document.fonts.ready.then(syncSingleLineTitle);
    }
    if (typeof ResizeObserver === "function") {
        activeTitleResizeObserver = new ResizeObserver(() => {
            if (!headerTop.isConnected) {
                activeTitleResizeObserver?.disconnect();
                activeTitleResizeObserver = null;
                return;
            }
            syncSingleLineTitle();
        });
        activeTitleResizeObserver.observe(headerTop);
    }
}

function displayPortCard(
    port,
    index,
    allRows,
    ratings,
    ratingActions,
    compatibility,
    compatibilityActions,
    options = {}
) {
    const {
        isSpotlight = false,
        spotlightLabel = "",
        isRecentlyUpdated = false,
        recentUpdateAge = "",
        onRatingUpdated = null,
        onCompatibilityUpdated = null,
        developerCounts = null,
        currentGameName = "",
        ratingOnly = false,
        appCompatibleGamesMap = null,
        ratingPortIds = null,
        ratingTargetPortId = "",
        ratingAppMeta = null,
        matchedMultiApp = null,
    } = options;

    const card = document.createElement("article");
    card.className = "port port-card";
    if (port?.portId) {
        card.dataset.portId = String(port.portId).trim();
    }
    const isTopRated = Boolean(spotlightLabel && spotlightLabel.includes("Top Rated"));
    if (isSpotlight) {
        card.classList.add("is-spotlight");
    }
    if (isTopRated) {
        card.classList.add("is-top-rated");
    }
    if (isRecentlyUpdated) {
        card.classList.add("is-recently-updated");
    }

    const top = document.createElement("div");
    top.className = "port-top";

    const showSpotlightKicker = Boolean(
        spotlightLabel && !(isRecentlyUpdated && spotlightLabel === "Latest Port")
    );
    if (showSpotlightKicker || isRecentlyUpdated) {
        const kickers = document.createElement("div");
        kickers.className = "port-kickers";

        if (showSpotlightKicker) {
            if (isTopRated) {
                const topRatedBanner = document.createElement("span");
                topRatedBanner.className = "port-top-rated-banner";
                topRatedBanner.innerHTML =
                    '<svg class="port-banner-icon" width="12" height="12" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" aria-hidden="true"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>';
                const labelSpan = document.createElement("span");
                labelSpan.textContent = "Top Rated Port";
                topRatedBanner.appendChild(labelSpan);
                kickers.appendChild(topRatedBanner);
            } else {
                const kicker = document.createElement("span");
                kicker.className = "port-spotlight-kicker";
                kicker.textContent = spotlightLabel;
                kickers.appendChild(kicker);
            }
        }

        if (isRecentlyUpdated) {
            const recentBanner = document.createElement("span");
            recentBanner.className = "port-recent-banner";
            recentBanner.innerHTML =
                '<svg class="port-banner-icon port-recent-icon" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16"/><path d="M16 16h5v5"/></svg>';
            const textSpan = document.createElement("span");
            textSpan.textContent = recentUpdateAge
                ? `Recently Updated · ${recentUpdateAge}`
                : "Recently Updated";
            recentBanner.appendChild(textSpan);
            kickers.appendChild(recentBanner);
        }

        top.appendChild(kickers);
    }

    const topRow = document.createElement("div");
    topRow.className = "port-top-row";

    const title = document.createElement("h3");
    title.className = "port-title";
    title.textContent = port.project || `Port ${index + 1}`;
    topRow.appendChild(title);

    function setPortActionState(type, active) {
        const isRating = type === "rating";
        const button = card.querySelector(
            isRating ? ".port-rating-button" : ".port-compat-button"
        );
        if (!button) return;

        button.textContent = active
            ? (isRating ? "Rated" : "Reported")
            : (isRating ? "Rate" : "Works?");
        button.classList.toggle("is-personal-action-complete", active);
        button.classList.toggle("is-rated", isRating && active);
        button.classList.toggle("is-reported", !isRating && active);

        button.style.background = active
            ? (isRating ? "#d97706" : "#16a34a")
            : "";
        button.style.color = active ? "#ffffff" : "";
        button.style.borderColor = active
            ? (isRating ? "#f59e0b" : "#22c55e")
            : "";
        button.style.boxShadow = active
            ? (isRating
                ? "0 0 0 2px rgba(245, 158, 11, .24)"
                : "0 0 0 2px rgba(34, 197, 94, .24)")
            : "";
        button.setAttribute(
            "aria-label",
            active
                ? (isRating ? "You rated this port" : "You reported compatibility for this port")
                : (isRating ? "Rate this port" : "Report compatibility")
        );
    }

    card.addEventListener("napl:personal-activity", (event) => {
        const detail = event.detail || {};
        if (detail.type === "rating" || detail.type === "report") {
            setPortActionState(detail.type, Boolean(detail.active));
        }
    });

    const effectiveRatingPortId = String(ratingTargetPortId || port?.portId || "").trim();
    const sharedRatingIdSet = new Set(
        [
            effectiveRatingPortId,
            port?.portId,
            ...(Array.isArray(ratingPortIds) ? ratingPortIds : []),
        ]
            .map((id) => String(id || "").trim())
            .filter(Boolean)
    );

    const rating = createPortRating(
        port,
        ratings,
        ratingActions,
        onRatingUpdated,
        ratingPortIds,
        effectiveRatingPortId,
        ratingAppMeta
    );
    if (rating) {
        topRow.appendChild(rating);
    }
    top.appendChild(topRow);
    card.appendChild(top);

    const refreshPersonalActivity = async () => {
        // Let the whole card finish mounting before applying the initial state.
        await Promise.resolve();
        const accountActivity = getAccountActivity();
        const snapshotTime = getCommunitySummaryTimestamp();
        const matchedAccountRatings = accountActivity.ratings.filter(
            (item) => sharedRatingIdSet.has(String(item.port_id || "").trim()) && Number(item.stars) >= 1
        );
        const hasAccountRating = matchedAccountRatings.length > 0;
        const matchedAccountReports = accountActivity.reports.filter(
            (item) => item.port_id === port.portId
        );
        const hasAccountReport = matchedAccountReports.length > 0;
        card.dispatchEvent(new CustomEvent("napl:personal-activity", {
            detail: {
                type: "rating",
                active: hasAccountRating,
            },
        }));
        card.dispatchEvent(new CustomEvent("napl:personal-activity", {
            detail: {
                type: "report",
                active: hasAccountReport,
            },
        }));
        if (hasAccountRating) {
            const staleRatingIds = matchedAccountRatings
                .filter((item) => {
                    const id = String(item.port_id || "").trim();
                    const votes = Number(ratings?.[id]?.votes) || 0;
                    const updatedMs = Date.parse(item?.updated_at || "") || 0;
                    return votes === 0 || (snapshotTime > 0 && updatedMs > snapshotTime);
                })
                .map((item) => String(item.port_id).trim());
            if (staleRatingIds.length > 0) {
                reconcileMissingRatingsForAccount(staleRatingIds).catch(() => {});
            }
        }
        if (hasAccountReport) {
            const currentTotal = normalizeCompatSummary(compatibility?.[port.portId]).total;
            const hasNewerReport = matchedAccountReports.some((item) => {
                const updatedMs = Date.parse(item?.updated_at || "") || 0;
                return snapshotTime > 0 && updatedMs > snapshotTime;
            });
            if (currentTotal === 0 || hasNewerReport) {
                reconcileMissingCompatForAccount([port.portId]).catch(() => {});
            }
        }
        if (ratingActions?.getMyVote) {
            try {
                let hasLocalVote = false;
                for (const rid of sharedRatingIdSet) {
                    const vote = await ratingActions.getMyVote(rid);
                    if (Number(vote) >= 1 && Number(vote) <= 5) {
                        hasLocalVote = true;
                        break;
                    }
                }
                const accountVote = getAccountActivity().ratings.some(
                    (item) => sharedRatingIdSet.has(String(item.port_id || "").trim()) && Number(item.stars) >= 1
                );
                card.dispatchEvent(new CustomEvent("napl:personal-activity", {
                    detail: { type: "rating", active: hasLocalVote || accountVote },
                }));
            } catch {}
        }
        if (compatibilityActions?.getMyReport) {
            try {
                const report = await compatibilityActions.getMyReport(port.portId);
                const accountReport = getAccountActivity().reports.some((item) => item.port_id === port.portId);
                card.dispatchEvent(new CustomEvent("napl:personal-activity", {
                    detail: { type: "report", active: Boolean(report) || accountReport },
                }));
            } catch {}
        }
    };
    refreshPersonalActivity();
    subscribeAccountActivity(() => refreshPersonalActivity());
    const details = document.createElement("div");
    details.className = "port-details";

    const initialCompatSummary = normalizeCompatSummary(compatibility?.[port.portId]);
    const lastUpdateDisplay = formatShortDateDisplay(port.lastUpdate);
    const supportedInputsValue = createSupportedInputsValue(
        port.controller,
        initialCompatSummary
    );
    const devDisplay = String(port.developer || "").trim();
    const devKey = normalizeDeveloperName(devDisplay);
    const devGameCount =
        devKey && developerCounts ? developerCounts.get(devKey) || 0 : 0;
    const devUrl =
        devGameCount > 1
            ? `./?dev=${encodeURIComponent(devDisplay)}`
            : "";
    const devLinkOptions =
        devGameCount > 1
            ? {
                  internal: true,
                  className: "port-detail-dev-link",
                  title: `View all ${devGameCount} games by ${devDisplay}`,
                  ariaLabel: `View all ${devGameCount} games by ${devDisplay}`,
              }
            : null;

    const portPlatforms = (() => {
        const seen = new Set();
        const list = [];
        const raw = [
            port.platform,
            ...(Array.isArray(port.platforms) ? port.platforms : []),
        ];
        for (const item of raw) {
            const label = normalizePlatformLabel(item);
            if (!label) continue;
            const key = normalizeText(label);
            if (!key || seen.has(key)) continue;
            seen.add(key);
            list.push(label);
        }
        return list;
    })();
    if (portPlatforms.length > 1) {
        const platformsWrap = document.createElement("div");
        platformsWrap.className = "port-platforms-list";
        for (const platLabel of portPlatforms) {
            const chip = document.createElement("span");
            chip.className = "port-platform-chip";
            const icon = createPlatformIcon(platLabel, {
                className: "port-platform-chip-icon",
            });
            icon.setAttribute("aria-hidden", "true");
            const text = document.createElement("span");
            text.textContent = platLabel;
            chip.append(icon, text);
            platformsWrap.appendChild(chip);
        }
        const platformsDetail = createPortDetail("Platforms", platformsWrap);
        platformsDetail.classList.add("port-detail-platforms");
        details.appendChild(platformsDetail);
    }

    const fields = [
        ["Developer", port.developer, devUrl, devLinkOptions],
        ["Version", port.version, "", null],
        ["Last update", lastUpdateDisplay, "", null],
        ["Supported inputs", supportedInputsValue, "", null],
        ["Need game files?", port.files, port.dataUrl, null],
    ];

    let supportedInputsDetail = null;
    for (const [label, value, url, linkOptions] of fields) {
        const detail = createPortDetail(label, value, url, linkOptions);
        if (detail) {
            if (isRecentlyUpdated && label === "Last update") {
                detail.classList.add("is-recent");
            }
            if (label === "Supported inputs") {
                supportedInputsDetail = detail;
            }
            details.appendChild(detail);
        }
    }

    function updateSupportedInputsDetail(nextSummary) {
        if (!supportedInputsDetail) return;
        const nextRow = createPortDetail(
            "Supported inputs",
            createSupportedInputsValue(port.controller, nextSummary),
            "",
            null
        );
        supportedInputsDetail.replaceWith(nextRow);
        supportedInputsDetail = nextRow;
    }

    if (details.childElementCount > 0) {
        card.appendChild(details);
    }

    if (port.notes) {
        const notes = document.createElement("div");
        notes.className = "port-notes";

        const label = document.createElement("div");
        label.className = "port-notes-label";
        label.textContent = "Notes";

        const text = document.createElement("p");
        text.className = "port-notes-text is-clamped";
        text.textContent = port.notes;

        notes.append(label, text);

        requestAnimationFrame(() => {
            if (!text.isConnected) return;
            const isOverflowing = text.scrollHeight > text.clientHeight + 2;
            if (!isOverflowing) {
                text.classList.remove("is-clamped");
                return;
            }

            const toggleBtn = document.createElement("button");
            toggleBtn.type = "button";
            toggleBtn.className = "port-notes-toggle";
            toggleBtn.textContent = "Show more";
            toggleBtn.setAttribute("aria-expanded", "false");

            toggleBtn.addEventListener("click", () => {
                const expanded = toggleBtn.getAttribute("aria-expanded") === "true";
                text.classList.toggle("is-clamped", expanded);
                toggleBtn.textContent = expanded ? "Show more" : "Show less";
                toggleBtn.setAttribute("aria-expanded", String(!expanded));
            });

            notes.appendChild(toggleBtn);
        });

        card.appendChild(notes);
    }

    if (!ratingOnly) {
        const compatSection = createPortCompatibility(
            port,
            compatibility,
            compatibilityActions,
            onCompatibilityUpdated,
            updateSupportedInputsDetail
        );
        if (compatSection) {
            card.appendChild(compatSection);
        }
    }

    const rawPortUrl = String(port.url || "").trim();
    const validPortUrl = /^https?:\/\/\S+$/i.test(rawPortUrl) ? rawPortUrl : "";
    const rawMirrorUrl = String(port.mirrorUrl || "").trim();
    const validMirrorUrl = /^https?:\/\/\S+$/i.test(rawMirrorUrl) ? rawMirrorUrl : "";
    const isPortDown = Boolean(port.down);
    const activeButtonUrl =
        isPortDown && validMirrorUrl ? validMirrorUrl : validPortUrl;

    if (isPortDown || activeButtonUrl) {
        const linkSection = document.createElement("div");
        linkSection.className = "port-link-section";

        if (isPortDown) {
            const downNotice = document.createElement("p");
            downNotice.className = "port-down-notice";
            downNotice.append("This ");
            if (validPortUrl) {
                const origLink = document.createElement("a");
                origLink.className = "port-down-original-link";
                origLink.href = validPortUrl;
                origLink.target = "_blank";
                origLink.rel = "noopener noreferrer";
                origLink.textContent = "project";
                downNotice.append(origLink);
            } else {
                downNotice.append("project");
            }
            downNotice.append(" is down.");
            linkSection.appendChild(downNotice);
        }

        if (activeButtonUrl) {
            const linkRow = document.createElement("div");
            linkRow.className = "port-link-row";

            const linkLabel = String(port.link || "").trim();
            const isRepoDownLabel = /\b(?:repo|app)\s*down\b/i.test(linkLabel);
            const useRedButton =
                isRepoDownLabel || (isPortDown && !validMirrorUrl);

            const link = document.createElement("a");
            link.className = useRedButton
                ? "port-link is-repo-down"
                : "port-link";
            link.href = activeButtonUrl;
            link.target = "_blank";
            link.rel = "noopener noreferrer";

            const activeSource = resolvePortSource(port, {
                url: activeButtonUrl,
                ignoreLabelWhenMirror: isPortDown && Boolean(validMirrorUrl),
            });
            if (activeSource) {
                const sourceIcon = createSourceIcon(activeSource.key, 16);
                sourceIcon.classList.add("port-link-source-icon");
                link.appendChild(sourceIcon);
            }

            const linkText = document.createElement("span");
            linkText.className = "port-link-label";
            linkText.textContent =
                isPortDown && validMirrorUrl
                    ? (linkLabel && !isRepoDownLabel ? linkLabel : "Download Mirror")
                    : (linkLabel || "Download / View Port");
            link.appendChild(linkText);

            const arrow = document.createElement("span");
            arrow.className = "port-link-arrow";
            arrow.setAttribute("aria-hidden", "true");
            arrow.textContent = "↗";
            link.appendChild(arrow);

            linkRow.appendChild(link);

            const obtainiumUrl = !useRedButton
                ? buildObtainiumUrl(activeButtonUrl)
                : "";
            if (obtainiumUrl) {
                linkRow.classList.add("has-obtainium");

                const obtainiumLink = document.createElement("a");
                obtainiumLink.className = "port-obtainium-link";
                obtainiumLink.href = obtainiumUrl;
                obtainiumLink.rel = "noopener noreferrer";
                obtainiumLink.title = "Open in Obtainium (GitHub auto-updates)";
                obtainiumLink.setAttribute(
                    "aria-label",
                    "Add this GitHub repository to Obtainium"
                );
                obtainiumLink.appendChild(createObtainiumIcon(16));

                const obtainiumLabel = document.createElement("span");
                obtainiumLabel.className = "port-obtainium-label";
                obtainiumLabel.textContent = "Add to Obtainium";
                obtainiumLink.appendChild(obtainiumLabel);

                const obtainiumArrow = document.createElement("span");
                obtainiumArrow.className = "port-link-arrow port-obtainium-arrow";
                obtainiumArrow.setAttribute("aria-hidden", "true");
                obtainiumArrow.textContent = "↗";
                obtainiumLink.appendChild(obtainiumArrow);

                linkRow.appendChild(obtainiumLink);
            }

        const reportTrigger = document.createElement("div");
        reportTrigger.className = "port-report-link-trigger";

        const reportBtn = document.createElement("button");
        reportBtn.type = "button";
        reportBtn.className = "port-report-link-button";
        reportBtn.title = "Report broken link";
        reportBtn.setAttribute("aria-label", "Report broken link");
        reportBtn.setAttribute("aria-expanded", "false");
        reportBtn.innerHTML =
            '<svg class="port-report-link-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"/><line x1="4" y1="22" x2="4" y2="15"/></svg>';
        const reportBtnLabel = document.createElement("span");
        reportBtnLabel.className = "port-report-link-label";
        reportBtnLabel.textContent = "Report";
        reportBtn.appendChild(reportBtnLabel);

        const reportPopover = document.createElement("div");
        reportPopover.className = "port-report-link-popover";
        reportPopover.hidden = true;

        const rTitle = document.createElement("h4");
        rTitle.className = "port-rating-popover-title";
        rTitle.textContent = "Report broken link";

        const rDesc = document.createElement("p");
        rDesc.className = "port-rating-popover-description";
        rDesc.textContent = "Select the issue with this link";

        const reasons = [
            "Dead/404 Link",
            "Wrong Game",
            "New Version Available",
            "Other",
        ];

        const MAX_REPORT_NOTE_LENGTH = 80;
        let selectedReason = "";
        let sendingReport = false;
        const reasonButtons = [];

        const noteField = document.createElement("div");
        noteField.className = "port-report-note-field";

        const noteHeader = document.createElement("div");
        noteHeader.className = "port-report-note-header";

        const noteLabel = document.createElement("label");
        noteLabel.className = "port-report-note-label";
        const noteId = `port-report-note-${createSlug(
            port.portId || port.project || port.game || "link"
        )}-${Math.random().toString(36).slice(2, 7)}`;
        noteLabel.htmlFor = noteId;
        noteLabel.textContent = "Short note (optional)";

        const noteCounter = document.createElement("span");
        noteCounter.className = "port-report-note-count";
        noteCounter.textContent = `0/${MAX_REPORT_NOTE_LENGTH}`;

        noteHeader.append(noteLabel, noteCounter);

        const noteInput = document.createElement("textarea");
        noteInput.id = noteId;
        noteInput.className = "port-report-note-input";
        noteInput.rows = 2;
        noteInput.maxLength = MAX_REPORT_NOTE_LENGTH;
        noteInput.placeholder = "Brief detail, e.g. leads to v1.0 APK";
        noteInput.setAttribute(
            "aria-label",
            `Short note (optional, max ${MAX_REPORT_NOTE_LENGTH} characters)`
        );

        noteField.append(noteHeader, noteInput);

        const submitReportBtn = document.createElement("button");
        submitReportBtn.type = "button";
        submitReportBtn.className = "port-rating-submit";
        submitReportBtn.textContent = "Submit report";
        submitReportBtn.disabled = true;

        const reportFeedback = document.createElement("p");
        reportFeedback.className = "port-rating-feedback";
        reportFeedback.textContent = "Choose a reason or add a short note.";

        const updateReportFormState = (preserveFeedback = false) => {
            const rawLen = noteInput.value.length;
            const trimmedNote = noteInput.value
                .replace(/\s+/g, " ")
                .trim();

            noteCounter.textContent = `${rawLen}/${MAX_REPORT_NOTE_LENGTH}`;
            noteCounter.classList.toggle(
                "is-near-limit",
                rawLen >= 65 && rawLen < MAX_REPORT_NOTE_LENGTH
            );
            noteCounter.classList.toggle(
                "is-at-limit",
                rawLen >= MAX_REPORT_NOTE_LENGTH
            );

            const canSubmit =
                !sendingReport &&
                (Boolean(selectedReason) || trimmedNote.length >= 3);
            submitReportBtn.disabled = !canSubmit;

            if (!preserveFeedback) {
                reportFeedback.className = "port-rating-feedback";
                if (selectedReason && trimmedNote) {
                    reportFeedback.textContent = `Selected: ${selectedReason} + note`;
                } else if (selectedReason) {
                    reportFeedback.textContent = `Selected: ${selectedReason}`;
                } else if (trimmedNote.length >= 3) {
                    reportFeedback.textContent = "Ready to send your note.";
                } else if (trimmedNote.length > 0) {
                    reportFeedback.textContent =
                        "Select a reason or write at least 3 chars.";
                } else {
                    reportFeedback.textContent =
                        "Choose a reason or add a short note.";
                }
            }
        };

        reportPopover.append(rTitle, rDesc);

        reasons.forEach((reason) => {
            const opt = document.createElement("button");
            opt.type = "button";
            opt.className = "port-rating-option";
            opt.textContent = reason;
            opt.addEventListener("click", () => {
                if (sendingReport) return;
                selectedReason = selectedReason === reason ? "" : reason;
                reasonButtons.forEach((b) =>
                    b.classList.toggle(
                        "selected",
                        Boolean(selectedReason) && b.textContent === selectedReason
                    )
                );
                noteInput.placeholder =
                    selectedReason === "Other"
                        ? "Describe the issue briefly"
                        : "Brief detail, e.g. leads to v1.0 APK";
                updateReportFormState();
                if (selectedReason === "Other" && !noteInput.value.trim()) {
                    noteInput.focus();
                }
            });
            reasonButtons.push(opt);
            reportPopover.appendChild(opt);
        });

        noteInput.addEventListener("input", () => {
            if (/[\r\n]/.test(noteInput.value)) {
                const start = noteInput.selectionStart;
                noteInput.value = noteInput.value.replace(/[\r\n]+/g, " ");
                if (typeof start === "number") {
                    noteInput.setSelectionRange(start, start);
                }
            }
            if (noteInput.value.length > MAX_REPORT_NOTE_LENGTH) {
                noteInput.value = noteInput.value.slice(0, MAX_REPORT_NOTE_LENGTH);
            }
            updateReportFormState();
        });

        noteInput.addEventListener("keydown", (event) => {
            if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                if (!submitReportBtn.disabled) {
                    submitReportBtn.click();
                }
            }
        });

        submitReportBtn.addEventListener("click", async () => {
            const noteText = noteInput.value
                .replace(/\s+/g, " ")
                .trim()
                .slice(0, MAX_REPORT_NOTE_LENGTH);
            if (sendingReport || (!selectedReason && noteText.length < 3)) return;
            sendingReport = true;
            submitReportBtn.disabled = true;
            noteInput.disabled = true;
            reportFeedback.className = "port-rating-feedback";
            reportFeedback.textContent = "Sending report...";

            try {
                if (!compatibilityActions?.reportBrokenLink) {
                    throw new Error("Report service is unavailable.");
                }
                await compatibilityActions.reportBrokenLink({
                    portId: port.portId || port.project || port.game,
                    reason: selectedReason,
                    note: noteText,
                    url: activeButtonUrl,
                });
                reportFeedback.className = "port-rating-feedback success";
                reportFeedback.textContent = "Link reported, thanks!";
                reportBtnLabel.textContent = "Reported";
                reportBtn.classList.add("is-reported");
                setTimeout(() => {
                    closePopoverGroup(reportTrigger);
                }, 900);
            } catch (err) {
                reportFeedback.className = "port-rating-feedback error";
                reportFeedback.textContent =
                    err.message || "Could not send report.";
                noteInput.disabled = false;
                sendingReport = false;
                updateReportFormState(true);
                return;
            }
            noteInput.disabled = false;
            sendingReport = false;
        });

        reportPopover.append(noteField, submitReportBtn, reportFeedback);

        reportBtn.addEventListener("click", (event) => {
            event.stopPropagation();
            const willOpen = reportPopover.hidden;
            closeAllPopovers(reportTrigger);

            reportPopover.hidden = !willOpen;
            reportTrigger.classList.toggle("is-open", willOpen);
            reportBtn.setAttribute("aria-expanded", String(willOpen));
        });

        reportTrigger.append(reportBtn, reportPopover);
        linkRow.appendChild(reportTrigger);
        linkSection.appendChild(linkRow);
        }

        card.appendChild(linkSection);
    }

    const targetApp =
        !ratingOnly &&
        matchedMultiApp &&
        matchedMultiApp.slug &&
        !isNonUniqueProjectName(port.project)
            ? matchedMultiApp
            : null;
    if (targetApp) {
        const extraCompat =
            appCompatibleGamesMap && port.project
                ? appCompatibleGamesMap.get(normalizeText(port.project)) || []
                : [];
        const compatRows = findGamesUsingApp(port.project, allRows, extraCompat).filter(
            (item) => normalizeText(item.name) !== normalizeText(currentGameName)
        );
        const otherCount = Math.max(
            compatRows.length,
            Math.max(0, (Number(targetApp.gameCount) || 0) - 1),
            Math.max(0, (Array.isArray(targetApp.games) ? targetApp.games.length : 0) - 1)
        );

        const wrap = document.createElement("div");
        wrap.className = "port-multi-app-wrap";

        const appLink = document.createElement("a");
        appLink.className = "port-multi-app-link";
        appLink.href = `./?game=${encodeURIComponent(targetApp.slug)}`;

        const iconSpan = document.createElement("span");
        iconSpan.className = "port-multi-app-icon";
        iconSpan.setAttribute("aria-hidden", "true");
        iconSpan.innerHTML =
            '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="6" y1="11" x2="10" y2="11"/><line x1="8" y1="9" x2="8" y2="13"/><line x1="15" y1="12" x2="15.01" y2="12"/><line x1="18" y1="10" x2="18.01" y2="10"/><path d="M17.32 5H6.68a4 4 0 0 0-3.978 3.59c-.006.052-.01.101-.017.152C2.604 9.416 2 14.456 2 16a3 3 0 0 0 3 3c1 0 1.5-.5 2-1l1.414-1.414A2 2 0 0 1 9.828 16h4.344a2 2 0 0 1 1.414.586L17 18c.5.5 1 1 2 1a3 3 0 0 0 3-3c0-1.545-.604-6.584-.685-7.258-.007-.05-.011-.1-.017-.151A4 4 0 0 0 17.32 5z"/></svg>';

        const copy = document.createElement("span");
        copy.className = "port-multi-app-copy";

        const titleEl = document.createElement("span");
        titleEl.className = "port-multi-app-title";
        titleEl.textContent =
            otherCount > 0
                ? `This port can play ${otherCount} other ${otherCount === 1 ? "game" : "games"}`
                : "This port can play other games";

        const subEl = document.createElement("span");
        subEl.className = "port-multi-app-sub";
        subEl.textContent = `Open ${targetApp.name}`;

        copy.append(titleEl, subEl);

        const arrow = document.createElement("span");
        arrow.className = "port-multi-app-arrow";
        arrow.setAttribute("aria-hidden", "true");
        arrow.textContent = "→";

        appLink.append(iconSpan, copy, arrow);
        wrap.appendChild(appLink);
        card.appendChild(wrap);
    }

    return card;
}

export function displayGame(
    game,
    allRows,
    ratings = {},
    ratingActions = null,
    compatibility = {},
    compatibilityActions = null,
    options = {}
) {
    const gameHeader = document.getElementById("game-header");
    const portsHeader = document.getElementById("ports-header");
    const portList = document.getElementById("port-list");
    const statusElement = document.getElementById("game-status");

    if (!gameHeader || !portList || !statusElement) {
        console.error("Game page is missing a required element.");
        return;
    }

    initializeRatingPopoverEvents();

    const ratingsState = { ...(ratings || {}) };
    const compatibilityState = { ...(compatibility || {}) };

    displayGameSummary(game, gameHeader);

    const isAppEntry = isMultiGameApp(game);
    const appCompatibleGamesMap = new Map();
    if (Array.isArray(options?.games)) {
        for (const item of options.games) {
            if (!item || !isMultiGameApp(item) || !Array.isArray(item.compatibleGames) || item.compatibleGames.length === 0) {
                continue;
            }
            const nameKey = normalizeText(item.name);
            if (nameKey && !appCompatibleGamesMap.has(nameKey)) {
                appCompatibleGamesMap.set(nameKey, item.compatibleGames);
            }
            for (const p of item.ports || []) {
                const pKey = normalizeText(p?.project);
                if (pKey && !appCompatibleGamesMap.has(pKey)) {
                    appCompatibleGamesMap.set(pKey, item.compatibleGames);
                }
            }
        }
    }

    const multiApps = Array.isArray(options?.games)
        ? getMultiGameApps(options.games)
        : [];
    const originalGamePorts = Array.isArray(game.ports) ? game.ports : [];
    const appListPorts = !isAppEntry
        ? multiApps.flatMap((app) => {
              if (!app?.explicitApp || !Array.isArray(app.games)) return [];
              const listedGame = app.games.find((entry) =>
                  entry?.slug && game.slug
                      ? String(entry.slug) === String(game.slug)
                      : normalizeText(entry?.name) === normalizeText(game.name)
              );
              if (!listedGame) return [];

              const appProjectKeys = new Set(
                  [app.name, ...(Array.isArray(app.projectAliases) ? app.projectAliases : [])]
                      .map((value) => normalizeText(value))
                      .filter(Boolean)
              );
              const existingAppPort = originalGamePorts.find((port) =>
                  appProjectKeys.has(normalizeText(port?.project))
              );
              const virtualPortId = buildCompatGamePortId(app.slug, game.name);

              // Reuse an existing app port card when present, using the same
              // per-game ID as the app list so compatibility reports stay in sync.
              return [{
                  ...(existingAppPort || {}),
                  portId: virtualPortId,
                  project: app.name,
                  developer: existingAppPort?.developer ||
                      (Array.isArray(app.developers) ? app.developers.join(", ") : ""),
                  version: String(existingAppPort?.version || listedGame.version || "").trim(),
                  lastUpdate: String(existingAppPort?.lastUpdate ||
                      (app.latestUpdate instanceof Date ? app.latestUpdate.toISOString().slice(0, 10) : "")),
                  url: String(existingAppPort?.url || app.url || "").trim(),
                  platform: String(existingAppPort?.platform || listedGame.platform || ""),
                  controller: existingAppPort?.controller || "",
                  down: Boolean(existingAppPort?.down),
                  dualScreen: Boolean(existingAppPort?.dualScreen),
                  isAppListPort: true,
                  _replacedPortId: String(existingAppPort?.portId || "").trim(),
              }];
          })
        : [];
    const replacedOriginalPortIds = new Set(
        appListPorts.map((port) => port._replacedPortId).filter(Boolean)
    );
    const displayPorts = [
        ...originalGamePorts.filter((port) =>
            !replacedOriginalPortIds.has(String(port?.portId || "").trim())
        ),
        ...appListPorts,
    ];
    const portCount = displayPorts.length;
    statusElement.textContent = `${portCount} ${portCount === 1 ? "port" : "ports"}`;
    statusElement.classList.add("sr-only");

    if (portsHeader) {
        portsHeader.replaceChildren();
        portsHeader.hidden = false;

        const headingGroup = document.createElement("div");
        headingGroup.className = "ports-section-heading";

        const heading = document.createElement("h2");
        heading.className = "ports-section-title";
        heading.textContent = isAppEntry
            ? portCount === 1
                ? "App Release"
                : "App Releases"
            : portCount === 1
              ? "Available Port"
              : "Available Ports";

        const subtitle = document.createElement("p");
        subtitle.className = "ports-section-description";
        subtitle.textContent = isAppEntry
            ? "Multi-game native app · Rate the app and check or report each game below"
            : portCount > 1
              ? `${portCount} native builds sorted by community score & recency`
              : portCount === 1
                ? "1 native Android build listed"
                : "No native Android ports listed yet";

        headingGroup.append(heading, subtitle);
        portsHeader.appendChild(headingGroup);
    }

    portList.replaceChildren();
    portList.classList.remove("has-spotlight-full");

    const projectToAppMap =
        !isAppEntry && multiApps.length > 0
            ? buildProjectToMultiAppMap(multiApps)
            : null;
    const resolvePortRatingContext = (port) => {
        const portId = String(port?.portId || "").trim();
        if (isAppEntry) {
            const appIds =
                Array.isArray(options?.appRatingPortIds) && options.appRatingPortIds.length > 0
                    ? options.appRatingPortIds
                    : null;
            return {
                targetPortId: portId,
                ratingPortIds: appIds,
                ratingAppMeta: null,
                matchedMultiApp: null,
                rating: appIds
                    ? aggregateRatingsForPortIds(ratingsState, appIds)
                    : ratingsState?.[portId] || {},
            };
        }

        const matchedApp = projectToAppMap
            ? resolveMultiGameAppForPort(port, projectToAppMap)
            : null;
        if (matchedApp?.portId) {
            const ids = Array.isArray(matchedApp.ratingPortIds) && matchedApp.ratingPortIds.length
                ? matchedApp.ratingPortIds
                : [matchedApp.portId, portId].filter(Boolean);
            return {
                targetPortId: String(matchedApp.portId).trim(),
                ratingPortIds: ids,
                ratingAppMeta: { name: matchedApp.name, slug: matchedApp.slug },
                matchedMultiApp: matchedApp,
                rating: aggregateRatingsForPortIds(ratingsState, ids),
            };
        }
        return {
            targetPortId: portId,
            ratingPortIds: null,
            ratingAppMeta: null,
            matchedMultiApp: null,
            rating: ratingsState?.[portId] || {},
        };
    };

    if (portCount === 0) {
        const emptyMessage = document.createElement("p");
        emptyMessage.className = "port-empty";
        emptyMessage.textContent =
            "No ports are currently listed for this game.";
        portList.appendChild(emptyMessage);
    } else {
        const sortedPorts = displayPorts
            .map((port, originalIndex) => {
                const ratingCtx = resolvePortRatingContext(port);
                return {
                    port,
                    originalIndex,
                    ratingCtx,
                    rating: ratingCtx.rating || {},
                };
            })
            .sort((a, b) => {
                const aVotes = Number(a.rating.votes) || 0;
                const bVotes = Number(b.rating.votes) || 0;
                const aHasVotes = aVotes > 0;
                const bHasVotes = bVotes > 0;

                if (aHasVotes !== bHasVotes) {
                    return aHasVotes ? -1 : 1;
                }

                if (aHasVotes && bHasVotes) {
                    const avgDiff =
                        (Number(b.rating.avg) || 0) -
                        (Number(a.rating.avg) || 0);
                    if (avgDiff !== 0) return avgDiff;
                }

                const aUpdated = parseLastUpdate(a.port.lastUpdate);
                const bUpdated = parseLastUpdate(b.port.lastUpdate);
                if (aUpdated !== bUpdated) return bUpdated - aUpdated;

                return a.originalIndex - b.originalIndex;
            });

        portList.classList.toggle(
            "has-spotlight-full",
            sortedPorts.length === 1 || sortedPorts.length >= 3
        );

        const developerCounts = getDeveloperGameCounts(allRows);

        const nowMs = Date.now();

        const rawFocusId = String(options?.focusPortId || "").trim();
        const normalizedFocusId = rawFocusId.startsWith("id:")
            ? rawFocusId.slice(3).trim()
            : rawFocusId;
        let focusedCardEl = null;

        sortedPorts.forEach(({ port, rating, ratingCtx }, index) => {
            const isTopPort = index === 0 && sortedPorts.length > 1;
            const hasRating = (Number(rating?.votes) || 0) > 0;
            const isRecentlyUpdated = isPortRecentlyUpdated(port, nowMs);
            const recentUpdateAge = isRecentlyUpdated
                ? formatRecentUpdateAge(port, nowMs)
                : "";
            const spotlightLabel = isTopPort
                ? hasRating
                    ? "★ Top Rated Port"
                    : "Latest Port"
                : "";

            const portCard = displayPortCard(
                port,
                index,
                allRows,
                ratingsState,
                ratingActions,
                compatibilityState,
                compatibilityActions,
                {
                    isSpotlight: isTopPort,
                    spotlightLabel,
                    isRecentlyUpdated,
                    recentUpdateAge,
                    onRatingUpdated: (updatedPortId, updatedRating) => {
                        if (updatedPortId && updatedRating) {
                            ratingsState[updatedPortId] = updatedRating;
                        }
                    },
                    onCompatibilityUpdated: (updatedPortId, updatedSummary) => {
                        if (updatedPortId && updatedSummary) {
                            compatibilityState[updatedPortId] = updatedSummary;
                        }
                    },
                    developerCounts,
                    currentGameName: game.name,
                    ratingOnly: isAppEntry,
                    appCompatibleGamesMap,
                    ratingPortIds: ratingCtx.ratingPortIds,
                    ratingTargetPortId: ratingCtx.targetPortId,
                    ratingAppMeta: ratingCtx.ratingAppMeta,
                    matchedMultiApp: ratingCtx.matchedMultiApp,
                }
            );

            const cardPortId = String(port?.portId || "").trim();
            if (
                sortedPorts.length > 1 &&
                normalizedFocusId &&
                cardPortId &&
                cardPortId === normalizedFocusId
            ) {
                portCard.classList.add("is-focused");
                portCard.setAttribute("tabindex", "-1");
                focusedCardEl = portCard;
            }

            portCard.style.setProperty(
                "--enter-index",
                String(Math.min(index, 8))
            );
            portCard.classList.add("is-entering");
            portCard.addEventListener(
                "animationend",
                () => portCard.classList.remove("is-entering"),
                { once: true }
            );
            portList.appendChild(portCard);
        });

        if (focusedCardEl) {
            const reducedMotion =
                typeof window !== "undefined" &&
                window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
            requestAnimationFrame(() => {
                requestAnimationFrame(() => {
                    focusedCardEl.scrollIntoView({
                        behavior: reducedMotion ? "auto" : "smooth",
                        block: "center",
                    });
                    focusedCardEl.focus({ preventScroll: true });
                });
            });
        }
    }

    if (isAppEntry) {
        const appProjectAliases = (game.ports || [])
            .map((port) => String(port?.project || "").trim())
            .filter(Boolean);
        const gamesList = findGamesUsingApp(
            game.name,
            allRows,
            game.compatibleGames,
            game.slug,
            appProjectAliases
        );
        if (gamesList.length > 0) {
            const primaryVersion = String(game.ports?.[0]?.version || "").trim();
            const appCompatSection = createAppGamesCompatSection(
                game,
                gamesList,
                compatibilityState,
                compatibilityActions,
                primaryVersion
            );
            portList.appendChild(appCompatSection);
        }
    }
}

function createAppGamesCompatSection(
    appGame,
    gamesList,
    compatibilityState,
    compatibilityActions,
    defaultVersion = ""
) {
    const section = document.createElement("section");
    section.className = "app-compat-section";
    section.setAttribute("aria-label", "Compatible games and reports");

    const header = document.createElement("div");
    header.className = "app-compat-header";

    const headingWrap = document.createElement("div");
    headingWrap.className = "app-compat-heading-wrap";

    const title = document.createElement("h2");
    title.className = "app-compat-title";
    title.textContent = "With this app you can play";

    const subtitle = document.createElement("p");
    subtitle.className = "app-compat-subtitle";

    headingWrap.append(title, subtitle);

    const controls = document.createElement("div");
    controls.className = "app-compat-controls";

    let filterQuery = "";
    let filterMode = "all"; // "all" | "reported"

    const filterTabs = document.createElement("div");
    filterTabs.className = "app-compat-filter-tabs";
    filterTabs.setAttribute("role", "tablist");
    filterTabs.setAttribute("aria-label", "Filter games by reports");

    const allTab = document.createElement("button");
    allTab.type = "button";
    allTab.className = "app-compat-filter-tab is-active";
    allTab.textContent = `All (${gamesList.length})`;
    allTab.setAttribute("role", "tab");
    allTab.setAttribute("aria-selected", "true");

    const reportedTab = document.createElement("button");
    reportedTab.type = "button";
    reportedTab.className = "app-compat-filter-tab";
    reportedTab.setAttribute("role", "tab");
    reportedTab.setAttribute("aria-selected", "false");

    filterTabs.append(allTab, reportedTab);

    let searchInput = null;
    if (gamesList.length >= 6) {
        searchInput = document.createElement("input");
        searchInput.type = "search";
        searchInput.className = "app-compat-search";
        searchInput.placeholder = `Filter ${gamesList.length} games...`;
        searchInput.setAttribute("aria-label", "Filter compatible games");
        searchInput.autocomplete = "off";
        controls.appendChild(searchInput);
    }
    controls.appendChild(filterTabs);
    header.append(headingWrap, controls);

    const grid = document.createElement("div");
    grid.className = "app-compat-grid";
    const platformGroups = new Map();
    const getPlatformGroup = (platform) => {
        const label = String(platform || "").trim() || "Other";
        if (!platformGroups.has(label)) {
            const group = document.createElement("section");
            group.className = "app-compat-platform-group";
            const groupTitle = document.createElement("h3");
            groupTitle.className = "app-compat-platform-title";
            groupTitle.textContent = label;
            const groupGrid = document.createElement("div");
            groupGrid.className = "app-compat-platform-grid";
            group.append(groupTitle, groupGrid);
            platformGroups.set(label, { element: group, grid: groupGrid });
            grid.appendChild(group);
        }
        return platformGroups.get(label);
    };

    const emptyMsg = document.createElement("p");
    emptyMsg.className = "app-compat-empty";
    emptyMsg.hidden = true;

    const records = [];

    function countReportedGames() {
        let count = 0;
        for (const rec of records) {
            if (rec.totalReports > 0) count++;
        }
        return count;
    }

    function updateMetaAndVisibility() {
        const reportedGames = countReportedGames();
        subtitle.textContent =
            reportedGames > 0
                ? `${gamesList.length} ${gamesList.length === 1 ? "game" : "games"} · ${reportedGames} with community reports`
                : `${gamesList.length} ${gamesList.length === 1 ? "game" : "games"} · Select a game's Works? button to report how it runs`;
        reportedTab.textContent = `Reported (${reportedGames})`;

        const query = normalizeText(filterQuery);
        let visibleCount = 0;
        for (const rec of records) {
            const matchesQuery = !query || rec.searchText.includes(query);
            const matchesMode =
                filterMode === "all" || rec.totalReports > 0;
            const show = matchesQuery && matchesMode;
            rec.card.hidden = !show;
            if (rec.group) {
                rec.group.hidden = !Array.from(rec.group.querySelectorAll(".app-compat-game-card"))
                    .some((card) => !card.hidden);
            }
            if (show) visibleCount++;
        }

        if (visibleCount === 0) {
            emptyMsg.hidden = false;
            emptyMsg.textContent =
                filterMode === "reported" && !query
                    ? "No games have compatibility reports yet. Click Works? on any game to add the first one."
                    : "No matching games found in this app.";
        } else {
            emptyMsg.hidden = true;
        }
    }

    function setPersonalReportButtonState(card, active) {
        const btn = card.querySelector(".port-compat-button");
        if (!btn) return;
        btn.textContent = active ? "Reported" : "Works?";
        btn.classList.toggle("is-personal-action-complete", active);
        btn.classList.toggle("is-reported", active);
        btn.style.background = active ? "#16a34a" : "";
        btn.style.color = active ? "#ffffff" : "";
        btn.style.borderColor = active ? "#22c55e" : "";
        btn.style.boxShadow = active
            ? "0 0 0 2px rgba(34, 197, 94, .24)"
            : "";
        btn.setAttribute(
            "aria-label",
            active
                ? "You reported compatibility for this game"
                : "Report compatibility"
        );
    }

    const reportedIdSet = new Set();
    const localReportedIdSet = new Set();
    const applyReportedStates = () => {
        for (const rec of records) {
            if (rec.portId) {
                setPersonalReportButtonState(
                    rec.card,
                    reportedIdSet.has(rec.portId) || localReportedIdSet.has(rec.portId)
                );
            }
        }
    };
    const syncReportedFromActivity = (activity) => {
        reportedIdSet.clear();
        for (const rep of activity?.reports || []) {
            const pid = String(rep?.port_id || "").trim();
            if (pid) reportedIdSet.add(pid);
        }
        applyReportedStates();
    };
    const syncReportedFromSession = async () => {
        if (!compatibilityActions?.getMyReport) return;
        await Promise.resolve();
        let changed = false;
        for (const rec of records) {
            if (!rec.portId) continue;
            try {
                const rep = await compatibilityActions.getMyReport(rec.portId);
                if (rep && !localReportedIdSet.has(rec.portId)) {
                    localReportedIdSet.add(rec.portId);
                    changed = true;
                } else if (!rep && localReportedIdSet.has(rec.portId)) {
                    localReportedIdSet.delete(rec.portId);
                    changed = true;
                }
            } catch {}
        }
        if (changed) {
            applyReportedStates();
        }
    };

    for (const item of gamesList) {
        const card = document.createElement("article");
        card.className = "app-compat-game-card";

        const head = document.createElement("div");
        head.className = "app-compat-game-head";

        const isLinked = item.linked !== false;
        let linkedHref = "";
        if (isLinked) {
            const linkedSlug = item.slug || createSlug(item.name);
            const linkedPortId = String(item.portId || "").trim();
            const linkParams = new URLSearchParams({ game: linkedSlug });
            if (linkedPortId && !linkedPortId.startsWith("app:")) {
                linkParams.set("port", linkedPortId);
            }
            linkedHref = `./?${linkParams.toString()}`;
        }

        const coverUrl =
            isLinked && isRenderableCoverUrl(item.coverUrl)
                ? String(item.coverUrl).trim()
                : "";

        const nameEl = document.createElement(isLinked ? "a" : "span");
        nameEl.className = isLinked
            ? "app-compat-game-name is-linked"
            : "app-compat-game-name";
        nameEl.textContent = item.name;
        if (isLinked) {
            nameEl.href = linkedHref;
            const arrow = document.createElement("span");
            arrow.className = "app-compat-game-arrow";
            arrow.setAttribute("aria-hidden", "true");
            arrow.textContent = "→";
            nameEl.appendChild(arrow);
        }
        head.appendChild(nameEl);

        const metaParts = isLinked
            ? [item.year, item.platform].filter(Boolean)
            : [item.version, item.subtitle, item.platform].filter(Boolean);
        if (metaParts.length > 0) {
            const metaEl = document.createElement("span");
            metaEl.className = "app-compat-game-meta";
            metaEl.textContent = metaParts.join(" · ");
            head.appendChild(metaEl);
        }

        if (coverUrl) {
            card.classList.add("has-cover");
            const topRow = document.createElement("div");
            topRow.className = "app-compat-game-top";

            const coverLink = document.createElement("a");
            coverLink.className = "app-compat-game-cover-link";
            coverLink.href = linkedHref;
            coverLink.setAttribute("aria-label", item.name);

            const coverImg = document.createElement("img");
            coverImg.className = "app-compat-game-cover";
            coverImg.alt = "";
            coverImg.loading = "lazy";
            coverImg.decoding = "async";
            coverLink.appendChild(coverImg);

            topRow.append(coverLink, head);
            card.appendChild(topRow);

            loadOptimizedCoverImage(
                coverImg,
                coverUrl,
                () => {
                    coverLink.remove();
                    card.classList.remove("has-cover");
                },
                160
            );
        } else {
            card.appendChild(head);
        }

        const rec = {
            card,
            portId: String(item.portId || "").trim(),
            totalReports: Number(
                normalizeCompatSummary(compatibilityState?.[item.portId])?.total || 0
            ),
            searchText: normalizeText(
                [item.name, item.year, item.version, item.subtitle, item.platform]
                    .filter(Boolean)
                    .join(" ")
            ),
        };

        if (rec.portId) {
            const pseudoPort = {
                portId: rec.portId,
                project: appGame.name,
                game: item.name,
                version: item.version || defaultVersion || "",
            };
            const compatWidget = createPortCompatibility(
                pseudoPort,
                compatibilityState,
                compatibilityActions,
                (updatedPortId, updatedSummary) => {
                    compatibilityState[updatedPortId] = updatedSummary;
                },
                (renderedSummary) => {
                    rec.totalReports = Number(renderedSummary?.total) || 0;
                    updateMetaAndVisibility();
                }
            );
            if (compatWidget) {
                card.appendChild(compatWidget);
            }
            card.addEventListener("napl:personal-activity", (event) => {
                const detail = event.detail || {};
                if (detail.type === "report") {
                    setPersonalReportButtonState(card, Boolean(detail.active));
                }
            });
        }

        const platformGroup = getPlatformGroup(item.platform);
        platformGroup.grid.appendChild(card);
        rec.group = platformGroup.element;
        records.push(rec);
    }

    allTab.addEventListener("click", () => {
        filterMode = "all";
        allTab.classList.add("is-active");
        allTab.setAttribute("aria-selected", "true");
        reportedTab.classList.remove("is-active");
        reportedTab.setAttribute("aria-selected", "false");
        updateMetaAndVisibility();
    });

    reportedTab.addEventListener("click", () => {
        filterMode = "reported";
        reportedTab.classList.add("is-active");
        reportedTab.setAttribute("aria-selected", "true");
        allTab.classList.remove("is-active");
        allTab.setAttribute("aria-selected", "false");
        updateMetaAndVisibility();
    });

    if (searchInput) {
        searchInput.addEventListener("input", () => {
            filterQuery = searchInput.value || "";
            updateMetaAndVisibility();
        });
    }

    const initialActivity = getAccountActivity();
    if (initialActivity) {
        syncReportedFromActivity(initialActivity);
    }
    syncReportedFromSession();
    const unsubActivity = subscribeAccountActivity((nextActivity) => {
        if (!section.isConnected) {
            unsubActivity?.();
            return;
        }
        syncReportedFromActivity(nextActivity);
        syncReportedFromSession();
    });

    updateMetaAndVisibility();
    section.append(header, grid, emptyMsg);
    return section;
}
