import { Prisma } from "@prisma/client";
import { decrypt, encrypt } from "@/lib/crypto";
import { upsertCrmAccounts } from "@/lib/crm/upsertAccounts";
import { endDemoMode } from "@/lib/demo/endDemoMode";
import { sendRiskAlerts } from "@/lib/integrations/riskAlerts";
import { ToolError } from "@/lib/integrations/toolRequest";
import { prisma } from "@/lib/prisma";
import {
    MAX_ACCOUNTS,
    SalesforceReconnectError,
    fetchSalesforceAccounts,
    refreshSalesforceToken,
    type SalesforceCredentials,
} from "@/lib/salesforce/api";
import { salesforceConfig } from "@/lib/salesforce/oauth";

const CUSTOMER_SELECT = { id: true, stripeCustomerId: true, hubspotCompanyId: true, mrr: true } as const;

/** Which Cobrai customer each Salesforce account id was linked to. */
function linkedAccounts(metadata: unknown): Record<string, string> {
    const accounts = (metadata as { accounts?: unknown } | null)?.accounts;
    return accounts && typeof accounts === "object" && !Array.isArray(accounts) ? (accounts as Record<string, string>) : {};
}

/**
 * Syncs one workspace's Salesforce accounts and records the result on its
 * Integration row. Used after connecting, by "re-score" and by the daily cron.
 */
export async function runSalesforceSync(workspaceId: string) {
    const row = await prisma.integration.findUnique({
        where: { workspaceId_provider: { workspaceId, provider: "salesforce" } },
        select: { status: true, accessTokenEnc: true, refreshTokenEnc: true, metadata: true },
    });
    if (row?.status !== "connected" || !row.accessTokenEnc || !row.refreshTokenEnc) {
        throw new ToolError("Salesforce is not connected");
    }

    // Only while this connection is still there: it may be disconnected during the sync.
    const where = { workspaceId, provider: "salesforce", status: "connected" };
    let accessTokenEnc = row.accessTokenEnc;
    let refreshTokenEnc = row.refreshTokenEnc;

    try {
        let credentials: SalesforceCredentials;
        try {
            credentials = JSON.parse(decrypt(accessTokenEnc));
        } catch {
            throw new SalesforceReconnectError("Cobrai can't read Salesforce's saved login. Disconnect and connect it again.");
        }

        let result: Awaited<ReturnType<typeof fetchSalesforceAccounts>>;
        try {
            result = await fetchSalesforceAccounts(credentials);
        } catch (error) {
            if (!(error instanceof SalesforceReconnectError)) throw error;
            // Access tokens expire after the org's session timeout: get a new one and try once more.
            const config = salesforceConfig();
            if (!config) throw new ToolError("Salesforce isn't set up on Cobrai yet. Contact support.");
            const tokens = await refreshSalesforceToken(decrypt(refreshTokenEnc), config.clientId, config.clientSecret);
            credentials = { accessToken: tokens.accessToken, instanceUrl: tokens.instanceUrl ?? credentials.instanceUrl };
            accessTokenEnc = encrypt(JSON.stringify(credentials));
            if (tokens.refreshToken) refreshTokenEnc = encrypt(tokens.refreshToken);
            await prisma.integration.updateMany({ where, data: { accessTokenEnc, refreshTokenEnc } });
            result = await fetchSalesforceAccounts(credentials);
        }

        const previous = linkedAccounts(row.metadata);
        const synced = await upsertCrmAccounts(workspaceId, result.accounts, {
            fallbackName: (id) => `Salesforce account ${id}`,
            findLinked: async (accountId) => {
                const id = previous[accountId];
                return id
                    ? prisma.customer.findFirst({ where: { id, workspaceId, isDemo: false }, select: CUSTOMER_SELECT })
                    : null;
            },
            linkFields: () => ({}),
            // Stripe and HubSpot already score these customers.
            ownedElsewhere: (customer) => Boolean(customer.stripeCustomerId || customer.hubspotCompanyId),
        });

        await prisma.integration.updateMany({
            where,
            data: {
                metadata: { accounts: Object.fromEntries(synced.linked) } as Prisma.JsonObject,
                lastSyncedAt: new Date(),
                lastSyncError: result.truncated
                    ? `Only the ${MAX_ACCOUNTS.toLocaleString("en-GB")} most recently changed accounts were synced.`
                    : null,
            },
        });

        // The sync itself worked; a problem here must not mark it failed.
        try {
            await endDemoMode(workspaceId);
        } catch (error) {
            console.error(`[salesforce] ending demo mode failed for workspace ${workspaceId}:`, error);
        }
        await sendRiskAlerts(workspaceId);

        const { ok, created, updated, risksUpdated } = synced;
        return { ok, synced: synced.synced, created, updated, risksUpdated };
    } catch (error) {
        console.error(`[salesforce] sync failed for workspace ${workspaceId}:`, error instanceof ToolError ? error.message : error);
        await prisma.integration.updateMany({
            where,
            data: { lastSyncError: error instanceof ToolError ? error.message : "Salesforce sync failed" },
        });
        throw error;
    }
}
