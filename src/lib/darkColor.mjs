/**
 * Dark-mode twins of the app's light colours. Shared by
 * scripts/theme-colors.mjs (which writes src/app/theme-dark.css for the
 * stylesheets) and the chart wrapper (charts draw on canvas, so CSS
 * variables can't reach them).
 */
// OKLab / OKLCH

const srgbToLinear = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const linearToSrgb = (c) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);

export function rgbToOklch([r, g, b]) {
    const [lr, lg, lb] = [r, g, b].map((v) => srgbToLinear(v / 255));
    const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
    const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
    const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
    const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
    const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
    const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
    return [L, Math.hypot(A, B), Math.atan2(B, A)];
}

function oklchToRgb([L, C, H]) {
    const A = C * Math.cos(H);
    const B = C * Math.sin(H);
    const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
    const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
    const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
    const rgb = [
        4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
        -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
        -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
    ];
    return rgb.map((v) => Math.round(Math.min(1, Math.max(0, linearToSrgb(Math.max(0, v)))) * 255));
}

/** The dark-mode twin of a colour. */
export function darkOf(rgb) {
    let [L, C, H] = rgbToOklch(rgb);
    let D;
    if (L >= 0.995) D = 0.225; // white cards sit just above the page
    else if (L >= 0.85) D = 0.185 + (0.99 - Math.min(L, 0.99)) * 1.6; // page, hovers, borders
    else D = 0.97 - 0.55 * (L / 0.85) ** 2; // text: navy -> 0.94, grey -> 0.74
    // Saturated accents (brand blue, reds, greens) keep their lightness,
    // brightened a little so they read on dark backgrounds.
    if (L < 0.85) {
        const w = Math.min(1, Math.max(0, (C - 0.06) / 0.08));
        D = D * (1 - w) + Math.max(L, 0.66) * w;
    }
    if (D > 0.7 && C < 0.06) C = Math.min(C, 0.018); // light text: barely tinted
    if (D < 0.4) {
        if (C < 0.009) {
            // Neutral surfaces get the same cool slate tint as the light theme.
            C = 0.014;
            H = (262 * Math.PI) / 180;
        } else {
            // Pale tints (alert boxes, badges) keep their hue; strong ones are
            // toned down because deep saturated fills look neon.
            C = Math.min(0.05, Math.max(0.025, C * 1.6));
        }
    }
    return oklchToRgb([D, C, H]);
}


const hex2 = (n) => n.toString(16).padStart(2, "0");

export function parseColour(text) {
    // Also accepts the space-separated form: rgb(16 24 32 / 5%).
    const t = text
        .toLowerCase()
        .trim()
        .replace(/\s*\/\s*/g, ",")
        .replace(/(\d)\s+(?=[\d.])/g, "$1,")
        .replace(/\s+/g, "");
    let m = t.match(/^#([0-9a-f]{3,8})$/);
    if (m) {
        let h = m[1];
        if (h.length === 3 || h.length === 4) h = [...h].map((c) => c + c).join("");
        if (h.length !== 6 && h.length !== 8) return null;
        const rgb = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
        const a = h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1;
        return { rgb, a };
    }
    m = t.match(/^rgba?\(([\d.]+),([\d.]+),([\d.]+)(?:,([\d.]+%?))?\)$/);
    if (m) {
        let a = m[4] === undefined ? 1 : m[4].endsWith("%") ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
        return { rgb: [m[1], m[2], m[3]].map((v) => Math.round(parseFloat(v))), a };
    }
    if (t === "white") return { rgb: [255, 255, 255], a: 1 };
    if (t === "black") return { rgb: [0, 0, 0], a: 1 };
    return null;
}


export const COLOUR_RE = /#[0-9a-fA-F]{3,8}\b|rgba?\([^)]*\)|\b(?:white|black)\b/g;

/** Variable-name key for a colour: 0f172a, or 0f172a-8 for 8% alpha. */
export function colourKey({ rgb, a }) {
    const base = rgb.map(hex2).join("");
    return a === 1 ? base : `${base}-${Math.round(a * 100)}`;
}

export function formatColour(rgb, a) {
    return a === 1 ? `#${rgb.map(hex2).join("")}` : `rgba(${rgb.join(", ")}, ${+a.toFixed(3)})`;
}

/** A colour string's dark twin; anything that isn't a colour comes back as it was. */
export function darkColour(text) {
    const c = parseColour(text);
    return c ? formatColour(darkOf(c.rgb), c.a) : text;
}

/** Dark shadow for a shadow colour: shadows stay black rather than glowing. */
export function darkShadow(text) {
    const c = parseColour(text);
    return c ? `rgba(0, 0, 0, ${+Math.min(0.7, c.a * 2.2).toFixed(3)})` : text;
}

/**
 * Email HTML with its inline colours swapped for dark twins, for showing an
 * email in dark mode. Mail clients often hard-code black text (Outlook does),
 * which would be unreadable on a dark background. Only how it is shown
 * changes; the stored and sent email keeps its colours.
 */
export function darkenHtml(html) {
    return html
        .replace(/(\sstyle\s*=\s*)(["'])([\s\S]*?)\2/gi, (_m, pre, q, css) =>
            pre + q + css.replace(COLOUR_RE, (c) => darkColour(c)) + q,
        )
        .replace(/(\s(?:color|bgcolor)\s*=\s*)(["']?)(#[0-9a-fA-F]{3,8}|[a-zA-Z]+)\2/g, (_m, pre, q, c) =>
            pre + q + darkColour(c) + q,
        );
}
