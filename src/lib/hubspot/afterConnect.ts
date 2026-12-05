import { after } from "next/server";
import { runHubSpotSync } from "@/lib/hubspot/runSync";

/**
 * Run the first HubSpot sync in the background, after the redirect is sent.
 * The route calling this needs a maxDuration long enough for a sync (300s).
 */
export function syncHubSpotAfterConnect(workspaceId: string) {
    after(async () => {
        try {
            await runHubSpotSync(workspaceId);
        } catch (error) {
            console.error(`[hubspot] first sync failed for workspace ${workspaceId}:`, error);
        }
    });
}
