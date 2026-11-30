import { prisma } from "@/lib/prisma";
import { outcomeHistoryStart, refreshActionOutcomes } from "@/lib/live/refreshActionOutcomes";
import { lastMonthKeys, monthKey, recoveredByMonth } from "@/lib/retention/outcomeRules";
import { AT_RISK_THRESHOLD } from "@/lib/risk/thresholds";

type ProgressKind = "email" | "notification" | "retry_payment";

type ProgressRow = {
    id: string;
    accountId?: string;
    customerId?: string;
    account: string;
    kind: ProgressKind;
    action: string;
    aiReason: string;
    outcome: "success" | "pending" | "failed";
    mrrSavedMinor: number;
    riskScore: number;
    date: string;
};

type RecentSavedRow = {
    id: string;
    customerId: string;
    account: string;
    action: string;
    mrrSavedMinor: number;
    date: string;
};

type PriorityAccountRow = {
    id: string;
    account: string;
    aiReason: string;
    mrrMinor: number;
    riskScore: number;
};

type ActionPerformanceRow = {
    id: string;
    action: string;
    executions: number;
    mrrSavedMinor: number;
    avgRiskDecreasePct: number;
};

type InternalActionRow = {
    id: string;
    accountId?: string;
    customerId?: string;
    account: string;
    kind: ProgressKind;
    action: string;
    aiReason: string;
    outcome: "success" | "pending" | "failed";
    mrrSavedMinor: number;
    riskScore: number;
    date: string;
    actionType: string;
    riskBefore: number | null;
    riskAfter: number | null;
};

function getProgressKind(actionType?: string | null): ProgressKind {
    const value = (actionType || "").toLowerCase();

    if (
        value.includes("retry_payment") ||
        value.includes("payment_retry") ||
        value.includes("billing_retry") ||
        value.includes("retry")
    ) {
        return "retry_payment";
    }

    if (
        value.includes("notification") ||
        value.includes("alert") ||
        value.includes("reminder") ||
        value.includes("in_app")
    ) {
        return "notification";
    }

    return "email";
}

function actionTypeLabel(type?: string | null) {
    switch ((type || "").toLowerCase()) {
        case "billing_recovery_email":
            return "Billing recovery email";
        case "reengagement_email":
            return "Re-engagement email";
        case "checkin_email":
            return "Check-in email";
        case "expansion_email":
            return "Expansion email";

        case "renewal_notification":
            return "Renewal reminder notification";
        case "health_alert_notification":
            return "Customer health alert";
        case "billing_warning_notification":
            return "Billing warning notification";
        case "in_app_notification":
            return "In-app notification";

        case "retry_payment":
            return "Retry payment workflow";
        case "retry_payment_scheduled":
            return "Retry payment scheduled";
        case "retry_payment_recovered":
            return "Retry payment recovered";
        case "retry_payment_failed":
            return "Retry payment failed";

        default:
            return "Retention action";
    }
}

function percentDelta(current: number, previous: number) {
    if (!previous) return current ? 100 : 0;
    return Math.round(((current - previous) / previous) * 100);
}

