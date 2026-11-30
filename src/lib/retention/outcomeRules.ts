/**
 * The rules for what counts as saved revenue and what counts as a successful
 * action. Pure (no database), so they can be tested directly.
 *
 *   - Revenue is protected only when money was actually kept: a failed invoice
 *     that was later paid, or a scheduled cancellation that was withdrawn.
 *   - Sending, opening or clicking an email is not an outcome.
 *   - Each recovery is credited to one action at most, so it is never counted twice.
 */

/** How long after an action a result can be credited to it. */
export const OUTCOME_WINDOW_DAYS = 30;

const DAY_MS = 24 * 60 * 60 * 1000;

export type Recovery = {
    customerId: string;
    kind: "payment" | "cancellation";
    amountMinor: number;
    occurredAt: Date;
};

export type OutcomeAction = {
    id: string;
    customerId: string | null;
    startedAt: Date;
    /** Could not be delivered (bounced, complained, or the send failed). */
    undeliverable: boolean;
    replied: boolean;
    riskBefore: number | null;
    riskAfter: number | null;
    canceledAt: Date | null;
};

export type ActionOutcome = {
    outcome: "success" | "pending" | "failed";
    /** Value for ActionExecution.status; null leaves the delivery status alone. */
    status: "recovered" | "retained" | "replied" | "failed" | null;
    label: string;
    paymentRecovered: boolean;
    retainedRevenueMinor: number;
};

/** Credits each recovery to the customer's latest eligible action before it. */
export function assignRecoveries(
    actions: OutcomeAction[],
    recoveries: Recovery[]
): Map<string, Recovery[]> {
    const byAction = new Map<string, Recovery[]>();

    for (const recovery of recoveries) {
        const at = recovery.occurredAt.getTime();
        let best: OutcomeAction | null = null;

        for (const action of actions) {
            const start = action.startedAt.getTime();
            if (action.customerId !== recovery.customerId || action.undeliverable) continue;
            if (start > at || at - start > OUTCOME_WINDOW_DAYS * DAY_MS) continue;
            if (!best || start > best.startedAt.getTime()) best = action;
        }

        if (best) byAction.set(best.id, [...(byAction.get(best.id) ?? []), recovery]);
    }

    return byAction;
}

export function decideOutcome(
    action: OutcomeAction,
    recoveries: Recovery[],
    now: Date,
    atRiskThreshold: number
): ActionOutcome {
    const none = { paymentRecovered: false, retainedRevenueMinor: 0 };

    if (action.undeliverable) {
        return { outcome: "failed", status: null, label: "not_delivered", ...none };
    }

    if (recoveries.length) {
        const paymentRecovered = recoveries.some((r) => r.kind === "payment");
        return {
            outcome: "success",
            status: paymentRecovered ? "recovered" : "retained",
            label: paymentRecovered ? "payment_recovered" : "cancellation_withdrawn",
            paymentRecovered,
            retainedRevenueMinor: recoveries.reduce((sum, r) => sum + r.amountMinor, 0),
        };
    }

    if (action.canceledAt && action.canceledAt >= action.startedAt) {
        return { outcome: "failed", status: "failed", label: "canceled", ...none };
    }

    if (action.replied) {
        return { outcome: "success", status: "replied", label: "replied", ...none };
    }

    // Left the at-risk list. A win, but no money was recovered, so it adds £0.
    if (
        action.riskBefore !== null &&
        action.riskAfter !== null &&
        action.riskBefore >= atRiskThreshold &&
        action.riskAfter < atRiskThreshold
    ) {
        return { outcome: "success", status: "retained", label: "risk_cleared", ...none };
    }

    if (now.getTime() - action.startedAt.getTime() > OUTCOME_WINDOW_DAYS * DAY_MS) {
        return { outcome: "failed", status: "failed", label: "no_change", ...none };
    }

    return { outcome: "pending", status: null, label: "pending", ...none };
}

/** Recovered revenue per calendar month, for the given YYYY-MM keys. */
export function recoveredByMonth(recoveries: Recovery[], months: string[]) {
    const totals = new Map(months.map((month) => [month, 0]));

    for (const { occurredAt, amountMinor } of recoveries) {
        const key = monthKey(occurredAt);
        if (totals.has(key)) totals.set(key, (totals.get(key) ?? 0) + amountMinor);
    }

    return months.map((month) => ({ month, valueMinor: totals.get(month) ?? 0 }));
}

/** YYYY-MM in UTC, so the result doesn't depend on the server's time zone. */
export function monthKey(date: Date) {
    return date.toISOString().slice(0, 7);
}

/** The last `count` YYYY-MM keys, ending with the month of `now`. */
export function lastMonthKeys(now: Date, count: number) {
    return Array.from({ length: count }, (_, index) =>
        monthKey(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - (count - 1 - index), 1)))
    );
}
