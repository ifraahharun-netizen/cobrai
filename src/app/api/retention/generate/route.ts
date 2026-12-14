export const runtime = "nodejs";

import { NextRequest, NextResponse } from "next/server";
import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import { CLAUDE_BEHAVIOUR_MODEL } from "@/lib/ai/claudeCustomerBehaviour";
import { claudeLimitResponse, recordClaudeUsage, workspaceClaudePlan } from "@/lib/ai/claudeUsage";
import { prisma } from "@/lib/prisma";
import { verifyFirebaseIdToken } from "@/lib/firebaseAdmin";
import { paymentRequiredResponse } from "@/lib/billing/access";

type Tier = "starter" | "pro" | "scale";

function bearer(req: Request) {
    const auth = req.headers.get("authorization") || "";
    const m = auth.match(/^Bearer\s+(.+)$/i);
    if (!m) throw new Error("Unauthorized");
    return m[1];
}

export async function POST(req: NextRequest) {
    try {
        // 1) Auth
        const token = bearer(req);
        const decoded = await verifyFirebaseIdToken(token);

        const user = await prisma.user.findUnique({
            where: { firebaseUid: decoded.uid },
            select: { id: true, workspaceId: true },
        });

        if (!user?.workspaceId) {
            return NextResponse.json({ ok: false, error: "No workspace for this user" }, { status: 401 });
        }

        const workspaceId = user.workspaceId;

        // Billing: trial ended without a paid plan → 402.
        const locked = await paymentRequiredResponse(workspaceId);
        if (locked) return locked;


        // 2) Body
        // The plan comes from the workspace, never the request: Starter gets
        // 2 actions per plan; Pro and the trial (which is Pro) get the full plan.
        const found = await workspaceClaudePlan(workspaceId);
        const tier: Tier = found?.plan === "starter" ? "starter" : "pro";

        // 3) Fetch customers (REAL) – keep loose so TS doesn’t fight you
        const customers: any[] = await prisma.customer.findMany({
            where: { workspaceId },
            take: 50,
        });

        if (!customers.length) {
            return NextResponse.json({ ok: false, error: "No customers found for this workspace." }, { status: 400 });
        }

        // 4) Claude writes the plan. Counts against the workspace's Claude allowance.
        const overLimit = await claudeLimitResponse(workspaceId);
        if (overLimit) return overLimit;

        const workspace = await prisma.workspace.findUnique({
            where: { id: workspaceId },
            select: { currency: true },
        });
        const plan = await generateWithClaude({ customers, tier, currency: workspace?.currency || "GBP" });
        await recordClaudeUsage(workspaceId, "retention_plan");

        // 5) Enforce tier server-side (real)
        if (tier === "starter") {
            plan.actions = plan.actions.slice(0, 2);
        }

        // 6) Save plan + actions (RELATION create)
        const saved = await prisma.retentionPlan.create({
            data: {
                workspaceId,
                createdById: user.id,
                name: plan.name,
                goal: plan.goal,
                steps: plan.steps, // Json (array of strings)
                reasoning: plan.reasoning ?? null,
                suggested: plan.suggestedPlans ?? null, // Json? (array)
                status: "ready",
                actions: {
                    create: plan.actions.map((a) => ({
                        customerId: a.customerId ?? null,
                        customerName: a.customerName ?? null,
                        title: a.title,
                        reason: a.reason,
                        priority: a.priority,
                        type: a.type,
                        payload: a.payload ?? undefined,
                        status: "pending",
                    })),
                },
            },
            include: { actions: true },
        });

        return NextResponse.json({ ok: true, plan: saved });
    } catch (err: any) {
        console.error("Retention generate error:", err);
        return NextResponse.json(
            { ok: false, error: "Failed to generate retention plan" },
            { status: err?.message === "Unauthorized" ? 401 : 500 }
        );
    }
}

/** What Claude returns. Lengths are checked after parsing (see below). */
const PlanSchema = z.object({
    name: z.string(),
    goal: z.string(),
    steps: z.array(z.string()),
    reasoning: z.string(),
    suggestedPlans: z.array(z.object({ name: z.string(), why: z.string() })),
    actions: z.array(
        z.object({
            customerId: z.string().nullable(),
            customerName: z.string().nullable(),
            title: z.string(),
            reason: z.string(),
            priority: z.enum(["High", "Medium", "Low"]),
            type: z.enum(["email", "inapp_nudge", "webhook", "hubspot_task", "stripe_retry"]),
        })
    ),
});

/**
 * Claude writes a structured retention plan, grounded only in this
 * workspace's customers (no invented customers or metrics).
 */
