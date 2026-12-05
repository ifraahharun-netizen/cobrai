// Ticket counts given to Claude and automations are real or absent, never
// guessed from risk or billing. Run: npm run test:metrics
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildCustomerFacts } from "../src/lib/ai/buildCustomerFacts.ts";

// Risky enough that the old guess would have said 5 tickets.
const customer = (id) => ({ id, name: id, mrr: 1000, churnRisk: 0.9, healthScore: 20, lastActiveAt: null });
const failedInvoices = [{ customer: { id: "a", name: "a" }, amount: 100, dueAt: new Date() }];
const facts = (openTickets, usage = new Map()) =>
    buildCustomerFacts({ customers: [customer("a"), customer("b")], failedInvoices, openTickets, usage });

test("without known tickets there is no count and no support flag", () => {
    for (const fact of facts(new Map())) {
        assert.ok(!JSON.stringify(fact).includes("supportTicketCount"));
        assert.ok(!fact.reasonFlags.includes("support_friction"));
    }
});

test("known tickets are passed through per customer, and three or more set the flag", () => {
    const [a, b] = facts(new Map([["a", 4], ["b", 2]]));
    assert.equal(a.supportTicketCount, 4);
    assert.ok(a.reasonFlags.includes("support_friction"));
    assert.equal(b.supportTicketCount, 2);
    assert.ok(!b.reasonFlags.includes("support_friction"));
});

test("logins, seats, engagement and usage trends are never made up", () => {
    const [fact] = facts(new Map());
    for (const key of ["recentLoginCount", "teamSeats", "engagementScore", "usageTrend"]) assert.ok(!(key in fact), key);
    for (const flag of ["minimal_logins", "low_engagement", "usage_declining"]) assert.ok(!fact.reasonFlags.includes(flag), flag);
    assert.equal(fact.daysInactive, null);
});

test("a failed payment keeps its own recommendation", async () => {
    const { buildActionFirstRecommendations } = await import("../src/lib/ai/actionFirst.ts");
    const customerFacts = facts(new Map());
    const insight = { kind: "billing_failed", focusId: "a", title: "t", text: "x", severity: "high", action: { type: "send_billing_recovery_email", title: "t", description: "d", priority: "high" } };
    const [rec] = buildActionFirstRecommendations({ insights: [insight], customerFacts });
    assert.equal(rec.actionTitle, "Recover failed payment immediately");
});

test("the support score comes from tickets, or is unknown", async () => {
    const { supportScoreFromTickets } = await import("../src/lib/risk/computeRiskScore.ts");
    assert.deepEqual([undefined, 1, 4, 20].map(supportScoreFromTickets), [null, 85, 40, 0]);
});

test("AI amounts are the customer's MRR in pence, not 100 times it", async () => {
    const { buildActionFirstRecommendations } = await import("../src/lib/ai/actionFirst.ts");
    const { recommendActions } = await import("../src/lib/ai/recommendActions.ts");
    const customerFacts = facts(new Map()); // mrr 1000 = £10.00
    const insights = [{ kind: "high_churn", focusId: "b", title: "t", text: "x", severity: "high", action: { type: "assign_csm_outreach", title: "t", description: "d", priority: "high" } }];
    assert.equal(buildActionFirstRecommendations({ insights, customerFacts })[0].mrrAtRiskMinor, 1000);
    assert.equal(recommendActions(insights, customerFacts)[0].mrrSavedMinor, 1000);
});

test("real usage is passed through, and a drop never hides a failed payment", async () => {
    const { buildActionFirstRecommendations } = await import("../src/lib/ai/actionFirst.ts");
    const u = { activeDays7d: 1, activeDays30d: 4, changePct: -60, lastActiveAt: new Date().toISOString() };
    const customerFacts = facts(new Map(), new Map([["a", u], ["b", u]]));
    assert.equal(customerFacts[0].activeDays30d, 4);
    assert.equal(customerFacts[0].usageChangePct, -60);
    const title = (focusId) => buildActionFirstRecommendations({ customerFacts, insights: [{ kind: "low_health", focusId, title: "t", text: "x", severity: "high", action: { type: "monitor_account", title: "t", description: "d", priority: "low" } }] })[0].actionTitle;
    assert.equal(title("a"), "Recover failed payment immediately");
    assert.equal(title("b"), "Recover declining product usage");
});
