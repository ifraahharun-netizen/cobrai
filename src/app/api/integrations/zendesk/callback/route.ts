import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { appBaseUrl } from "@/lib/integrations/appBaseUrl";
import { ToolError } from "@/lib/integrations/toolRequest";
import { rescoreAfter } from "@/lib/support/sync";
import { parseZendeskSubdomain } from "@/lib/support/tools";
import { ZENDESK_COOKIE, saveZendeskConnection } from "@/lib/support/zendeskConnect";
import { exchangeZendeskCode } from "@/lib/support/zendeskOauth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// The first sync runs after the redirect, inside this function's lifetime.
export const maxDuration = 300;

export async function GET(req: NextRequest) {
    const response = NextResponse.redirect(new URL(`/dashboard/integrations?${await handle(req)}`, appBaseUrl()));
    ZENDESK_COOKIE.clear(response);
    return response;
}

/** Returns the query string to go back to the page with. */
async function handle(req: NextRequest) {
    const params = req.nextUrl.searchParams;
    const code = params.get("code");
    if (params.get("error") || !code) return "error=zendesk_oauth_error";

    const connect = ZENDESK_COOKIE.open(req.cookies.get(ZENDESK_COOKIE.name)?.value, params.get("state"));
    // The Zendesk account was chosen when starting, never taken from this URL.
    const subdomain = connect ? parseZendeskSubdomain(connect.extra) : null;
    if (!connect || !subdomain) return "error=invalid_oauth_state";

    const { uid, workspaceId, codeVerifier } = connect;
    try {
        const user = await prisma.user.findUnique({ where: { firebaseUid: uid }, select: { workspaceId: true } });
        if (user?.workspaceId !== workspaceId) return "error=no_workspace";

        const tokens = await exchangeZendeskCode(subdomain, code, codeVerifier);
        await saveZendeskConnection(workspaceId, tokens);
        rescoreAfter(workspaceId, "zendesk");
        return "zendesk=connected";
    } catch (error) {
        console.error("[zendesk] callback failed:", error instanceof ToolError ? error.message : error);
        return "error=zendesk_oauth_error";
    }
}
