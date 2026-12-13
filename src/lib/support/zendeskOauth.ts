/**
 * "Connect Zendesk" with OAuth (authorization code + PKCE) through Cobrai's
 * own Zendesk OAuth client. Any Zendesk account can use it only once Zendesk
 * has made that client global; until then it works for the account that owns
 * it, so ZENDESK_CLIENT_ID stays unset on the live site. This module never
 * touches the database.
 */
import { appBaseUrl } from "@/lib/integrations/appBaseUrl";
import { ToolError, toolRequest } from "@/lib/integrations/toolRequest";
import type { ZendeskOauthCredentials } from "@/lib/support/tools";

// Ticket search needs "read": tickets:read and users:read don't cover it.
export const ZENDESK_SCOPES = "read";
// The most Zendesk allows: a nightly sync then only refreshes once a day,
// and each refresh starts a new 90 days.
const ACCESS_SECONDS = 172_800;
const REFRESH_SECONDS = 7_776_000;
/** Refresh this long before expiry so a token never runs out mid-sync. */
export const ZENDESK_REFRESH_MARGIN_MS = 10 * 60 * 1000;

/** Cobrai's Zendesk OAuth client, or null when it isn't set up. */
export function zendeskOauthConfig() {
    const clientId = process.env.ZENDESK_CLIENT_ID?.trim();
    const clientSecret = process.env.ZENDESK_CLIENT_SECRET?.trim();
    if (!clientId || !clientSecret) return null;
    return { clientId, clientSecret, redirectUri: `${appBaseUrl()}/api/integrations/zendesk/callback` };
}

export function zendeskAuthorizeUrl(subdomain: string, clientId: string, redirectUri: string, state: string, codeChallenge: string) {
    const url = new URL(`https://${subdomain}.zendesk.com/oauth/authorizations/new`);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("client_id", clientId);
    url.searchParams.set("redirect_uri", redirectUri);
    url.searchParams.set("scope", ZENDESK_SCOPES);
    url.searchParams.set("state", state);
    url.searchParams.set("code_challenge", codeChallenge);
    url.searchParams.set("code_challenge_method", "S256");
    return url.toString();
}

export type ZendeskTokens = { credentials: ZendeskOauthCredentials; refreshToken: string };

async function tokenRequest(subdomain: string, params: Record<string, string | number>): Promise<ZendeskTokens> {
    const { ok, status, data } = await toolRequest("Zendesk", `https://${subdomain}.zendesk.com/oauth/tokens`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ ...params, scope: ZENDESK_SCOPES, expires_in: ACCESS_SECONDS, refresh_token_expires_in: REFRESH_SECONDS }),
    });
    if (!ok || typeof data?.access_token !== "string" || typeof data?.refresh_token !== "string") {
        // Never log the body: it can hold tokens.
        console.error("[zendesk] token request failed:", status, typeof data?.error === "string" ? data.error : "");
        if (params.grant_type === "refresh_token") {
            throw new ToolError("Zendesk no longer accepts this connection. Disconnect and connect it again.");
        }
        throw new ToolError("Zendesk didn't complete the connection.");
    }
    const seconds = Number(data.expires_in);
    return {
        credentials: {
            subdomain,
            accessToken: data.access_token,
            // No stated lifetime: Zendesk's default is 30 minutes.
            expiresAt: new Date(Date.now() + (Number.isFinite(seconds) && seconds > 0 ? seconds : 1800) * 1000).toISOString(),
        },
        refreshToken: data.refresh_token,
    };
}

export function exchangeZendeskCode(subdomain: string, code: string, codeVerifier: string) {
    const config = zendeskOauthConfig();
    if (!config) throw new ToolError("Zendesk isn't set up on Cobrai yet.");
    return tokenRequest(subdomain, {
        grant_type: "authorization_code",
        code,
        code_verifier: codeVerifier,
        client_id: config.clientId,
        client_secret: config.clientSecret,
        redirect_uri: config.redirectUri,
    });
}

/** A new pair. Zendesk ends the old refresh token, so the new one must be saved. */
export function refreshZendeskToken(subdomain: string, refreshToken: string) {
    const config = zendeskOauthConfig();
    if (!config) throw new ToolError("Zendesk isn't set up on Cobrai yet. Contact support.");
    return tokenRequest(subdomain, {
        grant_type: "refresh_token",
        refresh_token: refreshToken,
        client_id: config.clientId,
        client_secret: config.clientSecret,
    });
}

/** Best effort: tells Zendesk to forget the token when disconnecting. */
export async function revokeZendeskToken(credentials: ZendeskOauthCredentials) {
    try {
        await toolRequest("Zendesk", `https://${credentials.subdomain}.zendesk.com/api/v2/oauth/tokens/current`, {
            method: "DELETE",
            headers: { Authorization: `Bearer ${credentials.accessToken}` },
        });
    } catch {
        // Disconnecting in Cobrai still works.
    }
}
