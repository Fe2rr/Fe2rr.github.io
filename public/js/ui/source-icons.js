/*
 * NAPL — PORT SOURCE RESOLVER & VECTOR LOGOS
 *
 * Maps port URLs and link labels to normalized distribution sources
 * (GitHub, Telegram, Discord, Play Store, etc.) and renders crisp SVG icons.
 */

const SVG_NS = "http://www.w3.org/2000/svg";

const SOURCE_META = Object.freeze({
    github: { key: "github", label: "GitHub" },
    telegram: { key: "telegram", label: "Telegram" },
    discord: { key: "discord", label: "Discord" },
    playstore: { key: "playstore", label: "Google Play" },
    gitlab: { key: "gitlab", label: "GitLab" },
    gitea: { key: "gitea", label: "Gitea" },
    codeberg: { key: "codeberg", label: "Codeberg" },
    itch: { key: "itch", label: "Itch.io" },
    reddit: { key: "reddit", label: "Reddit" },
    youtube: { key: "youtube", label: "YouTube" },
    fdroid: { key: "fdroid", label: "F-Droid" },
    gamejolt: { key: "gamejolt", label: "Game Jolt" },
    gdrive: { key: "gdrive", label: "Google Drive" },
    mediafire: { key: "mediafire", label: "MediaFire" },
    archive: { key: "archive", label: "Internet Archive" },
    "4pda": { key: "4pda", label: "4PDA" },
    apk: { key: "apk", label: "APK Mirror" },
    web: { key: "web", label: "Official Site" },
});

function createSvgNode(tag, attrs = {}) {
    const el = document.createElementNS(SVG_NS, tag);
    for (const [key, value] of Object.entries(attrs)) {
        el.setAttribute(key, String(value));
    }
    return el;
}

function getValidHttpUrl(rawUrl) {
    const trimmed = String(rawUrl || "").trim();
    return /^https?:\/\/\S+$/i.test(trimmed) ? trimmed : "";
}

export function resolveSourceKeyFromUrl(rawUrl) {
    const valid = getValidHttpUrl(rawUrl);
    if (!valid) return "";

    let host = "";
    try {
        host = new URL(valid).hostname.toLowerCase();
    } catch {
        return "";
    }

    if (!host) return "";

    if (host === "github.com" || host.endsWith(".github.com") || host.endsWith(".github.io")) {
        return "github";
    }
    if (host === "t.me" || host === "telegram.me" || host === "telegram.org" || host.endsWith(".telegram.org")) {
        return "telegram";
    }
    if (
        host === "discord.gg" ||
        host === "discord.com" ||
        host.endsWith(".discord.com") ||
        host === "discordapp.com" ||
        host.endsWith(".discordapp.com")
    ) {
        return "discord";
    }
    if (host === "play.google.com") {
        return "playstore";
    }
    if (host === "gitlab.com" || host.endsWith(".gitlab.com") || host.endsWith(".gitlab.io")) {
        return "gitlab";
    }
    if (host === "codeberg.org" || host.endsWith(".codeberg.page")) {
        return "codeberg";
    }
    if (
        host === "gitea.com" ||
        host.includes("gitea") ||
        host === "git.eden-emu.dev" ||
        host.startsWith("git.")
    ) {
        return "gitea";
    }
    if (host === "itch.io" || host.endsWith(".itch.io")) {
        return "itch";
    }
    if (
        host === "reddit.com" ||
        host.endsWith(".reddit.com") ||
        host === "redd.it"
    ) {
        return "reddit";
    }
    if (
        host === "youtu.be" ||
        host === "youtube.com" ||
        host.endsWith(".youtube.com")
    ) {
        return "youtube";
    }
    if (host === "f-droid.org" || host.endsWith(".f-droid.org")) {
        return "fdroid";
    }
    if (host === "gamejolt.com" || host.endsWith(".gamejolt.com")) {
        return "gamejolt";
    }
    if (host === "drive.google.com" || host === "docs.google.com") {
        return "gdrive";
    }
    if (host === "mediafire.com" || host.endsWith(".mediafire.com")) {
        return "mediafire";
    }
    if (host === "archive.org" || host.endsWith(".archive.org")) {
        return "archive";
    }
    if (host === "4pda.to" || host === "4pda.ru" || host.endsWith(".4pda.to") || host.endsWith(".4pda.ru")) {
        return "4pda";
    }
    if (
        host === "apkvision.org" ||
        host.endsWith(".apkvision.org") ||
        host === "androidoyun.club" ||
        host.endsWith(".androidoyun.club") ||
        host === "apkpure.com" ||
        host.endsWith(".apkpure.com") ||
        host === "apkmirror.com" ||
        host.endsWith(".apkmirror.com")
    ) {
        return "apk";
    }

    return "web";
}

