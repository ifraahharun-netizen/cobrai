import { NextResponse } from "next/server";
import { getDemoProgress } from "@/lib/demo/progress";
import { getLiveProgress } from "@/lib/live/progress";
import { OUTCOME_WINDOW_DAYS, refreshRecentActionOutcomes } from "@/lib/live/refreshActionOutcomes";
import { getWorkspaceDataMode } from "@/lib/workspace/getWorkspaceDataMode";
import { canAccessFeature, type PlanTier } from "@/lib/permissions";
import { verifyFirebaseIdToken } from "@/lib/firebaseAdmin";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type ProgressKind = "email" | "retry_payment";
type ConfidenceLevel = "High" | "Medium" | "Low";

type RetentionSignal = {
    label: string;
    severity: "low" | "medium" | "high";
}

type ProgressRow = {
    id: string;
    accountId?: string;
    email?: string;
    customerId?: string;
    account: string;
    action: string;
    aiReason: string;
    aiRecommendation?: string;
    aiSignals?: RetentionSignal[];
    effectivenessScore?: number;
    outcome: "success" | "pending" | "failed";
    mrrSavedMinor: number;
    riskScore: number;
    date: string;
    kind?: ProgressKind;
};

type NextPriorityAccount = {
    id: string;
    account: string;
    aiReason: string;
    aiAction?: string;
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

type ProgressAiInsight = {
    headline: string;
    summary: string;
    confidence: ConfidenceLevel;
    nextBestAction: string;
    topDriver?: string;
};

type ProgressResponseShape = {
    ok?: boolean;
    mode?: "demo" | "live";
    workspaceTier?: string;
    trialEndsAt?: string | Date | null;
    currency?: string;
    connectedIntegrations?: string[];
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
    /** Last calendar month's figures; successRate is null when nothing had a result. */
    previous?: {
        mrrProtectedMinor: number;
        accountsSaved: number;
        actionsExecuted: number;
        successRate: number | null;
    } | null;
    aiInsight?: ProgressAiInsight;
    recentMrrSaved?: {
        id: string;
        account: string;
        mrrSavedMinor: number;
        date?: string;
    }[];
    nextPriorityAccounts?: NextPriorityAccount[];
    progressBreakdown?: ProgressRow[];
    actionPerformance?: ActionPerformanceRow[];
};

async function getWorkspaceAuthFromRequest(req: Request) {
    const authHeader = req.headers.get("authorization");
    if (!authHeader?.startsWith("Bearer ")) return null;

    const idToken = authHeader.slice("Bearer ".length).trim();
    if (!idToken) return null;

    const decoded = await verifyFirebaseIdToken(idToken);

    const user = await prisma.user.findFirst({
        where: { firebaseUid: decoded.uid },
        select: {
            workspaceId: true,
            workspace: {
                select: {
                    trialEndsAt: true,
                },
            },
        },
    });

    if (!user?.workspaceId) return null;

    return {
        workspaceId: user.workspaceId,
        trialEndsAt: user.workspace?.trialEndsAt ?? null,
    };
}

function inferProgressKind(action: string): ProgressKind {
    const value = String(action || "").toLowerCase();

    if (
        value.includes("retry") ||
        value.includes("payment") ||
        value.includes("billing")
    ) {
        return "retry_payment";
    }


    return "email";
}

function buildAiAction(aiReason: string, riskScore: number) {
    const reason = String(aiReason || "").toLowerCase();

    if (reason.includes("payment") || reason.includes("billing") || reason.includes("card")) {
        return "Send a billing recovery email and confirm the correct payment contact.";
    }

    if (reason.includes("engagement") || reason.includes("activity") || reason.includes("usage")) {
        return "Send a personalised check-in with a usage recap and offer a quick success call.";
    }

    if (reason.includes("renewal")) {
        return "Send a renewal reminder with clear value delivered and next-step support.";
    }

    if (reason.includes("support")) {
        return "Follow up on the open support issue and confirm the customer is unblocked.";
    }

    if (riskScore >= 85) {
        return "Contact this account today with a high-priority retention message.";
    }

    if (riskScore >= 70) {
        return "Send a personalised retention check-in this week.";
    }

    return "Monitor engagement and send a value recap if activity keeps dropping.";
}
function normalizeProgressBreakdown(rows: unknown): ProgressRow[] {
    if (!Array.isArray(rows)) return [];

    return rows.map((row, index) => {
        const item = row as Partial<ProgressRow>;
        const action = String(item.action || "Unknown action");
        const aiReason = String(item.aiReason || "");
        const riskScore = Number(item.riskScore || 0);

        const id = String(
            item.id || item.accountId || item.customerId || `progress-${index + 1}`
        );

        const aiSignals = Array.isArray(item.aiSignals)
            ? item.aiSignals
                .map((signal) => ({
                    label: String(signal?.label || "").trim(),
                    severity:
                        signal?.severity === "high" ||
                            signal?.severity === "medium" ||
                            signal?.severity === "low"
                            ? signal.severity
                            : "medium",
                }))
                .filter((signal) => signal.label.length > 0)
            : [];

        return {
            id,
            accountId: item.accountId ? String(item.accountId) : id,
            email: item.email ? String(item.email) : undefined,
            customerId: item.customerId ? String(item.customerId) : id,
            account: String(item.account || "Unknown account"),
            action,
            aiReason,
            aiRecommendation: item.aiRecommendation
                ? String(item.aiRecommendation)
                : buildAiAction(aiReason, riskScore),
            aiSignals,
            effectivenessScore:
                typeof item.effectivenessScore === "number"
                    ? Number(item.effectivenessScore)
                    : undefined,
            outcome:
                item.outcome === "success" ||
                    item.outcome === "pending" ||
                    item.outcome === "failed"
                    ? item.outcome
                    : "pending",
            mrrSavedMinor: Number(item.mrrSavedMinor || 0),
            riskScore,
            date: String(item.date || new Date().toISOString()),
            kind:
                item.kind === "email" || item.kind === "retry_payment"
                    ? item.kind
                    : inferProgressKind(action),
        };
    });
}

function normalizeCurrency(value?: string | null) {
    const currency = String(value || "GBP").trim().toUpperCase();

    if (/^[A-Z]{3}$/.test(currency)) return currency;

    return "GBP";
}

function normalizeNextPriorityAccounts(rows: unknown): NextPriorityAccount[] {
    if (!Array.isArray(rows)) return [];

    return rows.map((row, index) => {
        const item = row as Partial<NextPriorityAccount>;
        const id = String(item.id || `priority-${index + 1}`);
        const aiReason = String(
            item.aiReason || "AI detected increased churn risk from recent account signals."
        );
        const riskScore = Number(item.riskScore || 0);

        return {
            id,
            account: String(item.account || "Unknown account"),
            aiReason,
            aiAction: item.aiAction ? String(item.aiAction) : buildAiAction(aiReason, riskScore),
            mrrMinor: Number(item.mrrMinor || 0),
            riskScore,
        };
    });
}

function normalizeArray<T>(value: T[] | undefined): T[] {
    return Array.isArray(value) ? value : [];
}

function normalizeProgressResponse(data: ProgressResponseShape): ProgressResponseShape {
    return {
        ...data,
        ok: true,
        kpis: {
            mrrProtectedMinor: Number(data.kpis?.mrrProtectedMinor || 0),
            accountsSaved: Number(data.kpis?.accountsSaved || 0),
            actionsExecuted: Number(data.kpis?.actionsExecuted || 0),
            successRate: Number(data.kpis?.successRate || 0),
            mrrProtectedPct: Number(data.kpis?.mrrProtectedPct || 0),
            accountsSavedPct: Number(data.kpis?.accountsSavedPct || 0),
            actionsExecutedPct: Number(data.kpis?.actionsExecutedPct || 0),
            successRatePct: Number(data.kpis?.successRatePct || 0),
        },
        previous: data.previous
            ? {
                mrrProtectedMinor: Number(data.previous.mrrProtectedMinor || 0),
                accountsSaved: Number(data.previous.accountsSaved || 0),
                actionsExecuted: Number(data.previous.actionsExecuted || 0),
                successRate:
                    typeof data.previous.successRate === "number" ? data.previous.successRate : null,
            }
            : null,
        recentMrrSaved: normalizeArray(data.recentMrrSaved),
        nextPriorityAccounts: normalizeNextPriorityAccounts(data.nextPriorityAccounts),
        progressBreakdown: normalizeProgressBreakdown(data.progressBreakdown),
        actionPerformance: normalizeArray(data.actionPerformance),
    };
}

function formatMoneyFromMinor(minor: number, currency = "GBP") {
    return new Intl.NumberFormat("en-GB", {
        style: "currency",
        currency: normalizeCurrency(currency),
        maximumFractionDigits: 0,
    }).format((minor || 0) / 100);
}

/**
 * The summary shown straight away, from the figures alone. Claude's read
 * (/api/progress/summary) replaces it once it arrives.
 */
function buildProgressAiInsight(
    data: ProgressResponseShape,
    currency = "GBP"
): ProgressAiInsight {
    const rows = data.progressBreakdown || [];
    const success = rows.filter((r) => r.outcome === "success").length;
    const failed = rows.filter((r) => r.outcome === "failed").length;
    const pending = rows.filter((r) => r.outcome === "pending").length;
    const decided = success + failed;
    const saved = formatMoneyFromMinor(Number(data.kpis?.mrrProtectedMinor || 0), currency);
    const successRate = decided ? Math.round((success / decided) * 100) : 0;
    const topPriority = data.nextPriorityAccounts?.[0];
    const nextFromPriority = topPriority
        ? `Act on ${topPriority.account} next: ${topPriority.aiReason.replace(/\.$/, "").toLowerCase()}.`
        : "Send a retention email or a card update link from an at-risk account.";

    if (!rows.length) {
        return {
            headline: "No retention actions this month yet",
            summary: "Results appear here once you send a retention email or payment recovery from an account.",
            confidence: "Low",
            nextBestAction: nextFromPriority,
            topDriver: "No data",
        };
    }

    if (!decided) {
        return {
            headline: "Waiting on results",
            summary: `${pending} action${pending === 1 ? "" : "s"} sent this month. Each gets a result within ${OUTCOME_WINDOW_DAYS} days, or sooner if the customer pays or comes back.`,
            confidence: "Low",
            nextBestAction: nextFromPriority,
            topDriver: "Pending",
        };
    }

    const health =
        successRate >= 65 ? "Strong" : successRate >= 40 ? "Stable" : "Needs attention";
    const headline =
        health === "Strong"
            ? "Retention actions are working"
            : health === "Stable"
                ? "Retention actions are working for some accounts"
                : "Most retention actions aren't working yet";

    return {
        headline,
        summary: `${success} of ${decided} action${decided === 1 ? "" : "s"} with a result worked (${successRate}%), protecting ${saved} of MRR this month.${pending ? ` ${pending} still waiting.` : ""}`,
        confidence: decided >= 10 ? "High" : decided >= 5 ? "Medium" : "Low",
        nextBestAction:
            failed > success
                ? "Look at the failed actions below and try a different approach for those accounts."
                : nextFromPriority,
        topDriver: health,
    };
}

function buildFinalResponse({
    data,
    mode,
    workspaceTier,
    trialEndsAt,
    connectedIntegrations,
    currency,
}: {
    data: ProgressResponseShape;
    mode: "demo" | "live";
    workspaceTier: string;
    trialEndsAt: string | Date | null;
    connectedIntegrations: string[];
    currency?: string;
}) {
    const finalData = normalizeProgressResponse(data);

    return {
        ...finalData,
        ok: true,
        currency: normalizeCurrency(currency || finalData.currency),
        aiInsight: buildProgressAiInsight(finalData, currency || finalData.currency),
        mode,
        workspaceTier,
        trialEndsAt,
        connectedIntegrations,

    };
}

function buildDemoResponse({
    workspaceTier = "starter",
    trialEndsAt = null,
    connectedIntegrations = [],
}: {
    workspaceTier?: string;
    trialEndsAt?: string | Date | null;
    connectedIntegrations?: string[];
} = {}) {
    const demoData = getDemoProgress() as ProgressResponseShape;

    return buildFinalResponse({
        data: demoData,
        mode: "demo",
        workspaceTier,
        trialEndsAt,
        connectedIntegrations,
    });
}

export async function GET(req: Request) {
    try {
        const workspaceAuth = await getWorkspaceAuthFromRequest(req);

        // -------------------------------------------------
        // NO AUTH → FULL DEMO
        // -------------------------------------------------

        if (!workspaceAuth?.workspaceId) {
            return NextResponse.json(
                buildDemoResponse(),
                { status: 200 }
            );
        }

        const { workspaceId, trialEndsAt } = workspaceAuth;

        // -------------------------------------------------
        // WORKSPACE MODE
        // -------------------------------------------------

        const modeInfo = await getWorkspaceDataMode(workspaceId);

        const workspaceTier = String(
            modeInfo.workspaceTier || "starter"
        );

        const trialEndsAtMs = trialEndsAt
            ? new Date(trialEndsAt).getTime()
            : 0;

        const isTrialActive =
            Boolean(trialEndsAtMs) &&
            Number.isFinite(trialEndsAtMs) &&
            trialEndsAtMs > Date.now();

        const isDemoMode = modeInfo.mode !== "live";

        const canAccessRetentionImpact = canAccessFeature({
            plan: workspaceTier as PlanTier,
            feature: "retention-impact",
            trialEndsAt,
            isDemoMode,
        });

        if (!canAccessRetentionImpact) {
            return NextResponse.json(
                {
                    ok: false,
                    locked: true,
                    requiredPlan: "pro",
                    message: "Outcomes is available on Pro or during the 14-day free trial.",
                },
                { status: 403 }
            );
        }

        const connectedIntegrations = Array.isArray(
            modeInfo.connectedIntegrations
        )
            ? modeInfo.connectedIntegrations
            : [];



        // -------------------------------------------------
        // DEMO MODE
        // -------------------------------------------------

        if (modeInfo.mode !== "live") {
            return NextResponse.json(
                buildFinalResponse({
                    data: getDemoProgress() as ProgressResponseShape,
                    mode: "demo",
                    workspaceTier,
                    trialEndsAt,
                    connectedIntegrations,
                }),
                { status: 200 }
            );
        }

        // -------------------------------------------------
        // LIVE MODE
        // -------------------------------------------------

        await refreshRecentActionOutcomes(workspaceId);

        const liveData = (await getLiveProgress(
            workspaceId,
            workspaceTier,
            connectedIntegrations
        )) as ProgressResponseShape;

        const normalizedLiveData =
            normalizeProgressResponse(liveData);

        // A month with no actions still shows last month's figures and the
        // accounts that need attention.
        // -------------------------------------------------
        // LIVE RESPONSE
        // -------------------------------------------------

        return NextResponse.json(
            buildFinalResponse({
                data: normalizedLiveData,
                mode: "live",
                workspaceTier,
                trialEndsAt,
                connectedIntegrations,
            }),
            { status: 200 }
        );
    } catch (error) {
        console.error("GET /api/progress failed", error);

        return NextResponse.json(
            {
                ok: false,
                error: "Failed to load progress data.",
            },
            { status: 500 }
        );
    }
}