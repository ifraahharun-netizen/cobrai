/**
 * Card update links for a workspace's own customers.
 *
 * Those customers live on the workspace's connected Stripe account, so the
 * billing portal session must be created there (`stripeAccount`), and only when
 * the connection may write. Nothing here charges a card.
 *
 * No runtime imports, so tests/ can load this file directly.
 */
import type Stripe from "stripe";

export const CARD_UPDATE_COOLDOWN_MS = 15 * 60 * 1000;

export type StripeConnection = {
    stripeAccountId: string | null;
    stripeScope: string | null;
};

export type CardUpdateProblem = { status: number; code: string; message: string };

/**
 * Why this connection can't be written to, or null if it can. A missing scope
 * counts as no write access: we only write when the grant is on record.
 */
export function stripeWriteProblem(connection: StripeConnection): CardUpdateProblem | null {
    if (!connection.stripeAccountId) {
        return {
            status: 409,
            code: "STRIPE_NOT_CONNECTED",
            message: "Stripe isn't connected. Connect it in Settings to create card update links.",
        };
    }

    const scopes = (connection.stripeScope ?? "").split(/[\s,]+/).filter(Boolean);
    if (scopes.includes("read_write")) return null;

    if (scopes.length === 0) {
        return {
            status: 403,
            code: "STRIPE_SCOPE_UNKNOWN",
            message:
                "Cobrai has no record of write access to your Stripe account. Disconnect and reconnect Stripe in Settings, then try again.",
        };
    }

    return {
        status: 403,
        code: "STRIPE_READ_ONLY",
        message:
            "Your Stripe connection is read-only, so Cobrai can't create a card update link. Reconnect Stripe in Settings and allow write access.",
    };
}

/** A card update page on the connected account. Never falls back to the platform account. */
export function createCardUpdateSession(
    stripe: Stripe,
    args: { stripeAccount: string; stripeCustomerId: string; returnUrl: string }
) {
    if (!args.stripeAccount) throw new Error("stripeAccount is required");

    return stripe.billingPortal.sessions.create(
        {
            customer: args.stripeCustomerId,
            return_url: args.returnUrl,
            flow_data: {
                type: "payment_method_update",
                after_completion: {
                    type: "redirect",
                    redirect: { return_url: args.returnUrl },
                },
            },
        },
        { stripeAccount: args.stripeAccount }
    );
}

/**
 * Turns a Stripe error from createCardUpdateSession into something the user can
 * act on. Null means it isn't a Stripe error we recognise.
 */
export function describeCardUpdateError(error: unknown): CardUpdateProblem | null {
    if (!error || typeof error !== "object") return null;

    const e = error as { type?: string; code?: string; param?: string; message?: string };
    const message = (e.message ?? "").toLowerCase();

    switch (e.type) {
        case "StripePermissionError":
            // account_invalid: the account revoked Cobrai's access, or never granted it.
            if (e.code === "account_invalid" || message.includes("does not have access to account")) {
                return {
                    status: 409,
                    code: "STRIPE_ACCESS_REVOKED",
                    message:
                        "Cobrai no longer has access to your Stripe account. Reconnect Stripe in Settings, then try again.",
                };
            }
            return {
                status: 403,
                code: "STRIPE_READ_ONLY",
                message:
                    "Stripe refused this because the connection doesn't allow changes. Reconnect Stripe in Settings and allow write access.",
            };

        case "StripeInvalidRequestError":
            if (e.code === "resource_missing" && e.param === "customer") {
                return {
                    status: 404,
                    code: "STRIPE_CUSTOMER_NOT_FOUND",
                    message:
                        "This customer wasn't found in your connected Stripe account. Sync Stripe and try again.",
                };
            }
            // "No configuration provided and your … default configuration has not
            // been created", or a configuration without card updates switched on.
            if (message.includes("configuration") || message.includes("payment_method_update")) {
                return {
                    status: 409,
                    code: "STRIPE_PORTAL_NOT_CONFIGURED",
                    message:
                        "Your Stripe customer portal isn't set up for card updates. In Stripe, go to Settings > Billing > Customer portal, let customers update payment methods, save, then try again.",
                };
            }
            return {
                status: 502,
                code: "STRIPE_REJECTED",
                message: "Stripe rejected the card update link. Nothing was changed.",
            };

        case "StripeRateLimitError":
        case "StripeConnectionError":
        case "StripeAPIError":
            return {
                status: 503,
                code: "STRIPE_UNAVAILABLE",
                message: "Stripe didn't respond. Try again in a minute.",
            };

        default:
            return null;
    }
}
