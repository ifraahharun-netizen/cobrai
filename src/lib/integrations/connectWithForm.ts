import { NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { requireOwnedWorkspace } from "@/lib/apiAuth";
import { encrypt } from "@/lib/crypto";
import { ratelimit } from "@/lib/rateLimit";
import { ToolError } from "@/lib/integrations/toolRequest";
import { rescoreAfter, type DataTool } from "@/lib/support/sync";

export const formField = (value: unknown) =>
    typeof value === "string" && value.length <= 300 ? value.trim() : "";

/**
 * Connects a tool whose details the customer types in: parse them, check they
 * work, save them encrypted, then run the first sync. The calling route needs
 * maxDuration 300, because the first sync runs after the reply.
 */
export async function connectWithForm<T extends object>(
    req: Request,
    tool: {
        provider: DataTool;
        name: string;
        /** The credentials, or a message saying what's wrong. */
        parse: (body: Record<string, unknown>) => T | string;
        check: (credentials: T) => Promise<unknown>;
        accountName: (credentials: T) => string;
    }
) {
    const auth = await requireOwnedWorkspace(req);
    if (!auth.ok) return auth.response;
    const { workspaceId } = auth;
    const { provider, name } = tool;

    const { success } = await ratelimit.limit(`${provider}-connect:${workspaceId}`);
    if (!success) {
        return NextResponse.json({ ok: false, error: "Too many attempts. Try again in a minute." }, { status: 429 });
    }

    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    const credentials = tool.parse(body ?? {});
    if (typeof credentials === "string") {
        return NextResponse.json({ ok: false, error: credentials }, { status: 400 });
    }

    try {
        await tool.check(credentials);

        const data = {
            status: "connected",
            accessTokenEnc: encrypt(JSON.stringify(credentials)),
            externalAccountId: null,
            externalAccountName: tool.accountName(credentials),
            connectedAt: new Date(),
            disconnectedAt: null,
            lastSyncError: null,
            lastSyncedAt: null,
            metadata: {} as Prisma.JsonObject,
        };
        await prisma.integration.upsert({
            where: { workspaceId_provider: { workspaceId, provider } },
            update: data,
            create: { workspaceId, provider, ...data },
        });
        rescoreAfter(workspaceId, provider);
        return NextResponse.json({ ok: true });
    } catch (error) {
        if (error instanceof ToolError) {
            return NextResponse.json({ ok: false, error: error.message }, { status: 422 });
        }
        console.error(`[${provider}] connect failed:`, error);
        return NextResponse.json({ ok: false, error: `Failed to connect ${name}` }, { status: 500 });
    }
}
