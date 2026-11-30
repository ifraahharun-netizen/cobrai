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

const PORTAL_NOT_CONFIGURED: CardUpdateProblem = {
    status: 409,
    code: "STRIPE_PORTAL_NOT_CONFIGURED",
    message:
        "Your Stripe customer portal isn't set up for card updates. In Stripe, go to Settings > Billing > Customer portal, let customers update payment methods, save, then try again.",
};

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
                return PORTAL_NOT_CONFIGURED;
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

/**
 * The connected account's customer portal sign-in page. It doesn't expire and is
 * the same for every customer: Stripe emails them a code, then shows their own
 * billing. So unlike a portal session it can be emailed. Read only.
 */
export async function getCardUpdateLoginLink(
    stripe: Stripe,
    stripeAccount: string
): Promise<{ url: string; problem?: undefined } | { url?: undefined; problem: CardUpdateProblem }> {
    if (!stripeAccount) throw new Error("stripeAccount is required");

    const { data } = await stripe.billingPortal.configurations.list(
        { is_default: true, active: true, limit: 1 },
        { stripeAccount }
    );
    const config = data[0];

    if (!config?.features?.payment_method_update?.enabled) return { problem: PORTAL_NOT_CONFIGURED };

    if (!config.login_page?.enabled || !config.login_page.url) {
        return {
            problem: {
                status: 409,
                code: "STRIPE_PORTAL_LINK_OFF",
                message:
                    "Your Stripe customer portal link is off. In Stripe, go to Settings > Billing > Customer portal, activate the link, then try again.",
            },
        };
    }

    return { url: config.login_page.url };
}

/** Stands in for the link in demo mode, where there is no Stripe account. */
export const DEMO_CARD_UPDATE_URL = "https://example.com/update-card";
export const DEMO_CARD_UPDATE_NOTE = "Demo: example link. Connect Stripe to use your own.";

const cardUpdateBlock = (url: string) => `You can update your card here. Sign in with your billing email:\n${url}`;

/** Puts the card update link in an email, above the sign-off. */
export function withCardUpdateLink(message: string, url: string) {
    if (message.includes(url)) return message;
    const block = cardUpdateBlock(url);
    const signOff = message.lastIndexOf("\n\nBest,");
    return signOff === -1
        ? `${message.trimEnd()}\n\n${block}`
        : `${message.slice(0, signOff)}\n\n${block}${message.slice(signOff)}`;
}

/** The email without the block withCardUpdateLink added. */
export function withoutCardUpdateLink(message: string, url: string) {
    return message.replace(`\n\n${cardUpdateBlock(url)}`, "");
}
