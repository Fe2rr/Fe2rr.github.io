/*
 * NAPL — CLEAN DARK / AMOLED / LIGHT THEME SELECTOR
 */

const STORAGE_KEY = "napl_theme_v1";

const THEME_COLOR_BY_MODE = Object.freeze({
    dark: "#11221b",
    amoled: "#000000",
    light: "#ffffff",
});

let fallbackTransitionTimer = 0;

function normalizeTheme(value) {
    if (value === "light" || value === "amoled") return value;
    return "dark";
}

function prefersReducedMotion() {
    try {
        return Boolean(
            window.matchMedia &&
                window.matchMedia("(prefers-reduced-motion: reduce)").matches
        );
    } catch {
        return false;
    }
}

function triggerToggleFeedback(button) {
    if (!button || prefersReducedMotion()) return;
    button.classList.remove("is-switching");
    void button.offsetWidth;
    button.classList.add("is-switching");
}

function readSavedTheme() {
    try {
        const saved = localStorage.getItem(STORAGE_KEY);
        if (saved === "light" || saved === "amoled" || saved === "dark") {
            return saved;
        }
    } catch {
        // Ignore storage access issues
    }
    return "dark";
}

function setTheme(theme, buttons, animateButton = null) {
    const mode = normalizeTheme(theme);
    document.documentElement.setAttribute("data-theme", mode);

    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
        meta.setAttribute("content", THEME_COLOR_BY_MODE[mode] || THEME_COLOR_BY_MODE.dark);
    }

    for (const button of buttons) {
        const choice = normalizeTheme(button.dataset.themeChoice);
        const isActive = choice === mode;
        button.classList.toggle("is-active", isActive);
        button.setAttribute("aria-pressed", String(isActive));
    }

    if (animateButton) {
        triggerToggleFeedback(animateButton);
    }
}

function applyThemeWithTransition(next, buttons, triggerButton) {
    if (prefersReducedMotion()) {
        setTheme(next, buttons, null);
        return;
    }

    if (
        typeof document.startViewTransition === "function" &&
        triggerButton &&
        document.visibilityState !== "hidden"
    ) {
        const rect = triggerButton.getBoundingClientRect();
        const x = rect.left + rect.width / 2;
        const y = rect.top + rect.height / 2;
        const endRadius = Math.hypot(
            Math.max(x, window.innerWidth - x),
            Math.max(y, window.innerHeight - y)
        );
        const root = document.documentElement;

        try {
            root.classList.add("is-radial-theme-transition");
            const transition = document.startViewTransition(() => {
                setTheme(next, buttons, triggerButton);
            });

            transition.updateCallbackDone?.catch?.(() => {
                // Ignore aborted view transitions on navigation or rapid clicks
            });

            transition.ready
                .then(() => {
                    root.animate(
                        {
                            clipPath: [
                                `circle(0px at ${x}px ${y}px)`,
                                `circle(${endRadius}px at ${x}px ${y}px)`,
                            ],
                        },
                        {
                            duration: 420,
                            easing: "cubic-bezier(0.22, 1, 0.36, 1)",
                            pseudoElement: "::view-transition-new(root)",
                        }
                    );
                })
                .catch(() => {
                    // Ignore aborted view transitions on rapid clicks
                });

            if (transition.finished && typeof transition.finished.finally === "function") {
                transition.finished
                    .finally(() => {
                        root.classList.remove("is-radial-theme-transition");
                    })
                    .catch(() => {
                        // Ignore aborted view transitions
                    });
            } else {
                window.setTimeout(() => {
                    root.classList.remove("is-radial-theme-transition");
                }, 460);
            }
            return;
        } catch {
            root.classList.remove("is-radial-theme-transition");
            // Fall through to CSS color transition fallback
        }
    }

    const root = document.documentElement;
    if (fallbackTransitionTimer) {
        clearTimeout(fallbackTransitionTimer);
    }
    root.classList.add("is-theme-transitioning");
    setTheme(next, buttons, triggerButton);
    fallbackTransitionTimer = window.setTimeout(() => {
        root.classList.remove("is-theme-transitioning");
        fallbackTransitionTimer = 0;
    }, 340);
}

export function syncThemeFromStorage() {
    const container = document.getElementById("theme-toggle");
    const buttons = container
        ? Array.from(container.querySelectorAll(".side-menu-theme-btn[data-theme-choice]"))
        : [];
    setTheme(readSavedTheme(), buttons, null);
}

export function initThemeToggle() {
    const container = document.getElementById("theme-toggle");
    const buttons = container
        ? Array.from(container.querySelectorAll(".side-menu-theme-btn[data-theme-choice]"))
        : [];

    setTheme(readSavedTheme(), buttons, null);

    if (buttons.length === 0) return;

    for (const button of buttons) {
        button.addEventListener("click", () => {
            const next = normalizeTheme(button.dataset.themeChoice);
            const current = normalizeTheme(
                document.documentElement.getAttribute("data-theme")
            );
            if (next === current) return;

            try {
                localStorage.setItem(STORAGE_KEY, next);
            } catch {
                // Ignore storage access issues
            }

            applyThemeWithTransition(next, buttons, button);
        });
    }
}
