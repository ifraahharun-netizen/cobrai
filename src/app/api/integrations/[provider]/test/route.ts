import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireOwnedWorkspace } from "@/lib/apiAuth";
import { decrypt } from "@/lib/crypto";
import { ratelimit } from "@/lib/rateLimit";
import {
    ALERT_TOOL_NAMES,
    AlertDeliveryError,
    isAlertTool,
    postToWebhook,
    testPayload,
} from "@/lib/integrations/alertTools";
import { appBaseUrl } from "@/lib/integrations/riskAlerts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Sends a test message through the saved Slack or Zapier webhook. */
export async function POST(req: Request, ctx: { params: Promise<{ provider: string }> }) {
    const { provider } = await ctx.params;
    if (!isAlertTool(provider)) return NextResponse.json({ ok: false, error: "Unknown tool" }, { status: 404 });

    const auth = await requireOwnedWorkspace(req);
    if (!auth.ok) return auth.response;
    const { workspaceId } = auth;
    const name = ALERT_TOOL_NAMES[provider];

    const { success } = await ratelimit.limit(`integration-webhook:${workspaceId}`);
    if (!success) {
        return NextResponse.json({ ok: false, error: "Too many attempts. Try again in a minute." }, { status: 429 });
    }

    try {
        const row = await prisma.integration.findUnique({
            where: { workspaceId_provider: { workspaceId, provider } },
            select: { status: true, accessTokenEnc: true },
        });
        if (row?.status !== "connected" || !row.accessTokenEnc) {
            return NextResponse.json({ ok: false, error: `${name} is not connected` }, { status: 400 });
        }

        let error: string | null = null;
        try {
            await postToWebhook(provider, decrypt(row.accessTokenEnc), testPayload(provider, appBaseUrl()));
        } catch (e) {
            if (!(e instanceof AlertDeliveryError)) throw e;
            error = e.message;
        }

        await prisma.integration.updateMany({
            where: { workspaceId, provider, status: "connected" },
            data: { lastSyncError: error },
        });
        return error
            ? NextResponse.json({ ok: false, error }, { status: 422 })
            : NextResponse.json({ ok: true });
    } catch (error) {
        console.error(`[${provider}] test failed:`, error);
        return NextResponse.json({ ok: false, error: `Failed to send the ${name} test` }, { status: 500 });
    }
}
