// What each paid plan includes, in one place. The pricing page, Settings →
// Billing, the end-of-trial upgrade box and the features page all show these,
// so they can't disagree. Keep them in step with the real limits:
// CLAUDE_MONTHLY_LIMITS (claudeUsageRules.ts), STARTER_WEEKLY_EMAIL_CAP
// (send-email route) and canAccessFeature (permissions.ts).

/** Every Starter feature, for full plan lists. */
export const STARTER_PLAN_FEATURES = [
    "Connect Stripe, HubSpot, PostHog, Intercom, Zendesk and more",
    "Complete customer list ranked by risk score and MRR",
    "Customer health scoring and AI churn insights",
    "Claude account briefs: why an account is at risk and what to do",
    "Ask Claude about your metrics in plain English",
    "Shared Inbox: Claude sorts, summarises and drafts replies",
    "Send emails from your own domain, with delivered, opened and clicked tracking",
    "5 AI-written retention emails a week",
    "AI retention plans",
    "100 Claude AI requests a month",
    "MRR and churn trend charts",
    "Limited visibility into MRR and churn drivers",
];

/** Every Pro feature, for full plan lists. */
export const PRO_PLAN_FEATURES = [
    "Everything in Starter",
    "500 Claude AI requests a month",
    "Unlimited AI retention emails",
    "Full AI retention plans with every recommended action",
    "Card update links for failed payments",
    "Advanced MRR forecasting",
    "Outcomes: Claude explains what each retention action achieved",
    "Retention automations",
    "Full visibility into MRR and churn drivers",
    "Churn prediction and critical account prioritisation",
];

/** The main points, for small plan cards. */
export const STARTER_PLAN_HIGHLIGHTS = [
    "Accounts ranked by risk and revenue",
    "Claude account briefs and answers about your metrics",
    "Shared Inbox with Claude-drafted replies",
    "5 AI-written retention emails a week",
    "100 Claude AI requests a month",
];

export const PRO_PLAN_HIGHLIGHTS = [
    "Everything in Starter",
    "Unlimited AI retention emails",
    "500 Claude AI requests a month",
    "Card update links for failed payments",
    "Forecasting, Outcomes and automations",
];
