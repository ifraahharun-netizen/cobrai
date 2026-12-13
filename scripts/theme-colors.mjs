#!/usr/bin/env node
/**
 * Dark mode for the app's CSS modules.
 *
 * Every hard-coded colour in the app's stylesheets is wrapped in a CSS
 * variable whose fallback is the original colour:
 *
 *     color: #344054;   ->   color: var(--tc-344054, #344054);
 *
 * Light mode never defines these variables, so it looks exactly as before.
 * Dark mode defines them in src/app/theme-dark.css (generated here), with
 * each colour's lightness flipped in OKLCH while its hue is kept, so white
 * cards become dark cards, navy text becomes near-white, and brand colours
 * stay recognisable. Shadow colours get their own variables (--ts-) that
 * stay black in dark mode instead of turning into glows.
 *
 * Re-run after adding colours to a stylesheet:  node scripts/theme-colors.mjs
 * Hand-tuned dark values go in OVERRIDES below.
 */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const postcss = require("postcss");

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");

// The signed-in app. Marketing and auth pages stay light.
const INCLUDE = [
    "src/app/(app)",
    "src/app/dashboard",
    "src/components/dashboard",
    "src/components/retention-plan",
    "src/components/ai-action-queue.module.css",
];

// Dark values chosen by hand, by variable name (without the leading --).
const OVERRIDES = {};

import { darkOf, parseColour, rgbToOklch, colourKey as key, formatColour as fmt, COLOUR_RE } from "../src/lib/darkColor.mjs";

const SHADOW_PROPS = new Set(["box-shadow", "-webkit-box-shadow", "text-shadow", "filter", "-webkit-filter"]);

const darkVars = new Map(); // name -> value

function wrapValue(value, shadow) {
    // Skip values already converted, and colours inside url().
    const parts = value.split(/(var\(--t[cs]-[^,]+,\s*[^)]*\)?\)|url\([^)]*\))/);
    return parts
        .map((part) => {
            if (/^(var\(--t[cs]-|url\()/.test(part)) return part;
            return part.replace(COLOUR_RE, (match) => {
                const c = parseColour(match);
                if (!c) return match;
                const name = `${shadow ? "ts" : "tc"}-${key(c)}`;
                if (!darkVars.has(name)) {
                    darkVars.set(
                        name,
                        OVERRIDES[name] ??
                            (shadow
                                ? `rgba(0, 0, 0, ${+Math.min(0.7, c.a * 2.2).toFixed(3)})`
                                : fmt(darkOf(c.rgb), c.a)),
                    );
                }
                return `var(--${name}, ${match})`;
            });
        })
        .join("");
}

/** First colour in a background declaration, unwrapped from our variables. */
function firstBackground(rule) {
    let found = null;
    rule.each((d) => {
        if (d.type !== "decl" || !/^background(-color)?$/.test(d.prop)) return;
        const m = d.value.match(/var\(--t[cs]-[^,]+,\s*([^)]*\)?)\)|#[0-9a-fA-F]{3,8}\b|rgba?\([^)]*\)/);
        if (m) found = parseColour(m[1] ?? m[0]);
    });
    return found;
}

function isBackdrop(rule) {
    if (!rule || rule.type !== "rule") return false;
    if (rule.selector.includes("::backdrop")) return true;
    let fixed = false;
    let full = false;
    rule.each((d) => {
        if (d.type !== "decl") return;
        if (d.prop === "position" && d.value.trim() === "fixed") fixed = true;
        if (d.prop === "inset" && /^0(px)?$/.test(d.value.trim())) full = true;
        if ((d.prop === "width" && d.value.trim() === "100%") || (d.prop === "right" && /^0/.test(d.value.trim()))) full = true;
    });
    return fixed && full;
}

// ---------- run ----------

function walk(p, out) {
    const abs = path.join(ROOT, p);
    if (!fs.existsSync(abs)) return;
    if (fs.statSync(abs).isDirectory()) {
        for (const f of fs.readdirSync(abs)) walk(path.join(p, f), out);
    } else if (p.endsWith(".css")) out.push(abs);
}

const files = [];
INCLUDE.forEach((p) => walk(p, files));

