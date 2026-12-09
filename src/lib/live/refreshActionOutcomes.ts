import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { AT_RISK_THRESHOLD } from "@/lib/risk/thresholds";
import { getUsage } from "@/lib/usage/current";

/**
 * Whether a retention action (email, payment recovery, notification) worked.
 *
 * An action starts out pending. It gets a result once, when one is known, and
 * keeps it: the result and the revenue it protected are saved on the action's
 * first outcome snapshot (the one written when it was sent) and never redone.
 *
 * Results, in order of strength:
 * - recovered: the customer had unpaid invoices when it was sent, and none now;
 * - retained: product usage (from a usage tool) after it was sent, or risk
 *   that was at the at-risk threshold or above is now below it;
 * - after OUTCOME_WINDOW_DAYS: retained if risk fell by MEANINGFUL_RISK_DROP
 *   points or more, otherwise failed.
 * Bounced or complained emails are failed by the Resend webhook.
 */

export const SUCCESS_STATUSES = ["recovered", "retained", "replied"];
export const FAILED_STATUSES = ["failed", "bounced", "complained"];
const FINAL_STATUSES = [...SUCCESS_STATUSES, ...FAILED_STATUSES];
/** Set only by the email webhook / inbox, so they are never redone. */
const EXTERNAL_FINAL_STATUSES = ["replied", "bounced", "complained"];

export const OUTCOME_WINDOW_DAYS = 7;
const MEANINGFUL_RISK_DROP = 10;
/** Marks results decided by these rules. Older results are decided again once. */
const OUTCOME_VERSION = 2;

const UNPAID_INVOICE_STATUSES = ["failed", "past_due", "open", "overdue"];
const DAY_MS = 86_400_000;

export type OutcomeDecision = {
    status: "recovered" | "retained" | "failed";
    label: "payment_recovered" | "active_again" | "retained" | "risk_decreased" | "no_change";
};

export function decideOutcome(args: {
    startedAt: Date;
    now: number;
    riskBefore: number | null;
    riskNow: number | null;
    unpaidInvoicesBefore: number;
    unpaidInvoicesNow: number;
    /** Last product activity from a usage tool; null when no usage tool knows. */
    usageActiveAt: Date | null;
}): OutcomeDecision | null {
    const { startedAt, now, riskBefore, riskNow, unpaidInvoicesBefore, unpaidInvoicesNow, usageActiveAt } = args;

    if (unpaidInvoicesBefore > 0 && unpaidInvoicesNow === 0) {
        return { status: "recovered", label: "payment_recovered" };
    }
    if (usageActiveAt && usageActiveAt.getTime() > startedAt.getTime()) {
        return { status: "retained", label: "active_again" };
    }
    if (riskBefore !== null && riskNow !== null && riskBefore >= AT_RISK_THRESHOLD && riskNow < AT_RISK_THRESHOLD) {
        return { status: "retained", label: "retained" };
    }
    if (now - startedAt.getTime() < OUTCOME_WINDOW_DAYS * DAY_MS) return null;
    if (riskBefore !== null && riskNow !== null && riskBefore - riskNow >= MEANINGFUL_RISK_DROP) {
        return { status: "retained", label: "risk_decreased" };
    }
    return { status: "failed", label: "no_change" };
}

type SnapshotMeta = Record<string, unknown> & {
    outstandingInvoicesBefore?: number;
    outcomeVersion?: number;
};

function readMeta(value: unknown): SnapshotMeta {
    return value && typeof value === "object" && !Array.isArray(value) ? { ...(value as SnapshotMeta) } : {};
}

function churnRiskToPct(value: number | null | undefined) {
    const n = Number(value);
    if (!Number.isFinite(n)) return null;
    return n <= 1 ? Math.round(n * 100) : Math.round(n);
}

/**
 * Decides the actions from the last 90 days that have no result yet. Reads in
 * a handful of batched queries and writes only the actions it decides.
 */
