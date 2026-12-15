export const runtime = "nodejs";

import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getStripeClient } from "@/lib/stripe";
import { requireOwnedWorkspace } from "@/lib/apiAuth";
import { trackConversion } from "@/lib/billing/conversion";

type CheckoutTier = "starter" | "pro";

function parseTier(value: unknown): CheckoutTier | null {
    if (value === "starter" || value === "pro") return value;
    return null;
}

function isAllowedAppUrl(url: string) {
    return url.startsWith("https://") || url.startsWith("http://localhost");
}

export async function POST(req: Request) {
    try {
        const body = await req.json().catch(() => null);

        const requestedWorkspaceId =
            typeof body?.workspaceId === "string" ? body.workspaceId : null;

        const tier = parseTier(body?.tier);

        if (!tier) {
            return NextResponse.json(
                { error: "Missing or invalid tier." },
                { status: 400 }
            );
        }

        const authResult = await requireOwnedWorkspace(req, requestedWorkspaceId);

        if (!authResult.ok) {
            return authResult.response;
        }

        const { user, workspaceId } = authResult;

        const workspace = await prisma.workspace.findUnique({
            where: { id: workspaceId },
            select: {
                id: true,
                ownerEmail: true,
                stripeCustomers: {
                    orderBy: { createdAt: "desc" },
                    take: 1,
                    select: {
                        id: true,
                        stripeId: true,
                        email: true,
                        name: true,
                    },
                },
            },
        });

        if (!workspace) {
            return NextResponse.json(
                { error: "Workspace not found." },
                { status: 404 }
            );
        }

        const email = user.email?.trim() || workspace.ownerEmail?.trim() || null;

        if (!email) {
            return NextResponse.json(
                { error: "Missing user email for checkout." },
                { status: 400 }
            );
        }

        const priceId =
            tier === "pro"
                ? process.env.STRIPE_PRICE_PRO
                : process.env.STRIPE_PRICE_STARTER;

        if (!priceId || !priceId.startsWith("price_")) {
            return NextResponse.json(
                { error: "Stripe checkout is not configured correctly." },
                { status: 500 }
            );
        }

        const origin = req.headers.get("origin");
        const fallbackAppUrl = process.env.NEXT_PUBLIC_APP_URL;

        const appUrl = origin || fallbackAppUrl;

        if (!appUrl || !isAllowedAppUrl(appUrl)) {
            return NextResponse.json(
                { error: "Missing or invalid app URL." },
                { status: 500 }
            );
        }

        const stripe = getStripeClient();

        try {
            await stripe.prices.retrieve(priceId);
        } catch {
            return NextResponse.json(
                { error: "Stripe checkout price is not available." },
                { status: 500 }
            );
        }

        const existingStripeCustomer =
            workspace.stripeCustomers.find((c) => c.stripeId.startsWith("cus_")) ??
            null;

        const session = await stripe.checkout.sessions.create({
            mode: "subscription",

            ...(existingStripeCustomer?.stripeId
                ? { customer: existingStripeCustomer.stripeId }
                : { customer_email: email }),

            line_items: [
                {
                    price: priceId,
                    quantity: 1,
                },
            ],

            metadata: {
                workspaceId,
                tier,
                email,
            },

            subscription_data: {
                metadata: {
                    workspaceId,
                    tier,
                    email,
                },
            },

            success_url: `${appUrl}/dashboard/settings?tab=manage-plan&checkout=success`,
            cancel_url: `${appUrl}/dashboard/settings?tab=manage-plan&checkout=cancelled`,
        });

        await trackConversion(workspaceId, "checkout_started", { tier });

        return NextResponse.json({ url: session.url });
    } catch (error: any) {
        console.error("Stripe checkout error:", {
            message: error?.message,
            type: error?.type,
            code: error?.code,
            param: error?.param,
            statusCode: error?.statusCode,
        });

        return NextResponse.json(
            { error: "Unable to create checkout session." },
            { status: 500 }
        );
    }
}