// Existing dark values are kept so re-runs don't reshuffle hand edits.
const DARK_FILE = path.join(ROOT, "src/app/theme-dark.css");

let changed = 0;
for (const file of files) {
    const src = fs.readFileSync(file, "utf8");
    const root = postcss.parse(src);
    root.walkDecls((decl) => {
        // Rules that only apply in dark mode already hold dark colours:
        // leave them as written (and undo any earlier wrapping).
        if (/data-theme/.test(decl.parent?.selector ?? "")) {
            decl.value = decl.value.replace(/var\(--t[cs]-[0-9a-f-]+,\s*([^)]*\)?)\)/g, "$1");
            return;
        }
        const shadow = SHADOW_PROPS.has(decl.prop);
        // White text on a strong brand/red/green fill stays white.
        if (decl.prop === "color" && decl.parent?.type === "rule") {
            const c = parseColour(decl.value.trim());
            const bg = firstBackground(decl.parent);
            if (c && bg && bg.a > 0.5) {
                const [tl] = rgbToOklch(c.rgb);
                const [bl, bc] = rgbToOklch(bg.rgb);
                if (tl > 0.9 && bc > 0.07 && bl > 0.4 && bl < 0.8) return;
            }
        }
        let next = wrapValue(decl.value, shadow);
        // See-through fills on fixed full-screen layers are modal backdrops:
        // they stay dark, like shadows, instead of turning into a light haze.
        if (/^background(-color)?$/.test(decl.prop) && isBackdrop(decl.parent)) {
            next = next.replace(/var\(--tc-([0-9a-f]{6}-\d+),\s*([^)]*\)?)\)/g, (all, k, orig) => {
                const name = `ts-${k}`;
                if (!darkVars.has(name)) darkVars.set(name, `rgba(0, 0, 0, ${+Math.min(0.7, parseColour(orig).a * 1.3).toFixed(3)})`);
                return `var(--${name}, ${orig})`;
            });
        }
        if (next !== decl.value) decl.value = next;
    });
    const out = root.toString();
    // Re-runs also need the variables already in the file.
    for (const m of out.matchAll(/var\(--(t[cs]-[0-9a-f-]+),\s*([^)]*\)?)\)/g)) {
        if (darkVars.has(m[1])) continue;
        const c = parseColour(m[2]);
        if (!c) continue;
        darkVars.set(
            m[1],
            OVERRIDES[m[1]] ??
                (m[1].startsWith("ts")
                    ? `rgba(0, 0, 0, ${+Math.min(0.7, c.a * 2.2).toFixed(3)})`
                    : fmt(darkOf(c.rgb), c.a)),
        );
    }
    if (out !== src) {
        fs.writeFileSync(file, out);
        changed++;
    }
}

// Inline styles in the app's components can use the same variables
// (style={{ color: "var(--tc-344054, #344054)" }}): give those dark values too.
const tsx = [];
(function walkTsx(p) {
    const abs = path.join(ROOT, p);
    if (fs.statSync(abs).isDirectory()) fs.readdirSync(abs).forEach((f) => walkTsx(path.join(p, f)));
    else if (/\.tsx?$/.test(p)) tsx.push(abs);
})("src");
for (const file of tsx) {
    for (const m of fs.readFileSync(file, "utf8").matchAll(/var\(--(t[cs]-[0-9a-f-]+),\s*([^)]*\)?)\)/g)) {
        if (darkVars.has(m[1])) continue;
        const c = parseColour(m[2]);
        if (!c) continue;
        darkVars.set(
            m[1],
            OVERRIDES[m[1]] ??
                (m[1].startsWith("ts")
                    ? `rgba(0, 0, 0, ${+Math.min(0.7, c.a * 2.2).toFixed(3)})`
                    : fmt(darkOf(c.rgb), c.a)),
        );
    }
}

const lines = [...darkVars.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `    --${k}: ${v};`);
fs.writeFileSync(
    DARK_FILE,
    `/* Generated by scripts/theme-colors.mjs: dark twins of the app's colours.
   Edit OVERRIDES in that script rather than this file. */
html[data-theme="dark"] {
    color-scheme: dark;
${lines.join("\n")}
}
`,
);
console.log(`${changed} stylesheets updated, ${darkVars.size} dark colours written to src/app/theme-dark.css`);
