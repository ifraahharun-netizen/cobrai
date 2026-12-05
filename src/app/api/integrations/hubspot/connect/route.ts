import { NextRequest, NextResponse } from "next/server";
import crypto from "crypto";
import { prisma } from "@/lib/prisma";
import { requireUserFromAuthHeader } from "@/lib/serverAuth";
import { setHubSpotConnectCookie } from "@/lib/hubspot/oauthState";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function getAppBaseUrl(req: NextRequest) {
    const envUrl = process.env.NEXT_PUBLIC_APP_URL || process.env.APP_URL || "";

    if (envUrl) {
        return envUrl.replace(/\/$/, "");
    }

    return req.nextUrl.origin.replace(/\/$/, "");
}

function base64Url(buffer: Buffer) {
    return buffer
        .toString("base64")
        .replace(/\+/g, "-")
        .replace(/\//g, "_")
        .replace(/=/g, "");
}

function createCodeVerifier() {
    return base64Url(crypto.randomBytes(32));
}

function createCodeChallenge(verifier: string) {
    return base64Url(crypto.createHash("sha256").update(verifier).digest());
}

/**
 * Starts HubSpot OAuth for the signed-in user. Call with fetch and an
 * Authorization: Bearer <Firebase ID token> header; returns { url } to send
 * the browser to. The user comes from the verified token, never the request.
 */
export async function GET(req: NextRequest) {
    let uid: string;
    try {
        uid = (await requireUserFromAuthHeader(req)).uid;
    } catch {
        return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const appBaseUrl = getAppBaseUrl(req);

    const clientId = process.env.HUBSPOT_CLIENT_ID;

    if (!clientId) {
        console.error("Missing HUBSPOT_CLIENT_ID");
        return NextResponse.json({ error: "HubSpot is not configured." }, { status: 500 });
    }

    const redirectUri =
        process.env.HUBSPOT_REDIRECT_URI ||
        `${appBaseUrl}/api/integrations/hubspot/callback`;

    const user = await prisma.user.findUnique({
        where: { firebaseUid: uid },
        select: { workspaceId: true },
    });

    if (!user?.workspaceId) {
        return NextResponse.json({ error: "Workspace not found" }, { status: 404 });
    }

    const state = crypto.randomUUID();

    const codeVerifier = createCodeVerifier();
    const codeChallenge = createCodeChallenge(codeVerifier);

    // Must match the required scopes on the HubSpot app. The sync only reads companies.
    const scopes = "oauth crm.objects.companies.read";

    const authUrl =
        "https://app.hubspot.com/oauth/authorize" +
        `?client_id=${encodeURIComponent(clientId)}` +
        `&redirect_uri=${encodeURIComponent(redirectUri)}` +
        `&scope=${encodeURIComponent(scopes)}` +
        `&state=${encodeURIComponent(state)}` +
        `&code_challenge=${encodeURIComponent(codeChallenge)}` +
        `&code_challenge_method=S256`;

    const response = NextResponse.json({ url: authUrl });

    try {
        setHubSpotConnectCookie(response, {
            uid,
            workspaceId: user.workspaceId,
            state,
            codeVerifier,
        });
    } catch (error) {
        // No TOKEN_ENC_KEY: the callback couldn't save the tokens either.
        console.error("[HubSpot Connect] could not start:", error);
        return NextResponse.json({ error: "HubSpot is not configured." }, { status: 500 });
    }

    return response;
}