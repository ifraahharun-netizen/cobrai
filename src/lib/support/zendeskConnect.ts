/**
 * Saves a "Connect Zendesk" OAuth connection and keeps its token fresh.
 * Zendesk rotates the refresh token on every refresh, so both are saved together.
 */
import { decrypt, encrypt } from "@/lib/crypto";
import { oauthCookie } from "@/lib/integrations/oauthCookie";
import { prisma } from "@/lib/prisma";
import { isZendeskOauth, type ZendeskCredentials } from "@/lib/support/tools";
import { ZENDESK_REFRESH_MARGIN_MS, refreshZendeskToken, type ZendeskTokens } from "@/lib/support/zendeskOauth";

export const ZENDESK_COOKIE = oauthCookie("zendesk_oauth");

export async function saveZendeskConnection(workspaceId: string, tokens: ZendeskTokens) {
    const { subdomain } = tokens.credentials;
    const data = {
        status: "connected",
        accessTokenEnc: encrypt(JSON.stringify(tokens.credentials)),
        refreshTokenEnc: encrypt(tokens.refreshToken),
        externalAccountId: subdomain,
        externalAccountName: `${subdomain}.zendesk.com`,
        connectedAt: new Date(),
        disconnectedAt: null,
        lastSyncError: null,
        lastSyncedAt: null,
        metadata: {},
    };
    await prisma.integration.upsert({
        where: { workspaceId_provider: { workspaceId, provider: "zendesk" } },
        update: data,
        create: { workspaceId, provider: "zendesk", ...data },
    });
}

/**
 * For the ticket sync: credentials whose token is good for a while yet,
 * refreshing and saving it if needed. Returns the encrypted value now stored,
 * so the sync can check its connection is still the same at the end.
 */
export async function freshZendeskCredentials(
    workspaceId: string,
    accessTokenEnc: string,
    credentials: ZendeskCredentials
): Promise<{ credentials: ZendeskCredentials; accessTokenEnc: string }> {
    if (!isZendeskOauth(credentials)) return { credentials, accessTokenEnc };
    if (new Date(credentials.expiresAt).getTime() - ZENDESK_REFRESH_MARGIN_MS > Date.now()) {
        return { credentials, accessTokenEnc };
    }

    const row = await prisma.integration.findUnique({
        where: { workspaceId_provider: { workspaceId, provider: "zendesk" } },
        select: { refreshTokenEnc: true },
    });
    if (!row?.refreshTokenEnc) return { credentials, accessTokenEnc };
    const tokens = await refreshZendeskToken(credentials.subdomain, decrypt(row.refreshTokenEnc));
    const nextEnc = encrypt(JSON.stringify(tokens.credentials));
    // Only if no other sync refreshed it first; that one's tokens are the ones Zendesk now accepts.
    const { count } = await prisma.integration.updateMany({
        where: { workspaceId, provider: "zendesk", status: "connected", accessTokenEnc },
        data: { accessTokenEnc: nextEnc, refreshTokenEnc: encrypt(tokens.refreshToken) },
    });
    if (count !== 1) throw new Error("Zendesk connection changed during sync");
    return { credentials: tokens.credentials, accessTokenEnc: nextEnc };
}
