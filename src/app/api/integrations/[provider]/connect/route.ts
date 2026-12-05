import { NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { requireOwnedWorkspace } from "@/lib/apiAuth";
import { encrypt } from "@/lib/crypto";
import { ratelimit } from "@/lib/rateLimit";
import {
    ALERT_TOOL_NAMES,
    AlertDeliveryError,
    isAlertTool,
    maskWebhookUrl,
    parseWebhookUrl,
    postToWebhook,
    testPayload,
} from "@/lib/integrations/alertTools";
import { appBaseUrl, currentRiskIds } from "@/lib/integrations/riskAlerts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Connects Slack or Zapier: checks the webhook by sending a test, then saves it encrypted. */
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

    const body = (await req.json().catch(() => null)) as { webhookUrl?: unknown } | null;
    const webhookUrl = parseWebhookUrl(provider, body?.webhookUrl);
    if (!webhookUrl) {
        return NextResponse.json({ ok: false, error: `That isn't a ${name} webhook URL.` }, { status: 400 });
    }

    try {
        await postToWebhook(provider, webhookUrl, testPayload(provider, appBaseUrl()));

        const data = {
            status: "connected",
            accessTokenEnc: encrypt(webhookUrl),
            externalAccountName: maskWebhookUrl(webhookUrl),
            connectedAt: new Date(),
            disconnectedAt: null,
            lastSyncError: null,
            lastSyncedAt: null,
            // Accounts already at risk aren't news; only alert on changes.
            metadata: { alertedIds: await currentRiskIds(workspaceId) } as Prisma.JsonObject,
        };
        await prisma.integration.upsert({
            where: { workspaceId_provider: { workspaceId, provider } },
            update: data,
            create: { workspaceId, provider, ...data },
        });
        return NextResponse.json({ ok: true });
    } catch (error) {
        if (error instanceof AlertDeliveryError) {
            return NextResponse.json({ ok: false, error: error.message }, { status: 422 });
        }
        console.error(`[${provider}] connect failed:`, error);
        return NextResponse.json({ ok: false, error: `Failed to connect ${name}` }, { status: 500 });
    }
}
