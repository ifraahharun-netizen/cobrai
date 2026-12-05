import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { encrypt } from "@/lib/crypto";
import { appBaseUrl } from "@/lib/integrations/riskAlerts";
import {
    INTERCOM_OAUTH_COOKIE,
    clearIntercomCookie,
    intercomConfig,
    openIntercomCookie,
} from "@/lib/support/intercomOauth";
import { rescoreAfter } from "@/lib/support/sync";
import { connectIntercom } from "@/lib/support/tools";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// The first sync runs after the redirect, inside this function's lifetime.
export const maxDuration = 300;

export async function GET(req: NextRequest) {
    const response = NextResponse.redirect(new URL(`/dashboard/integrations?${await handle(req)}`, appBaseUrl()));
    clearIntercomCookie(response);
    return response;
}

/** Returns the query string to go back to the page with. */
async function handle(req: NextRequest) {
    const params = req.nextUrl.searchParams;
    const code = params.get("code");
    if (params.get("error") || !code) return "error=intercom_oauth_error";

    const connect = openIntercomCookie(req.cookies.get(INTERCOM_OAUTH_COOKIE)?.value, params.get("state"));
    if (!connect) return "error=invalid_oauth_state";

    const config = intercomConfig();
    if (!config) return "error=intercom_not_configured";

    const { uid, workspaceId } = connect;
    try {
        // The user may have left the workspace since starting.
        const user = await prisma.user.findUnique({ where: { firebaseUid: uid }, select: { workspaceId: true } });
        if (user?.workspaceId !== workspaceId) return "error=no_workspace";

        const { credentials, accountId, accountName } = await connectIntercom(code, config.clientId, config.clientSecret);
        const data = {
            status: "connected",
            accessTokenEnc: encrypt(JSON.stringify(credentials)),
            externalAccountId: accountId,
            externalAccountName: accountName,
            connectedAt: new Date(),
            disconnectedAt: null,
            lastSyncError: null,
            lastSyncedAt: null,
            metadata: {} as Prisma.JsonObject,
        };
        await prisma.integration.upsert({
            where: { workspaceId_provider: { workspaceId, provider: "intercom" } },
            update: data,
            create: { workspaceId, provider: "intercom", ...data },
        });
        rescoreAfter(workspaceId, "intercom");
        return "intercom=connected";
    } catch (error) {
        console.error("[intercom] callback failed:", error);
        return "error=intercom_oauth_error";
    }
}
