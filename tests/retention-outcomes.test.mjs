// Rules for what counts as saved revenue and a successful action, and the
// money units AI features are given. Run: npm run test:metrics
import { test } from "node:test";
import assert from "node:assert/strict";

import {
    assignRecoveries,
    decideOutcome,
    lastMonthKeys,
    recoveredByMonth,
} from "../src/lib/retention/outcomeRules.ts";
import { minorToMajor } from "../src/lib/money.ts";

const d = (iso) => new Date(`${iso}T12:00:00Z`);
const NOW = d("2026-11-30");

const action = (fields = {}) => ({
    id: "a1",
    customerId: "c1",
    startedAt: d("2026-11-20"),
    undeliverable: false,
    replied: false,
    riskBefore: 76,
    riskAfter: 76,
    canceledAt: null,
    ...fields,
});
const payment = (fields = {}) => ({
    customerId: "c1",
    kind: "payment",
    amountMinor: 8400,
    occurredAt: d("2026-11-25"),
    ...fields,
});
const decide = (a, recoveries = []) => decideOutcome(a, recoveries, NOW, 60);

test("money: pence become pounds at every size (£84 is never £8,400)", () => {
    for (const [pence, pounds] of [[1, 0.01], [4700, 47], [8400, 84], [9999, 99.99], [10000, 100], [21900, 219]]) {
        assert.equal(minorToMajor(pence), pounds);
    }
    assert.equal(minorToMajor(null), 0);
    assert.equal(minorToMajor(NaN), 0);
});

test("sending an email is pending, not a save", () => {
    const r = decide(action());
    assert.equal(r.outcome, "pending");
    assert.equal(r.retainedRevenueMinor, 0);
});

test("a recovered payment is a save worth exactly what was collected", () => {
    const r = decide(action(), [payment()]);
    assert.deepEqual([r.outcome, r.status, r.paymentRecovered, r.retainedRevenueMinor], ["success", "recovered", true, 8400]);
});

test("a withdrawn cancellation is a save, not a recovered payment", () => {
    const r = decide(action(), [payment({ kind: "cancellation", amountMinor: 4700 })]);
    assert.deepEqual([r.outcome, r.status, r.paymentRecovered, r.retainedRevenueMinor], ["success", "retained", false, 4700]);
});

test("leaving the at-risk list is a win worth £0; a smaller drop is not a win", () => {
    const cleared = decide(action({ riskAfter: 30 }));
    assert.deepEqual([cleared.outcome, cleared.retainedRevenueMinor], ["success", 0]);
    assert.equal(decide(action({ riskAfter: 70 })).outcome, "pending");
    assert.equal(decide(action({ riskBefore: null, riskAfter: 10 })).outcome, "pending");
});

test("cancelling after the action fails it, even though a cancelled customer's risk is 0", () => {
    assert.equal(decide(action({ riskAfter: 0, canceledAt: d("2026-11-26") })).outcome, "failed");
});

test("bounced emails fail and never earn credit", () => {
    const bounced = action({ undeliverable: true });
    assert.equal(decide(bounced).outcome, "failed");
    assert.equal(assignRecoveries([bounced], [payment()]).size, 0);
});

test("replies succeed; no result after 30 days fails", () => {
    assert.equal(decide(action({ replied: true })).outcome, "success");
    assert.equal(decide(action({ startedAt: d("2026-10-31") })).outcome, "pending"); // exactly 30 days
    assert.equal(decide(action({ startedAt: d("2026-10-30") })).outcome, "failed");
});

test("each recovery is credited once, to the latest action before it", () => {
    const first = action({ id: "first", startedAt: d("2026-11-10") });
    const second = action({ id: "second", startedAt: d("2026-11-20") });
    const after = action({ id: "after", startedAt: d("2026-11-28") });
    const other = action({ id: "other", customerId: "c2" });
    const credited = assignRecoveries([first, second, after, other], [payment()]);
    assert.deepEqual([...credited.keys()], ["second"]);
});

test("a recovery long after the action, or before it, is not credited", () => {
    assert.equal(assignRecoveries([action({ startedAt: d("2026-09-01") })], [payment()]).size, 0);
    assert.equal(assignRecoveries([action({ startedAt: d("2026-11-26") })], [payment()]).size, 0);
});

test("monthly totals match the demo story and cross a year end", () => {
    const months = lastMonthKeys(NOW, 6);
    assert.deepEqual(months, ["2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11"]);
    const rows = recoveredByMonth(
        [payment(), payment({ kind: "cancellation", amountMinor: 4700 }), payment({ occurredAt: d("2025-11-25") })],
        months
    );
    assert.equal(rows.at(-1).valueMinor, 13100);
    assert.equal(rows.reduce((s, r) => s + r.valueMinor, 0), 13100);
    assert.deepEqual(lastMonthKeys(d("2027-01-31"), 2), ["2026-12", "2027-01"]);
});
