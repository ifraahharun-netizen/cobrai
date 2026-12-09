import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { appBaseUrl } from "@/lib/integrations/riskAlerts";
import { ToolError } from "@/lib/integrations/toolRequest";
import { rescoreAfter } from "@/lib/support/sync";
import { POSTHOG_COOKIE, savePosthogConnection } from "@/lib/usage/posthogConnect";
import { exchangePosthogCode, posthogProjects } from "@/lib/usage/posthogOauth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// The first sync runs after the redirect, inside this function's lifetime.
export const maxDuration = 300;

export async function GET(req: NextRequest) {
    const response = NextResponse.redirect(new URL(`/dashboard/integrations?${await handle(req)}`, appBaseUrl()));
    POSTHOG_COOKIE.clear(response);
    return response;
}

/** Returns the query string to go back to the page with. */
async function handle(req: NextRequest) {
    const params = req.nextUrl.searchParams;
    const code = params.get("code");
    if (params.get("error") || !code) return "error=posthog_oauth_error";

    const connect = POSTHOG_COOKIE.open(req.cookies.get(POSTHOG_COOKIE.name)?.value, params.get("state"));
    if (!connect) return "error=invalid_oauth_state";

    const { uid, workspaceId, codeVerifier } = connect;
    try {
        // The user may have left the workspace since starting.
        const user = await prisma.user.findUnique({ where: { firebaseUid: uid }, select: { workspaceId: true } });
        if (user?.workspaceId !== workspaceId) return "error=no_workspace";

        const tokens = await exchangePosthogCode(code, codeVerifier);
        const projects = await posthogProjects(tokens);
        if (!projects.length) return "error=posthog_no_projects";

        const connected = await savePosthogConnection(workspaceId, tokens, projects);
        if (!connected) return "posthog=choose_project";
        rescoreAfter(workspaceId, "posthog");
        return "posthog=connected";
    } catch (error) {
        console.error("[posthog] callback failed:", error instanceof ToolError ? error.message : error);
        return "error=posthog_oauth_error";
    }
}
