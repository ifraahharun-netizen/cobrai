// Billing and access rules. Run: npm run test:metrics (runs everything in tests/).
import { test } from "node:test";
import assert from "node:assert/strict";

import { tierFromSubscription, isActiveSubscriptionStatus } from "../src/lib/billing/tier.ts";
import {
    canAccessFeature,
    getTrialDaysLeft,
    hasActiveTrial,
    hasFeatureAccess,
    isProFeature,
} from "../src/lib/permissions.ts";

const PRICES = { proPriceId: "price_pro", starterPriceId: "price_starter" };
const DAY = 24 * 60 * 60 * 1000;

test("plan follows the price actually paid, not the checkout label", () => {
    // Bought Pro, then switched to Starter in the billing portal: metadata still says pro.
    assert.equal(
        tierFromSubscription({ status: "active", priceIds: ["price_starter"], metadataTier: "pro", ...PRICES }),
        "starter"
    );
    // Upgraded Starter → Pro in the portal.
    assert.equal(
        tierFromSubscription({ status: "active", priceIds: ["price_pro"], metadataTier: "starter", ...PRICES }),
        "pro"
    );
});

test("unknown prices fall back to the checkout label", () => {
    assert.equal(tierFromSubscription({ status: "active", priceIds: ["price_old"], metadataTier: "pro", ...PRICES }), "pro");
    assert.equal(tierFromSubscription({ status: "active", priceIds: ["price_old"], metadataTier: null, ...PRICES }), "starter");
    assert.equal(tierFromSubscription({ status: "active", priceIds: ["price_pro"], metadataTier: "starter" }), "starter");
});

test("cancelled or unpaid subscriptions lose paid access; past_due keeps it while Stripe retries", () => {
    for (const status of ["canceled", "unpaid", "incomplete", "incomplete_expired", "paused", null]) {
        assert.equal(tierFromSubscription({ status, priceIds: ["price_pro"], ...PRICES }), "free", String(status));
    }
    for (const status of ["active", "trialing", "past_due"]) {
        assert.equal(isActiveSubscriptionStatus(status), true, status);
    }
});

test("plan features: starter can't use Pro features, pro can use everything", () => {
    assert.equal(hasFeatureAccess("starter", "basic-dashboard"), true);
    assert.equal(hasFeatureAccess("starter", "automations"), false);
    assert.equal(hasFeatureAccess("pro", "automations"), true);
    assert.equal(hasFeatureAccess("pro", "basic-dashboard"), true);
    assert.equal(hasFeatureAccess("free", "basic-dashboard"), false);
    assert.equal(hasFeatureAccess(null, "basic-dashboard"), false);
    assert.equal(isProFeature("retry-payment"), true);
    assert.equal(isProFeature("basic-dashboard"), false);
});

test("trial days: rounds up, expires at zero, ignores bad dates", () => {
    const now = Date.now();
    assert.equal(getTrialDaysLeft(new Date(now + 13.2 * DAY)), 14);
    assert.equal(getTrialDaysLeft(new Date(now + 60 * 1000)), 1);
    assert.equal(getTrialDaysLeft(new Date(now - 1000)), 0);
    assert.equal(getTrialDaysLeft(null), null);
    assert.equal(getTrialDaysLeft("not a date"), null);
    assert.equal(hasActiveTrial(new Date(now - DAY).toISOString()), false);
    assert.equal(hasActiveTrial(new Date(now + DAY).toISOString()), true);
});

test("an active trial unlocks Pro features; once it ends, the plan decides", () => {
    const now = Date.now();
    assert.equal(canAccessFeature({ plan: "free", feature: "automations", trialEndsAt: new Date(now + DAY) }), true);
    assert.equal(canAccessFeature({ plan: "free", feature: "automations", trialEndsAt: new Date(now - DAY) }), false);
    assert.equal(canAccessFeature({ plan: "starter", feature: "automations", trialEndsAt: new Date(now - DAY) }), false);
    assert.equal(canAccessFeature({ plan: "pro", feature: "automations", trialEndsAt: null }), true);
});

import { isWorkspaceLocked, parseExemptEmails, hasActiveSubscription } from "../src/lib/billing/access-rules.ts";

test("lock: trial ended and nobody paying → locked; still in trial or paying → open", () => {
    const now = new Date("2026-11-24T12:00:00Z");
    const ended = new Date("2026-11-20T00:00:00Z");
    const future = new Date("2026-12-01T00:00:00Z");
    assert.equal(isWorkspaceLocked({ trialEndsAt: ended, subscriptions: [], now }), true);
    assert.equal(isWorkspaceLocked({ trialEndsAt: future, subscriptions: [], now }), false);
    assert.equal(isWorkspaceLocked({ trialEndsAt: null, subscriptions: [], now }), false, "trial not started yet");
    assert.equal(isWorkspaceLocked({ trialEndsAt: ended, subscriptions: [{ status: "active", currentPeriodEnd: future }], now }), false);
    assert.equal(isWorkspaceLocked({ trialEndsAt: ended, subscriptions: [{ status: "past_due", currentPeriodEnd: future }], now }), false);
});

