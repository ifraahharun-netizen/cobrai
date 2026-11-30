"use client";

import { useCallback, useState } from "react";
import { BUTTON_COLORS, defaultFooter, type EmailExtras } from "@/lib/emailCta";

export type EmailExtrasState = {
    buttons: Array<{ id: number; text: string; url: string }>;
    color: string;
    footerOn: boolean;
    /** Null until edited, so it follows the company name. */
    footerText: string | null;
};

type Saved = Pick<EmailExtrasState, "color" | "footerOn" | "footerText">;

const DEFAULTS: Saved = { color: BUTTON_COLORS[0].value, footerOn: true, footerText: null };
const storageKey = (workspaceKey: string) => `cobrai:email-extras:${workspaceKey}`;

function load(workspaceKey: string): Saved {
    try {
        const saved = JSON.parse(window.localStorage.getItem(storageKey(workspaceKey)) || "null");
        if (!saved || typeof saved !== "object") return DEFAULTS;
        return {
            color: BUTTON_COLORS.some((option) => option.value === saved.color) ? saved.color : DEFAULTS.color,
            footerOn: saved.footerOn !== false,
            footerText: typeof saved.footerText === "string" ? saved.footerText.slice(0, 400) : null,
        };
    } catch {
        return DEFAULTS;
    }
}

/**
 * Buttons and footer for the open email. Colour and footer are remembered in
 * this browser per user; buttons start empty each time.
 */
export function useEmailExtras(workspaceKey: string | null) {
    const [extras, setExtras] = useState<EmailExtrasState>({ buttons: [], ...DEFAULTS });

    /** Call when an email opens. */
    const reset = useCallback(() => {
        setExtras({ buttons: [], ...(workspaceKey ? load(workspaceKey) : DEFAULTS) });
    }, [workspaceKey]);

    const change = useCallback(
        (next: EmailExtrasState) => {
            setExtras(next);
            if (!workspaceKey) return;
            try {
                const { color, footerOn, footerText } = next;
                window.localStorage.setItem(storageKey(workspaceKey), JSON.stringify({ color, footerOn, footerText }));
            } catch {
                // Private mode: it just isn't remembered.
            }
        },
        [workspaceKey]
    );

    return { extras, change, reset };
}

/** What the server is sent, and what the preview shows. */
export function extrasToSend(extras: EmailExtrasState, companyName: string): EmailExtras {
    return {
        buttons: extras.buttons.map(({ text, url }) => ({ text: text.trim(), url: url.trim() })),
        color: extras.color,
        footer: extras.footerOn ? (extras.footerText ?? defaultFooter(companyName)).trim() : "",
    };
}
