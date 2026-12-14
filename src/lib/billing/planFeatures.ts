// What each paid plan includes, in one place. The pricing page, Settings →
// Billing, the end-of-trial upgrade box and the features page all show these,
// so they can't disagree. Keep them in step with the real limits:
// CLAUDE_MONTHLY_LIMITS (claudeUsageRules.ts), STARTER_WEEKLY_EMAIL_CAP
// (send-email route) and canAccessFeature (permissions.ts).

/** Starter, in short lines (2-5 words each), like a product pricing card. */
export const STARTER_PLAN_FEATURES = [
    "Churn risk scoring",
    "Claude account insights",
    "AI-assisted shared Inbox",
    "5 AI retention emails / week",
    "100 Claude requests / month",
    "Stripe, HubSpot and more",
];

/** What Pro adds on top of Starter. */
export const PRO_PLAN_FEATURES = [
    "Unlimited AI retention emails",
    "500 Claude requests / month",
    "Failed payment recovery",
    "MRR forecasting",
    "Revenue impact tracking",
    "Retention automations",
];

/** The line above each list. */
export const STARTER_PLAN_INTRO = "Everything you need to stop churn";
export const PRO_PLAN_INTRO = "Everything in Starter, plus…";

/** For small plan cards: the same short lines. */
export const STARTER_PLAN_HIGHLIGHTS = STARTER_PLAN_FEATURES;
export const PRO_PLAN_HIGHLIGHTS = [PRO_PLAN_INTRO, ...PRO_PLAN_FEATURES];
