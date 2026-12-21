/*
 * NAPL — PORT SOURCE RESOLVER & VECTOR LOGOS
 *
 * Maps port URLs and link labels to normalized distribution sources
 * (GitHub, Telegram, Discord, Play Store, etc.) and renders crisp SVG icons.
 */

const SVG_NS = "http://www.w3.org/2000/svg";

const ANDROIDOYUN_ICON_DATA_URI =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABwAAAAcCAAAAABXZoBIAAAA+ElEQVR4AYzRIQiEMBQG4NeT9TqWS9dhxQ4Xzmw2GgWbcXBp2XDdbjPYw8qCHYT1sCK827YHOtzB/fH/tj14gz9TDouUy1AmSGik6DfEqYiIo9scz9kU9of1kc3w2LEDyjMyYRuNWBCuJzKNLZhBVMHag3b9ssUHXer44tqx23FYOsuJDIdqethiocIdbLzMLQOoeWYLiTga21VuNXbUyOBILVs/ivvx63WdyqJwOAJAlkU2ISFfOG+LCGd06fx+dH87Uy7Rh7kXRfzkcwum4ZqXwZAxgR3Zfk/gQDhAIiqYSlkRRm55CoU3mTTow//8yLTyDL6jGAAAHUQS5WWFCV8AAAAASUVORK5CYII=";

const APKVISION_ICON_DATA_URI =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAACkElEQVR4AbzXA6ybURjG8WuUs23btsPZ9oLZNmsFM4LZtm3bNup3z8XJLU7H87XJL06ef9uPEb6fOY8qR70wKVQ0MzI2Ityf9tQsshs17r30cqnjn21ym9OQUP6bRRYVtoDu1DgbAq73dTWkDSeK0FeL7JndmDjzhykxX7gC8sJDRFAfRGxMifAi4joihkDGsAQApUawX4LspkQXAo5AG5BJHuAbsTEtgjD+DdZBHYiRNCAw4huLAHgHJigBkeIDeBHHfX6JNA9hAuSULMA3YtPxwvTNHBThgQvQG9SSBLCIvs6GtP1wQfpuZuN+HLAXWkGC8AAW0c/RgHbwI5gvsAqqOE1x0UIDWET/30eQw5Twao2h48IIDRUWEcD/JQ7xI/DNabexKZXSXqMEjf1OoubHcMgqLMD3l9jpE8HGdxmbUTHtTYrTOAnDSdxwCjqDQkAAP4IzHsgOW6EBRP13gG/ErkP5aJupOWec6xXUFhKQpAs1Iu2lXjRp1nGSLXJQgu8Y32doIiSgK8bnXu9Hr8dtoi/9j9HwSQ9IrvkeKsID56ALxP13ABt/NXYTUZ/DRP0O0ecBR2gYP+IujILsQg5C3ngSFpH0S6gWfU8afgkLoAhECjkNeeOBPgw8+rH71KdLInSOShiOFnMhYuPX8J+HHv8Bm6nvwUbUeUucsEsxG58XetwFR6E9yAXfjNh4f964F67AQMgoxe3YZ3xz4PhDmAi5xT6Q/H78NeihBEj3SMYZ/wyroDpI+1AaMG7H4E5oDvGSPpaz8flXBySNu6nPkVMY7QJKqV9MssBlSBr3vpiw4Rb1OjoMwz8nxkAvEPPfObj0Zdj6qz2Lmv5HnlZmGAiwYF4vy0f514z0sg8A0HxiGI9r+iQAAAAASUVORK5CYII=";

