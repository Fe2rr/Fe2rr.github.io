/*
 * NAPL — ADVERTISEMENT ZONE SEPARATOR
 * Inserts a clean "Advertisement" divider directly before visible in-flow ad zones
 * (e.g. Google AdSense Auto Ads containers) and keeps it hidden when unfilled.
 */

const SEPARATOR_CLASS = "ad-zone-separator";
const AD_CANDIDATE_SELECTOR = ".google-auto-placed, ins.adsbygoogle, [data-ad-zone]";

function isFixedOrHiddenStyle(style) {
    if (!style) return true;
    if (
        style.display === "none" ||
        style.visibility === "hidden" ||
        style.opacity === "0"
    ) {
        return true;
    }
    return style.position === "fixed" || style.position === "sticky";
}

function isVisibleInFlowAd(el) {
    if (!el || !el.isConnected || el.hidden || el.closest("[hidden]")) {
        return false;
    }

    // Avoid duplicating a separator for an <ins> nested inside .google-auto-placed or [data-ad-zone].
    if (
        el.matches("ins.adsbygoogle") &&
        el.parentElement?.closest(".google-auto-placed, [data-ad-zone]")
    ) {
        return false;
    }

    const elStyle = window.getComputedStyle(el);
    if (isFixedOrHiddenStyle(elStyle)) {
        return false;
    }

    const ins = el.matches("ins.adsbygoogle")
        ? el
        : el.querySelector("ins.adsbygoogle");

    if (ins) {
        if (
            ins.getAttribute("data-ad-status") === "unfilled" ||
            ins.hasAttribute("data-anchor-status") ||
            ins.hasAttribute("data-vignette-loaded")
        ) {
            return false;
        }
        const insStyle = window.getComputedStyle(ins);
        if (isFixedOrHiddenStyle(insStyle)) {
            return false;
        }
        const insRect = ins.getBoundingClientRect();
        return insRect.height >= 24 && insRect.width >= 100;
    }

    if (!el.querySelector("iframe") && !el.hasAttribute("data-ad-zone")) {
        return false;
    }

    const rect = el.getBoundingClientRect();
    return rect.height >= 24 && rect.width >= 100;
}

function createSeparatorElement() {
    const wrapper = document.createElement("div");
    wrapper.className = SEPARATOR_CLASS;
    wrapper.setAttribute("role", "separator");
    wrapper.setAttribute("aria-label", "Advertisement");

    const label = document.createElement("span");
    label.className = "ad-zone-separator-label";
    label.textContent = "Advertisement";

    wrapper.appendChild(label);
    return wrapper;
}

function isAdRelevantNode(node) {
    if (!(node instanceof Element)) return false;
    if (node.classList.contains(SEPARATOR_CLASS)) return false;
    if (
        node.matches(AD_CANDIDATE_SELECTOR) ||
        node.tagName === "IFRAME"
    ) {
        return true;
    }
    return Boolean(node.querySelector?.(AD_CANDIDATE_SELECTOR));
}

function isAdRelevantMutation(mutation) {
    if (mutation.type === "attributes") {
        const target = mutation.target;
        if (!(target instanceof Element)) return false;
        if (target.classList.contains(SEPARATOR_CLASS)) return false;
        if (mutation.attributeName === "hidden") {
            return (
                target.classList.contains("spa-view") ||
                target.matches(AD_CANDIDATE_SELECTOR) ||
                Boolean(target.closest(AD_CANDIDATE_SELECTOR))
            );
        }
        return (
            target.matches(AD_CANDIDATE_SELECTOR) ||
            Boolean(target.closest(AD_CANDIDATE_SELECTOR))
        );
    }
    if (mutation.type === "childList") {
        for (const node of mutation.addedNodes) {
            if (isAdRelevantNode(node)) return true;
        }
        for (const node of mutation.removedNodes) {
            if (isAdRelevantNode(node)) return true;
        }
        return false;
    }
    return false;
}

export function initAdSeparators() {
    if (typeof document === "undefined" || !document.body) {
        return () => {};
    }

    let rafId = 0;
    let isSyncing = false;
    const observedEls = new WeakSet();

    const resizeObserver =
        typeof ResizeObserver === "function"
            ? new ResizeObserver(() => scheduleSync())
            : null;

    function sync() {
        rafId = 0;
        if (isSyncing) return;
        isSyncing = true;

        try {
            const candidates = document.querySelectorAll(AD_CANDIDATE_SELECTOR);
            const activeSeparators = new Set();

            for (const el of candidates) {
                if (resizeObserver && !observedEls.has(el)) {
                    observedEls.add(el);
                    resizeObserver.observe(el);
                }

                if (!isVisibleInFlowAd(el) || !el.parentNode) {
                    continue;
                }

                const prev = el.previousElementSibling;
                if (prev && prev.classList.contains(SEPARATOR_CLASS)) {
                    activeSeparators.add(prev);
                    continue;
                }

                const separator = createSeparatorElement();
                el.parentNode.insertBefore(separator, el);
                activeSeparators.add(separator);
            }

            const existingSeparators = document.querySelectorAll(
                `.${SEPARATOR_CLASS}`
            );
            for (const sep of existingSeparators) {
                if (!activeSeparators.has(sep)) {
                    sep.remove();
                }
            }
        } finally {
            isSyncing = false;
        }
    }

    function scheduleSync() {
        if (rafId || isSyncing) return;
        if (typeof window.requestAnimationFrame === "function") {
            rafId = window.requestAnimationFrame(sync);
        } else {
            sync();
        }
    }

    const mutationObserver =
        typeof MutationObserver === "function"
            ? new MutationObserver((mutations) => {
                  if (!mutations.some(isAdRelevantMutation)) {
                      return;
                  }
                  scheduleSync();
              })
            : null;

    if (mutationObserver) {
        mutationObserver.observe(document.body, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: [
                "hidden",
                "style",
                "class",
                "data-ad-status",
                "data-anchor-status",
                "data-vignette-loaded",
            ],
        });
    }

    sync();

    return () => {
        if (rafId && typeof window.cancelAnimationFrame === "function") {
            window.cancelAnimationFrame(rafId);
        }
        mutationObserver?.disconnect();
        resizeObserver?.disconnect();
    };
}

export function pushVisibleAdSlots() {
    if (typeof document === "undefined" || typeof window === "undefined") {
        return;
    }

    const slots = document.querySelectorAll("ins.adsbygoogle[data-ad-slot]");
    for (const ins of slots) {
        if (
            ins.dataset.naplAdPushed === "1" ||
            ins.dataset.adsbygoogleStatus ||
            ins.hidden ||
            ins.closest("[hidden]")
        ) {
            continue;
        }

        const rect = ins.getBoundingClientRect();
        if (rect.width <= 0) {
            continue;
        }

        ins.dataset.naplAdPushed = "1";
        try {
            (window.adsbygoogle = window.adsbygoogle || []).push({});
        } catch {
            delete ins.dataset.naplAdPushed;
        }
    }
}

