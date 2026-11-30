// The optional call-to-action button on a retention email. No runtime imports,
// so it's unit-tested.

export type EmailCta = { text: string; url: string };

const MAX_TEXT = 60;
const MAX_URL = 2000;

/** Checks a call-to-action from the browser. Null means the email has none. */
export function parseEmailCta(raw: unknown): { cta: EmailCta | null; error?: undefined } | { cta?: undefined; error: string } {
    if (raw === null || raw === undefined) return { cta: null };
    if (typeof raw !== "object") return { error: "Invalid call to action." };

    const { text: rawText, url: rawUrl } = raw as { text?: unknown; url?: unknown };
    const text = typeof rawText === "string" ? rawText.replace(/\s+/g, " ").trim() : "";
    const link = typeof rawUrl === "string" ? rawUrl.trim() : "";

    if (!text) return { error: "Add CTA button text." };
    if (text.length > MAX_TEXT) return { error: `CTA button text is too long. Max ${MAX_TEXT} characters.` };
    if (!link) return { error: "Add a CTA link." };
    if (link.length > MAX_URL) return { error: "The CTA link is too long." };

    const invalid = { error: "Enter a valid CTA link beginning with http:// or https://." };
    let url: URL;
    try {
        url = new URL(link);
    } catch {
        return invalid;
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") return invalid;
    // "https://bank.com@evil.test" reads as one site and opens another.
    if (url.username || url.password) return { error: "The CTA link can't contain a username or password." };

    // href is percent-encoded, so it can't break out of a line or an attribute.
    return { cta: { text, url: url.href } };
}

function escapeHtml(value: string) {
    return value
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

/** Escapes the message, keeps its line breaks and makes its web links clickable. */
function messageHtml(body: string) {
    return body
        .split(/(https?:\/\/[^\s<>"']+)/)
        .map((part, i) => {
            if (i % 2 === 0) return escapeHtml(part);
            const url = part.replace(/[.,;:!?)\]]+$/, "");
            const safe = escapeHtml(url);
            return `<a href="${safe}">${safe}</a>${escapeHtml(part.slice(url.length))}`;
        })
        .join("")
        .replace(/\r?\n/g, "<br>");
}

/** Plain text always carries the link; HTML shows it as a button. */
export function emailWithCta(body: string, cta: EmailCta): { text: string; html: string } {
    return {
        text: `${body}\n\n${cta.text}: ${cta.url}`,
        html:
            `<div style="font-family:Arial,sans-serif;font-size:14px;line-height:1.6;color:#111827">` +
            `<div>${messageHtml(body)}</div>` +
            `<p style="margin:24px 0"><a href="${escapeHtml(cta.url)}" style="display:inline-block;padding:10px 18px;border-radius:8px;background:#111827;color:#ffffff;text-decoration:none">${escapeHtml(cta.text)}</a></p>` +
            `</div>`,
    };
}
