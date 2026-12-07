import { Prisma } from "@prisma/client";
import { endDemoMode } from "@/lib/demo/endDemoMode";
import { prisma } from "@/lib/prisma";
import { HubSpotApiError, HubSpotPermissionError, syncHubSpotWorkspace } from "@/lib/hubspot/sync";
import { getHubSpotAccessToken, HubSpotReconnectError } from "@/lib/hubspot/tokens";
import { sendRiskAlerts } from "@/lib/integrations/riskAlerts";

/** What went wrong, in words safe to show the workspace on its HubSpot card. */
export function describeHubSpotSyncError(error: unknown): string {
    if (error instanceof HubSpotReconnectError || error instanceof HubSpotPermissionError || error instanceof HubSpotApiError) {
        return error.message;
    }
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
        return `HubSpot sync couldn't save its data (database error ${error.code}). It will try again on the next sync.`;
    }
    if (error instanceof Prisma.PrismaClientInitializationError) {
        return "HubSpot sync couldn't reach the database. It will try again on the next sync.";
    }
    return "HubSpot sync failed";
}

/**
 * Syncs one workspace's HubSpot account and records the result on its
 * Integration row. Used after connecting and by the daily cron.
 */
export async function runHubSpotSync(workspaceId: string) {
    // Only while connected: it may be disconnected during the sync.
    const where = { workspaceId, provider: "hubspot", status: "connected" };
    let result: Awaited<ReturnType<typeof syncHubSpotWorkspace>>;
    try {
        const accessToken = await getHubSpotAccessToken(workspaceId);
        result = await syncHubSpotWorkspace({ workspaceId, accessToken });
    } catch (error) {
        console.error(`[hubspot] sync failed for workspace ${workspaceId}:`, error);
        await prisma.integration.updateMany({ where, data: { lastSyncError: describeHubSpotSyncError(error) } });
        throw error;
    }

    await prisma.integration.updateMany({ where, data: { lastSyncedAt: new Date(), lastSyncError: null } });

    // The sync itself worked; a problem here must not mark it failed.
    // Demo mode is tried again on the next sync.
    try {
        await endDemoMode(workspaceId);
    } catch (error) {
        console.error(`[hubspot] ending demo mode failed for workspace ${workspaceId}:`, error);
    }
    await sendRiskAlerts(workspaceId);
    return result;
}
