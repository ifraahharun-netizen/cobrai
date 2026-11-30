import { prisma } from "@/lib/prisma";
import type { Recovery } from "./outcomeRules";

/**
 * Revenue actually recovered since a date, in MINOR units of the workspace
 * currency. The one source for "revenue saved / protected" on every page:
 *   - invoices that failed and were later paid (amount collected)
 *   - cancellations that were scheduled and then withdrawn (that
 *     subscription's MRR, recorded by the Stripe Connect webhook)
 */
export async function loadRecoveredRevenue(workspaceId: string, since: Date) {
    const workspace = await prisma.workspace.findUnique({
        where: { id: workspaceId },
        select: { currency: true },
    });
    const currency = (workspace?.currency || "GBP").toUpperCase();

    const [invoices, reversals] = await Promise.all([
        prisma.invoice.findMany({
            where: {
                workspaceId,
                status: "paid",
                failedAt: { not: null },
                paidAt: { gte: since },
                isDemo: false,
                OR: [{ currency: null }, { currency }],
            },
            select: { customerId: true, amount: true, paidAt: true, customer: { select: { name: true } } },
        }),
        prisma.event.findMany({
            where: {
                workspaceId,
                type: "cancellation_reversed",
                occurredAt: { gte: since },
                isDemo: false,
            },
            select: { customerId: true, value: true, occurredAt: true, customer: { select: { name: true } } },
        }),
    ]);

    const recoveries: (Recovery & { customerName: string })[] = [
        ...invoices.map((invoice) => ({
            customerId: invoice.customerId,
            customerName: invoice.customer.name,
            kind: "payment" as const,
            amountMinor: Number(invoice.amount || 0),
            occurredAt: invoice.paidAt as Date, // paidAt >= since, so never null
        })),
        ...reversals.map((event) => ({
            customerId: event.customerId,
            customerName: event.customer.name,
            kind: "cancellation" as const,
            // Event.value is MAJOR units.
            amountMinor: Math.round(Number(event.value || 0) * 100),
            occurredAt: event.occurredAt,
        })),
    ].filter((recovery) => recovery.amountMinor > 0);

    return { currency, recoveries };
}
