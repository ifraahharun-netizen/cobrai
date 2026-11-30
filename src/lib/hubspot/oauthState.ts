/**
 * Ties a HubSpot callback to the signed-in user who started it.
 *
 * `connect` puts the user, workspace, `state` and PKCE verifier in one httpOnly
 * cookie encrypted with TOKEN_ENC_KEY (AES-GCM, so it can't be forged or
 * edited). The callback takes the user and workspace from that cookie only, and
 * only if its state matches the one HubSpot sent back.
 */
import crypto from "crypto";
import type { NextResponse } from "next/server";
import { decrypt, encrypt } from "@/lib/crypto";

export const HUBSPOT_OAUTH_COOKIE = "hubspot_oauth";
const TTL_MS = 10 * 60 * 1000;
// Other values are encrypted with the same key; only ones made here count.
const PURPOSE = "hubspot-oauth";

type HubSpotConnect = {
    uid: string;
    workspaceId: string;
    state: string;
    codeVerifier: string;
};

const cookieOptions = () => ({
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax" as const,
    path: "/",
});

export function sealHubSpotConnect(connect: HubSpotConnect, now = Date.now()) {
    return encrypt(JSON.stringify({ ...connect, purpose: PURPOSE, expiresAt: now + TTL_MS }));
}

export function setHubSpotConnectCookie(response: NextResponse, connect: HubSpotConnect) {
    response.cookies.set(HUBSPOT_OAUTH_COOKIE, sealHubSpotConnect(connect), {
        ...cookieOptions(),
        maxAge: TTL_MS / 1000,
    });
}

export function clearHubSpotConnectCookies(response: NextResponse) {
    // The last three are the cookies this one replaced.
    for (const name of [
        HUBSPOT_OAUTH_COOKIE,
        "hubspot_uid",
        "hubspot_oauth_state",
        "hubspot_code_verifier",
    ]) {
        response.cookies.set(name, "", { ...cookieOptions(), maxAge: 0 });
    }
}

function sameText(a: string, b: string) {
    const x = Buffer.from(a);
    const y = Buffer.from(b);
    return x.length === y.length && crypto.timingSafeEqual(x, y);
}

/** The connect this callback belongs to, or null if the cookie can't be trusted. */
export function openHubSpotConnect(
    cookie: string | undefined,
    state: string | null,
    now = Date.now()
): HubSpotConnect | null {
    if (!cookie || !state) return null;

    let data: Record<string, unknown>;
    try {
        data = JSON.parse(decrypt(cookie));
    } catch {
        return null;
    }

    if (!data || data.purpose !== PURPOSE) return null;
    if (typeof data.expiresAt !== "number" || data.expiresAt <= now) return null;

    const { uid, workspaceId, state: savedState, codeVerifier } = data;
    if (
        typeof uid !== "string" || !uid ||
        typeof workspaceId !== "string" || !workspaceId ||
        typeof savedState !== "string" || !savedState ||
        typeof codeVerifier !== "string" || !codeVerifier
    ) {
        return null;
    }
    if (!sameText(savedState, state)) return null;

    return { uid, workspaceId, state: savedState, codeVerifier };
}
