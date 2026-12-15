// Trial emails: "ends soon" (3 days before), "has ended" (on the day) and a
// follow-up a week later. Pure (no imports), so they're unit-tested directly.
// They mirror the in-app report: they lead with the customer's own numbers
// when there are any, otherwise a short, honest note.

export type TrialEmailAccount = { name: string; reason: string; mrrMinor: number; riskScore?: number };

export type TrialEmailInput = {
    daysRemaining: number;
    currency: string;
    appUrl: string;
    atRiskMinor: number;
    atRiskAccounts: number;
    failedPaymentsMinor: number;
    failedPayments: number;
    topAccounts: TrialEmailAccount[];
    /** The real deadline, already formatted ("20 December"): when the trial ends
     *  (reminder) or when live syncing stops (after the trial). */
    deadline?: string | null;
};

function money(minor: number, currency: string) {
    return new Intl.NumberFormat("en-GB", { style: "currency", currency, maximumFractionDigits: 0 }).format(
        Math.max(0, minor) / 100
    );
}

function plural(n: number, one: string, many = `${one}s`) {
    return `${n.toLocaleString("en-GB")} ${n === 1 ? one : many}`;
}

function escapeHtml(value: string) {
    return value.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

export type TrialEmailStage = "ending" | "ended" | "followup";

type Copy = {
    subject: string;
    /** Headline: the money figure (orange, italic) and the rest. */
    figure: string | null;
    headline: string;
    intro: string;
    deadline: string | null;
    outro: string;
    button: string;
};

function copyFor(stage: TrialEmailStage, input: TrialEmailInput, atStakeMinor: number): Copy {
    const { currency } = input;
    const stake = money(atStakeMinor, currency);
    const hasStake = atStakeMinor > 0;
    const yearly = money(input.atRiskMinor * 12, currency);
    const leaving =
        input.atRiskAccounts > 0
            ? `${plural(input.atRiskAccounts, "customer is", "customers are")} showing signs of leaving, worth ${yearly} a year.`
            : "";
    const on = input.deadline ? ` on ${input.deadline}` : "";

    if (stage === "ending") {
        const when = input.daysRemaining <= 1 ? "tomorrow" : `in ${input.daysRemaining} days`;
        return {
            subject: hasStake ? `${stake} a month at risk, and your trial ends ${when}` : `Your Cobrai trial ends ${when}`,
            figure: hasStake ? stake : null,
            headline: hasStake ? "a month is about to walk out the door" : "Your trial ends soon",
            intro: hasStake
                ? `${leaving} Cobrai has a next step ready for each one.`
                : "Choose a plan now and nothing changes: your data, settings and history stay as they are.",
            deadline: `Your free trial ends ${when}${input.deadline ? ` (${input.deadline})` : ""}`,
            outro: hasStake
                ? "Choose a plan before your trial ends and you keep working on them without a break."
                : "If you haven't connected Stripe yet, do it before your trial ends to see the revenue at risk in your business.",
            button: "Keep Cobrai running",
        };
    }

    if (stage === "ended") {
        return {
            subject: hasStake ? `Your trial has ended. ${stake} a month is still at risk` : "Your Cobrai trial has ended",
            figure: hasStake ? stake : null,
            headline: hasStake ? "a month is about to walk out the door" : "Your free trial has ended",
            intro: hasStake
                ? `Your free trial has ended. ${leaving} Their next steps are locked until you choose a plan.`
                : "Your free trial has ended. Your workspace, data and settings are kept, so you can pick up where you left off.",
            deadline: `Live syncing stops${on}. After that your numbers go out of date.`,
            outro: "Choose a plan and Cobrai unlocks straight away. Your data and history are kept.",
            button: "Unlock Cobrai",
        };
    }

    return {
        subject: hasStake ? `Your Cobrai numbers are going stale (${stake} a month at risk)` : "Your Cobrai numbers are going stale",
        figure: hasStake ? stake : null,
        headline: hasStake ? "a month was at risk when we stopped watching" : "Your workspace is still here",
        intro: hasStake
            ? `It's been a week since your trial ended. ${leaving}`
            : "It's been a week since your Cobrai trial ended. Your workspace and history are saved.",
        deadline: `Live syncing stopped${on}. Cobrai can't see new risks until you choose a plan.`,
        outro: "Choose a plan and Cobrai refreshes everything straight away and picks up where you left off.",
        button: "Pick up where you left off",
    };
}

/** "Your trial ends in N days" (the 3-day reminder). */
export function buildTrialEndingEmail(input: TrialEmailInput) {
    return buildTrialEmail("ending", input);
}

// Same look as cobrai.uk: warm page, white card, serif headline, black pill button.
const C = {
    page: "#faf8f6",
    card: "#ffffff",
    ink: "#111111",
    ink2: "#3f3f46",
    muted: "#71717a",
    line: "#efece8",
    risk: "#c2410c",
    riskSoft: "#fff4ec",
    serif: "Georgia,'Times New Roman',serif",
    sans: "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif",
};

export function buildTrialEmail(stage: TrialEmailStage, input: TrialEmailInput): { subject: string; html: string; text: string } {
    const { currency } = input;
    const atStakeMinor = input.atRiskMinor + input.failedPaymentsMinor;
    const reportUrl = `${input.appUrl.replace(/\/$/, "")}/dashboard`;
    const copy = copyFor(stage, input, atStakeMinor);
    const accounts = input.topAccounts.slice(0, 3);
    const headlineText = copy.figure ? `${copy.figure} ${copy.headline}` : copy.headline;

    const facts: string[] = [];
    if (input.atRiskMinor > 0) {
        facts.push(`${money(input.atRiskMinor, currency)} a month at risk across ${plural(input.atRiskAccounts, "account")}`);
    }
    if (input.failedPaymentsMinor > 0) {
        facts.push(`${money(input.failedPaymentsMinor, currency)} in ${plural(input.failedPayments, "failed payment")} to recover`);
    }

    // Plain text
    const text = [
        "Hi,",
        "",
        headlineText,
        "",
        copy.intro,
        ...(copy.deadline ? ["", copy.deadline] : []),
        ...(facts.length ? ["", ...facts.map((f) => `- ${f}`)] : []),
        ...(accounts.length
            ? ["", "Customers about to leave:", ...accounts.map((a) => `- ${a.name}: ${a.reason} (${money(a.mrrMinor, currency)}/mo)`)]
            : []),
        "",
        copy.outro,
        "",
        `${copy.button}: ${reportUrl}`,
        "",
        "Questions? Just reply to this email.",
        "",
        "The Cobrai team",
    ].join("\n");

    // HTML: email-client-safe (inline styles, tables for layout, no SVG).
    const headlineHtml = copy.figure
        ? `<span style="color:${C.risk};font-style:italic;">${escapeHtml(copy.figure)}</span> ${escapeHtml(copy.headline)}`
        : escapeHtml(copy.headline);

    const deadlineHtml = copy.deadline
        ? `<tr><td style="padding:0 32px 22px;"><table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="background:${C.riskSoft};border:1px solid #f6d3bd;border-radius:12px;"><tr><td style="padding:12px 16px;font-family:${C.sans};font-size:14px;line-height:1.45;color:${C.risk};"><span style="display:inline-block;width:8px;height:8px;border-radius:4px;background:${C.risk};margin-right:8px;vertical-align:1px;"></span><strong style="font-weight:600;">${escapeHtml(copy.deadline)}</strong></td></tr></table></td></tr>`
        : "";

    const factsHtml = facts.length
        ? `<tr><td style="padding:0 32px 18px;"><table role="presentation" cellpadding="0" cellspacing="0" width="100%"><tr>${facts
            .map(
                (f) =>
                    `<td valign="top" style="padding:12px 14px;border:1px solid ${C.line};border-radius:12px;background:#fcfbfa;font-family:${C.sans};font-size:13px;line-height:1.4;color:${C.ink2};">${escapeHtml(f)}</td>`
            )
            .join(`<td width="10" style="font-size:0;line-height:0;">&nbsp;</td>`)}</tr></table></td></tr>`
        : "";

    const accountRows = accounts
        .map((a) => {
            const score = typeof a.riskScore === "number" ? `<td width="36" style="padding:12px 0;border-top:1px solid ${C.line};font-family:${C.sans};font-size:14px;font-weight:700;color:${C.ink};text-align:right;">${a.riskScore}</td>` : "";
            return `<tr><td style="padding:12px 0;border-top:1px solid ${C.line};font-family:${C.sans};font-size:14px;color:${C.ink};"><strong style="font-weight:600;">${escapeHtml(a.name)}</strong><br><span style="color:${C.muted};font-size:13px;">${escapeHtml(a.reason)}</span></td>${score}<td width="96" style="padding:12px 0;border-top:1px solid ${C.line};font-family:${C.sans};font-size:14px;color:${C.ink2};text-align:right;white-space:nowrap;">${money(a.mrrMinor, currency)}/mo</td></tr>`;
        })
        .join("");

    const accountsHtml = accountRows
        ? `<tr><td style="padding:0 32px 8px;font-family:${C.sans};font-size:13px;font-weight:600;color:${C.ink};">Customers about to leave</td></tr><tr><td style="padding:0 32px 8px;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0">${accountRows}</table></td></tr>`
        : "";

    const html = `<!doctype html>
<html><head><meta name="color-scheme" content="light"><meta name="supported-color-schemes" content="light"></head>
<body style="margin:0;padding:0;background:${C.page};">
<div style="display:none;max-height:0;overflow:hidden;">${escapeHtml(copy.deadline ?? copy.intro)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${C.page};">
<tr><td align="center" style="padding:32px 16px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:580px;">
<tr><td style="padding:0 4px 18px;font-family:${C.sans};font-size:20px;font-weight:700;letter-spacing:-0.5px;color:${C.ink};">cobrai</td></tr>
<tr><td style="background:${C.card};border:1px solid ${C.line};border-radius:20px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0">
<tr><td style="padding:34px 32px 12px;font-family:${C.serif};font-size:32px;line-height:1.12;color:${C.ink};">${headlineHtml}</td></tr>
<tr><td style="padding:0 32px 20px;font-family:${C.sans};font-size:15px;line-height:1.6;color:${C.ink2};">${escapeHtml(copy.intro)}</td></tr>
${deadlineHtml}
${factsHtml}
${accountsHtml}
<tr><td style="padding:14px 32px 8px;font-family:${C.sans};font-size:15px;line-height:1.6;color:${C.ink2};">${escapeHtml(copy.outro)}</td></tr>
<tr><td style="padding:14px 32px 34px;"><a href="${escapeHtml(reportUrl)}" style="display:inline-block;padding:14px 26px;border-radius:999px;background:${C.ink};color:#ffffff;font-family:${C.sans};font-size:15px;font-weight:600;text-decoration:none;">${escapeHtml(copy.button)} &rarr;</a></td></tr>
</table>
</td></tr>
<tr><td style="padding:18px 4px 0;font-family:${C.sans};font-size:12px;line-height:1.6;color:${C.muted};">Questions? Just reply to this email. The Cobrai team<br>From £99/month &middot; Cancel anytime &middot; Your data and history are kept</td></tr>
</table>
</td></tr>
</table>
</body></html>`;

    return { subject: copy.subject, html, text };
}
