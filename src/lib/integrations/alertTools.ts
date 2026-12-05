/**
 * Slack and Zapier: tools Cobrai sends alerts to. Customers connect them by
 * pasting a webhook URL, which is stored encrypted. Pure module, no database.
 */
export const ALERT_TOOLS = ["slack", "zapier"] as const;
export type AlertTool = (typeof ALERT_TOOLS)[number];

export const ALERT_TOOL_NAMES: Record<AlertTool, string> = { slack: "Slack", zapier: "Zapier" };

const TIMEOUT_MS = 10_000;
const SLACK_MAX_LINES = 15;

export function isAlertTool(value: string): value is AlertTool {
    return (ALERT_TOOLS as readonly string[]).includes(value);
}

export type RiskAlert = {
    accountId: string;
    customerId: string | null;
    company: string;
    riskScore: number;
    reason: string;
    /** Major units. */
    mrr: number;
    currency: string;
    url: string;
};

/** A failed delivery. `permanent` means the webhook itself no longer works. */
export class AlertDeliveryError extends Error {
    permanent: boolean;
    constructor(message: string, permanent = false) {
        super(message);
        this.name = "AlertDeliveryError";
        this.permanent = permanent;
    }
}

const URL_RULES: Record<AlertTool, { host: string; path: RegExp }> = {
    slack: { host: "hooks.slack.com", path: /^\/services\/[A-Za-z0-9]+\/[A-Za-z0-9]+\/[A-Za-z0-9]+$/ },
    zapier: { host: "hooks.zapier.com", path: /^\/hooks\/catch\/\d+\/[A-Za-z0-9]+(\/silent)?\/?$/ },
};

/**
 * The cleaned webhook URL, or null if it isn't one for this tool. Our server
 * calls this URL, so only the provider's own host is ever allowed.
 */
export function parseWebhookUrl(tool: AlertTool, value: unknown): string | null {
    if (typeof value !== "string" || value.length > 500) return null;
    let url: URL;
    try {
        url = new URL(value.trim());
    } catch {
        return null;
    }
    const rule = URL_RULES[tool];
    if (url.protocol !== "https:" || url.host !== rule.host) return null;
    if (url.username || url.password || !rule.path.test(url.pathname)) return null;
    return `https://${rule.host}${url.pathname}`;
}

/** Enough to recognise the webhook on screen without showing the secret. */
export function maskWebhookUrl(url: string) {
    return `Webhook ending ${url.replace(/\/+$/, "").slice(-4)}`;
}

// Slack reads &, < and > as markup; escaping stops a company name making a
// link or an @channel mention.
function slackText(value: string) {
    return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/[\r\n]+/g, " ");
}

function money(amount: number, currency: string) {
    try {
        return new Intl.NumberFormat("en-GB", { style: "currency", currency, maximumFractionDigits: 0 }).format(amount);
    } catch {
        return `${Math.round(amount)} ${currency}`;
    }
}

export function slackAlertMessage(alerts: RiskAlert[]) {
    const lines = alerts.slice(0, SLACK_MAX_LINES).map(
        (a) =>
            `• <${a.url}|${slackText(a.company)}>: risk ${a.riskScore}/100, ` +
            `${money(a.mrr, a.currency)} MRR. ${slackText(a.reason)}`
    );
    const more = alerts.length - lines.length;
    if (more > 0) lines.push(`and ${more} more in Cobrai.`);
    const heading = alerts.length === 1 ? "1 account is now at risk" : `${alerts.length} accounts are now at risk`;
    return { text: [`*${heading}*`, ...lines].join("\n"), unfurl_links: false };
}

export function zapierAlertPayload(alert: RiskAlert, sentAt = new Date()) {
    return {
        event: "account.at_risk",
        test: false,
        account_id: alert.accountId,
        customer_id: alert.customerId,
        company: alert.company,
        risk_score: alert.riskScore,
        reason: alert.reason,
        mrr: alert.mrr,
        currency: alert.currency,
        url: alert.url,
        sent_at: sentAt.toISOString(),
    };
}

/** The message sent when connecting and from "Send test". */
export function testPayload(tool: AlertTool, appUrl: string) {
    if (tool === "slack") {
        return { text: "Cobrai is connected. At-risk accounts will be posted in this channel." };
    }
    // Same fields as a real alert, so they can be mapped while building the Zap.
    return {
        ...zapierAlertPayload({
            accountId: "test",
            customerId: null,
            company: "Example Ltd",
            riskScore: 82,
            reason: "Test alert from Cobrai",
            mrr: 120,
            currency: "GBP",
            url: `${appUrl}/dashboard/accounts-at-risk`,
        }),
        test: true,
    };
}

export async function postToWebhook(tool: AlertTool, webhookUrl: string, payload: unknown) {
    const name = ALERT_TOOL_NAMES[tool];
    // Checked again here so a stored value can never point elsewhere.
    const url = parseWebhookUrl(tool, webhookUrl);
    if (!url) throw new AlertDeliveryError(`The ${name} webhook URL is not valid. Connect ${name} again.`, true);

    let res: Response;
    try {
        res = await fetch(url, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
            redirect: "error",
            cache: "no-store",
            signal: AbortSignal.timeout(TIMEOUT_MS),
        });
    } catch {
        // Never include the fetch error: it can carry the webhook URL.
        throw new AlertDeliveryError(`Could not reach ${name}. Try again in a minute.`);
    }
    if (res.ok) return;
    if ([400, 401, 403, 404, 410].includes(res.status)) {
        throw new AlertDeliveryError(`${name} rejected this webhook. Create a new one and connect again.`, true);
    }
    throw new AlertDeliveryError(`${name} returned an error (${res.status}). Try again in a minute.`);
}
