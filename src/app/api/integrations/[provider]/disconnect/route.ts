import { NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { requireOwnedWorkspace } from "@/lib/apiAuth";
import { decrypt } from "@/lib/crypto";
import { revokePosthogToken } from "@/lib/usage/posthogOauth";
import { isZendeskOauth, type ZendeskCredentials } from "@/lib/support/tools";
import { revokeZendeskToken } from "@/lib/support/zendeskOauth";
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
        const saved = await prisma.integration.findUnique({
            where: { workspaceId_provider: { workspaceId: auth.workspaceId, provider } },
            select: { refreshTokenEnc: true, accessTokenEnc: true },
        });
        await prisma.integration.updateMany({
            where: { workspaceId: auth.workspaceId, provider },
            data: {
                status: "disconnected",
                accessTokenEnc: null,
                refreshTokenEnc: null,
                externalAccountId: null,
                externalAccountName: null,
                connectedAt: null,
                disconnectedAt: new Date(),
                lastSyncError: null,
                lastSyncedAt: null,
                metadata: {} as Prisma.JsonObject,
            },
        });
        // PostHog OAuth: tell PostHog to forget the login too. Best effort.
        if (provider === "posthog" && saved?.refreshTokenEnc) {
            let token: string | null = null;
            try {
                token = decrypt(saved.refreshTokenEnc);
            } catch {
                // Unreadable: nothing to revoke.
            }
            if (token) await revokePosthogToken(token);
        }
        // Zendesk OAuth: end the token at Zendesk too. Best effort.
        if (provider === "zendesk" && saved?.accessTokenEnc) {
            let credentials: ZendeskCredentials | null = null;
            try {
                credentials = JSON.parse(decrypt(saved.accessTokenEnc));
            } catch {
                // Unreadable: nothing to revoke.
            }
            if (credentials && isZendeskOauth(credentials)) await revokeZendeskToken(credentials);
        }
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
