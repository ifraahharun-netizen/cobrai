// lib/ai/generateWorkspaceInsights.ts

import { getUsage } from "@/lib/usage/current";
import { getOpenTickets } from "@/lib/support/openTickets";
import Anthropic from "@anthropic-ai/sdk";
import { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";

import { buildCustomerFacts } from "./buildCustomerFacts";
import { buildFallbackInsights } from "./buildFallbackInsights";
import { cleanAndValidateInsights } from "./cleanAndValidateInsights";
import { buildRunType, PROMPT_VERSION } from "./buildRunType";
import { buildActionFirstRecommendations } from "./actionFirst";
import { checkAiUsageLimit, recordAiUsageRun } from "./aiUsage";
import { claudeLimitResponse } from "./claudeUsage";

import type {
    ActionFirstRecommendation,
    AiBusinessNarrative,
    AiOperationalSummary,
    AiResponse,
    CustomerFact,
    Insight,
    InsightSource,
    WorkspaceInsightResult,
} from "./types";
import { buildAccountRisk } from "../risk/buildAccountRisk";


import { CLAUDE_BEHAVIOUR_MODEL } from "./claudeCustomerBehaviour";

// Credentials come from ANTHROPIC_API_KEY (or another Anthropic credential).
const client = new Anthropic();

/** The JSON object in Claude's reply, tolerating a code fence around it. */
function extractJsonObject(text: string): string {
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    return start >= 0 && end > start ? text.slice(start, end + 1) : "{}";
}

const CACHE_MINUTES = 30;
function normalizeCurrency(value?: string | null) {
    return (value || "GBP").toUpperCase();
}

function formatCurrencyFromMinor(minor: number, currency = "GBP") {
    const amount = Number(minor || 0) / 100;

    try {
        return new Intl.NumberFormat("en-GB", {
            style: "currency",
            currency,
        }).format(amount);
    } catch {
        return `${amount.toFixed(2)} ${currency}`;
    }
}

function buildRiskAccountAction(customer: CustomerFact) {
    const flags = Array.isArray(customer.reasonFlags)
        ? customer.reasonFlags.join(" ").toLowerCase()
        : "";

    const daysInactive = Number(customer.daysInactive || 0);
    const churnRisk = Number(customer.churnRisk || 0);

    if (
        customer.recentBillingFailure ||
        flags.includes("billing") ||
        flags.includes("payment") ||
        flags.includes("invoice") ||
        flags.includes("failed")
    ) {
        return "Send a billing recovery email with a card update link";
    }

    if (
        flags.includes("usage") ||
        flags.includes("inactive") ||
        flags.includes("engagement") ||
        daysInactive >= 14
    ) {
        return "Send usage recovery email and offer onboarding support";
    }

    if (flags.includes("renewal") || flags.includes("contract")) {
        return "Schedule renewal check-in with decision maker";
    }

    if (flags.includes("downgrade") || flags.includes("plan")) {
        return "Send downgrade prevention offer";
    }

    if (churnRisk >= 85) {
        return "Assign urgent CSM outreach";
    }

    if (churnRisk >= 70) {
        return "Send personalised retention email";
    }

    return "Monitor account and review next health signal";
}

function buildRiskAccountReason(customer: CustomerFact) {
    const flags = Array.isArray(customer.reasonFlags)
        ? customer.reasonFlags.filter(Boolean)
        : [];

    if (flags.length) return flags.join(" + ");

    if (customer.recentBillingFailure) {
        return "Failed payment + billing risk";
    }

    if (Number(customer.daysInactive || 0) >= 14) {
        return `Inactive for ${customer.daysInactive} days`;
    }

    if (Number(customer.healthScore || 0) < 50) {
        return "Low customer health score";
    }

    return "Elevated churn risk";
}

const allowedKinds = [
    "billing_failed",
    "inactive_user",
    "low_health",
    "high_churn",
    "workflow_failed",
    "revenue_protected",
    "expansion_opportunity",
    "general_summary",
    "no_action",
] as const;

const allowedActionTypes = [
    "send_billing_recovery_email",
    "send_reactivation_email",
    "assign_csm_outreach",
    "review_health_blockers",
    "retry_failed_payment",
    "view_failed_accounts",
    "monitor_account",
    "none",
] as const;

function confidenceLabel(score: number): "Low" | "Medium" | "High" {
    if (score >= 0.75) return "High";
    if (score >= 0.45) return "Medium";
    return "Low";
}

function buildOperationalSummary(args: {
    insights: Insight[];
    actions: ActionFirstRecommendation[];
    customerFacts: CustomerFact[];
}): AiOperationalSummary {
    const { insights, actions, customerFacts } = args;

    const revenueAtRiskMinor = actions.reduce(
        (sum, action) => sum + Number(action.mrrAtRiskMinor || 0),
        0
    );

    const failedBillingCount = customerFacts.filter(
        (customer) => customer.recentBillingFailure
    ).length;

    const highRiskCount = customerFacts.filter(
        (customer) => customer.riskBand === "high"
    ).length;

    const avgConfidence =
        insights.length > 0
            ? insights.reduce((sum, item) => sum + Number(item.confidence || 0), 0) /
            insights.length
            : 0.5;

    const topAction = actions[0];

    return {
        headline: topAction
            ? `${topAction.customerName} needs action now`
            : "No urgent retention action needed",

        summary: topAction
            ? `${actions.length} priority action${actions.length === 1 ? "" : "s"} found. ${highRiskCount} high-risk account${highRiskCount === 1 ? "" : "s"} and ${failedBillingCount} failed billing signal${failedBillingCount === 1 ? "" : "s"} need attention.`
            : "Cobrai did not find a high-confidence account requiring immediate action.",

        confidence: confidenceLabel(avgConfidence),

        revenueAtRiskMinor,

        revenueProtectedMinor: 0,

        failedActionsCount: failedBillingCount,

        pendingActionsCount: actions.length,

        successActionsCount: 0,

        primaryAction: {
            title: topAction?.actionTitle || "Monitor account health",

            description:
                topAction?.actionDescription ||
                "Keep monitoring churn risk, billing status, and customer activity.",

            type: topAction?.actionType || "monitor_account",
        },

        actionButtons: topAction
            ? [
                {
                    label: topAction.actionTitle,
                    type: topAction.actionType,
                    href: `/dashboard/accounts-at-risk/${topAction.customerId}`,
                    tone:
                        topAction.severity === "critical" ||
                            topAction.severity === "high"
                            ? "danger"
                            : topAction.severity === "medium"
                                ? "warning"
                                : "neutral",
                },
                {
                    label: "View priority accounts",
                    type: "view_failed_accounts",
                    href: "/dashboard/accounts-at-risk",
                    tone: "neutral",
                },
            ]
            : [
                {
                    label: "View accounts",
                    type: "monitor_account",
                    href: "/dashboard/accounts-at-risk",
                    tone: "neutral",
                },
            ],
    };
}

export async function generateWorkspaceInsights(args: {
    workspaceId: string;
    timeframe?: string;
    source?: "demo" | "live";
}): Promise<WorkspaceInsightResult> {
    const timeframe = args.timeframe ?? "week";
    const sourceMode = args.source ?? "demo";
    const runType = buildRunType(timeframe);

    // =========================================================
    // WORKSPACE
    // =========================================================

    const workspace = await prisma.workspace.findUnique({
        where: { id: args.workspaceId },

        select: {
            id: true,
            tier: true,
            trialEndsAt: true,
            demoMode: true,
            stripeSubscriptions: {
                orderBy: {
                    updatedAt: "desc",
                },
                take: 1,
                select: {
                    currency: true,
                },
            },
        },
    });

    const isTrialActive =
        !!workspace?.trialEndsAt &&
        new Date(workspace.trialEndsAt).getTime() > Date.now();

    const shouldBypassCache =
        workspace?.demoMode ||
        isTrialActive ||
        workspace?.tier === "pro";

    const workspaceCurrency = normalizeCurrency(
        workspace?.stripeSubscriptions?.[0]?.currency
    );

    // =========================================================
    // CACHE
    // =========================================================

    let cached: any = null;

    if (!shouldBypassCache && !workspace?.demoMode) {
        const cachedSince = new Date(
            Date.now() - CACHE_MINUTES * 60 * 1000
        );

        cached = await prisma.insightRun.findFirst({
            where: {
                workspaceId: args.workspaceId,
                type: runType,
                createdAt: { gte: cachedSince },
                result: {
                    path: ["source"],
                    equals: ["ai"],
                },
            },
            orderBy: { createdAt: "desc" },
        });
    }
    if (cached?.result) {
        const cachedResult = cached.result as {
            insights?: Insight[];
            actions?: ActionFirstRecommendation[];
            operationalSummary?: AiOperationalSummary;

            businessNarrative?: AiBusinessNarrative;

            executiveSummary?: {
                overview: string;
                biggestRisk: string;
                biggestOpportunity: string;
                recommendedPriority: string;
            };
        };

        await recordAiUsageRun({
            workspaceId: args.workspaceId,
            source: "cache",
            timeframe,
        }).catch(() => null);

        return {
            insights: cachedResult.insights ?? [],

            actions: cachedResult.actions ?? [],

            operationalSummary:
                cachedResult.operationalSummary ??
                buildOperationalSummary({
                    insights: cachedResult.insights ?? [],
                    actions: cachedResult.actions ?? [],
                    customerFacts: [],
                }),

            businessNarrative:
                cachedResult.businessNarrative ?? {
                    headline: "Business performance remains stable.",

                    summary: "Cobrai did not detect major retention volatility.",

                    businessHealth: "Overall business health is currently stable.",

                    churnPrediction: "No major churn acceleration detected.",

                    engagementAnalysis:
                        "Engagement isn't known yet.",

                    revenueForecast:
                        "Revenue is expected to remain stable if current trends continue.",

                    forecastExplanation: {
                        mrr:
                            "MRR is expected to remain stable because no major revenue or retention volatility was detected.",
                        churn:
                            "Churn is expected to remain controlled because no major churn acceleration was detected.",
                    },
                },

            executiveSummary:
                cachedResult.executiveSummary ?? {
                    overview: "Retention performance remains stable.",

                    biggestRisk: "No critical business risk detected.",

                    biggestOpportunity: "Expansion opportunities remain available.",

                    recommendedPriority: "Continue monitoring customer health.",
                },

            cached: true,

            source: "cache",

            timeframe,

            promptVersion: PROMPT_VERSION,
        };
    }

    // =========================================================
    // ANALYTICS CONTEXT
    // =========================================================

    const latestWorkspaceSnapshot =
        await prisma.workspaceAnalyticsSnapshot.findFirst({
            where: {
                workspaceId: args.workspaceId,
            },
            orderBy: {
                snapshotDate: "desc",
            },
        });

    const latestMrrSnapshot = await prisma.mrrSnapshot.findFirst({
        where: {
            workspaceId: args.workspaceId,
            active: true,
        },
        orderBy: {
            month: "desc",
        },
        select: {
            mrrMinor: true,
            month: true,
        },
    });

    const latestNarratives =
        await prisma.aiWorkspaceNarrative.findMany({
            where: {
                workspaceId: args.workspaceId,
            },

            orderBy: {
                createdAt: "desc",
            },

            take: 5,
        });

    // =========================================================
    // CUSTOMERS
    // =========================================================

    let topCustomers = await prisma.customer.findMany({
        where: {
            workspaceId: args.workspaceId,
        },

        orderBy: {
            churnRisk: "desc",
        },

        take: 12,

        select: {
            id: true,
            name: true,
            churnRisk: true,
            mrr: true,
            lastActiveAt: true,
            healthScore: true,
        },
    });

    topCustomers = topCustomers.slice(0, 8);

    const failedInvoices = await prisma.invoice.findMany({
        where: {
            workspaceId: args.workspaceId,
            status: "failed",
        },

        orderBy: {
            dueAt: "desc",
        },

        take: 10,

        select: {
            customer: {
                select: {
                    id: true,
                    name: true,
                },
            },

            amount: true,
            dueAt: true,
        },
    });

    const customerFacts = buildCustomerFacts({
        customers: topCustomers,
        failedInvoices,
        source: sourceMode,
        openTickets: await getOpenTickets(args.workspaceId),
        usage: await getUsage(args.workspaceId),
    });
    const customerMrrMinor = customerFacts.reduce(
        (sum, c) => sum + Number(c.mrr || 0),
        0
    );

    const snapshotMrrMinor =
        typeof latestMrrSnapshot?.mrrMinor === "number"
            ? latestMrrSnapshot.mrrMinor
            : 0;

    const analyticsSnapshotMrrMinor =
        typeof latestWorkspaceSnapshot?.totalMrr === "number"
            // WorkspaceAnalyticsSnapshot money is MAJOR units.
            ? Math.round(latestWorkspaceSnapshot.totalMrr * 100)
            : 0;

    const totalMrr = Math.max(
        customerMrrMinor,
        snapshotMrrMinor,
        analyticsSnapshotMrrMinor
    );

    const highRiskCustomers = customerFacts.filter(
        (c) => c.riskBand === "high"
    );

    const avgHealth =
        customerFacts.length > 0
            ? customerFacts.reduce(
                (sum, c) => sum + Number(c.healthScore || 0),
                0
            ) / customerFacts.length
            : 70;

    const inactiveCustomers = customerFacts.filter(
        (c) => Number(c.daysInactive || 0) >= 7
    );

    // Last activity is the only engagement data there is, and only some tools supply it.
    const activityKnown = customerFacts.some((c) => c.daysInactive !== null);
    const engagementSummary = !activityKnown
        ? "Engagement isn't known yet. Connect a tool with customer activity to see it."
        : inactiveCustomers.length > 0
            ? `${inactiveCustomers.length} account${inactiveCustomers.length === 1 ? " has" : "s have"} had no recorded activity for a week or more.`
            : "No account with recorded activity has been inactive for a week or more.";

    const failedBillingCustomers = customerFacts.filter(
        (c) => c.recentBillingFailure
    );

    const retentionHealthScore = Math.max(
        0,
        Math.min(
            100,
            Math.round(
                avgHealth * 0.55 +
                (100 - highRiskCustomers.length * 4) * 0.25 +
                (100 - inactiveCustomers.length * 3) * 0.2
            )
        )
    );

    const projectedChurnPct =
        highRiskCustomers.length > 0
            ? Number(
                (
                    highRiskCustomers.reduce((sum, c) => sum + c.churnRisk, 0) /
                    highRiskCustomers.length /
                    18
                ).toFixed(1)
            )
            : 1.8;

    const projectedGrowthPct =
        totalMrr > 0
            ? Math.max(
                -15,
                Math.min(
                    30,
                    Number((((retentionHealthScore - 50) / 5) - projectedChurnPct).toFixed(1))
                )
            )
            : 0;

    const nextMonthMrr = Math.round(
        totalMrr * (1 + projectedGrowthPct / 100)
    );

    const payload = {
        timeframe,

        currency: workspaceCurrency,

        businessMetrics: {
            totalMrr,
            retentionHealthScore,
            projectedChurnPct,
            projectedGrowthPct,
            nextMonthMrr,
            inactiveCustomers: inactiveCustomers.length,
            failedBillingCustomers:
                failedBillingCustomers.length,
            avgHealth,
        },

        promptVersion: PROMPT_VERSION,

        workspaceAnalytics:
            latestWorkspaceSnapshot,

        recentNarratives:
            latestNarratives,

        customerFacts,

        rules: {
            maxInsights: 4,

            allowedKinds,

            allowedActionTypes,

            allowedFocusIds: customerFacts.map(
                (customer) => customer.id
            ),

            grounding:
                "Use only facts explicitly present in customerFacts or workspaceAnalytics. Do not infer unsupported product usage or customer behavior.",

            moneyUnits:
                "customerFacts and businessMetrics money is in minor units (pence or cents): divide by 100 before writing an amount. workspaceAnalytics money is already in major units.",

            wording:
                "Keep every insight concise, executive-level, intelligent, and operationally useful.",
        },
    };

    const fallbackInsights =
        buildFallbackInsights(customerFacts);


    const buildAndSaveFallback = async (
        source: InsightSource,
        extra?: Record<string, unknown>
    ): Promise<WorkspaceInsightResult> => {
        const actions =
            buildActionFirstRecommendations({
                insights: fallbackInsights,
                customerFacts,
            });

        const operationalSummary =
            buildOperationalSummary({
                insights: fallbackInsights,
                actions,
                customerFacts,
            });

        const executiveSummary = {
            overview:
                "Retention performance requires monitoring.",

            biggestRisk:
                "High-risk accounts require follow-up.",

            biggestOpportunity:
                "Expansion opportunities exist among healthier accounts.",

            recommendedPriority:
                "Prioritize customer recovery and engagement.",
        };

        await prisma.insightRun.create({
            data: {
                workspaceId: args.workspaceId,

                type: runType,

                result: {
                    promptVersion: PROMPT_VERSION,

                    timeframe,

                    source,

                    input: payload,

                    rawModelOutput: null,

                    insights: fallbackInsights,

                    actions,

                    operationalSummary,

                    executiveSummary,

                    ...(extra ?? {}),
                } as Prisma.InputJsonValue,
            },
        });

        await recordAiUsageRun({
            workspaceId: args.workspaceId,

            source:
                source === "fallback_after_error"
                    ? "fallback_after_error"
                    : "fallback",

            timeframe,
        }).catch(() => null);

        return {
            insights: fallbackInsights,

            actions,

            operationalSummary,

            executiveSummary,

            businessNarrative: {
                headline:
                    retentionHealthScore >= 75
                        ? "Customer retention remains stable despite early churn signals."
                        : retentionHealthScore >= 55
                            ? "Retention is stable, but early churn signals need attention."
                            : "Retention risk is rising across vulnerable accounts.",

                summary:
                    highRiskCustomers.length > 0
                        ? `Cobrai identified ${highRiskCustomers.length} elevated-risk account${highRiskCustomers.length === 1 ? "" : "s"} requiring proactive follow-up.`
                        : "Cobrai did not detect broad retention instability this period.",

                businessHealth:
                    retentionHealthScore >= 75
                        ? "Overall customer health remains steady, with isolated risk signals being monitored."
                        : "Customer health needs attention due to churn exposure, inactivity, or unresolved risk signals.",

                churnPrediction:
                    `${projectedChurnPct.toFixed(1)}% projected churn next month based on current risk patterns and account health.`,

                engagementAnalysis:
                    engagementSummary,

                revenueForecast:
                    `Next-month MRR is projected at ${formatCurrencyFromMinor(
                        nextMonthMrr,
                        workspaceCurrency
                    )}, a ${projectedGrowthPct >= 0 ? "+" : ""}${projectedGrowthPct.toFixed(
                        1
                    )}% movement based on current MRR, churn exposure, account health, and billing-risk signals.`,

                forecastExplanation: {
                    mrr:
                        "MRR is expected to remain stable because no major revenue or retention volatility was detected.",
                    churn:
                        "Churn is expected to remain controlled because no major churn acceleration was detected.",
                },
                health: {
                    overallScore: retentionHealthScore,
                    label:
                        retentionHealthScore >= 80
                            ? "Strong"
                            : retentionHealthScore >= 65
                                ? "Healthy"
                                : retentionHealthScore >= 45
                                    ? "Watch"
                                    : "At Risk",
                    summary:
                        retentionHealthScore >= 75
                            ? "Retention health is stable with manageable churn exposure."
                            : "Retention health needs attention due to elevated customer risk.",
                },

                forecast: {
                    nextMonthMrr,
                    projectedGrowthPct,
                    predictedChurnPct: projectedChurnPct,
                    confidence:
                        retentionHealthScore >= 75
                            ? "High"
                            : retentionHealthScore >= 55
                                ? "Medium"
                                : "Low",
                },

                mrrDrivers: [
                    {
                        label: "Retention health",
                        impact: retentionHealthScore,
                        direction: retentionHealthScore >= 60 ? "positive" : "negative",
                        explanation:
                            "Account health is influencing the next-month revenue outlook and retention stability.",
                    },
                    {
                        label: "Churn exposure",
                        impact: projectedChurnPct,
                        direction: "negative",
                        explanation:
                            "High-risk accounts and inactivity signals are increasing pressure on projected MRR.",
                    },
                ],

            },

            cached: false,

            source,

            timeframe,

            promptVersion: PROMPT_VERSION,
        };
    };

    // =========================================================
    // API KEY
    // =========================================================



    // =========================================================
    // USAGE LIMITS
    // =========================================================

    const usageDecision = await checkAiUsageLimit({
        workspaceId: args.workspaceId,

        tier: workspace?.tier ?? "free",

        trialEndsAt:
            workspace?.trialEndsAt ?? null,

        demoMode:
            workspace?.demoMode ?? false,
    });

    const shouldAlwaysUseClaude =
        workspace?.tier === "pro" ||
        workspace?.demoMode === true ||
        isTrialActive;

    // Every plan, Pro, trial and demo included, also shares the monthly Claude allowance.
    const overClaudeAllowance = (await claudeLimitResponse(args.workspaceId)) !== null;

    if ((!usageDecision.allowed && !shouldAlwaysUseClaude) || overClaudeAllowance) {
        await recordAiUsageRun({
            workspaceId: args.workspaceId,
            source: "blocked_limit",
            timeframe,
        }).catch(() => null);

        return buildAndSaveFallback("fallback", {
            aiLimit: {
                limit: usageDecision.limit,
                used: usageDecision.used,
                remaining: usageDecision.remaining,
                reason: overClaudeAllowance ? "limit_reached" : usageDecision.reason,
            },
        });
    }
    // =========================================================
    // CLAUDE
    // =========================================================

    try {
        const response =
            await client.beta.messages.create({
                model: CLAUDE_BEHAVIOUR_MODEL,
                max_tokens: 16000,
                output_config: { effort: "low" },
                betas: ["server-side-fallback-2026-07-01"],
                fallbacks: "default",
                system: [
                    {
                        type: "text",
                        cache_control: { type: "ephemeral" },
                        text: `
You are Cobrai.

Cobrai is an AI-powered retention intelligence platform for SaaS companies.

You analyze:
- retention health
- churn acceleration
- revenue movement
- expansion opportunities
- billing instability
- customer activity, where daysInactive is known
- operational inefficiencies

You think like:
- a VP of Customer Success
- a SaaS revenue operator
- a retention strategist
- an executive business analyst

Prioritize:
- causal reasoning
- trend explanation
- operational impact
- revenue implications
- retention urgency
- executive-level clarity

Avoid generic observations.
Always explain:
- what changed
- why it matters
- what will likely happen next
- what action should happen now
- which revenue drivers influenced growth
- which accounts represent the biggest churn exposure
- how billing instability affects retention
- what the next-month revenue outlook looks like

You must behave like:
- a SaaS CFO
- a VP Customer Success
- a retention strategist
- a revenue intelligence analyst

Return:
- executive-level insights
- operational recommendations
- churn predictions
- revenue forecasting
- key MRR drivers
- highest-risk accounts
- concise but intelligent summaries

Never hallucinate metrics.
For businessNarrative.forecastExplanation:
- mrr must explain why the next MRR forecast is likely, using current MRR, retention health, churn exposure, failed billing, expansion signals, and customer risk.
- churn must explain why the churn forecast is likely, using high-risk accounts, inactivity, billing issues, customer health, and retention progress.
- Keep each explanation under 22 words.
- Do not say “based on the last 6 months” unless monthly history is explicitly supplied.
- Do not invent causes that are not present in the payload.
Only use supplied analytics data.
Product usage is only activeDays30d and usageChangePct, on the customers that have them. Never describe logins, seats, feature use or any other usage, and never describe usage for a customer without them.
engagementAnalysis may only describe daysInactive, activeDays30d and usageChangePct. A null or missing value means unknown, not inactive; if none are known, say engagement isn't known yet.
A missing supportTicketCount means unknown, not zero.

Focus heavily on:
- revenue risk
- churn acceleration
- billing instability
- expansion likelihood
- retention leverage opportunities

Use the supplied currency field for all money wording. Do not hardcode GBP or £.

Do NOT repeat customer facts verbatim.
Synthesize patterns across accounts and business trends.
Return JSON with this exact top-level shape:
{
  "insights": [],
  "operationalSummary": {},
  "businessNarrative": {
    "headline": string,
    "summary": string,
    "businessHealth": string,
    "churnPrediction": string,
    "engagementAnalysis": string,
    "revenueForecast": string,
    "forecastExplanation": {
    "mrr": string,
    "churn": string
    },
    "health": {
      "overallScore": number,
      "label": "Strong" | "Healthy" | "Watch" | "At Risk",
      "summary": string
    },
    "forecast": {
      "nextMonthMrr": number,
      "projectedGrowthPct": number,
      "predictedChurnPct": number,
      "confidence": "Low" | "Medium" | "High"
    },
    "mrrDrivers": [],
    "riskAccounts": []
  },
  "executiveSummary": {}
}
  For businessNarrative.riskAccounts:
- recommendedAction must be specific to the actual signal.
- If billing/payment/invoice failed: use card update or billing recovery wording. Never say a payment will be retried or charged: Cobrai can't do that.
- If inactive: use usage recovery or reactivation wording.
- If renewal risk: use renewal check-in wording.
- If downgrade signal: use downgrade prevention wording.
- Do NOT repeat "Trigger retention follow-up" for every account.
- Each account should have a different action when the underlying reason is different.

For forecast.nextMonthMrr, return minor units only.
Example: £1,200.50 should be 120050.

Return only the JSON object, with no other text before or after it.
`,
                    },
                ],
                messages: [
                    {
                        role: "user",
                        content: JSON.stringify(payload),
                    },
                ],
            });

        if (response.stop_reason === "refusal") {
            throw new Error("Claude declined to generate workspace insights");
        }

        const content = extractJsonObject(
            response.content
                .map((block) => (block.type === "text" ? block.text : ""))
                .join("")
        );

        let parsed: AiResponse | null =
            null;

        try {
            parsed = JSON.parse(
                content
            ) as AiResponse;
        } catch {
            parsed = null;
        }

        let insights =
            cleanAndValidateInsights(
                parsed,
                customerFacts
            );

        let source: InsightSource =
            "ai";

        if (!insights.length && !parsed?.businessNarrative) {
            throw new Error(
                "Claude returned empty insights and no business narrative"
            );
        }

        if (!insights.length) {
            insights = buildFallbackInsights(customerFacts).map((item) => ({
                ...item,
                source: "ai",
            }));
        }

        const seenCustomers =
            new Set<string>();

        const seenTitles =
            new Set<string>();

        insights = insights.filter(
            (item) => {
                const focusId =
                    item.focusId || "";

                const title =
                    item.title
                        ?.trim()
                        .toLowerCase();

                if (
                    focusId &&
                    seenCustomers.has(
                        focusId
                    )
                ) {
                    return false;
                }

                if (
                    title &&
                    seenTitles.has(
                        title
                    )
                ) {
                    return false;
                }

                if (focusId) {
                    seenCustomers.add(
                        focusId
                    );
                }

                if (title) {
                    seenTitles.add(
                        title
                    );
                }

                return true;
            }
        );

        const actions =
            buildActionFirstRecommendations(
                {
                    insights,
                    customerFacts,
                }
            );

        const operationalSummary =
            parsed?.operationalSummary ??
            buildOperationalSummary({
                insights,
                actions,
                customerFacts,
            });

        const businessNarrative =
            parsed?.businessNarrative ?? {
                headline:
                    retentionHealthScore >= 70
                        ? "Business retention health is stable."
                        : "Retention risk signals require attention.",

                summary:
                    "Cobrai identified key retention and revenue signals impacting overall business health.",

                businessHealth:
                    retentionHealthScore >= 70
                        ? "Customer retention remains relatively healthy."
                        : "Churn exposure and inactivity trends weakened overall health.",

                churnPrediction:
                    `Projected churn is approximately ${projectedChurnPct.toFixed(1)}% next month based on risk trends.`,

                engagementAnalysis:
                    engagementSummary,

                revenueForecast:
                    `Projected next month MRR is ${formatCurrencyFromMinor(
                        nextMonthMrr,
                        workspaceCurrency
                    )}. This is based on current MRR, projected growth, churn exposure, inactive accounts, and billing-risk signals.`,

                forecastExplanation: {
                    mrr:
                        "MRR is expected to remain stable because no major revenue or retention volatility was detected.",
                    churn:
                        "Churn is expected to remain controlled because no major churn acceleration was detected.",
                },
                health: {
                    overallScore: retentionHealthScore,

                    label:
                        retentionHealthScore >= 80
                            ? "Strong"
                            : retentionHealthScore >= 65
                                ? "Healthy"
                                : retentionHealthScore >= 45
                                    ? "Watch"
                                    : "At Risk",

                    summary:
                        retentionHealthScore >= 70
                            ? "Retention metrics are stable."
                            : "Business health weakened due to churn and inactivity.",
                },

                forecast: {
                    nextMonthMrr,

                    projectedGrowthPct,

                    predictedChurnPct:
                        projectedChurnPct,

                    confidence:
                        retentionHealthScore >= 75
                            ? "High"
                            : retentionHealthScore >= 55
                                ? "Medium"
                                : "Low",
                },

                mrrDrivers: [],
                riskAccounts:
                    highRiskCustomers
                        .slice(0, 5)
                        .map((c) => {
                            const reason =
                                c.reasonFlags?.join(", ") ||
                                "High churn exposure";

                            const recommendedAction =
                                c.recentBillingFailure
                                    ? "Send a billing recovery email with a card update link"
                                    : "Trigger re-engagement outreach";

                            return {
                                customerId: c.id,
                                customerName: c.name,
                                churnRisk: c.churnRisk,
                                mrrAtRiskMinor: Math.round(c.mrr),
                                reason,
                                recommendedAction,
                                opportunity: "Retention recovery",
                                whyNow: reason,
                                suggestedAction: recommendedAction,
                            };
                        }),
            };


        const safeBusinessNarrative: AiBusinessNarrative = {
            ...businessNarrative,

            health: {
                overallScore:
                    businessNarrative?.health?.overallScore && businessNarrative.health.overallScore > 0
                        ? businessNarrative.health.overallScore
                        : retentionHealthScore,

                label:
                    businessNarrative?.health?.label ||
                    (retentionHealthScore >= 80
                        ? "Strong"
                        : retentionHealthScore >= 65
                            ? "Healthy"
                            : retentionHealthScore >= 45
                                ? "Watch"
                                : "At Risk"),

                summary:
                    businessNarrative?.health?.summary ||
                    "Business health calculated from account health, churn exposure and customer activity.",
            },

            forecast: {
                nextMonthMrr:
                    businessNarrative?.forecast?.nextMonthMrr &&
                        businessNarrative.forecast.nextMonthMrr > 0
                        ? businessNarrative.forecast.nextMonthMrr
                        : nextMonthMrr,

                projectedGrowthPct:
                    typeof businessNarrative?.forecast?.projectedGrowthPct === "number"
                        ? businessNarrative.forecast.projectedGrowthPct
                        : projectedGrowthPct,

                predictedChurnPct:
                    typeof businessNarrative?.forecast?.predictedChurnPct === "number"
                        ? businessNarrative.forecast.predictedChurnPct
                        : projectedChurnPct,

                confidence:
                    businessNarrative?.forecast?.confidence ||
                    (retentionHealthScore >= 75
                        ? "High"
                        : retentionHealthScore >= 55
                            ? "Medium"
                            : "Low"),
            },

            mrrDrivers:
                businessNarrative?.mrrDrivers?.length
                    ? businessNarrative.mrrDrivers
                    : [
                        {
                            label: "Retention health",
                            impact: retentionHealthScore,
                            direction:
                                retentionHealthScore >= 60
                                    ? ("positive" as const)
                                    : ("negative" as const),
                            explanation:
                                "Account health is influencing retention stability and projected revenue movement.",
                        },
                        {
                            label: "Churn exposure",
                            impact: projectedChurnPct,
                            direction: "negative" as const,
                            explanation:
                                "High-risk accounts and inactivity signals increase churn pressure on projected MRR.",
                        },
                    ],
        };

        const executiveSummary =
            parsed?.executiveSummary ?? {
                overview:
                    "Retention performance remains stable.",

                biggestRisk:
                    "No critical business risk detected.",

                biggestOpportunity:
                    "Expansion opportunities remain available.",

                recommendedPriority:
                    "Continue monitoring customer health.",
            };

        await prisma.insightRun.create({
            data: {
                workspaceId:
                    args.workspaceId,

                type: runType,

                result: {
                    promptVersion:
                        PROMPT_VERSION,

                    timeframe,

                    source,

                    input: payload,

                    rawModelOutput:
                        content,

                    insights,

                    actions,

                    operationalSummary,

                    businessNarrative: safeBusinessNarrative,

                    executiveSummary,

                    aiUsage: {
                        limit:
                            usageDecision.limit,

                        usedBeforeRun:
                            usageDecision.used,

                        remainingBeforeRun:
                            usageDecision.remaining,
                    },
                } as Prisma.InputJsonValue,
            },
        });

        await recordAiUsageRun({
            workspaceId: args.workspaceId,

            source:
                source === "ai"
                    ? "claude_insights"
                    : "fallback",

            timeframe,

            tokensIn: response.usage.input_tokens,

            tokensOut: response.usage.output_tokens,
        }).catch(() => null);

        return {
            insights,

            actions,

            operationalSummary,

            businessNarrative: safeBusinessNarrative,

            executiveSummary,

            cached: false,

            source,

            timeframe,

            promptVersion:
                PROMPT_VERSION,
        };
    } catch (err) {
        console.error("[Claude insights failed]", err);

        return buildAndSaveFallback(
            "fallback_after_error",
            {
                error:
                    err instanceof Error
                        ? err.message
                        : String(err),
            }
        );
    }
}