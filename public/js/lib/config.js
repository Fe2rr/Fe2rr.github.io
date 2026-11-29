/*
 * NAPL — CORE CONFIGURATION
 */

// Community API traffic passes through Cloudflare; writes are forwarded to Supabase Edge Functions.
// Public ratings and popularity reads use GitHub snapshots; compatibility GETs use edge caching.
const DEFAULT_COMMUNITY_API_BASE = "https://napl-compatibility-cache.federicoxastro.workers.dev";

export function resolveCommunityApiBase() {
    const override = typeof window !== "undefined" && typeof window.NAPL_COMMUNITY_API_BASE === "string"
        ? window.NAPL_COMMUNITY_API_BASE.trim()
        : "";
    return override ? override.replace(/\/+$/, "") : DEFAULT_COMMUNITY_API_BASE;
}

export const COMMUNITY_API_BASE = resolveCommunityApiBase();
export const RATINGS_API_BASE = `${COMMUNITY_API_BASE}/ratings`;
// Read authoritative aggregates directly; voting writes still use the existing Worker route.
export const RATINGS_READ_API_URL = "https://gsksanvcdbdoevairzpj.supabase.co/functions/v1/ratings";
export const LOOKUP_METADATA_API_URL = "https://gsksanvcdbdoevairzpj.supabase.co/functions/v1/lookup-metadata";
export const POPULARITY_API_BASE = `${COMMUNITY_API_BASE}/popularity`;
// Compatibility reads are cached at Cloudflare; community writes are forwarded to Supabase.
export const COMPATIBILITY_API_URL = `${COMMUNITY_API_BASE}/compatibility`;
export const REPORT_LINK_API_URL = `${COMMUNITY_API_BASE}/report-link`;

export const GITHUB_ADMIN_DEFAULTS = {
    dataRepo: "Fe2rr/NAPL-Data",
    codeRepo: "Fe2rr/Fe2rr.github.io",
    branch: "main",
};

export function resolveCatalogApiBase() {
    return "static";
}

export const RATING_TOKEN_STORAGE_KEY = "napl_rating_token_v1";
export const USER_DEVICE_STORAGE_KEY = "napl_user_device_v1";

export const SIDE_MENU_LINKS = [
    {
        id: "reddit",
        label: "Reddit Community",
        subtitle: "r/AndroidNativePorts",
        icon: "reddit",
        url: "https://www.reddit.com/r/AndroidNativePorts",
    },
    {
        id: "discord",
        label: "V-Alpha Discord Server",
        subtitle: "Join the server",
        icon: "discord",
        url: "https://discord.gg/xBJRZxs2xn",
    },
    {
        id: "recompa",
        label: "Recommend Alternative",
        subtitle: "recompa.app",
        icon: "globe",
        url: "https://recompa.app/",
    },
    {
        id: "contact-reddit",
        label: "Contact me",
        subtitle: "u/Fe2rr on Reddit",
        icon: "contact",
        url: "https://www.reddit.com/u/Fe2rr/",
    },
];
