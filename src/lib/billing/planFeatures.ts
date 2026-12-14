// What each paid plan includes, in one place. The pricing page, Settings →
// Billing, the end-of-trial upgrade box and the features page all show these,
// so they can't disagree. Keep them in step with the real limits:
// CLAUDE_MONTHLY_LIMITS (claudeUsageRules.ts), STARTER_WEEKLY_EMAIL_CAP
// (send-email route) and canAccessFeature (permissions.ts).

/** Every Starter feature, for full plan lists. Short, formal, benefit first. */
export const STARTER_PLAN_FEATURES = [
    "Customers ranked by churn risk and revenue",
    "Claude explanations for every at-risk account",
    "Plain-English answers about your metrics",
    "AI health scores and churn insights",
    "Shared Inbox with AI-drafted replies",
    "Own-domain email with open and click tracking",
    "5 AI retention emails per week",
    "AI retention plans",
    "100 Claude AI requests per month",
    "MRR and churn trend reporting",
    "Core MRR and churn drivers",
    "Stripe, HubSpot, PostHog, Intercom and Zendesk integrations",
];

/** Every Pro feature, for full plan lists. */
export const PRO_PLAN_FEATURES = [
    "Everything in Starter",
    "Unlimited AI retention emails",
    "500 Claude AI requests per month",
    "Failed payment recovery links",
    "MRR forecasting",
    "Retention outcome reporting",
    "Complete AI retention plans",
    "Retention automations",
    "Full MRR and churn drivers",
    "Churn prediction and account prioritisation",
];

/** The main points, for small plan cards. */
export const STARTER_PLAN_HIGHLIGHTS = [
    "Customers ranked by churn risk",
    "Claude explanations for at-risk accounts",
    "Shared Inbox with AI-drafted replies",
    "5 AI retention emails per week",
    "100 Claude AI requests per month",
];

export const PRO_PLAN_HIGHLIGHTS = [
    "Everything in Starter",
    "Unlimited AI retention emails",
    "Failed payment recovery links",
    "MRR forecasting and outcome reporting",
    "500 Claude AI requests per month",
];
