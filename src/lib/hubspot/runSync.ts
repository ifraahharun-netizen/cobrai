import { endDemoMode } from "@/lib/demo/endDemoMode";
import { prisma } from "@/lib/prisma";
import { HubSpotPermissionError, syncHubSpotWorkspace } from "@/lib/hubspot/sync";
import { getHubSpotAccessToken, HubSpotReconnectError } from "@/lib/hubspot/tokens";
import { sendRiskAlerts } from "@/lib/integrations/riskAlerts";

/**
 * Syncs one workspace's HubSpot account and records the result on its
 * Integration row. Used after connecting, by "Sync now" and by the daily cron.
 */
export async function runHubSpotSync(workspaceId: string) {
    // Only while connected: it may be disconnected during the sync.
    const where = { workspaceId, provider: "hubspot", status: "connected" };
    try {
        const accessToken = await getHubSpotAccessToken(workspaceId);
        const result = await syncHubSpotWorkspace({ workspaceId, accessToken });
        await prisma.integration.updateMany({ where, data: { lastSyncedAt: new Date(), lastSyncError: null } });
        await endDemoMode(workspaceId);
        await sendRiskAlerts(workspaceId);
        return result;
    } catch (error) {
        const known = error instanceof HubSpotReconnectError || error instanceof HubSpotPermissionError;
        await prisma.integration.updateMany({
            where,
            data: { lastSyncError: known ? error.message : "HubSpot sync failed" },
        });
        throw error;
    }
}
