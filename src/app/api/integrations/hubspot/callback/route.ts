import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getAdminDb } from "@/lib/firebaseAdmin";
import { encrypt } from "@/lib/crypto";
import {
    HUBSPOT_OAUTH_COOKIE,
    clearHubSpotConnectCookies,
    openHubSpotConnect,
} from "@/lib/hubspot/oauthState";
import { hubSpotExpiresAt } from "@/lib/hubspot/tokens";
import { syncHubSpotWorkspace } from "@/lib/hubspot/sync";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function getAppBaseUrl(req: NextRequest): string {
    const envUrl = process.env.NEXT_PUBLIC_APP_URL ?? process.env.APP_URL;
    if (envUrl && typeof envUrl === "string") return envUrl.replace(/\/$/, "");
    return req.nextUrl.origin.replace(/\/$/, "");
}

function safeRedirect(appBaseUrl: string, path: string) {
    return NextResponse.redirect(new URL(path, appBaseUrl));
}

function getScope(data: any) {
    if (Array.isArray(data?.scopes)) return data.scopes.join(" ");
    if (typeof data?.scope === "string") return data.scope;
    return "";
}

export async function GET(req: NextRequest) {
    const code = req.nextUrl.searchParams.get("code");
    const state = req.nextUrl.searchParams.get("state");
    const error = req.nextUrl.searchParams.get("error");

    const appBaseUrl = getAppBaseUrl(req);

    if (error) {
        const response = safeRedirect(appBaseUrl, "/dashboard/settings?error=hubspot_oauth_error");
        clearHubSpotConnectCookies(response);
        return response;
    }

    if (!code) {
        const response = safeRedirect(appBaseUrl, "/dashboard/settings?error=no_code");
        clearHubSpotConnectCookies(response);
        return response;
    }

    const connect = openHubSpotConnect(
        req.cookies.get(HUBSPOT_OAUTH_COOKIE)?.value,
        state
    );

    if (!connect) {
        const response = safeRedirect(appBaseUrl, "/dashboard/settings?error=invalid_oauth_state");
        clearHubSpotConnectCookies(response);
        return response;
    }

    const { uid, workspaceId, codeVerifier } = connect;

    const clientId = process.env.HUBSPOT_CLIENT_ID;
    const clientSecret = process.env.HUBSPOT_CLIENT_SECRET;
    const redirectUri =
        process.env.HUBSPOT_REDIRECT_URI ||
        `${appBaseUrl}/api/integrations/hubspot/callback`;

    if (!clientId || !clientSecret) {
        const response = safeRedirect(appBaseUrl, "/dashboard/settings?error=hubspot_not_configured");
        clearHubSpotConnectCookies(response);
        return response;
    }

    try {
        // The user may have left the workspace since starting.
        const user = await prisma.user.findUnique({
            where: { firebaseUid: uid },
            select: { workspaceId: true },
        });

        if (user?.workspaceId !== workspaceId) {
            const response = safeRedirect(appBaseUrl, "/dashboard/settings?error=no_workspace");
            clearHubSpotConnectCookies(response);
            return response;
        }

        const tokenRes = await fetch("https://api.hubapi.com/oauth/2026-03/token", {
            method: "POST",
            headers: {
                "Content-Type": "application/x-www-form-urlencoded;charset=utf-8",
            },
            body: new URLSearchParams({
                grant_type: "authorization_code",
                client_id: clientId,
                client_secret: clientSecret,
                redirect_uri: redirectUri,
                code,
                code_verifier: codeVerifier,
            }).toString(),
            cache: "no-store",
        });

        const data = await tokenRes.json();

        if (!tokenRes.ok) {
            console.error("[HubSpot Callback] token exchange failed:", data);
            const response = safeRedirect(appBaseUrl, "/dashboard/settings?error=oauth_failed");
            clearHubSpotConnectCookies(response);
            return response;
        }

        const accessToken = typeof data?.access_token === "string" ? data.access_token : "";
        const refreshToken = typeof data?.refresh_token === "string" ? data.refresh_token : "";

        if (!accessToken || !refreshToken) {
            const response = safeRedirect(appBaseUrl, "/dashboard/settings?error=oauth_failed");
            clearHubSpotConnectCookies(response);
            return response;
        }

        const scope = getScope(data);
        const hubId = data?.hub_id ? String(data.hub_id) : null;
        const connectedAt = new Date().toISOString();

        const adminDb = getAdminDb();

        await adminDb
            .collection("users")
            .doc(uid)
            .collection("integrations")
            .doc("main")
            .set(
                {
                    hubspot: {
                        connected: true,
                        accountName: hubId ? `Hub ID ${hubId}` : "HubSpot Connected",
                        hubId,
                        scope,
                        connectedAt,
                    },
                },
                { merge: true }
            );

        await prisma.integration.upsert({
            where: {
                workspaceId_provider: {
                    workspaceId,
                    provider: "hubspot",
                },
            },
            create: {
                workspaceId,
                provider: "hubspot",
                status: "connected",
                accessTokenEnc: encrypt(accessToken),
                refreshTokenEnc: encrypt(refreshToken),
                externalAccountId: hubId,
                metadata: { scope, connectedAt, expiresAt: hubSpotExpiresAt(data?.expires_in) },
                lastSyncedAt: null,
                lastSyncError: null,
            },
            update: {
                status: "connected",
                accessTokenEnc: encrypt(accessToken),
                refreshTokenEnc: encrypt(refreshToken),
                externalAccountId: hubId,
                metadata: { scope, connectedAt, expiresAt: hubSpotExpiresAt(data?.expires_in) },
                lastSyncError: null,
            },
        });

        try {
            const syncResult = await syncHubSpotWorkspace({
                workspaceId,
                accessToken,
            });

            await prisma.integration.update({
                where: {
                    workspaceId_provider: {
                        workspaceId,
                        provider: "hubspot",
                    },
                },
                data: {
                    lastSyncedAt: new Date(),
                    lastSyncError: null,
                    metadata: {
                        scope,
                        connectedAt,
                        lastSyncSummary: syncResult,
                    },
                },
            });
        } catch (syncError) {
            console.error("[HubSpot Callback] sync error:", syncError);

            await prisma.integration.update({
                where: {
                    workspaceId_provider: {
                        workspaceId,
                        provider: "hubspot",
                    },
                },
                data: {
                    lastSyncError: "HubSpot sync failed",
                },
            });
        }

        const response = safeRedirect(appBaseUrl, "/dashboard/settings?hubspot=connected");
        clearHubSpotConnectCookies(response);
        return response;
    } catch (error) {
        console.error("[HubSpot Callback] error:", error);

        const response = safeRedirect(appBaseUrl, "/dashboard/settings?error=server_error");
        clearHubSpotConnectCookies(response);
        return response;
    }
}