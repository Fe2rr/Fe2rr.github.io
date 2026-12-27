/*
 * NAPL — CORE CONFIGURATION
 */

// All application API requests go directly to Supabase Edge Functions.
// Public passive reads use the static GitHub community snapshot.
export const SUPABASE_URL = "https://gsksanvcdbdoevairzpj.supabase.co";
export const SUPABASE_AUTH_AUTHORIZE_URL = `${SUPABASE_URL}/auth/v1/authorize`;
const SUPABASE_FUNCTIONS_BASE = `${SUPABASE_URL}/functions/v1`;

export const RATINGS_API_BASE = `${SUPABASE_FUNCTIONS_BASE}/ratings`;
export const RATINGS_READ_API_URL = `${SUPABASE_FUNCTIONS_BASE}/ratings`;
export const LOOKUP_METADATA_API_URL = `${SUPABASE_FUNCTIONS_BASE}/lookup-metadata`;
export const POPULARITY_API_BASE = `${SUPABASE_FUNCTIONS_BASE}/popularity`;
export const COMPATIBILITY_API_URL = `${SUPABASE_FUNCTIONS_BASE}/compatibility`;
export const REPORT_LINK_API_URL = `${SUPABASE_FUNCTIONS_BASE}/report-link`;
export const ACCOUNT_API_URL = `${SUPABASE_FUNCTIONS_BASE}/account`;
export const COMMUNITY_SYNC_API_URL = `${SUPABASE_FUNCTIONS_BASE}/community-sync`;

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
        label: "Recommended Alternative",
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
