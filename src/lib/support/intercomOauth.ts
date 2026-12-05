/**
 * Ties an Intercom callback to the signed-in user who started it: user,
 * workspace and state sit in one encrypted httpOnly cookie (see hubspot/oauthState.ts).
 */
import crypto from "crypto";
import type { NextResponse } from "next/server";
import { decrypt, encrypt } from "@/lib/crypto";

export const INTERCOM_OAUTH_COOKIE = "intercom_oauth";
const TTL_MS = 10 * 60 * 1000;
const PURPOSE = "intercom-oauth";

type IntercomConnect = { uid: string; workspaceId: string; state: string };

function setCookie(response: NextResponse, value: string, maxAge: number) {
    response.cookies.set(INTERCOM_OAUTH_COOKIE, value, {
        httpOnly: true,
        secure: process.env.NODE_ENV === "production",
        sameSite: "lax",
        path: "/",
        maxAge,
    });
}

export function setIntercomCookie(response: NextResponse, connect: IntercomConnect, now = Date.now()) {
    const sealed = encrypt(JSON.stringify({ ...connect, purpose: PURPOSE, expiresAt: now + TTL_MS }));
    setCookie(response, sealed, TTL_MS / 1000);
}

export function clearIntercomCookie(response: NextResponse) {
    setCookie(response, "", 0);
}

/** The connect this callback belongs to, or null if the cookie can't be trusted. */
export function openIntercomCookie(cookie: string | undefined, state: string | null, now = Date.now()) {
    if (!cookie || !state) return null;
    let data: Record<string, unknown>;
    try {
        data = JSON.parse(decrypt(cookie));
    } catch {
        return null;
    }
    if (data?.purpose !== PURPOSE || typeof data.expiresAt !== "number" || data.expiresAt <= now) return null;
    const { uid, workspaceId, state: saved } = data;
    if (typeof uid !== "string" || !uid || typeof workspaceId !== "string" || !workspaceId) return null;
    if (typeof saved !== "string") return null;
    const a = Buffer.from(saved);
    const b = Buffer.from(state);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    return { uid, workspaceId };
}

export function intercomConfig() {
    const clientId = process.env.INTERCOM_CLIENT_ID?.trim();
    const clientSecret = process.env.INTERCOM_CLIENT_SECRET?.trim();
    return clientId && clientSecret ? { clientId, clientSecret } : null;
}