test("lock: cancelled, expired or ended subscriptions don't keep access", () => {
    const now = new Date("2026-11-24T12:00:00Z");
    const ended = new Date("2026-11-20T00:00:00Z");
    const future = new Date("2026-12-01T00:00:00Z");
    assert.equal(isWorkspaceLocked({ trialEndsAt: ended, subscriptions: [{ status: "canceled", currentPeriodEnd: future }], now }), true);
    assert.equal(isWorkspaceLocked({ trialEndsAt: ended, subscriptions: [{ status: "active", currentPeriodEnd: ended }], now }), true);
    assert.equal(isWorkspaceLocked({ trialEndsAt: ended, subscriptions: [{ status: "active", endedAt: ended }], now }), true);
    assert.equal(hasActiveSubscription([{ status: "unpaid", currentPeriodEnd: future }], now), false);
});

test("lock: exempt owners never lock, matching email case-insensitively", () => {
    const now = new Date("2026-11-24T12:00:00Z");
    const ended = new Date("2026-11-20T00:00:00Z");
    const exempt = parseExemptEmails(" Founder@Example.com , friend@example.com,, ");
    assert.equal(exempt.size, 2);
    assert.equal(isWorkspaceLocked({ trialEndsAt: ended, subscriptions: [], ownerEmail: "founder@example.com", exemptEmails: exempt, now }), false);
    assert.equal(isWorkspaceLocked({ trialEndsAt: ended, subscriptions: [], ownerEmail: "someone@else.com", exemptEmails: exempt, now }), true);
    assert.equal(isWorkspaceLocked({ trialEndsAt: ended, subscriptions: [], ownerEmail: null, exemptEmails: exempt, now }), true);
    assert.equal(parseExemptEmails(undefined).size, 0);
});

import { buildTrialEndingEmail } from "../src/lib/billing/trialEmail.ts";

const EMAIL_BASE = {
    currency: "GBP",
    appUrl: "https://cobrai.uk/",
    atRiskMinor: 0,
    atRiskAccounts: 0,
    failedPaymentsMinor: 0,
    failedPayments: 0,
    topAccounts: [],
};

test("trial email: leads with the customer's own numbers when there are any", () => {
    const { subject, text, html } = buildTrialEndingEmail({
        ...EMAIL_BASE,
        daysRemaining: 3,
        atRiskMinor: 43100,
        atRiskAccounts: 8,
        failedPaymentsMinor: 27600,
        failedPayments: 3,
        topAccounts: [{ name: "Kite <Labs>", reason: "Payment failed twice", mrrMinor: 14900 }],
    });
    assert.equal(subject, "£707 a month at risk, and your trial ends in 3 days");
    assert.match(text, /8 customers are showing signs of leaving, worth £5,172 a year/);
    assert.match(text, /£431 a month at risk across 8 accounts/);
    assert.match(text, /£276 in 3 failed payments/);
    assert.match(text, /https:\/\/cobrai\.uk\/dashboard/);
    assert.match(html, /Kite &lt;Labs&gt;/, "account names are escaped");
    assert.doesNotMatch(html, /Kite <Labs>/);
});

test("trial email: honest short reminder without data; says 'tomorrow' on the last day", () => {
    const { subject, text } = buildTrialEndingEmail({ ...EMAIL_BASE, daysRemaining: 1 });
    assert.equal(subject, "Your Cobrai trial ends tomorrow");
    assert.doesNotMatch(text, /£0/);
    assert.match(text, /connected Stripe/);
});

import { CLAUDE_MONTHLY_LIMITS, claudePlanFor, claudeLimitMessage, claudeUsageWindowStart, monthStartUtc } from "../src/lib/ai/claudeUsageRules.ts";

test("Claude allowance: trials get the trial allowance even though they run on the Pro tier", () => {
    const now = new Date("2026-11-25T12:00:00Z");
    const future = new Date("2026-12-01T00:00:00Z");
    const past = new Date("2026-11-01T00:00:00Z");
    assert.equal(claudePlanFor({ tier: "pro", trialEndsAt: future, hasPaidSubscription: false, now }), "trial");
    assert.equal(claudePlanFor({ tier: "free", trialEndsAt: past, hasPaidSubscription: false, now }), "trial");
    assert.equal(claudePlanFor({ tier: "pro", trialEndsAt: future, hasPaidSubscription: true, now }), "pro");
    assert.equal(claudePlanFor({ tier: "starter", trialEndsAt: past, hasPaidSubscription: true, now }), "starter");
    assert.equal(claudePlanFor({ tier: "scale", trialEndsAt: null, hasPaidSubscription: true, now }), "pro");
    assert.ok(CLAUDE_MONTHLY_LIMITS.trial <= CLAUDE_MONTHLY_LIMITS.starter);
    assert.ok(CLAUDE_MONTHLY_LIMITS.starter < CLAUDE_MONTHLY_LIMITS.pro);
});

