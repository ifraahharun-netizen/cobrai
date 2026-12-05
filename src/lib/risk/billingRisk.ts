/**
 * Risk inputs from billing data, shared by the Stripe sync (which stores
 * Customer.riskScore) and the accounts-at-risk route (which recomputes it with
 * reasons), so both give the same score. Pure module.
 *
 * Activity and usage come from a connected usage tool; without one they are
 * unknown (null) and never count against a customer.
 */
import type { CustomerUsage } from "@/lib/usage/summary";

/** Percentage drop for risk scoring: 0 when usage grew, null when unknown. */
export function usageDropPct(usage: CustomerUsage | undefined) {
    return usage?.changePct == null ? null : Math.max(0, -usage.changePct);
}

export type CustomerInvoiceRow = {
    status: string;
    dueAt: Date;
    paidAt: Date | null;
    failedAt: Date | null;
};

export function billingRiskInputs(args: {
    mrrMinor: number;
    previousMonthMrrMinor: number | null;
    subscriptionStatus: string;
    cancelAtPeriodEnd: boolean;
    invoices: CustomerInvoiceRow[];
    supportTicketsOpen?: number;
    usage?: CustomerUsage;
}) {
    const unpaid = args.invoices.filter((i) => i.status === "failed" || i.status === "uncollectible");
    const prev = args.previousMonthMrrMinor;
    return {
        churnRisk: null,
        healthScore: null,
        lastActiveAt: args.usage ? new Date(args.usage.lastActiveAt) : null,
        usageDropPct: usageDropPct(args.usage),
        invoices: unpaid.map((i) => ({ status: "failed", dueAt: i.dueAt, paidAt: i.paidAt })),
        failedPayments: unpaid.length,
        subscriptionStatus: args.subscriptionStatus,
        cancelAtPeriodEnd: args.cancelAtPeriodEnd,
        mrrChangePct: prev && prev > 0 ? ((args.mrrMinor - prev) / prev) * 100 : null,
        supportTicketsOpen: args.supportTicketsOpen ?? null,
        mrr: args.mrrMinor,
    };
}
