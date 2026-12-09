import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { ratelimit } from "@/lib/rateLimit";
import { AuthError, getWorkspaceFromRequest } from "@/lib/auth/getWorkspaceFromRequest";
import { canAccessFeature, type PlanTier } from "@/lib/permissions";
import { getWorkspaceDataMode } from "@/lib/workspace/getWorkspaceDataMode";
import { ClaudeNotConfiguredError, ClaudeRefusedError } from "@/lib/ai/claudeCustomerBehaviour";
import { interpretOutcomes, OutcomesSnapshotSchema, type OutcomesRead } from "@/lib/ai/claudeOutcomesRead";
import { claudeLimitResponse, recordClaudeUsage } from "@/lib/ai/claudeUsage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

// The same figures get the same read for this long, without calling Claude again.
const CACHE_HOURS = 12;

/**
 * Claude's read of the Outcomes page. The page sends the figures it shows
 * (validated here), so the read always matches what is on screen.
 */
export async function POST(req: Request) {
    try {
        const { workspaceId } = await getWorkspaceFromRequest(req);

        const [modeInfo, workspace] = await Promise.all([
            getWorkspaceDataMode(workspaceId),
            prisma.workspace.findUnique({ where: { id: workspaceId }, select: { trialEndsAt: true } }),
        ]);
        const allowed = canAccessFeature({
            plan: modeInfo.workspaceTier as PlanTier,
            feature: "retention-impact",
            trialEndsAt: workspace?.trialEndsAt ?? null,
            isDemoMode: modeInfo.mode !== "live",
        });
        if (!allowed) {
            return NextResponse.json({ error: "Outcomes is available on Pro or during the free trial." }, { status: 403 });
        }

        const body = (await req.json().catch(() => null)) as { snapshot?: unknown } | null;
        const parsed = OutcomesSnapshotSchema.safeParse(body?.snapshot);
        if (!parsed.success) {
            return NextResponse.json({ error: "Invalid outcomes figures." }, { status: 400 });
        }
        // Demo or live always comes from the server.
        const snapshot = { ...parsed.data, source: modeInfo.mode };

        const hash = createHash("sha256").update(JSON.stringify(snapshot)).digest("hex").slice(0, 32);
        const type = `outcomes_read:${hash}`;
        const cached = await prisma.insightRun.findFirst({
            where: { workspaceId, type, createdAt: { gte: new Date(Date.now() - CACHE_HOURS * 3_600_000) } },
            orderBy: { createdAt: "desc" },
            select: { result: true, createdAt: true },
        });
        if (cached) {
            return NextResponse.json({
                read: cached.result as OutcomesRead,
                analysedAt: cached.createdAt.toISOString(),
                cached: true,
            });
        }

        const { success, reset } = await ratelimit.limit(`ai-outcomes:${workspaceId}`);
        if (!success) {
            return NextResponse.json(
                { error: "Too many requests. Please try again shortly." },
                { status: 429, headers: { "Retry-After": String(Math.max(1, Math.ceil((reset - Date.now()) / 1000))) } }
            );
        }

        const overLimit = await claudeLimitResponse(workspaceId);
        if (overLimit) return overLimit;

        const read = await interpretOutcomes(snapshot);
        await recordClaudeUsage(workspaceId, "outcomes_read");
        await prisma.insightRun.create({ data: { workspaceId, type, result: read } }).catch((error) => {
            console.warn("[outcomes-read] could not cache the read:", error);
        });

        return NextResponse.json({ read, analysedAt: new Date().toISOString(), cached: false });
    } catch (error) {
        if (error instanceof AuthError) {
            return NextResponse.json({ error: error.message }, { status: error.status });
        }
        if (error instanceof ClaudeNotConfiguredError) {
            return NextResponse.json({ error: error.message }, { status: 503 });
        }
        if (error instanceof ClaudeRefusedError) {
            return NextResponse.json({ error: error.message }, { status: 422 });
        }
        console.error("Claude outcomes read failed", error);
        return NextResponse.json({ error: "Claude could not summarise your outcomes right now." }, { status: 500 });
    }
}
