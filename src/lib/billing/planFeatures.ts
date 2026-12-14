// What each paid plan includes, in one place. The pricing page, Settings →
// Billing, the end-of-trial upgrade box and the features page all show these,
// so they can't disagree. Keep them in step with the real limits:
// CLAUDE_MONTHLY_LIMITS (claudeUsageRules.ts), STARTER_WEEKLY_EMAIL_CAP
// (send-email route) and canAccessFeature (permissions.ts).

/** Every Starter feature, for full plan lists. */
export const STARTER_PLAN_FEATURES = [
    "AI-powered churn insights",
    "Complete customer list ranked by risk score and MRR",
    "Customer health scoring",
    "5 AI-written retention emails a week",
    "100 Claude AI requests a month (summaries, questions and plans)",
    "Shared Inbox for customer replies",
    "MRR and churn trend charts",
    "Limited visibility into MRR drivers",
    "Limited visibility into churn drivers",
];

/** Every Pro feature, for full plan lists. */
export const PRO_PLAN_FEATURES = [
    "Everything in Starter",
    "500 Claude AI requests a month (summaries, questions and plans)",
    "Advanced MRR forecasting",
    "Churn prediction and retention signals",
    "Unlimited AI retention emails",
    "Card update links for failed payments",
    "Retention execution monitoring",
    "Full visibility into MRR and churn drivers",
    "Critical account prioritisation",
];

/** The main points, for small plan cards. */
export const STARTER_PLAN_HIGHLIGHTS = [
    "Accounts ranked by risk and revenue",
    "Customer health scores",
    "5 AI-written retention emails a week",
    "100 Claude AI requests a month",
    "Shared Inbox for customer replies",
];

export const PRO_PLAN_HIGHLIGHTS = [
    "Everything in Starter",
    "Unlimited AI retention emails",
    "500 Claude AI requests a month",
    "Card update links for failed payments",
    "Revenue forecasting and full drivers",
];

