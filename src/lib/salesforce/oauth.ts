/**
 * Ties a Salesforce callback to the signed-in user who started it: user,
 * workspace, state and PKCE verifier sit in one encrypted httpOnly cookie
 * (see hubspot/oauthState.ts).
 */
import crypto from "crypto";
import type { NextResponse } from "next/server";
import { decrypt, encrypt } from "@/lib/crypto";
import { appBaseUrl } from "@/lib/integrations/riskAlerts";

export const SALESFORCE_OAUTH_COOKIE = "salesforce_oauth";
const TTL_MS = 10 * 60 * 1000;
// Other values are encrypted with the same key; only ones made here count.
const PURPOSE = "salesforce-oauth";

type SalesforceConnect = { uid: string; workspaceId: string; state: string; codeVerifier: string };

function setCookie(response: NextResponse, value: string, maxAge: number) {
    response.cookies.set(SALESFORCE_OAUTH_COOKIE, value, {
        httpOnly: true,
        secure: process.env.NODE_ENV === "production",
        sameSite: "lax",
        path: "/",
        maxAge,
    });
}

export function setSalesforceCookie(response: NextResponse, connect: SalesforceConnect, now = Date.now()) {
    const sealed = encrypt(JSON.stringify({ ...connect, purpose: PURPOSE, expiresAt: now + TTL_MS }));
    setCookie(response, sealed, TTL_MS / 1000);
}

export function clearSalesforceCookie(response: NextResponse) {
    setCookie(response, "", 0);
}

/** The connect this callback belongs to, or null if the cookie can't be trusted. */
export function openSalesforceCookie(cookie: string | undefined, state: string | null, now = Date.now()) {
    if (!cookie || !state) return null;
    let data: Record<string, unknown>;
    try {
        data = JSON.parse(decrypt(cookie));
    } catch {
        return null;
    }
    if (data?.purpose !== PURPOSE || typeof data.expiresAt !== "number" || data.expiresAt <= now) return null;
    const { uid, workspaceId, state: saved, codeVerifier } = data;
    if (typeof uid !== "string" || !uid || typeof workspaceId !== "string" || !workspaceId) return null;
    if (typeof saved !== "string" || typeof codeVerifier !== "string" || !codeVerifier) return null;
    const a = Buffer.from(saved);
    const b = Buffer.from(state);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    return { uid, workspaceId, codeVerifier };
}

function base64Url(buffer: Buffer) {
    return buffer.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function createPkce() {
    const codeVerifier = base64Url(crypto.randomBytes(32));
    const codeChallenge = base64Url(crypto.createHash("sha256").update(codeVerifier).digest());
    return { codeVerifier, codeChallenge };
}

/**
 * Salesforce is switched off until after launch: customers can't connect it
 * until Cobrai has a packaged Salesforce app. Set to true (and add "salesforce"
 * back to SHOWN in dashboard/integrations/tools.ts) to bring it back.
 */
export const SALESFORCE_ENABLED = false;

/** Cobrai's Salesforce app keys, or null when they aren't set or Salesforce is off. */
export function salesforceConfig() {
    if (!SALESFORCE_ENABLED) return null;
    const clientId = process.env.SALESFORCE_CLIENT_ID?.trim();
    const clientSecret = process.env.SALESFORCE_CLIENT_SECRET?.trim();
    if (!clientId || !clientSecret) return null;
    return { clientId, clientSecret, redirectUri: `${appBaseUrl()}/api/integrations/salesforce/callback` };
}
