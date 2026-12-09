import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { decrypt } from "@/lib/crypto";
import { ToolError } from "@/lib/integrations/toolRequest";
import { USAGE_MAX_AGE_MS, getUsage, readUsage } from "@/lib/usage/current";
import { freshPosthogCredentials } from "@/lib/usage/posthogConnect";
import { summariseUsage } from "@/lib/usage/summary";
import { USAGE_TOOL_NAMES, fetchMixpanelUsage, fetchPosthogUsage, type UsageTool } from "@/lib/usage/tools";

const BATCH = 50;

/**
 * Sets Customer.lastActiveAt from current usage. Customers a usage tool no
 * longer covers go back to unknown, so an old date can't read as inactivity.
 */
export async function applyLastActive(workspaceId: string, customerIds: string[]) {
    const usage = await getUsage(workspaceId);
    const ids = [...new Set([...customerIds, ...usage.keys()])];
    for (let i = 0; i < ids.length; i += BATCH) {
        await prisma.$transaction(
            ids.slice(i, i + BATCH).map((id) => {
                const last = usage.get(id)?.lastActiveAt;
                return prisma.customer.updateMany({
                    where: { id, workspaceId },
                    data: { lastActiveAt: last ? new Date(last) : null },
                });
            })
        );
    }
}

/** Customers whose usage came from this tool. */
export async function usageCustomerIds(workspaceId: string, provider: UsageTool) {
    const row = await prisma.integration.findUnique({
        where: { workspaceId_provider: { workspaceId, provider } },
        select: { metadata: true },
    });
    return Object.keys(readUsage(row?.metadata));
}

export async function runUsageSync(workspaceId: string, provider: UsageTool) {
    const name = USAGE_TOOL_NAMES[provider];
    const row = await prisma.integration.findUnique({
        where: { workspaceId_provider: { workspaceId, provider } },
        select: { status: true, accessTokenEnc: true, metadata: true, lastSyncedAt: true },
    });
    if (row?.status !== "connected" || !row.accessTokenEnc) throw new ToolError(`${name} is not connected`);

    // The same connection must still be there when the sync ends.
    const where = { workspaceId, provider, status: "connected", accessTokenEnc: row.accessTokenEnc };
    const previous = readUsage(row.metadata);
    try {
        let byEmail;
        if (provider === "posthog") {
            // An OAuth connection may need a new access token first; that changes the stored value.
            const fresh = await freshPosthogCredentials(workspaceId, row.accessTokenEnc, JSON.parse(decrypt(row.accessTokenEnc)));
            where.accessTokenEnc = fresh.accessTokenEnc;
            byEmail = await fetchPosthogUsage(fresh.credentials);
        } else {
            byEmail = await fetchMixpanelUsage(JSON.parse(decrypt(row.accessTokenEnc)));
        }
        const customers = await prisma.customer.findMany({
            where: { workspaceId, isDemo: false },
            select: { id: true, email: true, website: true },
        });
        // No users at all points to a tracking problem, not every customer leaving.
        if (!byEmail.size && Object.keys(previous).length) {
            throw new ToolError(`${name} returned no users with an email address. Check that your tracking still sets it.`);
        }
        const usage = summariseUsage(byEmail, customers, previous);

        const saved = await prisma.integration.updateMany({
            where,
            data: { metadata: { usage } as Prisma.JsonObject, lastSyncedAt: new Date(), lastSyncError: null },
        });
        if (saved.count) await applyLastActive(workspaceId, Object.keys(previous));
        return { users: byEmail.size, customers: Object.keys(usage).length };
    } catch (error) {
        await prisma.integration.updateMany({
            where,
            data: { lastSyncError: error instanceof ToolError ? error.message : `${name} sync failed` },
        });
        if (row.lastSyncedAt && Date.now() - row.lastSyncedAt.getTime() > USAGE_MAX_AGE_MS) {
            await applyLastActive(workspaceId, Object.keys(previous));
        }
        throw error;
    }
}
