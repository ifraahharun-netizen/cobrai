/**
 * Ties a Stripe Connect callback to the signed-in user who started it.
 *
 * `connect` saves a one-time token with the user and workspace, sends it to
 * Stripe as `state` and sets it as a cookie. The callback takes the user and
 * workspace from that saved row only, never from the request:
 *  - the row stops anyone naming another user's workspace;
 *  - the cookie stops someone being sent a connect link started by another user.
 */
import type { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";

export const STRIPE_STATE_COOKIE = "stripe_oauth_state";
export const STRIPE_STATE_TTL_MS = 15 * 60 * 1000;

function cookieValue(req: Request, name: string) {
    for (const part of (req.headers.get("cookie") ?? "").split(";")) {
        const i = part.indexOf("=");
        if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
    }
    return null;
}

export function setStripeStateCookie(response: NextResponse, stateToken: string) {
    response.cookies.set(STRIPE_STATE_COOKIE, stateToken, {
        httpOnly: true,
        secure: process.env.NODE_ENV === "production",
        sameSite: "lax",
        path: "/",
        maxAge: STRIPE_STATE_TTL_MS / 1000,
    });
}

export function clearStripeStateCookie<T extends NextResponse>(response: T): T {
    // stripe_uid is the cookie this replaced.
    for (const name of [STRIPE_STATE_COOKIE, "stripe_uid"]) {
        response.cookies.set(name, "", {
            httpOnly: true,
            secure: process.env.NODE_ENV === "production",
            sameSite: "lax",
            path: "/",
            maxAge: 0,
        });
    }
    return response;
}

/**
 * Who started this connect, or null if the callback can't be trusted. Uses the
 * token up, so call it once, before exchanging the code with Stripe.
 */
export async function consumeStripeOAuthState(
    req: Request
): Promise<{ uid: string; workspaceId: string } | null> {
    const state = new URL(req.url).searchParams.get("state");
    if (!state || cookieValue(req, STRIPE_STATE_COOKIE) !== state) return null;

    const row = await prisma.stripeOAuthState.findUnique({
        where: { stateToken: state },
        select: { uid: true, workspaceId: true, expiresAt: true },
    });
    if (!row) return null;

    // Only the request that deletes the row may go on.
    const { count } = await prisma.stripeOAuthState.deleteMany({ where: { stateToken: state } });
    if (count !== 1 || row.expiresAt.getTime() <= Date.now()) return null;

    // The user may have left the workspace since starting.
    const user = await prisma.user.findUnique({
        where: { firebaseUid: row.uid },
        select: { workspaceId: true },
    });
    if (user?.workspaceId !== row.workspaceId) return null;

    return { uid: row.uid, workspaceId: row.workspaceId };
}