export function resolveSourceKeyFromLabel(rawLabel) {
    const label = String(rawLabel || "").toLowerCase().trim();
    if (!label) return "";

    if (/\bgithub\b/.test(label)) return "github";
    if (/\btelegram\b/.test(label)) return "telegram";
    if (/\bdiscord\b|^disc$/.test(label)) return "discord";
    if (/play\s*store|google\s*play/.test(label)) return "playstore";
    if (/\bgitlab\b/.test(label)) return "gitlab";
    if (/\bcodeberg\b/.test(label)) return "codeberg";
    if (/\bgitea\b/.test(label)) return "gitea";
    if (/itch\.io|\bitch\b/.test(label)) return "itch";
    if (/\breddit\b/.test(label)) return "reddit";
    if (/\byoutube\b/.test(label)) return "youtube";
    if (/f-?droid/.test(label)) return "fdroid";
    if (/game\s*jolt/.test(label)) return "gamejolt";
    if (/g(?:oogle)?\s*drive/.test(label)) return "gdrive";
    if (/mediafire/.test(label)) return "mediafire";
    if (/archive\.org/.test(label)) return "archive";
    if (/\b4pda\b/.test(label)) return "4pda";
    if (/apkvision|androidoyun|apk\s*mirror/.test(label)) return "apk";

    return "";
}

export function resolvePortSource(port, options = {}) {
    if (!port && !options.url) return null;

    const validPortUrl = getValidHttpUrl(port?.url);
    const validMirrorUrl = getValidHttpUrl(port?.mirrorUrl);
    const overrideUrl = getValidHttpUrl(options.url);
    const isUsingMirror = Boolean(port?.down && validMirrorUrl);
    const activeUrl =
        overrideUrl || (isUsingMirror ? validMirrorUrl : validPortUrl);

    const urlKey = resolveSourceKeyFromUrl(activeUrl);
    const allowLabelFallback = !options.ignoreLabelWhenMirror || !isUsingMirror;
    const labelKey = allowLabelFallback
        ? resolveSourceKeyFromLabel(port?.link)
        : "";

    let key = "";
    if (urlKey && urlKey !== "web") {
        key = urlKey;
    } else if (labelKey) {
        key = labelKey;
    } else if (urlKey) {
        key = urlKey;
    } else {
        const rawLabel = String(port?.link || "").trim();
        if (rawLabel && !/\b(?:repo|app)\s*down\b/i.test(rawLabel)) {
            key = "web";
        }
    }

    if (!key) return null;
    return SOURCE_META[key] || SOURCE_META.web;
}

export function collectGamePortSources(game) {
    if (!game || !Array.isArray(game.ports) || game.ports.length === 0) {
        return [];
    }

    const seen = new Set();
    const sources = [];

    for (const port of game.ports) {
        if (!port || typeof port !== "object") continue;

        const hasLiveMirror = Boolean(
            port.down && getValidHttpUrl(port.mirrorUrl)
        );
        const source = resolvePortSource(port, {
            ignoreLabelWhenMirror: hasLiveMirror,
        });

        if (source && !seen.has(source.key)) {
            seen.add(source.key);
            sources.push(source);
        }
    }

    return sources;
}

