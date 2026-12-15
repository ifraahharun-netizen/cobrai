import { after } from "next/server";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { decrypt } from "@/lib/crypto";
import { ToolError } from "@/lib/integrations/toolRequest";
import { runHubSpotSync } from "@/lib/hubspot/runSync";
import { runSalesforceSync } from "@/lib/salesforce/runSync";
import { SALESFORCE_ENABLED } from "@/lib/salesforce/oauth";
import { syncConnectedStripeWorkspace } from "@/lib/stripe-connect/sync";
import { matchTickets } from "@/lib/support/match";
import {
    MAX_TICKETS,
    SUPPORT_TOOL_NAMES,
    fetchIntercomTickets,
    fetchZendeskTickets,
    type SupportTool,
} from "@/lib/support/tools";
import { freshZendeskCredentials } from "@/lib/support/zendeskConnect";
import { runUsageSync } from "@/lib/usage/sync";
import { isUsageTool, type UsageTool } from "@/lib/usage/tools";

export type DataTool = SupportTool | UsageTool;

export function runDataSync(workspaceId: string, provider: DataTool) {
    return isUsageTool(provider) ? runUsageSync(workspaceId, provider) : runSupportSync(workspaceId, provider);
}

/** Reads unresolved tickets and stores how many each customer has. */
export async function runSupportSync(workspaceId: string, provider: SupportTool) {
    const name = SUPPORT_TOOL_NAMES[provider];
    const row = await prisma.integration.findUnique({
        where: { workspaceId_provider: { workspaceId, provider } },
        select: { status: true, accessTokenEnc: true },
    });
    if (row?.status !== "connected" || !row.accessTokenEnc) throw new ToolError(`${name} is not connected`);

    // The same connection must still be there when the sync ends.
    const where = { workspaceId, provider, status: "connected", accessTokenEnc: row.accessTokenEnc };
    try {
        let credentials = JSON.parse(decrypt(row.accessTokenEnc));
        if (provider === "zendesk") {
            const fresh = await freshZendeskCredentials(workspaceId, row.accessTokenEnc, credentials);
            credentials = fresh.credentials;
            where.accessTokenEnc = fresh.accessTokenEnc;
        }
        const { counts, truncated } =
            provider === "zendesk" ? await fetchZendeskTickets(credentials) : await fetchIntercomTickets(credentials);
        const customers = await prisma.customer.findMany({
            where: { workspaceId, isDemo: false },
            select: { id: true, email: true, website: true },
        });
        const openTickets = matchTickets(counts, customers);

        await prisma.integration.updateMany({
            where,
            data: {
                metadata: { openTickets } as Prisma.JsonObject,
                lastSyncedAt: new Date(),
                lastSyncError: truncated ? `Only the first ${MAX_TICKETS.toLocaleString("en-GB")} tickets were counted.` : null,
            },
        });
        return {
            tickets: [...counts.values()].reduce((sum, n) => sum + n, 0),
            customers: Object.keys(openTickets).length,
        };
    } catch (error) {
        await prisma.integration.updateMany({
            where,
            data: { lastSyncError: error instanceof ToolError ? error.message : `${name} sync failed` },
        });
        throw error;
    }
}

/** Re-scores the workspace so stored risk scores pick up new tickets and usage. */
async function rescore(workspaceId: string) {
    const workspace = await prisma.workspace.findUnique({
        where: { id: workspaceId },
        select: {
            demoMode: true,
            stripeAccountId: true,
            integrations: { where: { provider: { in: ["hubspot", "salesforce"] }, status: "connected" }, select: { provider: true } },
        },
    });
    if (!workspace || workspace.demoMode) return;
    if (workspace.stripeAccountId) await syncConnectedStripeWorkspace(workspaceId);
    const crms = workspace.integrations.map((i) => i.provider);
    if (crms.includes("hubspot")) await runHubSpotSync(workspaceId);
    if (SALESFORCE_ENABLED && crms.includes("salesforce")) await runSalesforceSync(workspaceId);
}

/** After the response: re-score, or first sync then re-score. Needs maxDuration 300. */
export function rescoreAfter(workspaceId: string, firstSync?: DataTool) {
    after(async () => {
        try {
            if (firstSync) await runDataSync(workspaceId, firstSync);
            await rescore(workspaceId);
        } catch (error) {
            console.error(`[integrations] background sync failed for workspace ${workspaceId}:`, error);
        }
    });
}
