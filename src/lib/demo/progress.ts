import { getDemoDashboardData } from "./dashboard";

export type ProgressKind = "email" | "retry_payment";

export type ProgressApiResponse = {
    mode: "demo" | "live";
    workspaceTier: string;
    connectedIntegrations: string[];
    kpis: {
        mrrProtectedMinor: number;
        accountsSaved: number;
        actionsExecuted: number;
        successRate: number;
        mrrProtectedPct: number;
        accountsSavedPct: number;
        actionsExecutedPct: number;
        successRatePct: number;
    };
    previous?: {
        mrrProtectedMinor: number;
        accountsSaved: number;
        actionsExecuted: number;
        successRate: number | null;
    };
    recentMrrSaved: {
        id: string;
        account: string;
        mrrSavedMinor: number;
    }[];
    nextPriorityAccounts: {
        id: string;
        account: string;
        aiReason: string;
        mrrMinor: number;
        riskScore: number;
    }[];
    progressBreakdown: {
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
    }[];
    actionPerformance: {
        id: string;
        action: string;
        executions: number;
        mrrSavedMinor: number;
        avgRiskDecreasePct: number;
    }[];
};

/**
 * Progress demo data is the same saved and pending accounts the Dashboard
 * shows (from the shared demo story), so "revenue saved" matches everywhere.
 */
/** Last month's figure from this month's and its % change. */
function fromChange(current: number, pctChange: number) {
    return pctChange > -100 ? Math.max(0, Math.round(current / (1 + pctChange / 100))) : 0;
}

export function getDemoProgress(): ProgressApiResponse {
    const progress = getDemoDashboardData("en-GB").progressData;
    const breakdown = progress.progressBreakdown;

    const byAction = new Map<string, ProgressApiResponse["actionPerformance"][number]>();
    for (const row of breakdown) {
        const current = byAction.get(row.action) ?? {
            id: `perf-${row.action.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
            action: row.action,
            executions: 0,
            mrrSavedMinor: 0,
            avgRiskDecreasePct: row.outcome === "success" ? 18 : 0,
        };
        current.executions += 1;
        current.mrrSavedMinor += row.mrrSavedMinor;
        byAction.set(row.action, current);
    }

    // Success rate counts only actions with a result, as on live workspaces.
    const won = breakdown.filter((row) => row.outcome === "success").length;
    // The demo story has no failed actions.
    const decided = won;
    const kpis = { ...progress.kpis, successRate: decided ? Math.round((won / decided) * 100) : 0 };

    return {
        mode: "demo",
        workspaceTier: "starter",
        connectedIntegrations: [],
        kpis,
        previous: {
            mrrProtectedMinor: fromChange(progress.kpis.mrrProtectedMinor, progress.kpis.mrrProtectedPct),
            accountsSaved: fromChange(progress.kpis.accountsSaved, progress.kpis.accountsSavedPct),
            actionsExecuted: fromChange(progress.kpis.actionsExecuted, progress.kpis.actionsExecutedPct),
            successRate: fromChange(kpis.successRate, progress.kpis.successRatePct),
        },
        recentMrrSaved: progress.recentMrrSaved,
        nextPriorityAccounts: progress.nextPriorityAccounts,
        progressBreakdown: breakdown,
        actionPerformance: [...byAction.values()],
    };
}