export async function refreshRecentActionOutcomes(workspaceId: string) {
    const now = Date.now();
    const since = new Date(now - 90 * DAY_MS);

    const actions = await prisma.actionExecution.findMany({
        where: {
            workspaceId,
            status: { notIn: EXTERNAL_FINAL_STATUSES },
            OR: [{ sentAt: { gte: since } }, { sentAt: null, createdAt: { gte: since } }],
        },
        select: {
            id: true,
            status: true,
            customerId: true,
            accountRiskId: true,
            sentAt: true,
            createdAt: true,
            // The first snapshot is the one written when the action was sent.
            outcomeSnapshots: { orderBy: { createdAt: "asc" }, take: 1 },
        },
    });

    const open = actions.filter((action) => {
        const meta = readMeta(action.outcomeSnapshots[0]?.metadata);
        return !(FINAL_STATUSES.includes(action.status) && meta.outcomeVersion === OUTCOME_VERSION);
    });
    if (!open.length) return { ok: true, checked: 0, decided: 0 };

    const riskIds = [...new Set(open.map((a) => a.accountRiskId).filter((id): id is string => !!id))];
    const risks = riskIds.length
        ? await prisma.accountRisk.findMany({
            where: { workspaceId, id: { in: riskIds } },
            select: { id: true, riskScore: true, customerId: true },
        })
        : [];
    const riskById = new Map(risks.map((r) => [r.id, r]));

    const customerIdOf = (action: (typeof open)[number]) =>
        action.customerId || (action.accountRiskId ? riskById.get(action.accountRiskId)?.customerId : null) || null;

    const customerIds = [...new Set(open.map(customerIdOf).filter((id): id is string => !!id))];
    const [customers, unpaid, usage] = await Promise.all([
        customerIds.length
            ? prisma.customer.findMany({
                where: { workspaceId, id: { in: customerIds } },
                select: { id: true, mrr: true, riskScore: true, churnRisk: true },
            })
            : [],
        customerIds.length
            ? prisma.invoice.groupBy({
                by: ["customerId"],
                where: { workspaceId, customerId: { in: customerIds }, status: { in: UNPAID_INVOICE_STATUSES } },
                _count: { _all: true },
            })
            : [],
        getUsage(workspaceId),
    ]);
    const customerById = new Map(customers.map((c) => [c.id, c]));
    const unpaidByCustomer = new Map(unpaid.map((row) => [row.customerId, row._count._all]));

    let decided = 0;

    for (const action of open) {
        const snapshot = action.outcomeSnapshots[0] ?? null;
        const meta = readMeta(snapshot?.metadata);
        const customerId = customerIdOf(action);
        const customer = customerId ? customerById.get(customerId) : undefined;
        const risk = action.accountRiskId ? riskById.get(action.accountRiskId) : undefined;
        // A customer whose risk dropped off the at-risk list has no AccountRisk row any more.
        const riskNow = risk?.riskScore ?? customer?.riskScore ?? null;
        const usageActiveAt = customerId ? usage.get(customerId)?.lastActiveAt : undefined;
        const startedAt = action.sentAt ?? action.createdAt;

        const decision = decideOutcome({
            startedAt,
            now,
            riskBefore: snapshot?.riskScoreBefore ?? null,
            riskNow,
            unpaidInvoicesBefore: typeof meta.outstandingInvoicesBefore === "number" ? meta.outstandingInvoicesBefore : 0,
            unpaidInvoicesNow: customerId ? unpaidByCustomer.get(customerId) ?? 0 : 0,
            usageActiveAt: usageActiveAt ? new Date(usageActiveAt) : null,
        });

        if (!decision) {
            // Still waiting. An old result from the previous rules goes back to pending.
            if (FINAL_STATUSES.includes(action.status)) {
                await prisma.actionExecution.updateMany({
                    where: { id: action.id, status: action.status },
                    data: { status: "sent", outcomeAt: null },
                });
            }
            continue;
        }

        // Claim it, so two page loads at once can't both record it. Customer.mrr is minor units.
        const claimed = await prisma.actionExecution.updateMany({
            where: { id: action.id, status: action.status },
            data: { status: decision.status, outcomeAt: new Date(now) },
        });
        if (claimed.count !== 1) continue;

        const mrrNow = customer?.mrr ?? null;
        const retainedRevenueMinor =
            decision.status === "failed" ? 0 : Math.max(0, Math.round(mrrNow ?? snapshot?.mrrBefore ?? 0));
        const result = {
            riskScoreAfter: riskNow,
            mrrAfter: mrrNow,
            churnRiskAfter: churnRiskToPct(customer?.churnRisk),
            paymentRecovered: decision.label === "payment_recovered",
            retainedRevenueMinor,
            outcomeLabel: decision.label,
            metadata: {
                ...meta,
                unpaidInvoicesAtResult: customerId ? unpaidByCustomer.get(customerId) ?? 0 : 0,
                outcomeVersion: OUTCOME_VERSION,
            } as Prisma.InputJsonObject,
        };

        if (snapshot) {
            await prisma.actionOutcomeSnapshot.update({ where: { id: snapshot.id }, data: result });
        } else {
            await prisma.actionOutcomeSnapshot.create({
                data: { workspaceId, actionExecutionId: action.id, ...result },
            });
        }
        decided += 1;
    }

    return { ok: true, checked: open.length, decided };
}
