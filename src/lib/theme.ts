"use client";

import { useCallback, useEffect, useSyncExternalStore } from "react";

/**
 * Light / dark mode for the signed-in app.
 *
 * The choice is kept in this browser. Dark mode is applied by setting
 * data-theme="dark" on <html>; src/app/theme-dark.css holds the dark colours.
 * Marketing and sign-in pages always stay light.
 */
export type ThemePreference = "light" | "dark" | "system";
export type Theme = "light" | "dark";

import { THEME_STORAGE_KEY } from "./themeBoot";

export { THEME_STORAGE_KEY };
const CHANGE_EVENT = "cobrai:theme-change";

export function readPreference(): ThemePreference {
    try {
        const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
        if (saved === "light" || saved === "dark" || saved === "system") return saved;
    } catch {
        // Storage blocked: fall back to light.
    }
    return "light";
}

function systemPrefersDark() {
    return window.matchMedia("(prefers-color-scheme: dark)").matches;
}

export function resolveTheme(preference: ThemePreference): Theme {
    if (preference === "system") return systemPrefersDark() ? "dark" : "light";
    return preference;
}

export function applyTheme(theme: Theme | null) {
    const root = document.documentElement;
    if (theme === "dark") root.setAttribute("data-theme", "dark");
    else root.removeAttribute("data-theme");
}

export function setPreference(preference: ThemePreference) {
    try {
        window.localStorage.setItem(THEME_STORAGE_KEY, preference);
    } catch {
        // Not critical: the choice just won't be remembered.
    }
    applyTheme(resolveTheme(preference));
    window.dispatchEvent(new Event(CHANGE_EVENT));
}

function subscribe(onChange: () => void) {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const onStorage = (e: StorageEvent) => {
        if (e.key === THEME_STORAGE_KEY) onChange();
    };
    window.addEventListener(CHANGE_EVENT, onChange);
    window.addEventListener("storage", onStorage);
    media.addEventListener("change", onChange);
    return () => {
        window.removeEventListener(CHANGE_EVENT, onChange);
        window.removeEventListener("storage", onStorage);
        media.removeEventListener("change", onChange);
    };
}

/** The saved choice and the theme in effect, kept in sync across tabs and with the OS. */
export function useTheme() {
    const preference = useSyncExternalStore(subscribe, readPreference, () => "light" as ThemePreference);
    const theme = useSyncExternalStore(
        subscribe,
        () => resolveTheme(readPreference()),
        () => "light" as Theme,
    );
    const set = useCallback((p: ThemePreference) => setPreference(p), []);
    return { preference, theme, setPreference: set };
}

/**
 * Mount once in the app shell: keeps <html> in step with the choice, and
 * puts marketing pages back to light when the user leaves the app.
 */
export function useApplyTheme() {
    const { theme } = useTheme();
    useEffect(() => {
        applyTheme(theme);
    }, [theme]);
    useEffect(() => () => applyTheme(null), []);
}