function safeNumber(value: unknown) {
    return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

export async function getLiveProgress(
    workspaceId: string,
    workspaceTier: string,
    connectedIntegrations: string[]
) {
    const now = new Date();
    const months = lastMonthKeys(now, 6);
    const [previousMonthKey, currentMonthKey] = months.slice(-2);

    const [{ evaluated, recoveries, credited }, priorityRisks] = await Promise.all([
        refreshActionOutcomes(workspaceId, outcomeHistoryStart(now)),
        prisma.accountRisk.findMany({
            where: {
                workspaceId,
                isDemo: false,
                riskScore: { gte: AT_RISK_THRESHOLD },
            },
            include: {
                customer: {
                    select: {
                        id: true,
                        name: true,
                        mrr: true,
                    },
                },
            },
            orderBy: [{ riskScore: "desc" }, { updatedAt: "desc" }],
            take: 5,
        }),
    ]);

    const actionRows: InternalActionRow[] = evaluated.map(
        ({ row: action, startedAt, riskBefore, riskAfter, result }) => {
            const actionType = action.actionType || "retention_action";

            return {
                id: action.id,
                customerId: action.customerId || undefined,
                accountId: action.accountRiskId || undefined,
                account: action.customer?.name || "Unknown account",
                kind: getProgressKind(actionType),
                action: actionTypeLabel(actionType),
                aiReason:
                    action.reason ||
                    action.aiHeadline ||
                    action.subject ||
                    "Retention workflow triggered",
                outcome: result.outcome,
                mrrSavedMinor: result.retainedRevenueMinor,
                riskScore: safeNumber(riskAfter ?? riskBefore),
                date: startedAt.toISOString(),
                actionType,
                riskBefore,
                riskAfter,
            };
        }
    );

    const inMonth = (key: string) => (row: InternalActionRow) => monthKey(new Date(row.date)) === key;
    const currentRows = actionRows.filter(inMonth(currentMonthKey));
    const previousRows = actionRows.filter(inMonth(previousMonthKey));

    const currentSuccessRows = currentRows.filter((row) => row.outcome === "success");
    const previousSuccessRows = previousRows.filter((row) => row.outcome === "success");

    // Money comes from recovered invoices and withdrawn cancellations in the
    // month, the same figure the Dashboard and Metrics use.
    const recoveriesIn = (key: string) => recoveries.filter((r) => monthKey(r.occurredAt) === key);
    const monthlyProtected = recoveredByMonth(recoveries, months);
    const mrrProtectedMinor = monthlyProtected[5].valueMinor;
    const previousMrrProtectedMinor = monthlyProtected[4].valueMinor;

    const savedCustomers = (rows: InternalActionRow[], key: string) =>
        new Set([
            ...rows.map((row) => row.customerId || row.accountId || row.id),
            ...recoveriesIn(key).map((r) => r.customerId),
        ]).size;

    const accountsSaved = savedCustomers(currentSuccessRows, currentMonthKey);
    const previousAccountsSaved = savedCustomers(previousSuccessRows, previousMonthKey);

    const actionsExecuted = currentRows.length;
    const previousActionsExecuted = previousRows.length;

    const successRate = actionsExecuted
        ? Math.round((currentSuccessRows.length / actionsExecuted) * 100)
        : 0;

    const previousSuccessRate = previousActionsExecuted
        ? Math.round((previousSuccessRows.length / previousActionsExecuted) * 100)
        : 0;

    const actionLabelById = new Map(actionRows.map((row) => [row.id, row.action]));
    const actionFor = (recovery: (typeof recoveries)[number]) => {
        for (const [actionId, list] of credited) {
            if (list.includes(recovery)) return actionLabelById.get(actionId);
        }
        return undefined;
    };

    const recentMrrSaved: RecentSavedRow[] = recoveriesIn(currentMonthKey)
        .sort((a, b) => b.amountMinor - a.amountMinor)
        .slice(0, 5)
        .map((r, index) => ({
            id: `${r.customerId}-${index}`,
            customerId: r.customerId,
            account: r.customerName,
            action:
                actionFor(r) ?? (r.kind === "payment" ? "Failed payment recovered" : "Cancellation withdrawn"),
            mrrSavedMinor: r.amountMinor,
            date: r.occurredAt.toISOString(),
        }));

    const nextPriorityAccounts: PriorityAccountRow[] = priorityRisks.map((risk) => ({
        id: risk.customer?.id || risk.id,
        account: risk.customer?.name || risk.companyName,
        aiReason: risk.reasonLabel,
        mrrMinor: Math.max(
            0,
            // Customer.mrr is MINOR units, AccountRisk.mrr is MAJOR.
            Math.round(risk.customer ? Number(risk.customer.mrr || 0) : Number(risk.mrr || 0) * 100)
        ),
        riskScore: risk.riskScore,
    }));

    const progressBreakdown: ProgressRow[] = currentRows.map((row) => ({
        id: row.id,
        customerId: row.customerId,
        accountId: row.accountId,
        account: row.account,
        kind: row.kind,
        action: row.action,
        aiReason: row.aiReason,
        outcome: row.outcome,
        mrrSavedMinor: row.mrrSavedMinor,
        riskScore: row.riskScore,
        date: row.date,
    }));

    const performanceMap = new Map<
        string,
        {
            action: string;
            executions: number;
            mrrSavedMinor: number;
            riskDecreasePcts: number[];
        }
    >();

    for (const row of currentRows) {
        const key = row.actionType;
        const current =
            performanceMap.get(key) || {
                action: actionTypeLabel(row.actionType),
                executions: 0,
                mrrSavedMinor: 0,
                riskDecreasePcts: [],
            };

        current.executions += 1;
        current.mrrSavedMinor += row.outcome === "success" ? row.mrrSavedMinor : 0;

        if (
            typeof row.riskBefore === "number" &&
            typeof row.riskAfter === "number" &&
            row.riskBefore > 0 &&
            row.riskAfter < row.riskBefore
        ) {
            current.riskDecreasePcts.push(
                Math.round(((row.riskBefore - row.riskAfter) / row.riskBefore) * 100)
            );
        }

        performanceMap.set(key, current);
    }

    const actionPerformance: ActionPerformanceRow[] = Array.from(performanceMap.entries()).map(
        ([key, value]) => ({
            id: key,
            action: value.action,
            executions: value.executions,
            mrrSavedMinor: value.mrrSavedMinor,
            avgRiskDecreasePct: value.riskDecreasePcts.length
                ? Math.round(
                    value.riskDecreasePcts.reduce((sum, n) => sum + n, 0) /
                    value.riskDecreasePcts.length
                )
                : 0,
        })
    );

    return {
        mode: "live" as const,
        workspaceTier,
        connectedIntegrations,
        kpis: {
            mrrProtectedMinor,
            accountsSaved,
            actionsExecuted,
            successRate,
            mrrProtectedPct: percentDelta(mrrProtectedMinor, previousMrrProtectedMinor),
            accountsSavedPct: percentDelta(accountsSaved, previousAccountsSaved),
            actionsExecutedPct: percentDelta(actionsExecuted, previousActionsExecuted),
            successRatePct: percentDelta(successRate, previousSuccessRate),
        },
        monthlyProtected,
        recentMrrSaved,
        nextPriorityAccounts,
        progressBreakdown,
        actionPerformance,
    };
}