import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { salesforceConfig } from "@/lib/salesforce/oauth";
import { CHOOSE_PROJECT, projectChoices } from "@/lib/usage/posthogConnect";
import { intercomConfig } from "@/lib/support/intercomOauth";
import { zendeskOauthConfig } from "@/lib/support/zendeskOauth";
import { verifyFirebaseIdToken } from "@/lib/firebaseAdmin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function getBearerToken(req: Request) {
    const h = req.headers.get("authorization") || "";
    const m = h.match(/^Bearer\s+(.+)$/i);
    return m?.[1] || null;
}

export async function GET(req: Request) {
    try {
        const token = getBearerToken(req);

        if (!token) {
            return NextResponse.json(
                { ok: false, error: "Missing Authorization Bearer token" },
                { status: 401 }
            );
        }

        const decoded = await verifyFirebaseIdToken(token);
        const firebaseUid = decoded.uid;

        const user = await prisma.user.findUnique({
            where: { firebaseUid },
            select: { workspaceId: true },
        });

        if (!user?.workspaceId) {
            return NextResponse.json(
                { ok: false, error: "No workspace for user" },
                { status: 404 }
            );
        }

        const integrations = await prisma.integration.findMany({
            where: { workspaceId: user.workspaceId },
            select: {
                provider: true,
                status: true,
                lastSyncedAt: true,
                lastSyncError: true,
                externalAccountId: true,
                externalAccountName: true,
                metadata: true,
            },
        });

        // Resend is set up per workspace as a sending domain, not a connection.
        const workspace = await prisma.workspace.findUnique({
            where: { id: user.workspaceId },
            select: { sendingDomain: true, sendingDomainStatus: true },
        });
        const domainStatus = workspace?.sendingDomainStatus?.toLowerCase();
        const resend = {
            provider: "resend",
            status: domainStatus === "verified" ? "connected" : workspace?.sendingDomain ? "pending" : "disconnected",
            lastSyncedAt: null,
            lastSyncError: null,
            externalAccountId: null,
            externalAccountName: workspace?.sendingDomain ?? null,
        };

        return NextResponse.json({
            ok: true,
            // Tools waiting for Cobrai's own app keys; shown as coming soon.
            unavailable: [
                ...(intercomConfig() ? [] : ["intercom"]),
                ...(salesforceConfig() ? [] : ["salesforce"]),
            ],
            // Tools that connect by signing in rather than with the form.
            signIn: zendeskOauthConfig() ? ["zendesk"] : [],
            integrations: [
                // Metadata stays on the server, apart from the projects to choose between.
                ...integrations
                    .filter((i) => i.provider !== "resend")
                    .map(({ metadata, ...i }) =>
                        i.status === CHOOSE_PROJECT ? { ...i, choices: projectChoices(metadata) } : i
                    ),
                resend,
            ],
        });
    } catch (e) {
        console.error("integrations/status GET failed:", e);
        return NextResponse.json(
            { ok: false, error: "Failed to load integrations status" },
            { status: 500 }
        );
    }
}