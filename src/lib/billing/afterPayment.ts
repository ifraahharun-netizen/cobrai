import { after } from "next/server";
import { prisma } from "@/lib/prisma";
import { syncConnectedStripeWorkspace } from "@/lib/stripe-connect/sync";
import { runHubSpotSync } from "@/lib/hubspot/runSync";
import { runDataSync, type DataTool } from "@/lib/support/sync";
import { SUPPORT_TOOLS } from "@/lib/support/tools";
import { USAGE_TOOLS } from "@/lib/usage/tools";

/**
 * After a payment, re-sync the workspace in the background so a returning
 * customer (whose nightly syncs were paused) sees today's numbers, not last
 * week's. The calling route needs maxDuration 300.
 */
export function resyncAfterPayment(workspaceId: string) {
    after(async () => {
        try {
            const workspace = await prisma.workspace.findUnique({
                where: { id: workspaceId },
                select: {
                    stripeAccountId: true,
                    integrations: { where: { status: "connected" }, select: { provider: true } },
                },
            });
            if (!workspace) return;
            const providers = workspace.integrations.map((i) => i.provider);
            const tools = [...SUPPORT_TOOLS, ...USAGE_TOOLS] as readonly string[];

            // Tickets and usage first, so the Stripe and HubSpot syncs score with them.
            for (const provider of providers.filter((p) => tools.includes(p))) {
                await runDataSync(workspaceId, provider as DataTool).catch((error) =>
                    console.error(`[afterPayment] ${provider} sync failed for ${workspaceId}:`, error)
                );
            }
            if (workspace.stripeAccountId) await syncConnectedStripeWorkspace(workspaceId);
            if (providers.includes("hubspot")) await runHubSpotSync(workspaceId);
        } catch (error) {
            console.error(`[afterPayment] re-sync failed for ${workspaceId}:`, error);
        }
    });
}
