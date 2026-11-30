import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getStripeClient } from "@/lib/stripe";
import { AuthError, getWorkspaceFromRequest } from "@/lib/auth/getWorkspaceFromRequest";
import { describeCardUpdateError, getCardUpdateLoginLink } from "@/lib/stripe-connect/cardUpdate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function problemResponse(problem: { status: number; code: string; message: string }) {
    return NextResponse.json(
        { ok: false, error: problem.message, code: problem.code },
        { status: problem.status }
    );
}

/** A lasting link a customer can use to update their own card. Changes nothing in Stripe. */
export async function GET(req: Request) {
    try {
        const { workspaceId } = await getWorkspaceFromRequest(req);
        const workspace = await prisma.workspace.findUnique({
            where: { id: workspaceId },
            select: { tier: true, trialEndsAt: true, stripeAccountId: true },
        });

        if (!workspace) {
            return problemResponse({ status: 404, code: "WORKSPACE_NOT_FOUND", message: "Workspace not found" });
        }

        const inTrial = !!workspace.trialEndsAt && workspace.trialEndsAt.getTime() > Date.now();
        if (workspace.tier !== "pro" && !inTrial) {
            return problemResponse({
                status: 403,
                code: "PRO_FEATURE_REQUIRED",
                message: "Card update links are available on Pro or during trial.",
            });
        }

        if (!workspace.stripeAccountId) {
            return problemResponse({
                status: 409,
                code: "STRIPE_NOT_CONNECTED",
                message: "Stripe isn't connected. Connect it in Settings to add card update links.",
            });
        }

        try {
            const { url, problem } = await getCardUpdateLoginLink(getStripeClient(), workspace.stripeAccountId);
            return problem ? problemResponse(problem) : NextResponse.json({ ok: true, url });
        } catch (stripeError) {
            const problem = describeCardUpdateError(stripeError);
            if (!problem) throw stripeError;
            console.error("CARD UPDATE LOGIN LINK ERROR:", problem.code, stripeError);
            return problemResponse(problem);
        }
    } catch (e) {
        if (e instanceof AuthError) {
            return NextResponse.json({ ok: false, error: e.message }, { status: e.status });
        }
        console.error("CARD UPDATE LOGIN LINK ERROR:", e);
        return NextResponse.json({ ok: false, error: "Failed to get the card update link" }, { status: 500 });
    }
}
