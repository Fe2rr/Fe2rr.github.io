/*
 * NAPL — PLATFORM / CONSOLE VECTOR LOGOS
 *
 * Crisp geometric SVG console emblems adapted to currentColor.
 */

import { normalizeText } from "../lib/helpers.js";

const SVG_NS = "http://www.w3.org/2000/svg";

function createSvgNode(tag, attrs = {}) {
    const el = document.createElementNS(SVG_NS, tag);
    for (const [key, value] of Object.entries(attrs)) {
        el.setAttribute(key, String(value));
    }
    return el;
}

export function resolvePlatformIconKey(platform) {
    const key = normalizeText(platform).replace(/\s+/g, " ").trim();
    if (!key) return "generic";

    if (key.includes("multi")) return "multi";
    if (key.includes("android")) return "android";
    if (
        key === "ios" ||
        key.includes("apple") ||
        key.includes("iphone") ||
        key.includes("ipad")
    ) {
        return "ios";
    }
    if (key.includes("switch")) return "switch";
    if (key.includes("wii u") || key === "wiiu") return "wiiu";
    if (key.includes("wii")) return "wii";
    if (key.includes("gamecube") || key === "gc") return "gamecube";
    if (key.includes("nintendo 64") || /\bn64\b/.test(key)) return "n64";
    if (key.includes("super nintendo") || key === "snes") return "snes";
    if (key.includes("nintendo entertainment system") || key === "nes") {
        return "nes";
    }
    if (
        key.includes("gameboy advance") ||
        key.includes("game boy advance") ||
        key === "gba"
    ) {
        return "gba";
    }
    if (
        key.includes("game boy") ||
        key.includes("gameboy") ||
        key === "gb" ||
        key === "gbc"
    ) {
        return "gameboy";
    }
    if (
        key.includes("3ds") ||
        key.includes("nintendo ds") ||
        key === "nds" ||
        key === "ds"
    ) {
        return "ds";
    }
    if (key.includes("dreamcast")) return "dreamcast";
    if (key.includes("saturn")) return "saturn";
    if (key.includes("mega drive") || key.includes("genesis") || key.includes("sega")) {
        return "megadrive";
    }
    if (key.includes("vita")) return "psvita";
    if (key.includes("portable") || key === "psp") return "psp";
    if (key.includes("playstation") || /\bps[1-5]\b/.test(key)) {
        return "playstation";
    }
    if (key.includes("xbox")) return "xbox";
    if (key.includes("shield") || key.includes("nvidia")) return "shield";
    if (
        key === "dos" ||
        key === "msdos" ||
        key === "ms-dos" ||
        key.includes("ms-dos")
    ) {
        return "dos";
    }
    if (
        key === "pc" ||
        key === "desktop" ||
        key.startsWith("pc ") ||
        key.startsWith("pc (") ||
        key.includes("windows") ||
        key.includes("linux") ||
        key === "mac" ||
        key.startsWith("mac ") ||
        key.includes("macos")
    ) {
        return "pc";
    }
    if (
        key === "java" ||
        key === "mobile" ||
        key.startsWith("java ") ||
        key.includes("j2me")
    ) {
        return "java";
    }

    return "generic";
}