async function generateWithClaude(input: {
    customers: any[];
    tier: Tier;
    currency: string;
}) {

    // MUCH STRONGER CUSTOMER SIGNALS
    const compactCustomers = input.customers
        .slice(0, 25)
        .map((c) => {
            const riskScore =
                c.riskScore ??
                c.churnRisk ??
                c.risk ??
                0;

            const lastActiveAt =
                c.lastActiveAt ??
                null;

            const inactiveDays = lastActiveAt
                ? Math.floor(
                    (Date.now() -
                        new Date(lastActiveAt).getTime()) /
                    86400000
                )
                : null;

            return {
                customerId: c.id ?? null,

                companyName:
                    c.companyName ??
                    c.name ??
                    c.company ??
                    c.orgName ??
                    "Unknown account",

                riskScore,

                healthScore:
                    c.healthScore ?? null,

                // Stored in minor units (pence or cents); Claude gets whole amounts.
                mrr:
                    typeof c.mrr === "number" ? c.mrr / 100 : null,

                churnReason:
                    c.reason ??
                    c.churnReason ??
                    null,

                usageDropPct:
                    c.usageDropPct ??
                    null,

                failedInvoices:
                    c.failedInvoices ??
                    0,

                unresolvedTickets:
                    c.unresolvedTickets ??
                    0,

                inactiveDays,

                lastActiveAt,

                updatedAt:
                    c.updatedAt ?? null,
            };
        });

    const prompt = `
You are Cobrai, an AI retention intelligence platform for B2B SaaS companies.

Your job:
Analyze customer churn-risk signals and generate:

1. concise churn-risk explanations
2. concise recommended retention actions

IMPORTANT RULES:
- Sound operational and premium.
- Be factual and specific.
- Use measurable/contextual signals whenever possible.
- Never sound generic.
- Never invent metrics.
- Never invent customers.
- Do not say "may", "might", or "possibly".
- Keep reasons concise.
- Keep actions concise and actionable.

GOOD REASONS:
- "Workspace activity declined 41% over the last 14 days."
- "Primary billing contact has not resolved the failed invoice."
- "No core user activity detected in 25 days."
- "Support tickets remain unresolved after recent usage decline."

BAD REASONS:
- "Usage dropped."
- "Customer seems inactive."
- "Customer may churn."

GOOD ACTIONS:
- "Send a billing recovery email and confirm payment details."
- "Schedule a success check-in and highlight unused features."
- "Follow up on unresolved onboarding blockers."

BAD ACTIONS:
- "Reach out."
- "Follow up."
- "Send email."

Generate realistic retention operations output.

CUSTOMERS:
${JSON.stringify(compactCustomers, null, 2)}
`;

    const client = new Anthropic();
    const resp = await client.beta.messages.parse({
        model: CLAUDE_BEHAVIOUR_MODEL,
        max_tokens: 16000,
        output_config: { effort: "low", format: betaZodOutputFormat(PlanSchema) },
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        system: [
            prompt,
            `MRR amounts are monthly, in ${input.currency}. Write money in ${input.currency} with its symbol, never another currency.`,
            "Return 3 to 8 steps, 2 to 5 suggested plans and 2 to 10 actions. Only use customerId values from the data; use null when an action isn't about one customer.",
        ].join("\n\n"),
        messages: [
            {
                role: "user",
                content: "Generate a structured retention plan grounded only in the provided customer data.",
            },
        ],
    });

    if (resp.stop_reason === "refusal") {
        throw new Error("Claude declined to write this plan.");
    }

    const parsed = resp.parsed_output;
    if (!parsed) {
        throw new Error("Claude returned a plan in the wrong format.");
    }

    // Only keep customer ids that are really this workspace's customers.
    const knownIds = new Set(input.customers.map((c) => String(c.id)));

    const plan = {
        name: String(
            parsed.name ??
            "Retention Plan"
        ),

        goal: String(
            parsed.goal ??
            "Reduce churn risk"
        ),

        steps: Array.isArray(parsed.steps)
            ? parsed.steps
                .map((s: any) => String(s))
                .slice(0, 8)
            : [],

        reasoning: String(
            parsed.reasoning ?? ""
        ),

        suggestedPlans: parsed.suggestedPlans.slice(0, 5),

        actions: parsed.actions.slice(0, 10).map((a) => ({
            ...a,
            customerId: a.customerId && knownIds.has(a.customerId) ? a.customerId : null,
        })),
    };

    if (!plan.steps.length) {
        throw new Error(
            "AI did not return steps"
        );
    }

    if (!plan.actions.length) {
        throw new Error(
            "AI did not return actions"
        );
    }

    return plan as {
        name: string;

        goal: string;

        steps: string[];

        reasoning: string;

        suggestedPlans: Array<{
            name: string;
            why: string;
        }>;

        actions: Array<{
            customerId?: string | null;

            customerName?: string | null;

            title: string;

            reason: string;

            priority:
            | "High"
            | "Medium"
            | "Low";

            type:
            | "email"
            | "inapp_nudge"
            | "webhook"
            | "hubspot_task"
            | "stripe_retry";

            payload?: any | null;
        }>;
    };
}
