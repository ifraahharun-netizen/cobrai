import { prisma } from "@/lib/prisma";
import { assignRecoveries, decideOutcome, type OutcomeAction } from "@/lib/retention/outcomeRules";
import { loadRecoveredRevenue } from "@/lib/retention/recoveredRevenue";
import { AT_RISK_THRESHOLD } from "@/lib/risk/thresholds";

const UNDELIVERABLE = new Set(["bounced", "complained"]);

/** Statuses only the outcome rules set, so they can be withdrawn again. */
const OUTCOME_STATUSES = new Set(["recovered", "retained", "failed", "success", "completed"]);

/**
 * Works out the outcome of every action since a date and saves it. Safe to
 * run any time: it recomputes from invoices, events and current risk, so it
 * also corrects outcomes saved under the old rules.
 */
export async function refreshActionOutcomes(workspaceId: string, since: Date) {
    const now = new Date();

    const [rows, { recoveries }] = await Promise.all([
        prisma.actionExecution.findMany({
            where: {
                workspaceId,
                OR: [{ sentAt: { gte: since } }, { createdAt: { gte: since } }],
            },
            orderBy: { createdAt: "desc" },
            include: {
                customer: { select: { id: true, name: true, riskScore: true, canceledAt: true } },
                outcomeSnapshots: { orderBy: { createdAt: "asc" } },
            },
        }),
        loadRecoveredRevenue(workspaceId, since),
    ]);

    // Not actions anyone took: Stripe reporting a failed payment, emails that
    // were never really sent, and demo rows.
    const actions = rows.filter(
        (row) =>
            row.reason !== "invoice.payment_failed" && row.provider !== "dry_run" && row.isDemo !== true
    );

    const inputs = new Map<string, OutcomeAction>();
    for (const row of actions) {
        inputs.set(row.id, {
            id: row.id,
            customerId: row.customerId,
            startedAt: row.sentAt ?? row.createdAt,
            undeliverable:
                UNDELIVERABLE.has(row.status) ||
                row.outcomeSnapshots.some((s) => s.outcomeLabel === "email_bounced"),
            replied: Boolean(row.repliedAt) || row.status === "replied",
            // The first snapshot is taken when the action starts. Opens and
            // clicks add later ones that don't hold a true "before".
            riskBefore: row.outcomeSnapshots[0]?.riskScoreBefore ?? null,
            // Customer.riskScore is always kept, unlike the AccountRisk row,
            // which is deleted once the account is no longer at risk.
            riskAfter: row.customer?.riskScore ?? null,
            canceledAt: row.customer?.canceledAt ?? null,
        });
    }

    const credited = assignRecoveries([...inputs.values()], recoveries);

    const evaluated = actions.map((row) => {
        const input = inputs.get(row.id) as OutcomeAction;
        return {
            row,
            startedAt: input.startedAt,
            riskBefore: input.riskBefore,
            riskAfter: input.riskAfter,
            result: decideOutcome(input, credited.get(row.id) ?? [], now, AT_RISK_THRESHOLD),
        };
    });

    for (const { row, riskAfter, result } of evaluated) {
        let status = row.status;
        if (result.status) status = result.status;
        else if (result.label === "not_delivered") status = UNDELIVERABLE.has(row.status) ? row.status : "bounced";
        else if (OUTCOME_STATUSES.has(row.status)) status = row.sentAt ? "sent" : "pending";

        if (status !== row.status) {
            await prisma.actionExecution.update({
                where: { id: row.id },
                data: { status, outcomeAt: result.outcome === "pending" ? null : now },
            });
        }

        const baseline = row.outcomeSnapshots[0];
        const data = {
            riskScoreAfter: riskAfter,
            paymentRecovered: result.paymentRecovered,
            retainedRevenueMinor: result.retainedRevenueMinor,
            outcomeLabel: result.label,
        };

        if (!baseline) {
            await prisma.actionOutcomeSnapshot.create({
                data: { workspaceId, actionExecutionId: row.id, ...data },
            });
        } else if (baseline.outcomeLabel !== "email_bounced") {
            const changed =
                baseline.riskScoreAfter !== data.riskScoreAfter ||
                baseline.paymentRecovered !== data.paymentRecovered ||
                baseline.retainedRevenueMinor !== data.retainedRevenueMinor ||
                baseline.outcomeLabel !== data.outcomeLabel;
            if (changed) {
                await prisma.actionOutcomeSnapshot.update({ where: { id: baseline.id }, data });
            }
        }
    }

    return { evaluated, recoveries, credited };
}

/** Start of the six-calendar-month history the Retention impact page shows. */
export function outcomeHistoryStart(now: Date) {
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 5, 1));
}
