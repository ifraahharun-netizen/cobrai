// What each paid plan includes, in one place. The pricing page, Settings →
// Billing, the end-of-trial upgrade box and the features page all show these,
// so they can't disagree. Keep them in step with the real limits:
// CLAUDE_MONTHLY_LIMITS (claudeUsageRules.ts), STARTER_WEEKLY_EMAIL_CAP
// (send-email route) and canAccessFeature (permissions.ts).

/** Every Starter feature, for full plan lists. Confident, short, and true. */
export const STARTER_PLAN_FEATURES = [
    "Every customer ranked by churn risk and revenue",
    "Claude pinpoints why accounts are at risk and what to do",
    "Ask Claude about your revenue and get clear answers",
    "Health scores that flag churn early",
    "A shared Inbox where Claude triages and drafts your replies",
    "Retention emails from your own domain, tracked to the click",
    "5 AI-written retention emails per week",
    "AI retention plans that show who to save first",
    "100 Claude AI requests per month",
    "MRR and churn trends in one view",
    "Core MRR and churn drivers",
    "Connects to Stripe, HubSpot, PostHog, Intercom and Zendesk",
];

/** Every Pro feature, for full plan lists. */
export const PRO_PLAN_FEATURES = [
    "Everything in Starter, plus:",
    "Unlimited AI-written retention emails",
    "500 Claude AI requests per month",
    "Recover failed payments before they become churn",
    "Forecast where your MRR is heading",
    "See the revenue every retention action protected",
    "Complete AI retention plans for every at-risk account",
    "Automations that keep retention running",
    "Full visibility into what drives MRR and churn",
    "Predict churn and act on critical accounts first",
];

/** The main points, for small plan cards. */
export const STARTER_PLAN_HIGHLIGHTS = [
    "Every customer ranked by churn risk",
    "Claude pinpoints why accounts are at risk",
    "Shared Inbox with Claude-drafted replies",
    "5 AI-written retention emails per week",
    "100 Claude AI requests per month",
];

export const PRO_PLAN_HIGHLIGHTS = [
    "Everything in Starter, plus:",
    "Unlimited AI-written retention emails",
    "Recover failed payments before they become churn",
    "MRR forecasting and revenue protected",
    "500 Claude AI requests per month",
];