function appendIconShapes(svg, iconKey) {
    switch (iconKey) {
        case "switch": {
            // Iconic paired Joy-Con silhouette: solid left controller + framed right controller
            svg.append(
                createSvgNode("path", {
                    "fill-rule": "evenodd",
                    fill: "currentColor",
                    d: "M7.2 3h2.6c.55 0 1 .45 1 1v16c0 .55-.45 1-1 1H7.2A4.2 4.2 0 0 1 3 16.8V7.2A4.2 4.2 0 0 1 7.2 3Zm-.25 4.2a1.55 1.55 0 1 0 0 3.1 1.55 1.55 0 0 0 0-3.1Z",
                }),
                createSvgNode("path", {
                    "fill-rule": "evenodd",
                    fill: "currentColor",
                    d: "M14.2 3h2.6A4.2 4.2 0 0 1 21 7.2v9.6a4.2 4.2 0 0 1-4.2 4.2h-2.6c-.55 0-1-.45-1-1V4c0-.55.45-1 1-1Zm1 2v14h1.6A2.2 2.2 0 0 0 19 16.8V7.2A2.2 2.2 0 0 0 16.8 5h-1.6Z",
                }),
                createSvgNode("circle", {
                    cx: "16.9",
                    cy: "14.4",
                    r: "1.6",
                    fill: "currentColor",
                })
            );
            break;
        }
        case "gamecube": {
            // Isometric G-cube outer ribbon + solid center cube
            svg.append(
                createSvgNode("path", {
                    fill: "none",
                    stroke: "currentColor",
                    "stroke-width": "2.25",
                    "stroke-linecap": "round",
                    "stroke-linejoin": "round",
                    d: "M19.3 8.1 12 3.8 4.7 8.1v7.8L12 20.2l7.3-4.3v-3.8H15",
                }),
                createSvgNode("path", {
                    fill: "currentColor",
                    d: "M12 8.2 15.4 10.15v3.7L12 15.8l-3.4-1.95v-3.7Z",
                })
            );
            break;
        }
        case "n64": {
            // Solid three-prong N64 controller silhouette with center analog & button cutouts
            svg.append(
                createSvgNode("path", {
                    "fill-rule": "evenodd",
                    fill: "currentColor",
                    d: "M12 4.5c4.7 0 8.2 1.75 8.2 4.7 0 1.45-.5 2.75-.95 4.2-.35 1.15-.65 2.2-.9 3.6-.3 1.5-1.15 2.5-2.05 2.5-.85 0-1.4-.8-1.7-2.2l-.45-2.05c-.2-.95-.65-1.45-2.15-1.45s-1.95.5-2.15 1.45l-.45 2.05c-.3 1.4-.85 2.2-1.7 2.2-.9 0-1.75-1-2.05-2.5-.25-1.4-.55-2.45-.9-3.6-.45-1.45-.95-2.75-.95-4.2 0-2.95 3.5-4.7 8.2-4.7ZM7.25 7.45v1.3h-1.3v1.1h1.3v1.3h1.1v-1.3h1.3v-1.1h-1.3v-1.3h-1.1ZM12 9.9a1.45 1.45 0 1 0 0 2.9 1.45 1.45 0 0 0 0-2.9Zm4.4-2.2a.95.95 0 1 0 0 1.9.95.95 0 0 0 0-1.9Zm1.5 1.85a.95.95 0 1 0 0 1.9.95.95 0 0 0 0-1.9Z",
                })
            );
            break;
        }
        case "nes": {
            // Solid classic rectangular NES pad with cutout D-pad, Select/Start, and A/B buttons
            svg.append(
                createSvgNode("path", {
                    "fill-rule": "evenodd",
                    fill: "currentColor",
                    d: "M3.8 6.2h16.4A1.8 1.8 0 0 1 22 8v8a1.8 1.8 0 0 1-1.8 1.8H3.8A1.8 1.8 0 0 1 2 16V8a1.8 1.8 0 0 1 1.8-1.8Zm2.45 3.25v1.7H4.55v1.7h1.7v1.7h1.7v-1.7h1.7v-1.7h-1.7v-1.7h-1.7Zm4.25 4.05h3v1.2h-3v-1.2Zm5.25-2.6a1.3 1.3 0 1 0 0 2.6 1.3 1.3 0 0 0 0-2.6Zm3.05 0a1.3 1.3 0 1 0 0 2.6 1.3 1.3 0 0 0 0-2.6Z",
                })
            );
            break;
        }
        case "snes": {
            // Solid dual-wing SNES pad silhouette with cutout D-pad and 4 diamond face buttons
            svg.append(
                createSvgNode("path", {
                    "fill-rule": "evenodd",
                    fill: "currentColor",
                    d: "M7.2 6.6h9.6a5.4 5.4 0 0 1 0 10.8c-1.55 0-2.55-.8-4.8-.8s-3.25.8-4.8.8a5.4 5.4 0 0 1 0-10.8Zm-.75 2.95v1.6h-1.6v1.7h1.6v1.6h1.7v-1.6h1.6v-1.7h-1.6v-1.6h-1.7Zm10.25-.2a1.05 1.05 0 1 0 0 2.1 1.05 1.05 0 0 0 0-2.1Zm0 3.2a1.05 1.05 0 1 0 0 2.1 1.05 1.05 0 0 0 0-2.1Zm-1.8-1.6a1.05 1.05 0 1 0 0 2.1 1.05 1.05 0 0 0 0-2.1Zm3.6 0a1.05 1.05 0 1 0 0 2.1 1.05 1.05 0 0 0 0-2.1Z",
                })
            );
            break;
        }
        case "wii": {
            // Solid upright Wii Remote silhouette with cutout D-pad, A button & home bar
            svg.append(
                createSvgNode("path", {
                    "fill-rule": "evenodd",
                    fill: "currentColor",
                    d: "M9 2.4h6a1.8 1.8 0 0 1 1.8 1.8v15.6a1.8 1.8 0 0 1-1.8 1.8H9a1.8 1.8 0 0 1-1.8-1.8V4.2A1.8 1.8 0 0 1 9 2.4Zm2.25 3.1v1.45H9.8v1.5h1.45V9.9h1.5V8.45h1.45v-1.5h-1.45V5.5h-1.5Zm.75 5.45a1.4 1.4 0 1 0 0 2.8 1.4 1.4 0 0 0 0-2.8Zm-1 4.65h2v1.1h-2v-1.1Zm1 2.25a.95.95 0 1 0 0 1.9.95.95 0 0 0 0-1.9Z",
                })
            );
            break;
        }
        case "wiiu": {
            // Solid Wii U GamePad with cutout widescreen + dual thumbstick dots
            svg.append(
                createSvgNode("path", {
                    "fill-rule": "evenodd",
                    fill: "currentColor",
                    d: "M5.2 5.4h13.6A3.2 3.2 0 0 1 22 8.6v6.8a3.2 3.2 0 0 1-3.2 3.2H5.2A3.2 3.2 0 0 1 2 15.4V8.6a3.2 3.2 0 0 1 3.2-3.2ZM7.4 8a.8.8 0 0 0-.8.8v6.4c0 .44.36.8.8.8h9.2a.8.8 0 0 0 .8-.8V8.8a.8.8 0 0 0-.8-.8H7.4ZM4.5 9.1a1.25 1.25 0 1 0 0 2.5 1.25 1.25 0 0 0 0-2.5Zm15 0a1.25 1.25 0 1 0 0 2.5 1.25 1.25 0 0 0 0-2.5Z",
                })
            );
            break;
        }
        case "gameboy": {
            // Solid vertical Game Boy shell with cutout screen, D-pad & angled A/B buttons
            svg.append(
                createSvgNode("path", {
                    "fill-rule": "evenodd",
                    fill: "currentColor",
                    d: "M7.4 2.4h9.2a1.8 1.8 0 0 1 1.8 1.8v14.1c0 1.8-1.45 3.3-3.3 3.3H7.4a1.8 1.8 0 0 1-1.8-1.8V4.2a1.8 1.8 0 0 1 1.8-1.8Zm.9 2.3a.6.6 0 0 0-.6.6v5.3c0 .33.27.6.6.6h7.4a.6.6 0 0 0 .6-.6V5.3a.6.6 0 0 0-.6-.6H8.3Zm.65 8.5v1.35H7.6v1.4h1.35v1.35h1.4v-1.35h1.35v-1.4h-1.35V13.2h-1.4Zm6.35.3a1.05 1.05 0 1 0 0 2.1 1.05 1.05 0 0 0 0-2.1Zm-1.95 1.85a1.05 1.05 0 1 0 0 2.1 1.05 1.05 0 0 0 0-2.1Z",
                })
            );
            break;
        }
        case "gba": {
            // Solid horizontal GBA silhouette with cutout landscape screen, D-pad & A/B buttons
            svg.append(
                createSvgNode("path", {
                    "fill-rule": "evenodd",
                    fill: "currentColor",
                    d: "M6.3 5.8h11.4a4.7 4.7 0 0 1 4.5 6.1l-.7 2.4a3 3 0 0 1-2.88 2.15H5.38A3 3 0 0 1 2.5 14.3l-.7-2.4A4.7 4.7 0 0 1 6.3 5.8Zm1.9 2.2a.7.7 0 0 0-.7.7v5c0 .39.31.7.7.7h7.6a.7.7 0 0 0 .7-.7v-5a.7.7 0 0 0-.7-.7H8.2ZM4.45 9.8v1.35H3.1v1.35h1.35v1.35h1.35V12.5h1.35v-1.35H5.8V9.8H4.45Zm14.8.4a1 1 0 1 0 0 2 1 1 0 0 0 0-2Zm-1.2 2.1a1 1 0 1 0 0 2 1 1 0 0 0 0-2Z",
                })
            );
            break;
        }
        case "ds": {
            // Solid dual-screen clamshell silhouette with top + bottom screen cutouts
            svg.append(
                createSvgNode("path", {
                    "fill-rule": "evenodd",
                    fill: "currentColor",
                    d: "M6 2.3h12a1.6 1.6 0 0 1 1.6 1.6v5.7a1.4 1.4 0 0 1-1.4 1.4H5.8a1.4 1.4 0 0 1-1.4-1.4V3.9A1.6 1.6 0 0 1 6 2.3Zm1.25 1.85a.5.5 0 0 0-.5.5v4.1c0 .28.22.5.5.5h9.5a.5.5 0 0 0 .5-.5v-4.1a.5.5 0 0 0-.5-.5h-9.5ZM5.8 12.9h12.4a1.4 1.4 0 0 1 1.4 1.4v5.8a1.6 1.6 0 0 1-1.6 1.6H6a1.6 1.6 0 0 1-1.6-1.6v-5.8a1.4 1.4 0 0 1 1.4-1.4Zm2.4 1.8a.5.5 0 0 0-.5.5v4.1c0 .28.22.5.5.5h7.6a.5.5 0 0 0 .5-.5v-4.1a.5.5 0 0 0-.5-.5H8.2Zm-2.1 1.7a.9.9 0 1 0 0 1.8.9.9 0 0 0 0-1.8Zm11.8 0a.9.9 0 1 0 0 1.8.9.9 0 0 0 0-1.8Z",
                })
            );
            break;
        }
        case "dreamcast": {
            // Bold geometric Dreamcast spiral mark
            svg.append(
                createSvgNode("path", {
                    fill: "none",
                    stroke: "currentColor",
                    "stroke-width": "2.45",
                    "stroke-linecap": "round",
                    d: "M12.2 12c.7-.7 1.7-.35 1.75.6.1 1.55-1.35 2.55-2.85 2.35-2.15-.3-3.45-2.45-2.9-4.55.75-2.85 3.75-4.5 6.6-3.7 3.55.95 5.55 4.7 4.6 8.2-1.15 4.25-5.65 6.6-9.85 5.45-4.8-1.35-7.45-6.5-6.05-11.25",
                })
            );
            break;
        }
        case "saturn": {
            // Bold Saturn sphere + wide angled planetary ring cutout
            svg.append(
                createSvgNode("circle", {
                    cx: "12",
                    cy: "12",
                    r: "5.2",
                    fill: "currentColor",
                }),
                createSvgNode("ellipse", {
                    cx: "12",
                    cy: "12",
                    rx: "10.2",
                    ry: "3.2",
                    transform: "rotate(-26 12 12)",
                    fill: "none",
                    stroke: "currentColor",
                    "stroke-width": "2.1",
                })
            );
            break;
        }
        case "megadrive": {
            // Solid SEGA Mega Drive / Genesis 3-button crescent pad with D-pad & 3 buttons cutout
            svg.append(
                createSvgNode("path", {
                    "fill-rule": "evenodd",
                    fill: "currentColor",
                    d: "M12 6.2c5.4 0 9.6 2.65 9.6 6.85 0 2.95-2.05 4.75-4.45 4.75-1.5 0-2.65-.85-5.15-.85s-3.65.85-5.15.85c-2.4 0-4.45-1.8-4.45-4.75C2.4 8.85 6.6 6.2 12 6.2Zm-4.75 4.1a2.1 2.1 0 1 0 0 4.2 2.1 2.1 0 0 0 0-4.2Zm7.05 1.8a1 1 0 1 0 0 2 1 1 0 0 0 0-2Zm2.05-.9a1 1 0 1 0 0 2 1 1 0 0 0 0-2Zm2.05-.9a1 1 0 1 0 0 2 1 1 0 0 0 0-2Z",
                })
            );
            break;
        }
        case "playstation": {
            // Crisp bold PlayStation 2x2 action emblem (Triangle, Circle, Cross, Square)
            svg.append(
                createSvgNode("path", {
                    fill: "none",
                    stroke: "currentColor",
                    "stroke-width": "2.25",
                    "stroke-linejoin": "round",
                    d: "M7 4.2 10 9.4H4Z",
                }),
                createSvgNode("circle", {
                    cx: "17",
                    cy: "6.8",
                    r: "2.55",
                    fill: "none",
                    stroke: "currentColor",
                    "stroke-width": "2.25",
                }),
                createSvgNode("path", {
                    fill: "none",
                    stroke: "currentColor",
                    "stroke-width": "2.25",
                    "stroke-linecap": "round",
                    d: "m4.6 14.6 4.8 4.8m0-4.8-4.8 4.8",
                }),
                createSvgNode("rect", {
                    x: "14.4",
                    y: "14.4",
                    width: "5.2",
                    height: "5.2",
                    rx: "0.7",
                    fill: "none",
                    stroke: "currentColor",
                    "stroke-width": "2.25",
                })
            );
            break;
        }
        case "psp":
        case "psvita": {
            // Solid pill handheld silhouette with wide screen and control cutouts
            const extraVitaDots =
                iconKey === "psvita"
                    ? "M5.3 13.75a.85.85 0 1 0 0 1.7.85.85 0 0 0 0-1.7Zm13.4 0a.85.85 0 1 0 0 1.7.85.85 0 0 0 0-1.7Z"
                    : "";
            svg.append(
                createSvgNode("path", {
                    "fill-rule": "evenodd",
                    fill: "currentColor",
                    d: `M7.6 6h8.8a6 6 0 0 1 0 12H7.6a6 6 0 0 1 0-12Zm.15 2.15a.7.7 0 0 0-.7.7v6.3c0 .39.31.7.7.7h8.5a.7.7 0 0 0 .7-.7v-6.3a.7.7 0 0 0-.7-.7h-8.5ZM4.7 9.9a1.1 1.1 0 1 0 0 2.2 1.1 1.1 0 0 0 0-2.2Zm14.6 0a1.1 1.1 0 1 0 0 2.2 1.1 1.1 0 0 0 0-2.2Z${extraVitaDots}`,
                })
            );
            break;
        }
        case "xbox": {
            // Solid Xbox sphere with clean negative-space curved X cutout
            svg.append(
                createSvgNode("path", {
                    fill: "currentColor",
                    d: "M12 2.4a9.6 9.6 0 0 0-6.25 2.31c1.82.78 4.24 2.58 6.25 4.4 2.01-1.82 4.43-3.62 6.25-4.4A9.6 9.6 0 0 0 12 2.4Zm7.56 3.74c-1.56.98-3.82 2.86-5.73 4.74 2.66 2.68 4.92 5.73 5.79 7.82a9.6 9.6 0 0 0-.06-12.56ZM4.44 6.14a9.6 9.6 0 0 0-.06 12.56c.87-2.09 3.13-5.14 5.79-7.82-1.91-1.88-4.17-3.76-5.73-4.74ZM12 12.7c-2.32 2.18-4.78 5.08-6.06 7.36a9.6 9.6 0 0 0 12.12 0C16.78 17.78 14.32 14.88 12 12.7Z",
                })
            );
            break;
        }
        case "shield": {
            // Solid geometric Shield crest with negative-space horizontal eye/bolt slash
            svg.append(
                createSvgNode("path", {
                    "fill-rule": "evenodd",
                    fill: "currentColor",
                    d: "M12 2.5 4.2 5.9v5.75c0 4.9 3.32 8.92 7.8 9.95 4.48-1.03 7.8-5.05 7.8-9.95V5.9L12 2.5Zm-4.2 8.95c2.25-2.45 6.15-2.45 8.4 0-2.25 2.45-6.15 2.45-8.4 0Z",
                })
            );
            break;
        }
        case "ios": {
            // Solid Apple mark
            svg.append(
                createSvgNode("path", {
                    fill: "currentColor",
                    d: "M15.6 12.7c0-2.05 1.68-3.05 1.75-3.1-.96-1.4-2.45-1.6-2.96-1.62-1.24-.13-2.45.75-3.08.75-.64 0-1.61-.74-2.66-.72-1.35.02-2.62.8-3.32 2.02-1.43 2.48-.37 6.12 1.01 8.12.69.98 1.5 2.08 2.56 2.04 1.04-.04 1.44-.67 2.7-.67 1.25 0 1.62.67 2.7.65 1.11-.02 1.81-.99 2.48-1.98.8-1.15 1.12-2.28 1.14-2.34-.03-.01-2.32-.89-2.32-3.15Zm-2.06-6.25c.56-.69.94-1.63.84-2.58-.81.04-1.82.55-2.4 1.22-.51.6-.97 1.57-.85 2.49.91.07 1.85-.45 2.41-1.13Z",
                })
            );
            break;
        }
        case "android": {
            // Solid Android dome head with antennas and cutout eyes
            svg.append(
                createSvgNode("path", {
                    "fill-rule": "evenodd",
                    fill: "currentColor",
                    d: "M6.75 7.45a.85.85 0 0 1 1.16.32l1.05 1.83a7.2 7.2 0 0 1 6.08 0l1.05-1.83a.85.85 0 1 1 1.48.84l-.97 1.7A6.95 6.95 0 0 1 19 15.6v.65a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1v-.65a6.95 6.95 0 0 1 2.4-5.29l-.97-1.7a.85.85 0 0 1 .32-1.16ZM9.35 12.6a1.05 1.05 0 1 0 0 2.1 1.05 1.05 0 0 0 0-2.1Zm5.3 0a1.05 1.05 0 1 0 0 2.1 1.05 1.05 0 0 0 0-2.1Z",
                })
            );
            break;
        }
        case "pc": {
            // Crisp desktop monitor silhouette for PC / Desktop
            svg.append(
                createSvgNode("rect", {
                    x: "2.5",
                    y: "3.5",
                    width: "19",
                    height: "13",
                    rx: "2",
                    fill: "none",
                    stroke: "currentColor",
                    "stroke-width": "2.1",
                }),
                createSvgNode("path", {
                    fill: "none",
                    stroke: "currentColor",
                    "stroke-width": "2.1",
                    "stroke-linecap": "round",
                    d: "M8.5 20.5h7M12 16.5v4",
                })
            );
            break;
        }
        case "dos": {
            // Crisp retro command prompt window for MS-DOS
            svg.append(
                createSvgNode("rect", {
                    x: "3",
                    y: "4",
                    width: "18",
                    height: "16",
                    rx: "2",
                    fill: "none",
                    stroke: "currentColor",
                    "stroke-width": "2.1",
                }),
                createSvgNode("path", {
                    fill: "none",
                    stroke: "currentColor",
                    "stroke-width": "2.1",
                    "stroke-linecap": "round",
                    "stroke-linejoin": "round",
                    d: "m7.5 9.5 3 2.8-3 2.8M13 15.1h3.8",
                })
            );
            break;
        }
        case "java": {
            // Clean handheld phone silhouette for Java / J2ME / Mobile
            svg.append(
                createSvgNode("rect", {
                    x: "5.5",
                    y: "2.5",
                    width: "13",
                    height: "19",
                    rx: "2.4",
                    fill: "none",
                    stroke: "currentColor",
                    "stroke-width": "2.1",
                }),
                createSvgNode("circle", {
                    cx: "12",
                    cy: "17.7",
                    r: "1.1",
                    fill: "currentColor",
                })
            );
            break;
        }
        case "multi": {
            // Crisp 2x2 solid collection tiles for Multi-Game Apps
            svg.append(
                createSvgNode("rect", { x: "3.5", y: "3.5", width: "7.3", height: "7.3", rx: "1.8", fill: "currentColor" }),
                createSvgNode("rect", { x: "13.2", y: "3.5", width: "7.3", height: "7.3", rx: "1.8", fill: "currentColor" }),
                createSvgNode("rect", { x: "3.5", y: "13.2", width: "7.3", height: "7.3", rx: "1.8", fill: "currentColor" }),
                createSvgNode("rect", { x: "13.2", y: "13.2", width: "7.3", height: "7.3", rx: "1.8", fill: "currentColor" })
            );
            break;
        }
        default: {
            // Solid modern controller silhouette with cutout D-pad and face buttons
            svg.append(
                createSvgNode("path", {
                    "fill-rule": "evenodd",
                    fill: "currentColor",
                    d: "M6.5 7.4h11a4.2 4.2 0 0 1 4.1 5.05l-.65 3.1a2.6 2.6 0 0 1-4.4 1.3l-1.6-1.65H9.05l-1.6 1.65a2.6 2.6 0 0 1-4.4-1.3l-.65-3.1A4.2 4.2 0 0 1 6.5 7.4Zm.2 2.45v1.35H5.35v1.35H6.7v1.35h1.35v-1.35H9.4V11.2H8.05V9.85H6.7Zm9.1.5a1 1 0 1 0 0 2 1 1 0 0 0 0-2Zm2.1 1.85a1 1 0 1 0 0 2 1 1 0 0 0 0-2Z",
                })
            );
            break;
        }
    }
}

export function createPlatformIcon(platform) {
    const iconKey = resolvePlatformIconKey(platform);
    const svg = createSvgNode("svg", {
        class: `game-summary-platform-icon is-${iconKey}`,
        viewBox: "0 0 24 24",
        width: "18",
        height: "18",
        fill: "none",
        "aria-hidden": "true",
    });
    appendIconShapes(svg, iconKey);
    return svg;
}