const SHADOWHUB_ICON_URL = new URL(
    "../../assets/aistudio/WZ_0abda060.png",
    import.meta.url
).href;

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
    shadowhub: { key: "shadowhub", label: "Shadow Hub" },
    gdrive: { key: "gdrive", label: "Google Drive" },
    mediafire: { key: "mediafire", label: "MediaFire" },
    archive: { key: "archive", label: "Internet Archive" },
    "4pda": { key: "4pda", label: "4PDA" },
    androidoyun: { key: "androidoyun", label: "AndroidOyun.club" },
    apkvision: { key: "apkvision", label: "APKVision" },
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

    if (
        host === "shadowhub.app" ||
        host.endsWith(".shadowhub.app") ||
        /shadow[\s+_-]*hub/i.test(valid)
    ) {
        return "shadowhub";
    }

    if (host === "github.com" || host.endsWith(".github.com")) {
        return "github";
    }
    if (host.endsWith(".github.io") || host.endsWith(".gitlab.io")) {
        return "web";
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
    if (host === "gitlab.com" || host.endsWith(".gitlab.com")) {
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
        host === "androidoyun.club" ||
        host.endsWith(".androidoyun.club")
    ) {
        return "androidoyun";
    }
    if (
        host === "apkvision.org" ||
        host.endsWith(".apkvision.org")
    ) {
        return "apkvision";
    }
    if (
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

    if (/shadow\s*hub/.test(label)) return "shadowhub";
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
    if (/androidoyun/.test(label)) return "androidoyun";
    if (/apkvision/.test(label)) return "apkvision";
    if (/apk\s*mirror|apkpure/.test(label)) return "apk";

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
    if (labelKey === "shadowhub") {
        key = "shadowhub";
    } else if (urlKey && urlKey !== "web") {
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

export function collectGamePortSources(game, options = {}) {
    if (!game || !Array.isArray(game.ports) || game.ports.length === 0) {
        return [];
    }

    const includeDuplicates = Boolean(options.includeDuplicates);
    const seen = includeDuplicates ? null : new Set();
    const sources = [];

    for (const port of game.ports) {
        if (!port || typeof port !== "object") continue;

        const hasLiveMirror = Boolean(
            port.down && getValidHttpUrl(port.mirrorUrl)
        );
        const resolved = resolvePortSource(port, {
            ignoreLabelWhenMirror: hasLiveMirror,
        });
        const source = resolved || (includeDuplicates ? SOURCE_META.web : null);

        if (source && (!seen || !seen.has(source.key))) {
            if (seen) seen.add(source.key);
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
                createSvgNode("circle", {
                    cx: 12,
                    cy: 12,
                    r: 10,
                    fill: "#2AABEE",
                }),
                createSvgNode("path", {
                    fill: "#FFFFFF",
                    transform: "translate(3.4 3.8) scale(0.68)",
                    d: "M21.426 3.588a1.4 1.4 0 0 0-1.454-.237L3.11 9.898c-.97.376-.943 1.755.042 2.094l4.184 1.438 1.662 5.294c.276.879 1.384 1.158 2.047.515l2.587-2.506 4.63 3.413c.79.583 1.915.16 2.12-.797l2.976-13.9a1.4 1.4 0 0 0-.932-1.861ZM18.4 6.94 10.42 14.11a.7.7 0 0 0-.217.4l-.442 2.617-.986-3.144a.7.7 0 0 1 .279-.792l9.346-6.25Z",
                })
            );
            break;
        }
        case "discord": {
            svg.append(
                createSvgNode("ellipse", {
                    cx: 8.33,
                    cy: 12.65,
                    rx: 2.3,
                    ry: 2.5,
                    fill: "#FFFFFF",
                }),
                createSvgNode("ellipse", {
                    cx: 15.67,
                    cy: 12.65,
                    rx: 2.3,
                    ry: 2.5,
                    fill: "#FFFFFF",
                }),
                createSvgNode("path", {
                    fill: "#5865F2",
                    "fill-rule": "evenodd",
                    d: "M19.73 4.87A18.2 18.2 0 0 0 15.24 3.5a12.64 12.64 0 0 0-.56 1.16 16.87 16.87 0 0 0-5.36 0A12.64 12.64 0 0 0 8.76 3.5 18.18 18.18 0 0 0 4.27 4.87C1.43 9.13.66 13.28 1.05 17.38a18.4 18.4 0 0 0 5.5 2.78 13.6 13.6 0 0 0 1.18-1.91 11.77 11.77 0 0 1-1.86-.89c.16-.11.31-.23.46-.35a13.06 13.06 0 0 0 11.34 0c.15.12.3.24.46.35-.6.35-1.22.65-1.86.89.34.67.74 1.31 1.18 1.91a18.36 18.36 0 0 0 5.5-2.78c.46-4.75-.78-8.87-3.22-12.51ZM8.33 14.86c-1.08 0-1.97-.99-1.97-2.2 0-1.22.87-2.21 1.97-2.21 1.1 0 1.99 1 1.97 2.2 0 1.22-.87 2.21-1.97 2.21Zm7.34 0c-1.08 0-1.97-.99-1.97-2.2 0-1.22.87-2.21 1.97-2.21 1.1 0 1.99 1 1.97 2.2 0 1.22-.87 2.21-1.97 2.21Z",
                })
            );
            break;
        }
        case "playstore": {
            svg.append(
                createSvgNode("path", {
                    fill: "#00B8FF",
                    d: "M4.52 2.47C4.19 2.82 4 3.36 4 4.03v15.94c0 .67.19 1.21.52 1.56l.07.07L14 12.19v-.38L4.59 2.4l-.07.07Z",
                }),
                createSvgNode("path", {
                    fill: "#00E676",
                    d: "M16.95 9.18 6.05 2.54c-.63-.38-1.19-.35-1.53 0L13.98 12l2.97-2.82Z",
                }),
                createSvgNode("path", {
                    fill: "#FF3D47",
                    d: "M16.95 14.82 13.98 12 4.52 21.46c.34.35.9.38 1.53 0l10.9-6.64Z",
                }),
                createSvgNode("path", {
                    fill: "#FFC400",
                    d: "M16.95 14.82 13.98 12l2.97-2.82 3.35 2.04c.96.59.96 1.55 0 2.14l-3.35 2.04Z",
                })
            );
            break;
        }
        case "gitlab": {
            svg.append(
                createSvgNode("path", {
                    fill: "#E24329",
                    d: "M12 21.22 15.89 9.81H8.11L12 21.22ZM8.11 9.81 6.1 3.66a.52.52 0 0 0-.99 0L3.12 9.81h4.99Zm7.78 0 2.01-6.15a.52.52 0 0 1 .99 0l1.99 6.15h-4.99Z",
                }),
                createSvgNode("path", {
                    fill: "#FC6D26",
                    d: "M12 21.22 8.11 9.81H3.12L12 21.22Zm0 0 3.89-11.41h4.99L12 21.22Z",
                }),
                createSvgNode("path", {
                    fill: "#FCA326",
                    d: "M3.12 9.81 2.05 13.11a1.04 1.04 0 0 0 .38 1.16L12 21.22 3.12 9.81Zm17.76 0 1.07 3.3a1.04 1.04 0 0 1-.38 1.16L12 21.22l8.88-11.41Z",
                })
            );
            break;
        }
        case "gitea": {
            svg.append(
                createSvgNode("rect", {
                    x: 7.5,
                    y: 8.2,
                    width: 8.2,
                    height: 9.6,
                    rx: 2,
                    fill: "#FFFFFF",
                }),
                createSvgNode("path", {
                    fill: "#609926",
                    "fill-rule": "evenodd",
                    d: "M4 6h12a1 1 0 0 1 1 1v1h1.75A3.25 3.25 0 0 1 22 11.25c0 1.66-1.24 3.03-2.84 3.23A6.5 6.5 0 0 1 12.75 20H8.25A6.25 6.25 0 0 1 2 13.75V8a2 2 0 0 1 2-2Zm13 3.5v3.25a1.75 1.75 0 0 0 3.5-1.5c0-.97-.78-1.75-1.75-1.75H17ZM9.5 9a1.25 1.25 0 1 0 0 2.5A1.25 1.25 0 0 0 9.5 9Zm0 3.2v3.3a1.25 1.25 0 1 0 1.5 0v-1.2c1.4-.15 2.5-1.12 2.5-2.55a1.25 1.25 0 1 0-1.5 0c0 .6-.54 1.05-1.25 1.05H9.5v-.6Z",
                })
            );
            break;
        }
        case "codeberg": {
            svg.append(
                createSvgNode("circle", {
                    cx: 12,
                    cy: 12,
                    r: 9.6,
                    fill: "#FFFFFF",
                }),
                createSvgNode("path", {
                    fill: "#2185D0",
                    "fill-rule": "evenodd",
                    d: "M12 2a10 10 0 1 0 8.83 14.7L12.74 6.26a.93.93 0 0 0-1.48 0L3.17 16.7A10 10 0 0 0 12 2Zm0 4.9 6.24 10.67A8.1 8.1 0 0 1 12 20.1a8.1 8.1 0 0 1-6.24-2.53L12 6.9Z",
                })
            );
            break;
        }
        case "itch": {
            svg.append(
                createSvgNode("rect", {
                    x: 5.5,
                    y: 14,
                    width: 13,
                    height: 6,
                    rx: 1,
                    fill: "#FFFFFF",
                }),
                createSvgNode("path", {
                    fill: "#FA5C5C",
                    "fill-rule": "evenodd",
                    d: "M4.1 3.2A1.7 1.7 0 0 0 2.5 4.4L1.55 7.45A2.75 2.75 0 0 0 4.18 11c.97 0 1.82-.5 2.3-1.26a2.7 2.7 0 0 0 4.54 0 2.7 2.7 0 0 0 4.54 0A2.74 2.74 0 0 0 19.82 11a2.75 2.75 0 0 0 2.63-3.55L21.5 4.4a1.7 1.7 0 0 0-1.6-1.2H4.1Zm-.1 9.5V19a1.8 1.8 0 0 0 1.8 1.8h12.4A1.8 1.8 0 0 0 20 19v-6.3a3.9 3.9 0 0 1-2.5-.9 3.9 3.9 0 0 1-5.5 0 3.9 3.9 0 0 1-5.5 0 3.9 3.9 0 0 1-2.5.9Zm4.4 2.3h2.1v1.7h3V15h2.1v1.7h1.4v1.7h-1.4v1.1h-2.1v-1.1h-3v1.1H8.4v-1.1H7v-1.7h1.4V15Z",
                })
            );
            break;
        }
        case "reddit": {
            svg.append(
                createSvgNode("circle", {
                    cx: 12,
                    cy: 12,
                    r: 9.6,
                    fill: "#FFFFFF",
                }),
                createSvgNode("path", {
                    fill: "#FF4500",
                    "fill-rule": "evenodd",
                    d: "M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm4.65 4.88a1.25 1.25 0 1 1-1.24 1.43l-2.06-.44-.67 3.1c1.7.08 3.22.6 4.35 1.38a1.65 1.65 0 0 1 2.29 2.37c.05.23.08.47.08.71 0 2.6-3.03 4.7-6.77 4.7-3.74 0-6.77-2.1-6.77-4.7 0-.25.03-.5.09-.73a1.65 1.65 0 0 1 2.26-2.36c1.11-.77 2.62-1.28 4.3-1.36l.77-3.6a.55.55 0 0 1 .65-.42l2.58.55c.17-.55.69-.95 1.3-.95a1.25 1.25 0 0 1-.16 2.5ZM9.65 14.3a1.15 1.15 0 1 0 0 2.3 1.15 1.15 0 0 0 0-2.3Zm4.7 0a1.15 1.15 0 1 0 0 2.3 1.15 1.15 0 0 0 0-2.3Zm-4.63 3.74a.5.5 0 0 1 .7-.04c.49.42 1.18.65 1.58.65.4 0 1.09-.23 1.58-.65a.5.5 0 1 1 .66.75c-.66.58-1.54.9-2.24.9s-1.58-.32-2.24-.9a.5.5 0 0 1-.04-.71Z",
                })
            );
            break;
        }
        case "youtube": {
            svg.append(
                createSvgNode("path", {
                    fill: "#FF0000",
                    d: "M21.58 7.19a2.76 2.76 0 0 0-1.94-1.95C17.93 4.78 12 4.78 12 4.78s-5.93 0-7.64.46A2.76 2.76 0 0 0 2.42 7.2 28.9 28.9 0 0 0 2 12a28.9 28.9 0 0 0 .42 4.81 2.76 2.76 0 0 0 1.94 1.95c1.71.46 7.64.46 7.64.46s5.93 0 7.64-.46a2.76 2.76 0 0 0 1.94-1.95A28.9 28.9 0 0 0 22 12a28.9 28.9 0 0 0-.42-4.81Z",
                }),
                createSvgNode("path", {
                    fill: "#FFFFFF",
                    d: "M10 15.05V8.95L15.3 12 10 15.05Z",
                })
            );
            break;
        }
        case "fdroid": {
            svg.append(
                createSvgNode("circle", {
                    cx: 9,
                    cy: 9,
                    r: 1.05,
                    fill: "#FFFFFF",
                }),
                createSvgNode("circle", {
                    cx: 15,
                    cy: 9,
                    r: 1.05,
                    fill: "#FFFFFF",
                }),
                createSvgNode("path", {
                    fill: "#8BC34A",
                    "fill-rule": "evenodd",
                    d: "M5.3 3.5a.8.8 0 0 1 1.13.06L8.2 5.55A7.6 7.6 0 0 1 12 4.6c1.38 0 2.67.34 3.8.95l1.77-1.99a.8.8 0 1 1 1.2 1.06l-1.56 1.76A6.5 6.5 0 0 1 19 10.6H5c0-1.63.67-3.1 1.79-4.22L5.23 4.62a.8.8 0 0 1 .07-1.12ZM9 8.1a.9.9 0 1 0 0 1.8.9.9 0 0 0 0-1.8Zm6 0a.9.9 0 1 0 0 1.8.9.9 0 0 0 0-1.8Z",
                }),
                createSvgNode("path", {
                    fill: "#1976D2",
                    d: "M5 12h14v5.8A2.2 2.2 0 0 1 16.8 20H7.2A2.2 2.2 0 0 1 5 17.8V12Z",
                }),
                createSvgNode("circle", {
                    cx: 12,
                    cy: 16.1,
                    r: 2.3,
                    fill: "none",
                    stroke: "#FFFFFF",
                    "stroke-width": 1.35,
                }),
                createSvgNode("circle", {
                    cx: 12,
                    cy: 16.1,
                    r: 0.9,
                    fill: "#FFFFFF",
                })
            );
            break;
        }
        case "gamejolt": {
            svg.append(
                createSvgNode("rect", {
                    x: 2.5,
                    y: 2.5,
                    width: 19,
                    height: 19,
                    rx: 4.5,
                    fill: "#191B1C",
                    stroke: "#2F7F6F",
                    "stroke-width": 1.2,
                }),
                createSvgNode("path", {
                    fill: "#CCFF00",
                    transform: "translate(3.6 3.6) scale(0.7)",
                    d: "M6 3h12v3h-4v3h5l-7 12v-7H7l3-6H6V3Z",
                })
            );
            break;
        }
        case "gdrive": {
            svg.append(
                createSvgNode("path", {
                    fill: "#FFBA00",
                    d: "M8.8 3.5h6.4l6.2 10.7H15L8.8 3.5Z",
                }),
                createSvgNode("path", {
                    fill: "#2684FC",
                    d: "M5.8 19.5h12.4l3.2-5.3H8.9l-3.1 5.3Z",
                }),
                createSvgNode("path", {
                    fill: "#00AC47",
                    d: "M8.8 3.5 2.6 14.2l3.2 5.3 6.1-10.6L8.8 3.5Z",
                })
            );
            break;
        }
        case "mediafire": {
            svg.append(
                createSvgNode("path", {
                    fill: "#0070F3",
                    d: "M12.6 3.2c2.1 2.6 5.9 5.5 5.9 10.1a6.5 6.5 0 1 1-13 0c0-2.4 1.2-4.6 2.8-6.4-.2 1.8.6 3.1 1.8 3.7-.3-2.4.7-5 2.5-7.4Z",
                }),
                createSvgNode("path", {
                    fill: "#38BDF8",
                    d: "M12.3 9.5c1.5 1.8 3.3 3.4 3.3 6.1a3.6 3.6 0 1 1-7.2 0c0-1.4.7-2.8 1.6-3.8-.1 1 .4 1.7 1 2-.1-1.3.4-2.8 1.3-4.3Z",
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
                    x: 2.2,
                    y: 3.6,
                    width: 19.6,
                    height: 16.8,
                    rx: 3.8,
                    fill: "#0072BC",
                }),
                createSvgNode("path", {
                    fill: "#FFFFFF",
                    d: "M9.8 7.6H8.2L5.1 12.8v1.5h3.6v2.1h1.7v-2.1h1v-1.5h-1V7.6Zm-1.1 5.2H6.8l1.9-3.2v3.2Zm4.1-5.2v8.8h1.7v-3.1h1.4c1.6 0 2.7-1.1 2.7-2.8 0-1.8-1.1-2.9-2.7-2.9h-3.1Zm1.7 1.5h1.2c.8 0 1.3.5 1.3 1.4 0 .8-.5 1.3-1.3 1.3h-1.2V9.1Z",
                })
            );
            break;
        }
        case "androidoyun": {
            // AndroidOyun.club — Bugdroid dome silhouette + club gamepad badge
            svg.append(
                createSvgNode("path", {
                    fill: "currentColor",
                    "fill-rule": "evenodd",
                    d: "M7.15 4.2a.7.7 0 0 1 .98.18l1.2 1.8A7.6 7.6 0 0 1 12 5.7c.95 0 1.86.17 2.67.48l1.2-1.8a.7.7 0 1 1 1.16.78l-1.08 1.62A6.9 6.9 0 0 1 19.2 12v1.2H4.8V12a6.9 6.9 0 0 1 3.25-5.22L6.97 5.16a.7.7 0 0 1 .18-.96ZM9.2 9.4a.85.85 0 1 0 0 1.7.85.85 0 0 0 0-1.7Zm5.6 0a.85.85 0 1 0 0 1.7.85.85 0 0 0 0-1.7ZM4.8 14.7h14.4v1.8a4 4 0 0 1-4 4H8.8a4 4 0 0 1-4-4v-1.8Zm3.4 1.3v1.1H7.1v1.2h1.1v1.1h1.2v-1.1h1.1v-1.2H9.4V16H8.2Zm6.6.7a.85.85 0 1 0 0 1.7.85.85 0 0 0 0-1.7Zm1.8 1.2a.85.85 0 1 0 0 1.7.85.85 0 0 0 0-1.7Z",
                })
            );
            break;
        }
        case "apkvision": {
            // APKVision — stylized Vision eye contour with crisp V-iris aperture
            svg.append(
                createSvgNode("path", {
                    fill: "currentColor",
                    "fill-rule": "evenodd",
                    d: "M12 5C6.8 5 2.73 8.11 1.5 12c1.23 3.89 5.3 7 10.5 7s9.27-3.11 10.5-7C21.27 8.11 17.2 5 12 5Zm0 11.8c-3.9 0-7.07-2.08-8.32-4.8C4.93 9.28 8.1 7.2 12 7.2s7.07 2.08 8.32 4.8c-1.25 2.72-4.42 4.8-8.32 4.8Zm-3.1-7.4 3.1 5.6 3.1-5.6h-1.85L12 11.75 10.75 9.4H8.9Z",
                })
            );
            break;
        }
        case "apk": {
            // Colored Android APK file download badge
            svg.append(
                createSvgNode("path", {
                    fill: "#2BB673",
                    d: "M6.5 3.2A2.3 2.3 0 0 0 4.2 5.5v13a2.3 2.3 0 0 0 2.3 2.3h11a2.3 2.3 0 0 0 2.3-2.3V8.4a1.4 1.4 0 0 0-.41-.99l-3.8-3.8a1.4 1.4 0 0 0-.99-.41H6.5Z",
                }),
                createSvgNode("path", {
                    fill: "#A7F3D0",
                    d: "M14.6 3.2v4.3c0 .5.4.9.9.9h4.3a1.4 1.4 0 0 0-.41-.99l-3.8-3.8a1.4 1.4 0 0 0-.99-.41Z",
                }),
                createSvgNode("path", {
                    fill: "#FFFFFF",
                    d: "M12 10.5a.85.85 0 0 1 .85.85v3.5l1.35-1.35a.85.85 0 1 1 1.2 1.2l-2.8 2.8a.85.85 0 0 1-1.2 0l-2.8-2.8a.85.85 0 1 1 1.2-1.2l1.35 1.35v-3.5A.85.85 0 0 1 12 10.5Z",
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
                    r: 9.25,
                    fill: "none",
                    stroke: "currentColor",
                    "stroke-width": 1.8,
                }),
                createSvgNode("ellipse", {
                    cx: 12,
                    cy: 12,
                    rx: 4.1,
                    ry: 9.25,
                    fill: "none",
                    stroke: "currentColor",
                    "stroke-width": 1.65,
                }),
                createSvgNode("line", {
                    x1: 2.95,
                    y1: 12,
                    x2: 21.05,
                    y2: 12,
                    stroke: "currentColor",
                    "stroke-width": 1.65,
                }),
                createSvgNode("path", {
                    d: "M4.55 7.75c2.2 1.15 4.78 1.75 7.45 1.75s5.25-.6 7.45-1.75M4.55 16.25c2.2-1.15 4.78-1.75 7.45-1.75s5.25.6 7.45 1.75",
                    fill: "none",
                    stroke: "currentColor",
                    "stroke-width": 1.45,
                    "stroke-linecap": "round",
                })
            );
            break;
        }
    }
}

const GITHUB_NON_REPO_OWNERS = new Set([
    "about",
    "apps",
    "collections",
    "contact",
    "enterprise",
    "events",
    "explore",
    "features",
    "login",
    "marketplace",
    "new",
    "notifications",
    "orgs",
    "pricing",
    "search",
    "security",
    "settings",
    "signup",
    "sponsors",
    "topics",
    "trending",
]);

export function extractGitHubRepoUrl(rawUrl) {
    const valid = getValidHttpUrl(rawUrl);
    if (!valid) return "";
    let parsed = null;
    try {
        parsed = new URL(valid);
    } catch {
        return "";
    }
    const host = parsed.hostname.toLowerCase();
    if (host !== "github.com" && host !== "www.github.com") {
        return "";
    }
    const segments = parsed.pathname.split("/").filter(Boolean);
    if (segments.length < 2) return "";
    const owner = segments[0];
    const repo = segments[1].replace(/\.git$/i, "");
    if (!owner || !repo || GITHUB_NON_REPO_OWNERS.has(owner.toLowerCase())) {
        return "";
    }
    return `https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
}

export function buildObtainiumUrl(rawUrl) {
    const repoUrl = extractGitHubRepoUrl(rawUrl);
    if (!repoUrl) return "";
    return `obtainium://add/${repoUrl}`;
}

export function createObtainiumIcon(size = 16) {
    const svg = createSvgNode("svg", {
        class: "port-obtainium-icon",
        width: size,
        height: size,
        viewBox: "68.3 96.1 62 62",
        fill: "none",
        "aria-hidden": "true",
    });
    svg.append(
        createSvgNode("path", {
            fill: "currentColor",
            d: "m 109.8808,153.22596 c -0.73146,-0.38777 -5.00657,-2.75679 -25.032416,-13.87149 -5.57273,-3.09297 -10.93823,-6.06723 -11.92332,-6.60948 -2.23728,-1.23152 -2.58105,-1.53456 -2.58105,-2.27528 0,-0.3879 0.89293,-2.87231 2.98561,-8.30689 1.64209,-4.2644 3.09426,-8.0014 3.22705,-8.30444 0.3024,-0.69008 0.78972,-1.27621 1.26573,-1.52236 0.44558,-0.23042 11.58052,-4.29685 12.14814,-4.43644 0.61355,-0.1509 1.1428,0.13977 1.45487,0.79901 0.14976,0.31638 0.77213,1.94934 1.38303,3.6288 0.6109,1.67945 1.52036,4.16275 2.02104,5.51844 1.14709,3.10604 1.18992,3.54589 0.3912,4.01771 -0.2117,0.12505 -1.58874,0.66539 -3.06009,1.20075 -1.47136,0.53536 -2.87533,1.08982 -3.11993,1.23213 -0.56422,0.32826 -0.64913,0.83523 -0.20815,1.24273 0.17523,0.16193 3.00434,1.77571 6.28691,3.58618 9.174936,5.06035 8.665596,4.83136 9.277626,4.17097 0.29987,-0.32356 5.78141,-14.266 6.09596,-15.50521 0.1344,-0.5295 0.11969,-0.60308 -0.16695,-0.83519 -0.39165,-0.31714 -0.335,-0.33071 -3.93797,0.9431 -3.56937,1.26192 -3.90926,1.28864 -4.38744,0.34488 -0.25108,-0.49556 -4.095796,-11.05481 -4.334456,-11.90432 -0.15438,-0.5495 0.0344,-1.0717 0.49701,-1.37482 0.19228,-0.12598 2.990116,-1.19935 6.217406,-2.38526 4.78924,-1.75986 6.0081,-2.15842 6.63117,-2.16837 0.8037,-0.0128 0.90917,0.0424 15.64514,8.19599 1.02104,0.56495 1.56579,1.15961 1.56579,1.70925 0,0.21814 -3.6538,9.91011 -8.11957,21.53771 -6.2982,16.39877 -8.19916,21.21114 -8.4744,21.45338 -0.46789,0.41179 -0.8512,0.39392 -1.74794,-0.0815 z",
        })
    );
    return svg;
}

export function createSourceIcon(sourceKey, size = 14) {
    const normalized = SOURCE_META[sourceKey] ? sourceKey : "web";

    if (normalized === "shadowhub") {
        const img = document.createElement("img");
        img.className = "port-source-icon port-source-icon--image";
        img.src = SHADOWHUB_ICON_URL;
        img.width = size;
        img.height = size;
        img.alt = "";
        img.decoding = "async";
        img.setAttribute("aria-hidden", "true");
        img.dataset.source = "shadowhub";
        return img;
    }

    if (normalized === "apkvision") {
        const img = document.createElement("img");
        img.className = "port-source-icon port-source-icon--image";
        img.src = APKVISION_ICON_DATA_URI;
        img.width = size;
        img.height = size;
        img.alt = "";
        img.decoding = "async";
        img.setAttribute("aria-hidden", "true");
        img.dataset.source = "apkvision";
        return img;
    }

    if (normalized === "androidoyun") {
        const img = document.createElement("img");
        img.className = "port-source-icon port-source-icon--image";
        img.src = ANDROIDOYUN_ICON_DATA_URI;
        img.width = size;
        img.height = size;
        img.alt = "";
        img.decoding = "async";
        img.setAttribute("aria-hidden", "true");
        img.dataset.source = "androidoyun";
        return img;
    }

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