test("Claude allowance: resets on the 1st (UTC) and explains itself", () => {
    assert.equal(monthStartUtc(new Date("2026-11-25T23:59:00Z")).toISOString(), "2026-11-01T00:00:00.000Z");
    assert.match(claudeLimitMessage("starter", 100), /all 100 Claude requests included with Starter.*Upgrade/);
    assert.doesNotMatch(claudeLimitMessage("pro", 500), /Upgrade/);
});

test("trial Claude allowance covers the whole trial, paid plans reset monthly", () => {
    const now = new Date("2026-12-05T10:00:00Z");
    const started = new Date("2026-11-25T09:00:00Z");
    assert.equal(claudeUsageWindowStart({ plan: "trial", trialStartedAt: started, now }).toISOString(), started.toISOString());
    assert.equal(claudeUsageWindowStart({ plan: "starter", trialStartedAt: started, now }).toISOString(), "2026-12-01T00:00:00.000Z");
    assert.equal(claudeUsageWindowStart({ plan: "trial", trialStartedAt: null, now }).toISOString(), "2026-12-01T00:00:00.000Z");
    assert.match(claudeLimitMessage("trial", 100), /included with your trial\. Choose a plan/);
    assert.match(claudeLimitMessage("starter", 100), /resets on the 1st/);
});

// ---- Trial end: emails after the trial and the sync pause ----

import { buildTrialEmail } from "../src/lib/billing/trialEmail.ts";
import { isSyncPaused, SYNC_PAUSE_AFTER_DAYS } from "../src/lib/billing/access-rules.ts";

const STAKE_EMAIL = {
    daysRemaining: 1,
    currency: "GBP",
    appUrl: "https://cobrai.uk/",
    atRiskMinor: 2_190_000,
    atRiskAccounts: 1,
    failedPaymentsMinor: 0,
    failedPayments: 0,
    topAccounts: [{ name: "CedarWorks", reason: "Card failing", mrrMinor: 2_190_000 }],
};
const NO_STAKE_EMAIL = { ...STAKE_EMAIL, atRiskMinor: 0, atRiskAccounts: 0, topAccounts: [] };

test("trial-ended email leads with what's still at stake", () => {
    const { subject, text, html } = buildTrialEmail("ended", STAKE_EMAIL);
    assert.equal(subject, "Your trial has ended. £21,900 a month is still at risk");
    assert.match(text, /Your free trial has ended\./);
    assert.match(text, /CedarWorks: Card failing/);
    assert.match(text, /Unlock Cobrai: https:\/\/cobrai\.uk\/dashboard/);
    assert.match(html, /Unlock Cobrai &rarr;<\/a>/);
});

test("trial-ended email without data is a short, honest note", () => {
    const { subject, text } = buildTrialEmail("ended", NO_STAKE_EMAIL);
    assert.equal(subject, "Your Cobrai trial has ended");
    assert.doesNotMatch(text, /Customers about to leave/);
});

test("follow-up email says syncing has stopped", () => {
    assert.equal(buildTrialEmail("followup", STAKE_EMAIL).subject, "Your Cobrai numbers are going stale (£21,900 a month at risk)");
    const { subject, text } = buildTrialEmail("followup", { ...NO_STAKE_EMAIL, deadline: "20 December" });
    assert.equal(subject, "Your Cobrai numbers are going stale");
    assert.match(text, /Live syncing stopped on 20 December/);
});

test("trial emails show the real deadline when given", () => {
    const { text, html } = buildTrialEmail("ended", { ...STAKE_EMAIL, deadline: "20 December" });
    assert.match(text, /Live syncing stops on 20 December/);
    assert.match(html, /Live syncing stops on 20 December/);
    assert.match(buildTrialEmail("ending", { ...STAKE_EMAIL, daysRemaining: 3, deadline: "13 December" }).text, /Your free trial ends in 3 days \(13 December\)/);
});

test("syncs pause a week after an unpaid trial ends", () => {
    const now = new Date("2026-12-20T09:00:00Z");
    const daysAgo = (d) => new Date(now.getTime() - d * DAY);
    const base = { subscriptions: [], now };
    assert.equal(SYNC_PAUSE_AFTER_DAYS, 7);
    assert.equal(isSyncPaused({ ...base, trialEndsAt: daysAgo(3) }), false); // locked, but recently
    assert.equal(isSyncPaused({ ...base, trialEndsAt: daysAgo(7) }), true);
    assert.equal(isSyncPaused({ ...base, trialEndsAt: daysAgo(-2) }), false); // trial still running
    assert.equal(isSyncPaused({ ...base, trialEndsAt: null }), false);
    // Paying or exempt: never paused.
    assert.equal(
        isSyncPaused({ ...base, trialEndsAt: daysAgo(30), subscriptions: [{ status: "active", currentPeriodEnd: daysAgo(-20) }] }),
        false
    );
    assert.equal(
        isSyncPaused({ ...base, trialEndsAt: daysAgo(30), ownerEmail: "Me@Cobrai.uk", exemptEmails: new Set(["me@cobrai.uk"]) }),
        false
    );
});
