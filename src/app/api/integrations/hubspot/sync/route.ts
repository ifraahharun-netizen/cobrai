import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAuthenticatedUser } from "@/lib/apiAuth";
import { describeHubSpotSyncError, runHubSpotSync } from "@/lib/hubspot/runSync";
import { HubSpotApiError, HubSpotPermissionError } from "@/lib/hubspot/sync";
import { HubSpotReconnectError } from "@/lib/hubspot/tokens";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function POST(req: Request) {
    try {
        const authResult = await requireAuthenticatedUser(req);

        if (!authResult.ok) {
            return authResult.response;
        }

        const { user } = authResult;

        if (!user.workspaceId) {
            return NextResponse.json(
                { ok: false, error: "No workspace for user" },
                { status: 404 }
            );
        }

        const integration = await prisma.integration.findUnique({
            where: {
                workspaceId_provider: {
                    workspaceId: user.workspaceId,
                    provider: "hubspot",
                },
            },
            select: {
                accessTokenEnc: true,
                status: true,
            },
        });

        if (
            !integration ||
            integration.status !== "connected" ||
            !integration.accessTokenEnc
        ) {
            return NextResponse.json(
                { ok: false, error: "HubSpot is not connected" },
                { status: 400 }
            );
        }

        const result = await runHubSpotSync(user.workspaceId);

        return NextResponse.json({
            ok: true,
            result,
        });
    } catch (e) {
        if (e instanceof HubSpotReconnectError || e instanceof HubSpotPermissionError) {
            return NextResponse.json({ ok: false, error: e.message }, { status: 409 });
        }
        if (!(e instanceof HubSpotApiError)) console.error("hubspot sync POST failed:", e);

        return NextResponse.json(
            { ok: false, error: describeHubSpotSyncError(e) },
            { status: e instanceof HubSpotApiError ? 502 : 500 }
        );
    }
}