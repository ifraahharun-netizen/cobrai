import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { encrypt } from "@/lib/crypto";
import { clearStripeStateCookie, consumeStripeOAuthState } from "@/lib/stripe-connect/oauthState";
import { syncStripeAfterConnect } from "@/lib/stripe-connect/afterConnect";

export const dynamic = "force-dynamic";
// The first Stripe sync runs after the redirect, inside this function's lifetime.
export const maxDuration = 300;

function getAppBaseUrl(req: NextRequest) {
    const envUrl =
        process.env.NEXT_PUBLIC_APP_URL || process.env.APP_URL || "";

    if (envUrl) {
        return envUrl.replace(/\/$/, "");
    }

    return req.nextUrl.origin.replace(/\/$/, "");
}

function encryptToken(token: unknown) {
    return typeof token === "string" && token ? encrypt(token) : null;
}

export async function GET(req: NextRequest) {
    return clearStripeStateCookie(await handleCallback(req));
}

async function handleCallback(req: NextRequest) {
    const appBaseUrl = getAppBaseUrl(req);

    const code = req.nextUrl.searchParams.get("code");
    const error = req.nextUrl.searchParams.get("error");
    const errorDescription = req.nextUrl.searchParams.get("error_description");

    if (error) {
        return NextResponse.redirect(
            new URL(
                `/dashboard/integrations?error=stripe_oauth_error&message=${encodeURIComponent(
                    errorDescription || error
                )}`,
                appBaseUrl
            )
        );
    }

    if (!code) {
        return NextResponse.redirect(
            new URL("/dashboard/integrations?error=no_code", appBaseUrl)
        );
    }

    const clientSecret = process.env.STRIPE_SECRET_KEY;
    const clientId = process.env.STRIPE_CONNECT_CLIENT_ID;

    if (!clientSecret || !clientId) {
        return NextResponse.redirect(
            new URL("/dashboard/integrations?error=missing_stripe_env", appBaseUrl)
        );
    }

    try {
        const owner = await consumeStripeOAuthState(req);

        if (!owner) {
            return NextResponse.redirect(
                new URL("/dashboard/integrations?error=invalid_oauth_state", appBaseUrl)
            );
        }

        const { workspaceId } = owner;

        const tokenRes = await fetch("https://connect.stripe.com/oauth/token", {
            method: "POST",
            headers: {
                "Content-Type": "application/x-www-form-urlencoded",
            },
            body: new URLSearchParams({
                grant_type: "authorization_code",
                client_secret: clientSecret,
                code,
            }).toString(),
            cache: "no-store",
        });

        const tokenData = await tokenRes.json();

        if (!tokenRes.ok) {
            // Never log the response body: it can carry the code or tokens.
            console.error("[Stripe Callback] token exchange failed:", {
                status: tokenRes.status,
                error: typeof tokenData?.error === "string" ? tokenData.error : null,
            });

            return NextResponse.redirect(
                new URL("/dashboard/integrations?error=stripe_oauth_failed", appBaseUrl)
            );
        }

        const stripeAccountId =
            typeof tokenData?.stripe_user_id === "string"
                ? tokenData.stripe_user_id
                : null;

        if (!stripeAccountId) {
            // This is a successful response, so the body holds live tokens.
            console.error("[Stripe Callback] token response has no stripe_user_id");

            return NextResponse.redirect(
                new URL("/dashboard/integrations?error=missing_stripe_account", appBaseUrl)
            );
        }

        // Encrypted before any write, so a missing key can't leave a half-saved
        // connection or fall back to plain text.
        const accessTokenEnc = encryptToken(tokenData.access_token);
        const refreshTokenEnc = encryptToken(tokenData.refresh_token);

        await prisma.workspace.update({
            where: { id: workspaceId },
            data: {
                stripeAccountId,
                stripeConnectedAt: new Date(),
                stripeAccessTokenEnc: accessTokenEnc,
                stripeRefreshTokenEnc: refreshTokenEnc,
                stripeScope:
                    typeof tokenData?.scope === "string" ? tokenData.scope : null,
                stripeLastSyncedAt: null,
            },
        });

        await prisma.integration.upsert({
            where: {
                workspaceId_provider: {
                    workspaceId,
                    provider: "stripe",
                },
            },
            create: {
                workspaceId,
                provider: "stripe",
                status: "connected",
                accessTokenEnc,
                refreshTokenEnc,
                externalAccountId: stripeAccountId,
                scopes:
                    typeof tokenData?.scope === "string" ? tokenData.scope : null,
                connectedAt: new Date(),
                disconnectedAt: null,
                lastSyncError: null,
                metadata: {
                    livemode:
                        typeof tokenData?.livemode === "boolean"
                            ? tokenData.livemode
                            : null,
                    stripePublishableKey:
                        typeof tokenData?.stripe_publishable_key === "string"
                            ? tokenData.stripe_publishable_key
                            : null,
                    tokenType:
                        typeof tokenData?.token_type === "string"
                            ? tokenData.token_type
                            : null,
                },
            },
            update: {
                status: "connected",
                accessTokenEnc,
                refreshTokenEnc,
                externalAccountId: stripeAccountId,
                scopes:
                    typeof tokenData?.scope === "string" ? tokenData.scope : null,
                connectedAt: new Date(),
                disconnectedAt: null,
                lastSyncError: null,
                metadata: {
                    livemode:
                        typeof tokenData?.livemode === "boolean"
                            ? tokenData.livemode
                            : null,
                    stripePublishableKey:
                        typeof tokenData?.stripe_publishable_key === "string"
                            ? tokenData.stripe_publishable_key
                            : null,
                    tokenType:
                        typeof tokenData?.token_type === "string"
                            ? tokenData.token_type
                            : null,
                },
            },
        });

        syncStripeAfterConnect(workspaceId);

        return NextResponse.redirect(
            new URL("/dashboard/integrations?stripe=connected", appBaseUrl)
        );
    } catch (error) {
        console.error("[Stripe Callback] error:", error);

        return NextResponse.redirect(
            new URL("/dashboard/integrations?error=server_error", appBaseUrl)
        );
    }
}