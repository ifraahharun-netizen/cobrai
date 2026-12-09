import { NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { requireOwnedWorkspace } from "@/lib/apiAuth";
import { decrypt } from "@/lib/crypto";
import { revokeSalesforceToken } from "@/lib/salesforce/api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Stops syncing Salesforce. Customers already synced stay in Cobrai, as with HubSpot. */
export async function POST(req: Request) {
    const auth = await requireOwnedWorkspace(req);
    if (!auth.ok) return auth.response;
    const where = { workspaceId: auth.workspaceId, provider: "salesforce" };

    try {
        const row = await prisma.integration.findFirst({ where, select: { refreshTokenEnc: true } });
        await prisma.integration.updateMany({
            where,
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
        if (row?.refreshTokenEnc) {
            let token: string | null = null;
            try {
                token = decrypt(row.refreshTokenEnc);
            } catch {
                // Unreadable: nothing to revoke.
            }
            if (token) await revokeSalesforceToken(token);
        }
        return NextResponse.json({ ok: true });
    } catch (error) {
        console.error("[salesforce] disconnect failed:", error);
        return NextResponse.json({ ok: false, error: "Failed to disconnect Salesforce" }, { status: 500 });
    }
}