function appendSourceShapes(svg, sourceKey) {
    switch (sourceKey) {
        case "github": {
            svg.append(
                createSvgNode("path", {
                    fill: "currentColor",
                    d: "M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.53 1.032 1.53 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0 1 12 6.844a9.59 9.59 0 0 1 2.504.337c1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.019 10.019 0 0 0 22 12.017C22 6.484 17.522 2 12 2Z",
                })
            );
            break;
        }
        case "telegram": {
            svg.append(
                createSvgNode("path", {
                    fill: "currentColor",
                    d: "M21.426 3.588a1.4 1.4 0 0 0-1.454-.237L3.11 9.898c-.97.376-.943 1.755.042 2.094l4.184 1.438 1.662 5.294c.276.879 1.384 1.158 2.047.515l2.587-2.506 4.63 3.413c.79.583 1.915.16 2.12-.797l2.976-13.9a1.4 1.4 0 0 0-.932-1.861ZM18.4 6.94 10.42 14.11a.7.7 0 0 0-.217.4l-.442 2.617-.986-3.144a.7.7 0 0 1 .279-.792l9.346-6.25Z",
                })
            );
            break;
        }
        case "discord": {
            svg.append(
                createSvgNode("path", {
                    fill: "currentColor",
                    "fill-rule": "evenodd",
                    d: "M19.73 4.87A18.2 18.2 0 0 0 15.24 3.5a12.64 12.64 0 0 0-.56 1.16 16.87 16.87 0 0 0-5.36 0A12.64 12.64 0 0 0 8.76 3.5 18.18 18.18 0 0 0 4.27 4.87C1.43 9.13.66 13.28 1.05 17.38a18.4 18.4 0 0 0 5.5 2.78 13.6 13.6 0 0 0 1.18-1.91 11.77 11.77 0 0 1-1.86-.89c.16-.11.31-.23.46-.35a13.06 13.06 0 0 0 11.34 0c.15.12.3.24.46.35-.6.35-1.22.65-1.86.89.34.67.74 1.31 1.18 1.91a18.36 18.36 0 0 0 5.5-2.78c.46-4.75-.78-8.87-3.22-12.51ZM8.33 14.86c-1.08 0-1.97-.99-1.97-2.2 0-1.22.87-2.21 1.97-2.21 1.1 0 1.99 1 1.97 2.2 0 1.22-.87 2.21-1.97 2.21Zm7.34 0c-1.08 0-1.97-.99-1.97-2.2 0-1.22.87-2.21 1.97-2.21 1.1 0 1.99 1 1.97 2.2 0 1.22-.87 2.21-1.97 2.21Z",
                })
            );
            break;
        }
        case "playstore": {
            svg.append(
                createSvgNode("path", {
                    fill: "currentColor",
                    "fill-rule": "evenodd",
                    d: "M4.6 3.08A1.45 1.45 0 0 1 6.1 3l13.7 7.72a1.45 1.45 0 0 1 0 2.54L6.1 20.99A1.45 1.45 0 0 1 4 19.72V4.28c0-.51.23-.96.6-1.2Zm1.4 1.67v14.5l7.25-7.25L6 4.75Zm8.66 8.66L7.6 20.47l8.97-5.05-1.91-2.01Zm0-2.82 1.91-2.01L7.6 3.53l7.06 7.06Z",
                })
            );
            break;
        }
        case "gitlab": {
            svg.append(
                createSvgNode("path", {
                    fill: "currentColor",
                    d: "m21.95 13.11-1.07-3.3-.01-.03-1.99-6.12a.52.52 0 0 0-.99 0l-2.01 6.15H8.11L6.1 3.66a.52.52 0 0 0-.99 0L3.12 9.78l-.01.03-1.06 3.3a1.04 1.04 0 0 0 .38 1.16L12 21.22l9.57-6.95a1.04 1.04 0 0 0 .38-1.16Z",
                })
            );
            break;
        }
        case "gitea": {
            svg.append(
                createSvgNode("path", {
                    fill: "currentColor",
                    "fill-rule": "evenodd",
                    d: "M4 6h12a1 1 0 0 1 1 1v1h1.75A3.25 3.25 0 0 1 22 11.25c0 1.66-1.24 3.03-2.84 3.23A6.5 6.5 0 0 1 12.75 20H8.25A6.25 6.25 0 0 1 2 13.75V8a2 2 0 0 1 2-2Zm13 3.5v3.25a1.75 1.75 0 0 0 3.5-1.5c0-.97-.78-1.75-1.75-1.75H17ZM9.5 9a1.25 1.25 0 1 0 0 2.5A1.25 1.25 0 0 0 9.5 9Zm0 3.2v3.3a1.25 1.25 0 1 0 1.5 0v-1.2c1.4-.15 2.5-1.12 2.5-2.55a1.25 1.25 0 1 0-1.5 0c0 .6-.54 1.05-1.25 1.05H9.5v-.6Z",
                })
            );
            break;
        }
        case "codeberg": {
            svg.append(
                createSvgNode("path", {
                    fill: "currentColor",
                    "fill-rule": "evenodd",
                    d: "M12 2a10 10 0 1 0 8.83 14.7L12.74 6.26a.93.93 0 0 0-1.48 0L3.17 16.7A10 10 0 0 0 12 2Zm0 4.9 6.24 10.67A8.1 8.1 0 0 1 12 20.1a8.1 8.1 0 0 1-6.24-2.53L12 6.9Z",
                })
            );
            break;
        }
        case "itch": {
            svg.append(
                createSvgNode("path", {
                    fill: "currentColor",
                    "fill-rule": "evenodd",
                    d: "M4.1 3.2A1.7 1.7 0 0 0 2.5 4.4L1.55 7.45A2.75 2.75 0 0 0 4.18 11c.97 0 1.82-.5 2.3-1.26a2.7 2.7 0 0 0 4.54 0 2.7 2.7 0 0 0 4.54 0A2.74 2.74 0 0 0 19.82 11a2.75 2.75 0 0 0 2.63-3.55L21.5 4.4a1.7 1.7 0 0 0-1.6-1.2H4.1Zm-.1 9.5V19a1.8 1.8 0 0 0 1.8 1.8h12.4A1.8 1.8 0 0 0 20 19v-6.3a3.9 3.9 0 0 1-2.5-.9 3.9 3.9 0 0 1-5.5 0 3.9 3.9 0 0 1-5.5 0 3.9 3.9 0 0 1-2.5.9Zm4.4 2.3h2.1v1.7h3V15h2.1v1.7h1.4v1.7h-1.4v1.1h-2.1v-1.1h-3v1.1H8.4v-1.1H7v-1.7h1.4V15Z",
                })
            );
            break;
        }
        case "reddit": {
            svg.append(
                createSvgNode("path", {
                    fill: "currentColor",
                    "fill-rule": "evenodd",
                    d: "M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm4.65 4.88a1.25 1.25 0 1 1-1.24 1.43l-2.06-.44-.67 3.1c1.7.08 3.22.6 4.35 1.38a1.65 1.65 0 0 1 2.29 2.37c.05.23.08.47.08.71 0 2.6-3.03 4.7-6.77 4.7-3.74 0-6.77-2.1-6.77-4.7 0-.25.03-.5.09-.73a1.65 1.65 0 0 1 2.26-2.36c1.11-.77 2.62-1.28 4.3-1.36l.77-3.6a.55.55 0 0 1 .65-.42l2.58.55c.17-.55.69-.95 1.3-.95a1.25 1.25 0 0 1-.16 2.5ZM9.65 14.3a1.15 1.15 0 1 0 0 2.3 1.15 1.15 0 0 0 0-2.3Zm4.7 0a1.15 1.15 0 1 0 0 2.3 1.15 1.15 0 0 0 0-2.3Zm-4.63 3.74a.5.5 0 0 1 .7-.04c.49.42 1.18.65 1.58.65.4 0 1.09-.23 1.58-.65a.5.5 0 1 1 .66.75c-.66.58-1.54.9-2.24.9s-1.58-.32-2.24-.9a.5.5 0 0 1-.04-.71Z",
                })
            );
            break;
        }
        case "youtube": {
            svg.append(
                createSvgNode("path", {
                    fill: "currentColor",
                    "fill-rule": "evenodd",
                    d: "M21.58 7.19a2.76 2.76 0 0 0-1.94-1.95C17.93 4.78 12 4.78 12 4.78s-5.93 0-7.64.46A2.76 2.76 0 0 0 2.42 7.2 28.9 28.9 0 0 0 2 12a28.9 28.9 0 0 0 .42 4.81 2.76 2.76 0 0 0 1.94 1.95c1.71.46 7.64.46 7.64.46s5.93 0 7.64-.46a2.76 2.76 0 0 0 1.94-1.95A28.9 28.9 0 0 0 22 12a28.9 28.9 0 0 0-.42-4.81ZM10 15.05V8.95L15.3 12 10 15.05Z",
                })
            );
            break;
        }
        case "fdroid": {
            svg.append(
                createSvgNode("path", {
                    fill: "currentColor",
                    "fill-rule": "evenodd",
                    d: "M5.3 3.5a.8.8 0 0 1 1.13.06L8.2 5.55A7.6 7.6 0 0 1 12 4.6c1.38 0 2.67.34 3.8.95l1.77-1.99a.8.8 0 1 1 1.2 1.06l-1.56 1.76A6.5 6.5 0 0 1 19 10.6H5c0-1.63.67-3.1 1.79-4.22L5.23 4.62a.8.8 0 0 1 .07-1.12ZM9 8.1a.9.9 0 1 0 0 1.8.9.9 0 0 0 0-1.8Zm6 0a.9.9 0 1 0 0 1.8.9.9 0 0 0 0-1.8ZM5 12h14v5.8A2.2 2.2 0 0 1 16.8 20H7.2A2.2 2.2 0 0 1 5 17.8V12Zm7 1.8a2.3 2.3 0 1 0 0 4.6 2.3 2.3 0 0 0 0-4.6Z",
                })
            );
            break;
        }
        case "gamejolt": {
            svg.append(
                createSvgNode("path", {
                    fill: "currentColor",
                    d: "M6 3h12v3h-4v3h5l-7 12v-7H7l3-6H6V3Z",
                })
            );
            break;
        }
        case "gdrive": {
            svg.append(
                createSvgNode("path", {
                    fill: "currentColor",
                    d: "M8.8 3.5h6.4l6.2 10.7-3.2 5.3H5.8L2.6 14.2 8.8 3.5Zm1.1 2.2L5.1 14h4.7l2.5-4.3-2.4-4Zm4.2 0-2.4 4.1 2.4 4.2h4.8l-4.8-8.3Zm-7.6 10.1 1.3 2.2h8.4l1.3-2.2H6.5Z",
                })
            );
            break;
        }
        case "mediafire": {
            svg.append(
                createSvgNode("path", {
                    fill: "currentColor",
                    d: "M12.6 3.2c2.1 2.6 5.9 5.5 5.9 10.1a6.5 6.5 0 1 1-13 0c0-2.4 1.2-4.6 2.8-6.4-.2 1.8.6 3.1 1.8 3.7-.3-2.4.7-5 2.5-7.4Z",
                })
            );
            break;
        }
        case "archive": {
            svg.append(
                createSvgNode("path", {
                    fill: "currentColor",
                    d: "M12 3 3 7.5V9h18V7.5L12 3ZM5 10.5v7h2.5v-7H5Zm4.5 0v7H12v-7H9.5Zm4.5 0v7h2.5v-7H14Zm4.5 0v7H21v-7h-2.5ZM3 19v2h18v-2H3Z",
                })
            );
            break;
        }
        case "4pda": {
            svg.append(
                createSvgNode("rect", {
                    x: 2.5,
                    y: 4,
                    width: 19,
                    height: 16,
                    rx: 3.5,
                    fill: "none",
                    stroke: "currentColor",
                    "stroke-width": 1.8,
                }),
                createSvgNode("path", {
                    fill: "currentColor",
                    d: "M9.8 7.6H8.2L5.1 12.8v1.5h3.6v2.1h1.7v-2.1h1v-1.5h-1V7.6Zm-1.1 5.2H6.8l1.9-3.2v3.2Zm4.1-5.2v8.8h1.7v-3.1h1.4c1.6 0 2.7-1.1 2.7-2.8 0-1.8-1.1-2.9-2.7-2.9h-3.1Zm1.7 1.5h1.2c.8 0 1.3.5 1.3 1.4 0 .8-.5 1.3-1.3 1.3h-1.2V9.1Z",
                })
            );
            break;
        }
        case "apk": {
            svg.append(
                createSvgNode("path", {
                    fill: "none",
                    stroke: "currentColor",
                    "stroke-width": 1.8,
                    "stroke-linecap": "round",
                    "stroke-linejoin": "round",
                    d: "M12 3 4.5 7v10L12 21l7.5-4V7L12 3Zm0 8.5V21M4.5 7 12 11.5 19.5 7",
                })
            );
            break;
        }
        case "web":
        default: {
            svg.append(
                createSvgNode("circle", {
                    cx: 12,
                    cy: 12,
                    r: 8.8,
                    fill: "none",
                    stroke: "currentColor",
                    "stroke-width": 1.8,
                }),
                createSvgNode("ellipse", {
                    cx: 12,
                    cy: 12,
                    rx: 4.1,
                    ry: 8.8,
                    fill: "none",
                    stroke: "currentColor",
                    "stroke-width": 1.6,
                }),
                createSvgNode("line", {
                    x1: 3.5,
                    y1: 12,
                    x2: 20.5,
                    y2: 12,
                    stroke: "currentColor",
                    "stroke-width": 1.6,
                })
            );
            break;
        }
    }
}

export function createSourceIcon(sourceKey, size = 14) {
    const normalized = SOURCE_META[sourceKey] ? sourceKey : "web";
    const svg = createSvgNode("svg", {
        class: "port-source-icon",
        width: size,
        height: size,
        viewBox: "0 0 24 24",
        fill: "none",
        "aria-hidden": "true",
    });

    svg.dataset.source = normalized;
    appendSourceShapes(svg, normalized);
    return svg;
}
