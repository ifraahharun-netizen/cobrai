// Sign-in for Cobrai's private admin pages (/admin/...). One shared password
// in ADMIN_AUDIT_SECRET; signing in sets an httpOnly cookie for 12 hours.

import { createHash, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";

// Cookie name kept from before, so people already signed in stay signed in.
const COOKIE_NAME = "cobrai-retention-admin-v2";

function digest(value: string) {
    return createHash("sha256").update(value).digest();
}

function adminSecret() {
    return process.env.ADMIN_AUDIT_SECRET?.trim() || "";
}

export function isValidAdminSecret(value: string) {
    const secret = adminSecret();
    if (!secret || !value) return false;
    return timingSafeEqual(digest(value), digest(secret));
}

export async function isAdmin() {
    const cookieStore = await cookies();
    return isValidAdminSecret(cookieStore.get(COOKIE_NAME)?.value ?? "");
}

export async function setAdminCookie() {
    const secret = adminSecret();
    if (!secret) throw new Error("ADMIN_AUDIT_SECRET is not configured.");
    const cookieStore = await cookies();
    cookieStore.set(COOKIE_NAME, secret, {
        httpOnly: true,
        sameSite: "strict",
        secure: process.env.NODE_ENV === "production",
        path: "/",
        maxAge: 60 * 60 * 12,
    });
}

export async function clearAdminCookie() {
    const cookieStore = await cookies();
    cookieStore.set(COOKIE_NAME, "", {
        httpOnly: true,
        sameSite: "strict",
        secure: process.env.NODE_ENV === "production",
        path: "/",
        maxAge: 0,
    });
}
