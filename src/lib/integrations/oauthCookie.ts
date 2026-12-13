/**
 * Ties an OAuth callback to the signed-in user who started it: user,
 * workspace, state and PKCE verifier sit in one encrypted httpOnly cookie
 * (see hubspot/oauthState.ts for why).
 */
import crypto from "crypto";
import type { NextResponse } from "next/server";
import { decrypt, encrypt } from "@/lib/crypto";

const TTL_MS = 10 * 60 * 1000;

export type OauthConnect = {
    uid: string;
    workspaceId: string;
    state: string;
    codeVerifier: string;
    /** Anything else the callback needs, such as which Zendesk account. */
    extra?: string;
};

function base64Url(buffer: Buffer) {
    return buffer.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function createPkce() {
    const codeVerifier = base64Url(crypto.randomBytes(32));
    const codeChallenge = base64Url(crypto.createHash("sha256").update(codeVerifier).digest());
    return { codeVerifier, codeChallenge };
}

/** One tool's cookie. `name` is its cookie name, also used as its purpose. */
export function oauthCookie(name: string) {
    // Other values are encrypted with the same key; only ones made here count.
    const purpose = `${name}-oauth`;
    const set = (response: NextResponse, value: string, maxAge: number) =>
        response.cookies.set(name, value, {
            httpOnly: true,
            secure: process.env.NODE_ENV === "production",
            sameSite: "lax",
            path: "/",
            maxAge,
        });

    return {
        name,
        set(response: NextResponse, connect: OauthConnect, now = Date.now()) {
            set(response, encrypt(JSON.stringify({ ...connect, purpose, expiresAt: now + TTL_MS })), TTL_MS / 1000);
        },
        clear(response: NextResponse) {
            set(response, "", 0);
        },
        /** The connect this callback belongs to, or null if the cookie can't be trusted. */
        open(cookie: string | undefined, state: string | null, now = Date.now()) {
            if (!cookie || !state) return null;
            let data: Record<string, unknown>;
            try {
                data = JSON.parse(decrypt(cookie));
            } catch {
                return null;
            }
            if (data?.purpose !== purpose || typeof data.expiresAt !== "number" || data.expiresAt <= now) return null;
            const { uid, workspaceId, state: saved, codeVerifier, extra } = data;
            if (typeof uid !== "string" || !uid || typeof workspaceId !== "string" || !workspaceId) return null;
            if (typeof saved !== "string" || typeof codeVerifier !== "string" || !codeVerifier) return null;
            const a = Buffer.from(saved);
            const b = Buffer.from(state);
            if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
            return { uid, workspaceId, codeVerifier, extra: typeof extra === "string" ? extra : "" };
        },
    };
}
