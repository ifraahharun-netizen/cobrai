// The buttons and footer on a retention email. No runtime imports, so it's
// unit-tested and the browser can show the same email the server sends.

export type EmailButton = { text: string; url: string };

export type EmailExtras = { buttons: EmailButton[]; color: string; footer: string };

/** Button colours people can pick. All are readable with white text. */
export const BUTTON_COLORS = [
    { name: "Black", value: "#1f1e1d" },
    { name: "Blue", value: "#2563eb" },
    { name: "Green", value: "#15803d" },
    { name: "Clay", value: "#b8553a" },
] as const;

export const MAX_BUTTONS = 2;
export const MAX_BUTTON_TEXT = 60;
export const MAX_FOOTER = 400;
const MAX_URL = 2000;

type Parsed<T> = { value: T; error?: undefined } | { value?: undefined; error: string };

export function parseEmailButton(raw: unknown): Parsed<EmailButton> {
    if (!raw || typeof raw !== "object") return { error: "Invalid button." };

    const { text: rawText, url: rawUrl } = raw as { text?: unknown; url?: unknown };
    const text = typeof rawText === "string" ? rawText.replace(/\s+/g, " ").trim() : "";
    const link = typeof rawUrl === "string" ? rawUrl.trim() : "";

    if (!text) return { error: "Add a label for the button." };
    if (text.length > MAX_BUTTON_TEXT) return { error: `The button label is too long. Max ${MAX_BUTTON_TEXT} characters.` };
    if (!link) return { error: `Add a link for “${text}”.` };
    if (link.length > MAX_URL) return { error: "The button link is too long." };

    const invalid = { error: "The button link must start with http:// or https://." };
    let url: URL;
    try {
        url = new URL(link);
    } catch {
        return invalid;
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") return invalid;
    // "https://bank.com@evil.test" reads as one site and opens another.
    if (url.username || url.password) return { error: "The button link can't contain a username or password." };

    // href is percent-encoded, so it can't break out of a line or an attribute.
    return { value: { text, url: url.href } };
}

/** Checks the buttons, colour and footer sent by the browser. */
export function parseEmailExtras(raw: unknown): Parsed<EmailExtras> {
    const source = (raw && typeof raw === "object" ? raw : {}) as { buttons?: unknown; color?: unknown; footer?: unknown };

    const list = source.buttons ?? [];
    if (!Array.isArray(list)) return { error: "Invalid buttons." };
    if (list.length > MAX_BUTTONS) return { error: `Use at most ${MAX_BUTTONS} buttons.` };

    const buttons: EmailButton[] = [];
    for (const item of list) {
        const button = parseEmailButton(item);
        if (button.error !== undefined) return { error: button.error };
        buttons.push(button.value);
    }

    const color = BUTTON_COLORS.find((option) => option.value === source.color)?.value ?? BUTTON_COLORS[0].value;

    const footer = typeof source.footer === "string" ? source.footer.replace(/\r\n?/g, "\n").replace(/\n{3,}/g, "\n\n").trim() : "";
    if (footer.length > MAX_FOOTER) return { error: `The footer is too long. Max ${MAX_FOOTER} characters.` };

    return { value: { buttons, color, footer } };
}

function escapeHtml(value: string) {
    return value
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

/** Escapes text, keeps its line breaks and makes its web links clickable. */
function textHtml(text: string, linkColor: string) {
    return text
        .split(/(https?:\/\/[^\s<>"']+)/)
        .map((part, i) => {
            if (i % 2 === 0) return escapeHtml(part);
            const url = part.replace(/[.,;:!?)\]]+$/, "");
            const safe = escapeHtml(url);
            return `<a href="${safe}" style="color:${linkColor}">${safe}</a>${escapeHtml(part.slice(url.length))}`;
        })
        .join("")
        .replace(/\r?\n/g, "<br>");
}

/** The email as sent. Plain text always carries every link; html is left out when there's nothing to add. */
export function buildEmail(body: string, extras: EmailExtras): { text: string; html?: string } {
    const { buttons, footer } = extras;
    if (!buttons.length && !footer) return { text: body };

    const text = [
        body,
        buttons.map((button) => `${button.text}: ${button.url}`).join("\n"),
        footer ? `--\n${footer}` : "",
    ]
        .filter(Boolean)
        .join("\n\n");

    return { text, html: emailHtml(body, extras) };
}

export function emailHtml(body: string, { buttons, color, footer }: EmailExtras): string {
    const buttonHtml = buttons
        .map((button, i) => {
            const look = i === 0 ? `background:${color};color:#ffffff` : `background:#ffffff;color:${color}`;
            return `<a href="${escapeHtml(button.url)}" style="display:inline-block;margin:0 8px 8px 0;padding:11px 20px;border:1px solid ${color};border-radius:8px;${look};font-size:14px;font-weight:600;text-decoration:none">${escapeHtml(button.text)}</a>`;
        })
        .join("");

    return (
        `<div style="max-width:600px;font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.6;color:#1f1e1d">` +
        `<div>${textHtml(body, color)}</div>` +
        (buttonHtml ? `<div style="margin:24px 0 8px">${buttonHtml}</div>` : "") +
        (footer
            ? `<div style="margin-top:28px;padding-top:16px;border-top:1px solid #e6e4dc;font-size:12px;line-height:1.5;color:#76746c">${textHtml(footer, "#76746c")}</div>`
            : "") +
        `</div>`
    );
}

export function defaultFooter(companyName: string) {
    return `${companyName}\nYou're receiving this because you're a customer of ${companyName}.`;
}
