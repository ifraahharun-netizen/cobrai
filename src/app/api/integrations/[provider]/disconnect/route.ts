import { NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { requireOwnedWorkspace } from "@/lib/apiAuth";
import { ALERT_TOOL_NAMES, isAlertTool } from "@/lib/integrations/alertTools";
import { SUPPORT_TOOL_NAMES, isSupportTool } from "@/lib/support/tools";
import { applyLastActive, usageCustomerIds } from "@/lib/usage/sync";
import { USAGE_TOOL_NAMES, isUsageTool } from "@/lib/usage/tools";
import { rescoreAfter } from "@/lib/support/sync";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function POST(req: Request, ctx: { params: Promise<{ provider: string }> }) {
    const { provider } = await ctx.params;
    if (!isAlertTool(provider) && !isSupportTool(provider) && !isUsageTool(provider)) return NextResponse.json({ ok: false, error: "Unknown tool" }, { status: 404 });

    const auth = await requireOwnedWorkspace(req);
    if (!auth.ok) return auth.response;

    try {
        const usedBy = isUsageTool(provider) ? await usageCustomerIds(auth.workspaceId, provider) : [];
        await prisma.integration.updateMany({
            where: { workspaceId: auth.workspaceId, provider },
            data: {
                status: "disconnected",
                accessTokenEnc: null,
                externalAccountId: null,
                externalAccountName: null,
                connectedAt: null,
                disconnectedAt: new Date(),
                lastSyncError: null,
                lastSyncedAt: null,
                metadata: {} as Prisma.JsonObject,
            },
        });
        // Its tickets or usage no longer count towards risk.
        if (usedBy.length) await applyLastActive(auth.workspaceId, usedBy);
        if (!isAlertTool(provider)) rescoreAfter(auth.workspaceId);
        return NextResponse.json({ ok: true });
    } catch (error) {
        console.error(`[${provider}] disconnect failed:`, error);
        return NextResponse.json(
            { ok: false, error: `Failed to disconnect ${{ ...ALERT_TOOL_NAMES, ...SUPPORT_TOOL_NAMES, ...USAGE_TOOL_NAMES }[provider]}` },
            { status: 500 }
        );
    }
}
