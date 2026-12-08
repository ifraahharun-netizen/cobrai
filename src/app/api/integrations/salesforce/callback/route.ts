import { NextRequest, NextResponse, after } from "next/server";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { encrypt } from "@/lib/crypto";
import { appBaseUrl } from "@/lib/integrations/riskAlerts";
import { ToolError } from "@/lib/integrations/toolRequest";
import { exchangeSalesforceCode, salesforceOrg } from "@/lib/salesforce/api";
import {
    SALESFORCE_OAUTH_COOKIE,
    clearSalesforceCookie,
    openSalesforceCookie,
    salesforceConfig,
} from "@/lib/salesforce/oauth";
import { runSalesforceSync } from "@/lib/salesforce/runSync";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// The first sync runs after the redirect, inside this function's lifetime.
export const maxDuration = 300;

export async function GET(req: NextRequest) {
    const response = NextResponse.redirect(new URL(`/dashboard/integrations?${await handle(req)}`, appBaseUrl()));
    clearSalesforceCookie(response);
    return response;
}

/** Returns the query string to go back to the page with. */
async function handle(req: NextRequest) {
    const params = req.nextUrl.searchParams;
    const code = params.get("code");
    if (params.get("error") || !code) return "error=salesforce_oauth_error";

    const connect = openSalesforceCookie(req.cookies.get(SALESFORCE_OAUTH_COOKIE)?.value, params.get("state"));
    if (!connect) return "error=invalid_oauth_state";

    const config = salesforceConfig();
    if (!config) return "error=salesforce_not_configured";

    const { uid, workspaceId, codeVerifier } = connect;
    try {
        // The user may have left the workspace since starting.
        const user = await prisma.user.findUnique({ where: { firebaseUid: uid }, select: { workspaceId: true } });
        if (user?.workspaceId !== workspaceId) return "error=no_workspace";

        const { credentials, refreshToken } = await exchangeSalesforceCode({ code, codeVerifier, ...config });
        let org: Awaited<ReturnType<typeof salesforceOrg>>;
        try {
            org = await salesforceOrg(credentials);
        } catch (error) {
            if (error instanceof ToolError && /API access/.test(error.message)) return "error=salesforce_no_api";
            throw error;
        }

        const data = {
            status: "connected",
            accessTokenEnc: encrypt(JSON.stringify(credentials)),
            refreshTokenEnc: encrypt(refreshToken),
            externalAccountId: org.id,
            externalAccountName: org.name ?? new URL(credentials.instanceUrl).hostname,
            connectedAt: new Date(),
            disconnectedAt: null,
            lastSyncError: null,
            lastSyncedAt: null,
            // Links from an earlier connection may point at another org's accounts.
            metadata: {} as Prisma.JsonObject,
        };
        await prisma.integration.upsert({
            where: { workspaceId_provider: { workspaceId, provider: "salesforce" } },
            update: data,
            create: { workspaceId, provider: "salesforce", ...data },
        });

        after(async () => {
            try {
                await runSalesforceSync(workspaceId);
            } catch {
                // Recorded on the card by runSalesforceSync.
            }
        });
        return "salesforce=connected";
    } catch (error) {
        console.error("[salesforce] callback failed:", error instanceof ToolError ? error.message : error);
        return "error=salesforce_oauth_error";
    }
}
