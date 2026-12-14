// What each paid plan includes, in one place. The pricing page, Settings →
// Billing, the end-of-trial upgrade box and the features page all show these,
// so they can't disagree. Keep them in step with the real limits:
// CLAUDE_MONTHLY_LIMITS (claudeUsageRules.ts), STARTER_WEEKLY_EMAIL_CAP
// (send-email route) and canAccessFeature (permissions.ts).

/** Every Starter feature, for full plan lists. Lead with what the customer gets. */
export const STARTER_PLAN_FEATURES = [
    "See every customer ranked by churn risk and revenue",
    "Claude explains why each account is at risk and what to do next",
    "Ask Claude anything about your MRR and churn, in plain English",
    "Health scores and AI insights that flag churn early",
    "One shared Inbox where Claude sorts, summarises and drafts your replies",
    "Send from your own domain and see who opened and clicked",
    "5 AI-written retention emails a week",
    "AI retention plans that tell you who to contact first",
    "100 Claude AI requests a month",
    "MRR and churn trends at a glance",
    "A first look at what's driving MRR and churn",
    "Connects to Stripe, HubSpot, PostHog, Intercom, Zendesk and more",
];

/** Every Pro feature, for full plan lists. */
export const PRO_PLAN_FEATURES = [
    "Everything in Starter, plus:",
    "Unlimited AI-written retention emails",
    "500 Claude AI requests a month",
    "Win back failed payments with card update links",
    "See where your MRR is heading with forecasting",
    "Outcomes: see what every retention action achieved, explained by Claude",
    "Complete AI retention plans with every recommended action",
    "Retention automations that run in the background",
    "The full picture of what's driving MRR and churn",
    "Churn prediction that puts your most critical accounts first",
];

/** The main points, for small plan cards. */
export const STARTER_PLAN_HIGHLIGHTS = [
    "Every customer ranked by churn risk and revenue",
    "Claude explains each at-risk account and what to do",
    "Shared Inbox with Claude-drafted replies",
    "5 AI-written retention emails a week",
    "100 Claude AI requests a month",
];

export const PRO_PLAN_HIGHLIGHTS = [
    "Everything in Starter, plus:",
    "Unlimited AI-written retention emails",
    "Win back failed payments with card update links",
    "MRR forecasting, Outcomes and automations",
    "500 Claude AI requests a month",
];
